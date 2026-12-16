import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  Floorplan,
  type GenerationJob,
  HomeFurnishing,
  Layout,
  LayoutIntent,
  type LoggedIntent,
  type Placement,
  Product,
  Usage,
} from '@roomie/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import catalog from '../../../../fixtures/catalog/products.json';
import intentJson from '../../../../fixtures/plans/00-demo-1br/intent.json';
import demo from '../../../../fixtures/plans/00-demo-1br/floorplan.json';
import { type AppOptions, createApp } from '../app';
import { generations, layouts, products, usage } from '../db/schema';
import { ReaderError } from '../plan-reader/reader';
import { testDb } from '../test/db';
import { pngHeader } from '../test/fixtures';
import type { IntentWriter } from './intent';
import { STALE_MS } from './jobs';

let dataDir: string;
let db: Awaited<ReturnType<typeof testDb>>;

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'roomie-layouts-'));
  db = await testDb();
  await db.insert(products).values(Product.array().parse(catalog));
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

const writer: IntentWriter = {
  model: 'claude-opus-5-5',
  promptVersion: 'layout-intent.v1',
  write: async () => ({
    intent: LayoutIntent.parse(intentJson),
    problems: [],
    model: 'claude-opus-5-5',
    usage: { inputTokens: 10_000, outputTokens: 4000 },
    durationMs: 1,
    messages: [],
  }),
  repair: async () => {
    throw new Error('no repairs expected');
  },
};

// Sign-in is off: these are about furnishing; the sign-in tests are further down.
const app = (layoutWriter?: IntentWriter, options: Partial<AppOptions> = {}) =>
  createApp({
    dataDir,
    db,
    ...(layoutWriter && { layoutWriter }),
    layoutSeeds: 2,
    auth: { kind: 'off' },
    ...options,
  });

/** The demo home, saved as a new plan. */
async function savedDemo(): Promise<Floorplan> {
  const form = new FormData();
  form.set(
    'image',
    new File([new Uint8Array(pngHeader(1200, 900))], 'demo.png', { type: 'image/png' }),
  );
  const created = Floorplan.parse(
    await (await app().request('/api/floorplans', { method: 'POST', body: form })).json(),
  );
  await app().request(`/api/floorplans/${created.id}`, {
    method: 'PUT',
    body: JSON.stringify(Floorplan.parse(demo)),
  });
  return created;
}

const inputs = {
  roomIds: ['r1', 'r2'],
  budgetCad: 3000,
  style: 'scandinavian' as const,
  mustHaves: {},
};

/** Polls a generation on the app that started it until it's over. */
async function finished(served: ReturnType<typeof app>, res: Response): Promise<GenerationJob> {
  const { generationId } = (await res.json()) as { generationId: string };
  let job: GenerationJob | undefined;
  for (let i = 0; i < 200 && job?.status !== 'done' && job?.status !== 'failed'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    job = (await (
      await served.request(`/api/generations/${generationId}`)
    ).json()) as GenerationJob;
  }
  return job!;
}
const post = (served: ReturnType<typeof app>, url: string, body: object, token?: string) =>
  served.request(url, {
    method: 'POST',
    body: JSON.stringify(body),
    ...(token && { headers: { authorization: `Bearer ${token}` } }),
  });

describe('POST /api/floorplans/:id/layouts', () => {
  it('furnishes the home, logs every candidate, and makes the winner its furniture', async () => {
    const plan = await savedDemo();
    const served = app(writer);
    const res = await served.request(`/api/floorplans/${plan.id}/layouts`, {
      method: 'POST',
      body: JSON.stringify(inputs),
    });
    expect(res.status).toBe(202);
    const { generationId } = (await res.json()) as { generationId: string };

    let job: GenerationJob | undefined;
    for (let i = 0; i < 100 && job?.status !== 'done' && job?.status !== 'failed'; i++) {
      await new Promise((r) => setTimeout(r, 50));
      // Another instance of the API, as on Vercel: generations live in the database.
      job = (await (
        await app().request(`/api/generations/${generationId}`)
      ).json()) as GenerationJob;
    }
    expect(job).toMatchObject({ status: 'done', rooms: [{ status: 'done' }, { status: 'done' }] });
    // $4 and $20 per million tokens in and out.
    expect(job!.costUsd).toBeCloseTo(0.04 + 0.08);

    const rows = Layout.array().parse(await db.select().from(layouts));
    expect(rows.map((r) => r.status).sort()).toEqual(['candidate', 'candidate', 'winner']);
    const winner = rows.find((r) => r.status === 'winner')!;
    expect(winner).toMatchObject({ generationId, promptVersion: 'layout-intent.v1' });
    const saved = Floorplan.parse(await (await app().request(`/api/floorplans/${plan.id}`)).json());
    expect(saved.furniture).toEqual(winner.placements);
    expect(saved.furnishedFrom).toBe(winner.id);
    expect(job!.furniture).toEqual(winner.placements);
  });

  it('says why it can’t furnish: no writer, no plan, or rooms with no furniture', async () => {
    const plan = await savedDemo();
    const post = (a: ReturnType<typeof app>, id: string, body: object) =>
      a.request(`/api/floorplans/${id}/layouts`, { method: 'POST', body: JSON.stringify(body) });
    expect((await post(app(), plan.id, inputs)).status).toBe(503);
    expect((await post(app(writer), '00000000-0000-4000-8000-000000000000', inputs)).status).toBe(
      404,
    );
    const kitchen = await post(app(writer), plan.id, { ...inputs, roomIds: ['r3'] });
    expect(kitchen.status).toBe(400);
    expect(await kitchen.json()).toEqual({ error: "Room r3 isn't one that gets furniture." });
  });
});

describe('GET /api/floorplans/:id/furnishing', () => {
  const intent = LayoutIntent.parse(intentJson);
  const logged = (i: LayoutIntent, mode: LoggedIntent['mode']): LoggedIntent => ({
    intent: i,
    mode,
    model: 'claude-test',
    usage: { inputTokens: 0, outputTokens: 0 },
    repairs: 0,
  });
  type Fields = Pick<typeof layouts.$inferInsert, 'inputs' | 'llmIntent' | 'status'> & {
    placements?: Placement[];
  };
  const bed = { id: 'f1', articleNo: '900.000.10', roomId: 'r1', x: 1, y: 1, rotation: 0 };
  const sofa = { ...bed, id: 'f2', articleNo: '900.000.15', roomId: 'r2', ref: 'sofa' };
  const row = (floorplanId: string, at: string, fields: Fields) => ({
    floorplanId,
    generationId: randomUUID(),
    placements: [],
    score: 0.8,
    scoreBreakdown: {},
    promptVersion: 'layout-intent.v1',
    createdAt: new Date(at),
    ...fields,
  });

  it("gives each room the intent it was last furnished from, and the home's budget", async () => {
    const plan = await savedDemo();
    // The bedroom planned again, with only its bed this time.
    const bedroom = { ...intent.rooms.find((r) => r.roomId === 'r1')!, relations: [] };
    bedroom.items = bedroom.items.slice(0, 1);
    const again = { rooms: [bedroom], budget: [{ roomId: 'r1', cad: 900 }], notes: '' };
    const [home, room] = await db
      .insert(layouts)
      .values([
        row(plan.id, '2026-10-28T10:00:00Z', {
          inputs,
          llmIntent: logged(intent, 'home'),
          status: 'winner',
        }),
        row(plan.id, '2026-10-29T10:00:00Z', {
          inputs: { ...inputs, roomIds: ['r1'], budgetCad: 900 },
          llmIntent: logged(again, 'new_pieces'),
          status: 'winner',
          placements: [bed, sofa],
        }),
        // Candidates that didn't win, and a layout logged before modes, newest of all.
        row(plan.id, '2026-10-29T11:00:00Z', {
          inputs: { ...inputs, roomIds: ['r2'] },
          llmIntent: { ...logged(again, 'home'), mode: undefined },
          status: 'candidate',
        }),
      ])
      .returning();

    const res = await app().request(`/api/floorplans/${plan.id}/furnishing`);
    expect(res.status).toBe(200);
    const furnishing = HomeFurnishing.parse(await res.json());
    expect(furnishing.budgetCad).toBe(3000);
    expect(furnishing.style).toBe('scandinavian');
    const byRoom = new Map(furnishing.rooms.map((r) => [r.roomId, r]));
    expect(byRoom.get('r1')).toEqual({
      roomId: 'r1',
      layoutId: room!.id,
      intent: bedroom,
      placements: [bed],
      budgetCad: 900,
    });
    expect(byRoom.get('r2')).toMatchObject({
      layoutId: home!.id,
      intent: intent.rooms.find((r) => r.roomId === 'r2'),
      budgetCad: intent.budget.find((b) => b.roomId === 'r2')!.cad,
    });
  });

  it('is empty for a home furnished by hand, and 404 for no plan', async () => {
    const plan = await savedDemo();
    const res = await app().request(`/api/floorplans/${plan.id}/furnishing`);
    expect(await res.json()).toEqual({ budgetCad: null, style: null, rooms: [] });
    const none = await app().request(
      '/api/floorplans/00000000-0000-4000-8000-000000000000/furnishing',
    );
    expect(none.status).toBe(404);
  });
});

describe('POST /api/floorplans/:id/rooms/:roomId/layouts', () => {
  it('rearranges a room for free around the rest, logs it, and keeps the home budget', async () => {
    const plan = await savedDemo();
    const served = app(writer);
    const whole = await finished(
      served,
      await post(served, `/api/floorplans/${plan.id}/layouts`, inputs),
    );
    expect(whole.status).toBe('done');

    const res = await post(served, `/api/floorplans/${plan.id}/rooms/r1/layouts`, {
      mode: 'rearrange',
    });
    expect(res.status).toBe(202);
    const job = await finished(served, res);
    expect(job).toMatchObject({ status: 'done', costUsd: 0, rooms: [{ roomId: 'r1' }] });
    const living = (fs: Placement[]) => fs.filter((f) => f.roomId === 'r2');
    expect(living(job.furniture!)).toEqual(living(whole.furniture!));

    const rows = Layout.array().parse(await db.select().from(layouts));
    const winner = rows.find((r) => r.id === job.layoutId)!;
    expect(winner.inputs.roomIds).toEqual(['r1']);
    expect(winner.llmIntent).toMatchObject({ mode: 'rearrange', model: null, repairs: 0 });
    expect(winner.promptVersion).toBe('layout-intent.v1');
    const saved = Floorplan.parse(await (await app().request(`/api/floorplans/${plan.id}`)).json());
    expect(saved.furnishedFrom).toBe(job.layoutId);
    expect(saved.furniture).toEqual(job.furniture);

    const furnishing = HomeFurnishing.parse(
      await (await app().request(`/api/floorplans/${plan.id}/furnishing`)).json(),
    );
    // A rearrange chose no pieces: the bedroom's are still those the whole home was given.
    expect(furnishing.budgetCad).toBe(3000);
    expect(furnishing.rooms.find((r) => r.roomId === 'r1')!.layoutId).toBe(whole.layoutId);
  });

  it('says why it can’t: nothing to rearrange, no writer for new pieces, or busy', async () => {
    const plan = await savedDemo();
    const url = `/api/floorplans/${plan.id}/rooms/r1/layouts`;
    const empty = await post(app(writer), url, { mode: 'rearrange' });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: "There's nothing in the room to rearrange." });
    const pieces = { mode: 'new_pieces', budgetCad: 800, style: 'modern', mustHaves: ['bed'] };
    expect((await post(app(), url, pieces)).status).toBe(503);
    expect((await post(app(writer), url, { mode: 'paint' })).status).toBe(400);
    const kitchen = await post(app(writer), `/api/floorplans/${plan.id}/rooms/r3/layouts`, pieces);
    expect(kitchen.status).toBe(400);

    const served = app(writer);
    const first = await post(served, `/api/floorplans/${plan.id}/layouts`, inputs);
    expect(first.status).toBe(202);
    // Refused by another instance too: the home is held in the database.
    const second = await post(app(writer), url, pieces);
    expect(second.status).toBe(409);
    expect((await finished(served, first)).status).toBe('done');
  });

  it('holds an account to one furnishing at a time, whichever instance is asked', async () => {
    const [one, two] = [await savedDemo(), await savedDemo()];
    const served = app(writer);
    const first = await post(served, `/api/floorplans/${one.id}/layouts`, inputs);
    expect(first.status).toBe(202);
    const other = await post(app(writer), `/api/floorplans/${two.id}/layouts`, inputs);
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ code: 'busy' });
    expect((await finished(served, first)).status).toBe('done');
  });

  it('answers the furnishing under way for a home, so a reloaded page can follow it', async () => {
    const plan = await savedDemo();
    const served = app(writer);
    const none = await served.request(`/api/floorplans/${plan.id}/generation`);
    expect(await none.json()).toEqual({ job: null });
    const res = await post(served, `/api/floorplans/${plan.id}/layouts`, inputs);
    const { generationId } = (await res.json()) as { generationId: string };
    const running = await app(writer).request(`/api/floorplans/${plan.id}/generation`);
    expect(await running.json()).toMatchObject({ job: { generationId, status: 'running' } });
    await finished(served, new Response(JSON.stringify({ generationId })));
    const after = await served.request(`/api/floorplans/${plan.id}/generation`);
    expect(await after.json()).toEqual({ job: null });
    expect((await served.request(`/api/floorplans/${randomUUID()}/generation`)).status).toBe(404);
  });

  it('lets go of a home whose furnishing died with its server', async () => {
    const plan = await savedDemo();
    await db.insert(generations).values({
      id: randomUUID(),
      floorplanId: plan.id,
      accountId: null,
      route: 'furnish_home',
      roomId: null,
      status: 'running',
      rooms: [],
      updatedAt: new Date(Date.now() - STALE_MS - 1000),
    });
    const served = app(writer);
    const res = await post(served, `/api/floorplans/${plan.id}/layouts`, inputs);
    expect(res.status).toBe(202);
    expect((await finished(served, res)).status).toBe('done');
  });

  it('keeps furnishing after it answers, through the background it is given', async () => {
    const plan = await savedDemo();
    const kept: Promise<unknown>[] = [];
    const served = app(writer, { background: (work) => void kept.push(work) });
    const res = await post(served, `/api/floorplans/${plan.id}/layouts`, inputs);
    expect(res.status).toBe(202);
    expect(kept).toHaveLength(1);
    await kept[0];
    expect((await finished(served, res)).status).toBe('done');
  });
});

describe('furnishing needs an account within its allowance', () => {
  const me = { id: '11111111-2222-4333-8444-555555555555', email: 'ivan@example.com' };
  const auth = {
    kind: 'verify' as const,
    verify: async (token: string) => (token === 'good' ? me : undefined),
  };
  /** The writer, counting the times it's asked. */
  const counted = (inner: IntentWriter = writer) => {
    const calls = { n: 0 };
    const w: IntentWriter = {
      ...inner,
      write: (...a) => (calls.n++, inner.write(...a)),
      repair: (...a) => (calls.n++, inner.repair(...a)),
    };
    return { w, calls };
  };
  const rows = async () => Usage.array().parse(await db.select().from(usage));
  const pieces = { mode: 'new_pieces', budgetCad: 800, style: 'modern', mustHaves: ['bed'] };

  it('furnishes nothing signed out, though anyone may rearrange a room', async () => {
    const plan = await savedDemo();
    const { w, calls } = counted();
    const signedOut = app(w, { auth });
    const home = await post(signedOut, `/api/floorplans/${plan.id}/layouts`, inputs);
    expect(home.status).toBe(401);
    expect(await home.json()).toMatchObject({ code: 'sign_in_required' });
    const room = await post(signedOut, `/api/floorplans/${plan.id}/rooms/r1/layouts`, pieces);
    expect(room.status).toBe(401);
    expect(calls.n).toBe(0);

    // Furnished by someone signed in, then rearranged by someone who isn't.
    const signed = app(w, { auth });
    const first = await post(signed, `/api/floorplans/${plan.id}/layouts`, inputs, 'good');
    expect((await finished(signed, first)).status).toBe('done');
    const res = await post(signedOut, `/api/floorplans/${plan.id}/rooms/r1/layouts`, {
      mode: 'rearrange',
    });
    expect(res.status).toBe(202);
    expect((await finished(signedOut, res)).status).toBe('done');
    expect(calls.n).toBe(1);
    expect(await rows()).toHaveLength(1);
  });

  it('logs what a furnishing used against the account, a failed one too', async () => {
    const plan = await savedDemo();
    const signed = app(writer, { auth });
    const done = await post(signed, `/api/floorplans/${plan.id}/layouts`, inputs, 'good');
    expect((await finished(signed, done)).status).toBe('done');
    const failure = new ReaderError("Claude's answer wasn't a usable intent, twice: …", 502);
    failure.usage = { inputTokens: 3000, outputTokens: 1000 };
    const broken = app(
      {
        ...writer,
        write: async () => {
          throw failure;
        },
      },
      { auth },
    );
    const failed = await post(broken, `/api/floorplans/${plan.id}/layouts`, inputs, 'good');
    expect((await finished(broken, failed)).status).toBe('failed');
    const logged = await rows();
    expect(logged).toMatchObject([
      {
        accountId: me.id,
        route: 'furnish_home',
        floorplanId: plan.id,
        model: 'claude-opus-5-5',
        inputTokens: 10_000,
        outputTokens: 4000,
        status: 'done',
      },
      { route: 'furnish_home', inputTokens: 3000, outputTokens: 1000, status: 'failed' },
    ]);
    // $4 and $20 per million tokens in and out.
    expect(logged[0]!.costUsd).toBeCloseTo(0.12, 6);
  });

  it('refuses once a furnishing would pass the allowance, asking the LLM nothing', async () => {
    const plan = await savedDemo();
    const { w, calls } = counted();
    // A home on Opus usually costs about $0.13.
    const tight = app(w, { auth, allowance: { dailyUsd: 0.1, timeZone: 'UTC' } });
    const res = await post(tight, `/api/floorplans/${plan.id}/layouts`, inputs, 'good');
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({
      code: 'allowance_reached',
      error: expect.stringMatching(/today's AI allowance \(\$0\.10\)/),
    });
    expect(calls.n).toBe(0);
    expect(await rows()).toEqual([]);
  });
});
