// pnpm ratings:judge [--pairs <n>] [--model gemini|haiku] [--seed <n>] [--yes]
//
// The AI judge (PLAN.md M7b): picks pairs of the test homes' layouts as the rating page does,
// has a model judge each one twice against the design rules, the layouts swapped the second
// time, and saves a rating with source `judge` for each. Gemini's free tier by default: it
// allows a model a few requests a day, so pairs go five to a request, every answer is cached
// under data/ml/judge, and a run that runs out saves what it has. Haiku is paid: it stops at an
// estimate until --yes. Pairs are drawn from a fixed seed, so a run that stopped early asks
// for the same pairs when run again and finds the answers it got in the cache.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { seeded } from '@roomie/geometry';
import { Floorplan, Product } from '@roomie/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { DEFAULT_LAYOUT_MODEL, loadConfig } from '../config';
import { createDb } from '../db/client';
import { floorplans, ratings } from '../db/schema';
import { readingCost } from '../plan-reader/claude';
import { ReaderError } from '../plan-reader/reader';
import {
  BATCH,
  type CaseAnswer,
  claudeJudge,
  geminiJudge,
  JUDGE_PROMPT,
  JudgeCache,
  type JudgeCase,
  judgeBatch,
  swapped,
  verdict,
} from './judge';
import { type Pair, pickPair, type RatedPair } from './pairs';
import { roomVersions } from './versions';

const config = loadConfig();
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const wanted = Number(option('--pairs') ?? 40);
const which = option('--model') ?? 'gemini';
const random = seeded(Number(option('--seed') ?? 1));

const model = (() => {
  if (which === 'gemini') {
    const gemini = config.readers.gemini;
    if (!gemini) throw new Error('Set GEMINI_API_KEY in .env (see .env.example).');
    return geminiJudge({ apiKey: gemini.apiKey, models: gemini.models });
  }
  if (which === 'haiku') {
    if (!config.layout) throw new Error('Set CLAUDE_API_KEY in .env (see .env.example).');
    return claudeJudge({ apiKey: config.layout.apiKey, model: DEFAULT_LAYOUT_MODEL });
  }
  throw new Error(`--model is gemini or haiku, not ${which}.`);
})();

const db = createDb(config.databaseUrl);
const catalog = Product.array().parse(
  JSON.parse(await readFile(path.join(config.dataDir, 'catalog', 'products.json'), 'utf8')),
);
const products = new Map(catalog.map((p) => [p.articleNo, p]));
const cache = new JudgeCache(path.join(config.dataDir, 'ml', 'judge'));

// The pairs: as the rating page picks them, rooms with the fewest of the judge's ratings first.
const versions = await roomVersions(db);
const judged: RatedPair[] = await db
  .select({ layoutA: ratings.layoutA, layoutB: ratings.layoutB, roomId: ratings.roomId })
  .from(ratings)
  .where(and(eq(ratings.status, 'active'), eq(ratings.source, 'judge')));
const pairs: Pair[] = [];
while (pairs.length < wanted) {
  const pair = pickPair(
    versions,
    [
      ...judged,
      ...pairs.map((p) => ({ layoutA: p.a.layoutId, layoutB: p.b.layoutId, roomId: p.roomId })),
    ],
    random,
  );
  if (!pair) break;
  pairs.push(pair);
}
if (pairs.length === 0) {
  console.log('Every pair has been judged: `pnpm ratings:pool` adds more layouts.');
  process.exit(0);
}

const planRows = await db
  .select()
  .from(floorplans)
  .where(inArray(floorplans.id, [...new Set(pairs.map((p) => p.floorplanId))]));
const plans = new Map(planRows.map((row) => [row.id, Floorplan.parse(row)]));
const cases: JudgeCase[] = pairs.map((p) => ({
  plan: plans.get(p.floorplanId)!,
  roomId: p.roomId,
  a: { layoutId: p.a.layoutId, placements: p.a.placements },
  b: { layoutId: p.b.layoutId, placements: p.b.placements },
}));

// Each pair both ways round, every pair one way first, so no request sees a pair both ways.
// What's cached isn't asked again.
const asks = [...cases, ...cases.map(swapped)];
const answers = new Map<JudgeCase, CaseAnswer>();
for (const c of asks) {
  const cached = await cache.get(model.model, c);
  if (cached) answers.set(c, cached);
}
const todo = asks.filter((c) => !answers.has(c));
const requests = Math.ceil(todo.length / BATCH);
if (which === 'haiku' && todo.length > 0 && !args.includes('--yes')) {
  // About 1,500 tokens a pair shown (two drawings and their pieces), 150 out.
  const cost = readingCost(model.model, {
    inputTokens: 3000 + todo.length * 1500,
    outputTokens: todo.length * 150,
  });
  const price = cost === undefined ? 'an unknown amount' : `about $${cost.toFixed(2)}`;
  console.log(
    `${pairs.length} pairs, ${todo.length} answers to ask for in ${requests} requests to ` +
      `${model.model}: ${price}. Run again with --yes to go ahead.`,
  );
  process.exit(0);
}

console.log(
  `${pairs.length} pairs; ${asks.length - todo.length} answers cached, ${todo.length} to ask ` +
    `${model.model} for in ${requests} requests.`,
);
let stopped: string | undefined;
for (let i = 0; i < todo.length && !stopped; i += BATCH) {
  const batch = todo.slice(i, i + BATCH);
  try {
    const { answers: said } = await judgeBatch(model, batch, products);
    for (const [j, c] of batch.entries()) {
      answers.set(c, said[j]!);
      await cache.set(model.model, c, said[j]!);
    }
    process.stdout.write('.');
  } catch (e) {
    // Out of quota, or an answer that wasn't usable twice: the pairs answered so far are saved.
    if (!(e instanceof ReaderError)) throw e;
    stopped = e.message;
  }
}
process.stdout.write('\n');

// A rating for each pair answered both ways.
const judge = { model: model.model, promptVersion: JUDGE_PROMPT.version };
const made = cases.flatMap((c, i) => {
  const [first, second] = [answers.get(asks[i]!), answers.get(asks[cases.length + i]!)];
  if (!first || !second) return [];
  const v = verdict(first, second, judge);
  const row = {
    layoutA: c.a.layoutId,
    layoutB: c.b.layoutId,
    roomId: c.roomId,
    accountId: null,
    winner: v.winner,
    livable: v.livable,
    note: first.reason,
    source: 'judge' as const,
    judge: v.judge,
  };
  return [{ row, pair: pairs[i]! }];
});
if (made.length > 0) await db.insert(ratings).values(made.map((m) => m.row));

const agreed = made.filter((m) => m.row.judge.agreed).length;
const picks = made.filter((m) => m.row.winner !== 'same');
const scorerAgrees = picks.filter(
  (m) => (m.pair.a.score > m.pair.b.score ? 'a' : 'b') === m.row.winner,
).length;
console.log(
  `Saved ${made.length} ratings. Both orders agreed on ${agreed} of ${made.length}; ` +
    `the scorer picks the judge's winner in ${scorerAgrees} of ${picks.length}.`,
);
if (stopped) console.log(`Stopped early: ${stopped} Run again later to go on.`);
await db.$client.end();
