import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { roomContext } from '@roomie/geometry';
import {
  type Floorplan,
  type JudgeVerdict,
  type Placement,
  type Product,
  RatingWinner,
} from '@roomie/schema';
import { z } from 'zod';
import { compass, describeRoom } from '../layouts/describe';
import { readerError, usageOf } from '../plan-reader/claude';
import {
  type GeminiContent,
  type GeminiRequestOptions,
  geminiGenerate,
} from '../plan-reader/gemini';
import { ReaderError, type ReaderUsage, spent } from '../plan-reader/reader';
import { drawingPng, drawRoom } from './drawing';

// An AI judge in place of hand ratings (PLAN.md M7b): a model compares two layouts of a room
// against the design rules (docs/design-rules.md), from a drawing of each from above and their
// measured distances. Every pair is judged twice, the layouts swapped the second time, so a model
// that leans to one side can't decide it: only a pick both answers agree on counts.

export const JUDGE_PROMPT = {
  version: 'judge-room.v1',
  text: readFileSync(new URL('../prompts/judge-room.v1.md', import.meta.url), 'utf8'),
};

/** The design rules the prompt cites, by id: an answer may name only these. */
export const JUDGE_RULES: ReadonlySet<string> = new Set(
  JUDGE_PROMPT.text.match(/^- ([A-Z]{1,2}-\d\d):/gm)?.map((line) => line.slice(2, -1)) ?? [],
);

/** Pairs sent in one request: the free tier allows Gemini few requests a day. */
export const BATCH = 5;
/** Room for five pairs' answers, and the thinking before them. */
const MAX_TOKENS = 16_000;
const TIMEOUT_MS = 300_000;

const PairAnswer = z.object({
  pair: z.number().int().positive(),
  winner: z.enum(['a', 'b', 'same']),
  livable_a: z.boolean(),
  livable_b: z.boolean(),
  broken_a: z.array(z.string()),
  broken_b: z.array(z.string()),
  reason: z.string(),
});
const Answer = z.object({ pairs: z.array(PairAnswer) });

/** The answer's schema, as JSON Schema. */
const ANSWER_SCHEMA = (() => {
  const schema: Record<string, unknown> = z.toJSONSchema(Answer);
  delete schema['$schema'];
  return schema;
})();

/** One pair to judge: a room of a home, as two layouts have it. */
export type JudgeCase = {
  plan: Floorplan;
  roomId: string;
  a: { layoutId: string; placements: readonly Placement[] };
  b: { layoutId: string; placements: readonly Placement[] };
};

/** What one answer says of a pair, its sides as they were shown. */
const CaseAnswer = z.object({
  winner: RatingWinner,
  livable: z.object({ a: z.boolean(), b: z.boolean() }),
  broken: z.object({ a: z.array(z.string()), b: z.array(z.string()) }),
  reason: z.string(),
});
export type CaseAnswer = z.infer<typeof CaseAnswer>;

/** What a request is made of: words, and drawings. */
export type JudgePart = { text: string } | { png: Buffer };

/** A model that answers a request, as text. */
export interface JudgeModel {
  model: string;
  ask(
    parts: readonly JudgePart[],
    signal: AbortSignal,
  ): Promise<{ text: string; usage: ReaderUsage }>;
}

const m = (v: number) => `${v.toFixed(2)} m`;
const cm = (v: number) => `${Math.round(v * 100)}`;

/**
 * A layout's pieces in words, measured: each one's size, which way it faces, how far it is from
 * the doors and windows, and its nearest neighbours, center to center.
 */
export function measuredText(
  plan: Floorplan,
  roomId: string,
  placements: readonly Placement[],
  products: ReadonlyMap<string, Product>,
): string {
  const ctx = roomContext(plan, roomId);
  if (!ctx) throw new Error(`There's no room ${roomId} on the plan.`);
  const pieces = placements.flatMap((p) => {
    const product = products.get(p.articleNo);
    return product ? [{ p, product }] : [];
  });
  const lines = pieces.map(({ p, product }) => {
    const { w, d } = product.dims;
    const at = { x: p.x, y: p.y };
    const far = (points: readonly { x: number; y: number }[]) =>
      Math.min(...points.map((q) => Math.hypot(q.x - at.x, q.y - at.y)));
    const facts = [
      `${cm(w)} × ${cm(d)} cm`,
      `faces ${compass({ x: Math.sin(p.rotation), y: Math.cos(p.rotation) })}`,
    ];
    if (ctx.doors.length > 0) facts.push(`${m(far(ctx.doors))} from the nearest door`);
    if (ctx.windows.length > 0) {
      facts.push(`${m(far(ctx.windows.map((w) => w.center)))} from the nearest window`);
    }
    const near = pieces
      .filter((o) => o.p !== p)
      .map((o) => ({ id: o.p.id, d: Math.hypot(o.p.x - p.x, o.p.y - p.y) }))
      .sort((x, y) => x.d - y.d)
      .slice(0, 3)
      .map((o) => `${o.id} ${m(o.d)}`);
    if (near.length > 0) facts.push(`nearest: ${near.join(', ')}`);
    const kind = product.category.replaceAll('_', ' ');
    return `- ${p.id} (${kind}, ${product.name}): ${facts.join('; ')}.`;
  });
  return lines.length > 0 ? lines.join('\n') : 'Nothing.';
}

/** A request for a batch of pairs: the prompt, then each pair's room, drawings and pieces. */
export async function judgeParts(
  cases: readonly JudgeCase[],
  products: ReadonlyMap<string, Product>,
): Promise<JudgePart[]> {
  const parts: JudgePart[] = [{ text: JUDGE_PROMPT.text }];
  for (const [i, c] of cases.entries()) {
    const room = c.plan.rooms.find((r) => r.id === c.roomId);
    if (!room) throw new Error(`There's no room ${c.roomId} on the plan.`);
    const kind = room.roomType.replaceAll('_', ' ');
    parts.push({
      text: `# Pair ${i + 1}: a ${kind}\n\n${describeRoom(c.plan, room)}`,
    });
    for (const side of ['a', 'b'] as const) {
      const { placements } = c[side];
      parts.push(
        { text: `## Pair ${i + 1}, layout ${side.toUpperCase()}` },
        { png: await drawingPng(drawRoom(c.plan, c.roomId, placements, products)) },
        { text: measuredText(c.plan, c.roomId, placements, products) },
      );
    }
  }
  return parts;
}

/** What's wrong with an answer for `count` pairs, if anything. */
function answerProblems(answer: z.infer<typeof Answer>, count: number): string[] {
  const problems: string[] = [];
  const numbers = answer.pairs.map((p) => p.pair).toSorted((x, y) => x - y);
  if (numbers.join(',') !== Array.from({ length: count }, (_, i) => i + 1).join(',')) {
    problems.push(`Answer each of the ${count} pairs once, numbered 1 to ${count}.`);
  }
  const unknown = answer.pairs
    .flatMap((p) => [...p.broken_a, ...p.broken_b])
    .filter((id) => !JUDGE_RULES.has(id));
  if (unknown.length > 0) {
    problems.push(`Cite only the rules' ids; there's no ${[...new Set(unknown)].join(', ')}.`);
  }
  return problems;
}

/**
 * Judges a batch of pairs in one request, asking again once when the answer is malformed or
 * doesn't answer every pair. The answers are in the order of the cases.
 */
export async function judgeBatch(
  model: JudgeModel,
  cases: readonly JudgeCase[],
  products: ReadonlyMap<string, Product>,
  signal: AbortSignal = AbortSignal.timeout(TIMEOUT_MS),
): Promise<{ answers: CaseAnswer[]; usage: ReaderUsage }> {
  const parts = await judgeParts(cases, products);
  const usage: ReaderUsage = { inputTokens: 0, outputTokens: 0 };
  let problem = '';
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const again = problem
        ? [{ text: `Your last answer had problems:\n${problem}\nAnswer again, every pair.` }]
        : [];
      const reply = await model.ask([...parts, ...again], signal);
      usage.inputTokens += reply.usage.inputTokens;
      usage.outputTokens += reply.usage.outputTokens;
      if (reply.text === '') {
        problem = 'The answer was cut off. Keep each reason to one short sentence.';
        continue;
      }
      let json: unknown;
      try {
        json = JSON.parse(reply.text);
      } catch (e) {
        problem = `It wasn't JSON (${e instanceof Error ? e.message : String(e)}).`;
        continue;
      }
      const parsed = Answer.safeParse(json);
      if (!parsed.success) {
        problem = z.prettifyError(parsed.error);
        continue;
      }
      const problems = answerProblems(parsed.data, cases.length);
      if (problems.length > 0) {
        problem = problems.join('\n');
        continue;
      }
      const byNumber = new Map(parsed.data.pairs.map((p) => [p.pair, p]));
      const answers = cases.map((_, i) => {
        const p = byNumber.get(i + 1)!;
        return {
          winner: p.winner,
          livable: { a: p.livable_a, b: p.livable_b },
          broken: { a: p.broken_a, b: p.broken_b },
          reason: p.reason,
        };
      });
      return { answers, usage };
    }
    throw new ReaderError(`The judge's answer wasn't usable, twice: ${problem}`, 502);
  } catch (e) {
    throw spent(e, usage);
  }
}

/** A pair the other way round: B shown as A. */
export const swapped = (c: JudgeCase): JudgeCase => ({ ...c, a: c.b, b: c.a });

/** An answer about the swapped pair, told of the pair as first shown. */
function unswap(answer: CaseAnswer): CaseAnswer {
  const winner = answer.winner === 'a' ? 'b' : answer.winner === 'b' ? 'a' : 'same';
  return {
    winner,
    livable: { a: answer.livable.b, b: answer.livable.a },
    broken: { a: answer.broken.b, b: answer.broken.a },
    reason: answer.reason,
  };
}

/**
 * A rating from the two answers, the second about the swapped pair. Only a pick both make counts;
 * otherwise it's `same`. Livable is the winner's in both answers (both layouts', when the same).
 */
export function verdict(
  first: CaseAnswer,
  second: CaseAnswer,
  judge: { model: string; promptVersion: string },
): { winner: RatingWinner; livable: boolean; judge: JudgeVerdict } {
  const back = unswap(second);
  const agreed = first.winner === back.winner;
  const winner = agreed ? first.winner : 'same';
  const livable = (side: 'a' | 'b') => first.livable[side] && back.livable[side];
  const union = (side: 'a' | 'b') =>
    [...new Set([...first.broken[side], ...back.broken[side]])].sort();
  return {
    winner,
    livable: winner === 'same' ? livable('a') && livable('b') : livable(winner),
    judge: {
      ...judge,
      agreed,
      broken: { a: union('a'), b: union('b') },
      reasons: [first.reason, second.reason],
    },
  };
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * Keeps each answer about a pair, by the model, the prompt, the layouts and the order shown, so a
 * rerun asks only for what's new.
 */
export class JudgeCache {
  constructor(private readonly dir: string) {}

  key(model: string, c: JudgeCase): string {
    return sha(
      [model, JUDGE_PROMPT.version, JUDGE_PROMPT.text, c.roomId, c.a.layoutId, c.b.layoutId].join(
        '\n',
      ),
    );
  }

  async get(model: string, c: JudgeCase): Promise<CaseAnswer | undefined> {
    const text = await readFile(path.join(this.dir, `${this.key(model, c)}.json`), 'utf8').catch(
      () => undefined,
    );
    if (text === undefined) return undefined;
    // Checked on read like any stored answer: one that isn't usable is asked for again.
    try {
      const parsed = CaseAnswer.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  async set(model: string, c: JudgeCase, answer: CaseAnswer): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(path.join(this.dir, `${this.key(model, c)}.json`), JSON.stringify(answer));
  }
}

/**
 * A judge on the Gemini API. A model that's busy or out of its daily quota hands over to the next;
 * when none is left, the error says so (unavailable), so a run can stop and save what it has.
 */
export function geminiJudge(
  options: GeminiRequestOptions & { models: readonly string[] },
): JudgeModel {
  const [primary] = options.models;
  if (!primary) throw new Error('The Gemini judge needs a model.');
  const config = {
    responseMimeType: 'application/json',
    responseJsonSchema: ANSWER_SCHEMA,
    maxOutputTokens: MAX_TOKENS,
  };
  return {
    model: primary,
    async ask(parts, signal) {
      const contents: GeminiContent[] = [
        {
          role: 'user',
          parts: parts.map((p) =>
            'png' in p
              ? { inline_data: { mime_type: 'image/png', data: p.png.toString('base64') } }
              : { text: p.text },
          ),
        },
      ];
      const unavailable: ReaderError[] = [];
      for (const model of options.models) {
        try {
          const answer = await geminiGenerate(
            options,
            model,
            contents,
            config,
            'judgement',
            signal,
          );
          if (answer.finishReason === 'MAX_TOKENS') return { text: '', usage: answer.usage };
          return { text: answer.text, usage: answer.usage };
        } catch (e) {
          if (!(e instanceof ReaderError) || !e.unavailable) throw e;
          unavailable.push(e);
        }
      }
      const reasons = unavailable.map((e) => e.message).join(' ');
      throw new ReaderError(`No Gemini model could judge: ${reasons}`, 429, true);
    },
  };
}

export type JudgeClient = { messages: Pick<Anthropic['messages'], 'stream'> };

/** A judge on the Claude API (Haiku by default in the CLI): paid, so the CLI asks first. */
export function claudeJudge(options: {
  apiKey: string;
  model: string;
  client?: JudgeClient;
}): JudgeModel {
  const client = options.client ?? new Anthropic({ apiKey: options.apiKey });
  return {
    model: options.model,
    async ask(parts, signal) {
      let message: Anthropic.Message;
      try {
        message = await client.messages
          .stream(
            {
              model: options.model,
              max_tokens: MAX_TOKENS,
              output_config: { format: { type: 'json_schema', schema: ANSWER_SCHEMA } },
              messages: [
                {
                  role: 'user',
                  content: parts.map((p) =>
                    'png' in p
                      ? {
                          type: 'image' as const,
                          source: {
                            type: 'base64' as const,
                            media_type: 'image/png' as const,
                            data: p.png.toString('base64'),
                          },
                        }
                      : { type: 'text' as const, text: p.text },
                  ),
                },
              ],
            },
            { signal },
          )
          .finalMessage();
      } catch (e) {
        if (signal.aborted) throw new ReaderError("Claude didn't answer in time.", 504);
        throw readerError(e, options.model);
      }
      const text = message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      return { text: message.stop_reason === 'max_tokens' ? '' : text, usage: usageOf(message) };
    },
  };
}
