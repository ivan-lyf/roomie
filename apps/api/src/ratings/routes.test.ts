import { randomUUID } from 'node:crypto';
import {
  Floorplan,
  LayoutIntent,
  LoggedIntent,
  NextPair,
  Product,
  Rating,
  type RatingInput,
  RatingSaved,
  RatingSummary,
  Revised,
} from '@roomie/schema';
import { ROOM_FEATURES, ROOM_WEIGHTS } from '@roomie/geometry';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import catalog from '../../../../fixtures/catalog/products.json';
import demo from '../../../../fixtures/plans/00-demo-1br/floorplan.json';
import intentJson from '../../../../fixtures/plans/00-demo-1br/intent.json';
import { type AppOptions, createApp } from '../app';
import { floorplans, layouts, products, ratings, usage } from '../db/schema';
import { ReaderError } from '../plan-reader/reader';
import { generateHome } from '../layouts/generate';
import type { IntentWriter } from '../layouts/intent';
import { logGeneration } from '../layouts/log';
import { testInputs } from '../layouts/test-homes';
import { testDb } from '../test/db';
import type { NoteReader } from './notes';
import type { RoomReviser } from './revise';
import { testHomePlan } from './pool';

let db: Awaited<ReturnType<typeof testDb>>;
const items = Product.array().parse(catalog);

const answer = {
  intent: LayoutIntent.parse(intentJson),
  problems: [],
  model: 'claude-haiku-5-5',
  usage: { inputTokens: 0, outputTokens: 0 },
  durationMs: 1,
  messages: [],
};
const writer: IntentWriter = {
  model: 'claude-haiku-5-5',
  promptVersion: 'layout-intent.v1',
  write: async () => answer,
  repair: async () => answer,
};

/** The demo home in the pool, furnished once with three seeds. */
beforeEach(async () => {
  db = await testDb();
  await db.insert(products).values(items);
  const { plan } = (await testHomePlan(db, { name: '00-demo-1br', plan: Floorplan.parse(demo) }))!;
  const inputs = testInputs(plan);
  const home = await generateHome(plan, inputs, { writer, catalog: items, seeds: 3 });
  await logGeneration(db, plan.id, randomUUID(), inputs, home);
});

// Sign-in is off: everyone is an admin. Sign-in itself is tested further down.
const app = (options: Partial<AppOptions> = {}) =>
  createApp({ dataDir: '/nowhere', db, auth: { kind: 'off' }, ...options });

async function next(served = app()) {
  return NextPair.parse(await (await served.request('/api/admin/ratings/next')).json()).pair;
}

async function rate(input: RatingInput, served = app()) {
  return served.request('/api/admin/ratings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
}

const blank = { livable: true, note: null, itemNotes: [], tags: [], source: 'pair', seconds: 12 };

describe('the rating routes', () => {
  it('serve one room from two layouts of a test home', async () => {
    const pair = (await next())!;
    expect(pair.plan.source).toBe('test_set');
    expect(pair.a.layoutId).not.toBe(pair.b.layoutId);
    for (const side of [pair.a, pair.b]) {
      expect(side.placements.length).toBeGreaterThan(0);
      expect(side.placements.every((p) => p.roomId === pair.roomId)).toBe(true);
    }
  });

  it('save a rating with what the scorer would have picked, and never serve that pair again', async () => {
    const seen = new Set<string>();
    let count = 0;
    for (let pair = await next(); pair; pair = await next()) {
      const key = [pair.roomId, ...[pair.a.layoutId, pair.b.layoutId].toSorted()].join();
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      const res = await rate({
        ...blank,
        layoutA: pair.a.layoutId,
        layoutB: pair.b.layoutId,
        roomId: pair.roomId,
        winner: count % 3 === 0 ? 'same' : 'a',
        note: count === 0 ? '  The sofa is too far from the TV.  ' : null,
        itemNotes: [{ side: 'b', placementId: pair.b.placements[0]!.id, note: ' too close ' }],
        tags: ['too_full', 'too_full'],
      } as RatingInput);
      expect(res.status).toBe(201);
      const saved = RatingSaved.parse(await res.json());
      if (count === 0) expect(saved.rating.note).toBe('The sofa is too far from the TV.');
      expect(saved.rating.itemNotes[0]!.note).toBe('too close');
      expect(saved.rating.tags).toEqual(['too_full']);
      expect(saved.rating.accountId).toBe('00000000-0000-0000-0000-000000000000');
      expect(['a', 'b', 'same']).toContain(saved.scorer.pick);
      expect(saved.scorer.a.score).toBeGreaterThan(0);
      count++;
      if (count > 50) throw new Error('pairs keep coming');
    }
    // Two rooms, at most four distinct layouts of each: at most six pairs a room.
    expect(count).toBeGreaterThan(1);
    expect(count).toBeLessThanOrEqual(12);
    const summary = RatingSummary.parse(
      await (await app().request('/api/admin/ratings/summary')).json(),
    );
    expect(summary).toMatchObject({ rated: count, rooms: 2, roomsRated: 2 });
    expect(summary.decided).toBe(count - Math.ceil(count / 3));
    expect(summary.leftWins).toBe(summary.decided);
    expect(summary.scorerAgrees).toBeLessThanOrEqual(summary.decided);
  });

  it('take a rating back without deleting it', async () => {
    const pair = (await next())!;
    const input = {
      ...blank,
      layoutA: pair.a.layoutId,
      layoutB: pair.b.layoutId,
      roomId: pair.roomId,
      winner: 'b',
    } as RatingInput;
    const { rating } = RatingSaved.parse(await (await rate(input)).json());
    const res = await app().request(`/api/admin/ratings/${rating.id}/archive`, { method: 'POST' });
    expect(Rating.parse(await res.json()).status).toBe('archived');
    const summary = RatingSummary.parse(
      await (await app().request('/api/admin/ratings/summary')).json(),
    );
    expect(summary.rated).toBe(0);
    expect(
      (await app().request(`/api/admin/ratings/${randomUUID()}/archive`, { method: 'POST' }))
        .status,
    ).toBe(404);
  });

  it("leave the AI judge's ratings out of the page's pairs and tally", async () => {
    const pair = (await next())!;
    await db.insert(ratings).values({
      layoutA: pair.a.layoutId,
      layoutB: pair.b.layoutId,
      roomId: pair.roomId,
      accountId: null,
      winner: 'a',
      source: 'judge',
      judge: {
        model: 'gemini-test',
        promptVersion: 'judge-room.v1',
        agreed: true,
        broken: { a: [], b: ['LR-08'] },
        reasons: ['B', 'B'],
      },
    });
    const summary = RatingSummary.parse(
      await (await app().request('/api/admin/ratings/summary')).json(),
    );
    expect(summary.rated).toBe(0);
    // The page can't save one as the judge.
    const res = await rate({
      ...blank,
      layoutA: pair.a.layoutId,
      layoutB: pair.b.layoutId,
      roomId: pair.roomId,
      winner: 'a',
      source: 'judge',
    } as RatingInput);
    expect(res.status).toBe(400);
  });

  it('refuse ratings that make no sense', async () => {
    const pair = (await next())!;
    const good = {
      ...blank,
      layoutA: pair.a.layoutId,
      layoutB: pair.b.layoutId,
      roomId: pair.roomId,
      winner: 'a',
    } as RatingInput;
    expect((await rate({ ...good, layoutB: good.layoutA })).status).toBe(400);
    expect((await rate({ ...good, layoutB: randomUUID() })).status).toBe(404);
    // A layout of another home with a room of the same id.
    const other = await testHomePlan(db, { name: 'copy', plan: Floorplan.parse(demo) });
    const inputs = testInputs(other!.plan);
    const home = await generateHome(other!.plan, inputs, { writer, catalog: items, seeds: 1 });
    const elsewhere = await logGeneration(db, other!.plan.id, randomUUID(), inputs, home);
    expect((await rate({ ...good, layoutB: elsewhere })).status).toBe(400);
    expect((await rate({ ...good, roomId: 'nowhere' })).status).toBe(400);
    const stray = { side: 'a' as const, placementId: 'f999', note: 'odd' };
    expect((await rate({ ...good, itemNotes: [stray] })).status).toBe(400);
    expect((await rate({ ...good, winner: 'neither' } as unknown as RatingInput)).status).toBe(400);
  });

  it('are for admins only', async () => {
    const me = { id: '11111111-2222-4333-8444-555555555555', email: 'ivan@example.com' };
    const auth = {
      kind: 'verify' as const,
      verify: async (token: string) => (token === 'good' ? me : undefined),
    };
    const call = (admins: string[], token?: string) =>
      app({ auth, admins }).request('/api/admin/ratings/next', {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
    expect((await call(['ivan@example.com'])).status).toBe(401);
    expect((await call(['someone@example.com'], 'good')).status).toBe(403);
    expect((await call(['ivan@example.com'], 'good')).status).toBe(200);
  });
});

describe('reading notes', () => {
  /** A rating of the first pair, with what's written. */
  async function rated(written: Partial<RatingInput> = {}) {
    const pair = (await next())!;
    const input = {
      ...blank,
      layoutA: pair.a.layoutId,
      layoutB: pair.b.layoutId,
      roomId: pair.roomId,
      winner: 'a',
      note: 'B crowds the door.',
      ...written,
    } as RatingInput;
    const { rating } = RatingSaved.parse(await (await rate(input)).json());
    return { rating, pair };
  }

  /** Reads every note the same way: the first item of B blocks. */
  const reader = (fail?: ReaderError): NoteReader => ({
    model: 'claude-haiku-5-5',
    promptVersion: 'rating-note.v1',
    read: async (request) => {
      if (fail) throw fail;
      const item = request.sides.b[0]!.id;
      return {
        labels: [
          {
            side: 'b',
            items: [item],
            problem: 'blocks',
            relativeTo: null,
            feature: 'walkway',
            rule: null,
          },
        ],
        model: 'claude-haiku-5-5',
        usage: { inputTokens: 2000, outputTokens: 300 },
      };
    },
  });
  const read = (id: string, options: Partial<AppOptions> = {}) =>
    app(options).request(`/api/admin/ratings/${id}/read`, { method: 'POST' });

  it('reads a note into labels, kept on the rating, and logs what it cost', async () => {
    const { rating, pair } = await rated();
    const res = await read(rating.id, { noteReader: reader() });
    expect(res.status).toBe(200);
    const labelled = Rating.parse(await res.json());
    expect(labelled.labels).toEqual({
      labels: [expect.objectContaining({ items: [pair.b.placements[0]!.id], feature: 'walkway' })],
      model: 'claude-haiku-5-5',
      promptVersion: 'rating-note.v1',
      corrected: false,
    });
    expect(labelled.note).toBe('B crowds the door.');
    const [row] = await db.select().from(usage);
    expect(row).toMatchObject({ route: 'read_note', status: 'done', inputTokens: 2000 });
    expect(row!.costUsd).toBeGreaterThan(0);
  });

  it('reads nothing when nothing was written, or when there is no reader', async () => {
    const { rating } = await rated({ note: null });
    expect((await read(rating.id, { noteReader: reader() })).status).toBe(400);
    expect((await read(rating.id)).status).toBe(503);
    expect((await read(randomUUID(), { noteReader: reader() })).status).toBe(404);
  });

  it('logs a reading that failed, and refuses one past the allowance', async () => {
    const { rating } = await rated();
    const failure = new ReaderError('Claude is busy.', 502, true);
    failure.usage = { inputTokens: 100, outputTokens: 0 };
    expect((await read(rating.id, { noteReader: reader(failure) })).status).toBe(502);
    expect(await db.select().from(usage)).toEqual([
      expect.objectContaining({ route: 'read_note', status: 'failed', inputTokens: 100 }),
    ]);
    const broke = await read(rating.id, {
      noteReader: reader(),
      allowance: { dailyUsd: 0, timeZone: 'UTC' },
    });
    expect(broke.status).toBe(429);
    expect(await broke.json()).toMatchObject({ code: 'allowance_reached' });
  });

  it('saves the rater’s corrections, checked against the layouts', async () => {
    const { rating, pair } = await rated();
    await read(rating.id, { noteReader: reader() });
    const put = (labels: unknown) =>
      app().request(`/api/admin/ratings/${rating.id}/labels`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ labels }),
      });
    const fixed = {
      side: 'b',
      items: [pair.b.placements[0]!.id],
      problem: 'too_close_to',
      relativeTo: pair.b.placements[1]?.id ?? null,
      feature: null,
      rule: 'Leave room by the door.',
    };
    const res = await put([fixed]);
    expect(res.status).toBe(200);
    expect(Rating.parse(await res.json()).labels).toMatchObject({
      labels: [fixed],
      model: 'claude-haiku-5-5',
      corrected: true,
    });
    expect((await put([{ ...fixed, side: 'a', items: ['f999'] }])).status).toBe(400);
    expect((await put([{ ...fixed, problem: 'ugly' }])).status).toBe(400);
  });
});

describe('Tell it', () => {
  /** Keeps the plan as it was, and says it couldn't do what was asked. */
  const reviser: RoomReviser = {
    model: 'claude-haiku-5-5',
    promptVersion: 'revise-room.v1',
    revise: async (request) => ({
      intent: request.intent,
      cannot: 'There is no lamp to move the bed beside.',
      model: 'claude-haiku-5-5',
      usage: { inputTokens: 5000, outputTokens: 1500 },
    }),
  };
  const revise = (body: unknown, options: Partial<AppOptions> = { roomReviser: reviser }) =>
    app(options).request('/api/admin/rooms/revise', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('revises a room of a layout into a new layout of the home, logged with its parent', async () => {
    const pair = (await next())!;
    const res = await revise({
      layoutId: pair.a.layoutId,
      roomId: pair.roomId,
      words: 'Move the bed beside the lamp.',
    });
    expect(res.status).toBe(201);
    const revised = Revised.parse(await res.json());
    expect(revised.cannot).toBe('There is no lamp to move the bed beside.');
    expect(revised.room.layoutId).not.toBe(pair.a.layoutId);
    expect(revised.room.placements.every((p) => p.roomId === pair.roomId)).toBe(true);
    const [row] = await db.select().from(layouts).where(eq(layouts.id, revised.room.layoutId));
    expect(row).toMatchObject({ status: 'winner', promptVersion: 'revise-room.v1' });
    expect(LoggedIntent.parse(row!.llmIntent)).toMatchObject({
      mode: 'revise',
      parent: pair.a.layoutId,
    });
    expect(await db.select().from(usage)).toEqual([
      expect.objectContaining({ route: 'revise_room', status: 'done', inputTokens: 5000 }),
    ]);
  });

  it('refuses what it can’t revise', async () => {
    const pair = (await next())!;
    const good = { layoutId: pair.a.layoutId, roomId: pair.roomId, words: 'Bed by the window.' };
    expect((await revise({ ...good, words: '  ' })).status).toBe(400);
    expect((await revise({ ...good, layoutId: randomUUID() })).status).toBe(404);
    expect((await revise({ ...good, roomId: 'r9' })).status).toBe(400);
    expect((await revise(good, {})).status).toBe(503);
    const broke = await revise(good, {
      roomReviser: reviser,
      allowance: { dailyUsd: 0, timeZone: 'UTC' },
    });
    expect(await broke.json()).toMatchObject({ code: 'allowance_reached' });
  });
});

describe('the blind check of other weights', () => {
  it('serves the rooms the two weight sets placed differently, and tallies the picks', async () => {
    const [saved] = await db.select().from(floorplans).where(eq(floorplans.source, 'test_set'));
    const plan = Floorplan.parse(saved);
    const inputs = testInputs(plan);
    // Every weight on spread, against the current ones: the same intent and seeds.
    const spread = Object.fromEntries(ROOM_FEATURES.map((f) => [f, f === 'spread' ? 1 : 0.01]));
    for (const weights of [
      { name: 'current', room: ROOM_WEIGHTS },
      { name: 'spread', room: spread },
    ]) {
      const home = await generateHome(plan, inputs, {
        writer,
        catalog: items,
        seeds: 3,
        firstSeed: 50,
        weights,
      });
      await logGeneration(db, plan.id, randomUUID(), inputs, home);
    }
    const served = app();
    const pairs = [];
    for (;;) {
      const res = await served.request('/api/admin/ratings/next?compare=spread');
      const { pair } = NextPair.parse(await res.json());
      if (!pair) break;
      pairs.push(pair);
      await rate({
        ...blank,
        layoutA: pair.a.layoutId,
        layoutB: pair.b.layoutId,
        roomId: pair.roomId,
        winner: 'a',
      } as RatingInput);
      if (pairs.length > 5) throw new Error('pairs keep coming');
    }
    const summary = RatingSummary.parse(
      await (await served.request('/api/admin/ratings/summary?compare=spread')).json(),
    );
    expect(summary.compare).toMatchObject({ name: 'spread', rooms: 2, rated: pairs.length });
    expect(summary.compare!.same + pairs.length).toBe(2);
    expect(summary.compare!.wins + summary.compare!.losses).toBe(pairs.length);
    // The ordinary pool still serves pairs of its own.
    expect(await next()).not.toBeNull();
  });
});
