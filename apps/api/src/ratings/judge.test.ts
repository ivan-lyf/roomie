import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Floorplan, type Placement, Product } from '@roomie/schema';
import { afterAll, describe, expect, it } from 'vitest';
import catalog from '../../../../fixtures/catalog/products.json';
import demo from '../../../../fixtures/plans/00-demo-1br/floorplan.json';
import { ReaderError } from '../plan-reader/reader';
import {
  type CaseAnswer,
  geminiJudge,
  JUDGE_PROMPT,
  JUDGE_RULES,
  JudgeCache,
  type JudgeCase,
  type JudgeModel,
  type JudgePart,
  judgeBatch,
  measuredText,
  swapped,
  verdict,
} from './judge';

const plan = Floorplan.parse(demo);
const products = new Map(
  Product.array()
    .parse(catalog)
    .map((p) => [p.articleNo, p]),
);
const at = (id: string, articleNo: string, x: number, y: number, rotation: number): Placement => ({
  id,
  articleNo,
  roomId: 'r2',
  x,
  y,
  rotation,
});
// The demo's living room two ways: the sofa against the west wall facing the TV, or adrift.
const good = [
  at('sofa', '900.000.15', 4.51, 1.8, Math.PI / 2),
  at('coffee', '900.000.17', 5.6, 1.8, Math.PI / 2),
  at('tv', '900.000.18', 8.2, 1.8, -Math.PI / 2),
];
const adrift = [{ ...good[0]!, x: 6.5, y: 3.6, rotation: 0 }, good[1]!, good[2]!];
const pair: JudgeCase = {
  plan,
  roomId: 'r2',
  a: { layoutId: 'layout-a', placements: good },
  b: { layoutId: 'layout-b', placements: adrift },
};

/** A model that gives these answers in turn, keeping what it was asked. */
function fakeModel(...texts: string[]) {
  const asked: JudgePart[][] = [];
  const model: JudgeModel = {
    model: 'fake-judge',
    async ask(parts) {
      asked.push([...parts]);
      return { text: texts[asked.length - 1] ?? '', usage: { inputTokens: 100, outputTokens: 10 } };
    },
  };
  return { model, asked };
}

const answer = (pairs: object[]) => JSON.stringify({ pairs });
const pick = (n: number, winner: string, extra: object = {}) => ({
  pair: n,
  winner,
  livable_a: true,
  livable_b: false,
  broken_a: [],
  broken_b: ['LR-08'],
  reason: 'In B the sofa is turned from the TV.',
  ...extra,
});

describe('JUDGE_RULES', () => {
  it("reads the rules' ids from the prompt", () => {
    expect(JUDGE_RULES.has('LR-03')).toBe(true);
    expect(JUDGE_RULES.has('BR-02')).toBe(true);
    // Hard rules aren't judged: every layout already keeps them.
    expect(JUDGE_RULES.has('BR-01')).toBe(false);
    expect(JUDGE_RULES.size).toBeGreaterThan(15);
  });
});

describe('measuredText', () => {
  it('gives each piece its size, where it faces, and how far things are', () => {
    const text = measuredText(plan, 'r2', good, products);
    expect(text.split('\n')).toHaveLength(3);
    expect(text).toMatch(
      /^- sofa \(sofa, .+\): \d+ × \d+ cm; faces east; .+ from the nearest door/,
    );
    expect(text).toContain('nearest: coffee 1.09 m, tv 3.69 m');
  });
});

describe('judgeBatch', () => {
  it('sends each pair as its room, two drawings and their pieces, and reads the answers', async () => {
    const { model, asked } = fakeModel(answer([pick(2, 'b'), pick(1, 'a')]));
    const { answers, usage } = await judgeBatch(model, [pair, swapped(pair)], products);
    expect(answers.map((a) => a.winner)).toEqual(['a', 'b']);
    expect(answers[0]).toEqual({
      winner: 'a',
      livable: { a: true, b: false },
      broken: { a: [], b: ['LR-08'] },
      reason: 'In B the sofa is turned from the TV.',
    });
    expect(usage).toEqual({ inputTokens: 100, outputTokens: 10 });
    const parts = asked[0]!;
    expect(parts[0]).toEqual({ text: JUDGE_PROMPT.text });
    expect(parts.filter((p) => 'png' in p)).toHaveLength(4);
    expect(parts.some((p) => 'text' in p && p.text.startsWith('# Pair 2: a living'))).toBe(true);
  });

  it('asks again once with what was wrong, then gives up', async () => {
    const fixed = fakeModel('not json', answer([pick(1, 'a')]));
    const { answers, usage } = await judgeBatch(fixed.model, [pair], products);
    expect(answers[0]!.winner).toBe('a');
    expect(usage.inputTokens).toBe(200);
    const last = fixed.asked[1]!.at(-1)!;
    expect('text' in last && last.text).toMatch(/^Your last answer had problems:\nIt wasn't JSON/);

    const cut = fakeModel('', answer([pick(1, 'b')]));
    expect((await judgeBatch(cut.model, [pair], products)).answers[0]!.winner).toBe('b');
    const note = cut.asked[1]!.at(-1)!;
    expect('text' in note && note.text).toContain('The answer was cut off.');

    const unknown = fakeModel(
      answer([pick(1, 'a', { broken_b: ['XX-99'] })]),
      answer([pick(2, 'a')]),
    );
    const failed = await judgeBatch(unknown.model, [pair], products).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ReaderError);
    expect((failed as ReaderError).message).toMatch(/wasn't usable, twice: Answer each of the 1/);
    const second = unknown.asked[1]!.at(-1)!;
    expect('text' in second && second.text).toContain("there's no XX-99");
  });
});

describe('verdict', () => {
  const judge = { model: 'fake-judge', promptVersion: JUDGE_PROMPT.version };
  const said = (winner: CaseAnswer['winner'], broken: CaseAnswer['broken']): CaseAnswer => ({
    winner,
    livable: { a: true, b: false },
    broken,
    reason: winner,
  });

  it('keeps a pick both orders make, told of the pair as first shown', () => {
    // The second answer saw B on the left: its `a` is the pair's B.
    const v = verdict(
      said('a', { a: [], b: ['LR-08'] }),
      said('b', { a: ['LR-07', 'LR-08'], b: [] }),
      judge,
    );
    expect(v.winner).toBe('a');
    // The winner, A, was livable in the first answer, and as the second's `b`: false there.
    expect(v.livable).toBe(false);
    expect(v.judge).toEqual({
      ...judge,
      agreed: true,
      broken: { a: [], b: ['LR-07', 'LR-08'] },
      reasons: ['a', 'b'],
    });
  });

  it('calls it the same when the orders disagree, a model leaning to one side', () => {
    const v = verdict(said('a', { a: [], b: [] }), said('a', { a: [], b: [] }), judge);
    expect(v.winner).toBe('same');
    expect(v.judge.agreed).toBe(false);
  });
});

describe('JudgeCache', () => {
  const dirs: string[] = [];
  afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true }))));

  it('keeps each answer by model, prompt, layouts and order', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'judge-'));
    dirs.push(dir);
    const cache = new JudgeCache(dir);
    const said: CaseAnswer = {
      winner: 'a',
      livable: { a: true, b: true },
      broken: { a: [], b: [] },
      reason: 'fine',
    };
    expect(await cache.get('m', pair)).toBeUndefined();
    await cache.set('m', pair, said);
    expect(await cache.get('m', pair)).toEqual(said);
    expect(await cache.get('m', swapped(pair))).toBeUndefined();
    expect(await cache.get('other', pair)).toBeUndefined();
    // An answer that isn't usable, as from an older run, is asked for again.
    await writeFile(path.join(dir, `${cache.key('m', pair)}.json`), '{"winner":"a"}');
    expect(await cache.get('m', pair)).toBeUndefined();
  });
});

describe('geminiJudge', () => {
  it('sends the drawings inline, and hands over to the next model when one is out of quota', async () => {
    const calls: { url: string; body: { contents: { parts: object[] }[] } }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(init.body as string) });
      if (calls.length === 1) {
        return new Response(
          JSON.stringify({
            error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerDay' }] }] },
          }),
          { status: 429 },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: answer([pick(1, 'b')]) }] } }],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 5 },
        }),
      );
    }) as typeof globalThis.fetch;
    const model = geminiJudge({ apiKey: 'k', models: ['first', 'second'], fetch });
    const { answers } = await judgeBatch(model, [pair], products);
    expect(answers[0]!.winner).toBe('b');
    expect(calls.map((c) => c.url.match(/models\/(\w+):/)![1])).toEqual(['first', 'second']);
    const parts = calls[1]!.body.contents[0]!.parts;
    expect(parts.filter((p) => 'inline_data' in p)).toHaveLength(2);
  });

  it("says no model could judge when they're all out of quota", async () => {
    const fetch = (async () =>
      new Response(JSON.stringify({}), { status: 429 })) as unknown as typeof globalThis.fetch;
    const model = geminiJudge({ apiKey: 'k', models: ['first'], fetch });
    const failed = await judgeBatch(model, [pair], products).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ReaderError);
    expect((failed as ReaderError).unavailable).toBe(true);
  });
});
