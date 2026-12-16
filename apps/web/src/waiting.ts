import type { Floorplan } from '@roomie/schema';
import { ApiError } from './api';

// Waits that outlive the page that started them (a reload, a second tab): the page that comes
// back follows the work already under way, rather than saying it failed or starting it again.

/** How long to wait on an AI step already under way: the API's 300 s limit, with a margin. */
export const WAIT_MS = 6 * 60 * 1000;
/** How often to look again meanwhile. */
export const RETRY_MS = 4000;

type Deps = {
  read: () => Promise<Floorplan>;
  fetch: () => Promise<Floorplan>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Reads a plan, and when the API answers that an AI step is already under way (`busy`: most
 * often this same reading, started before a reload), waits for it: as soon as the plan holds a
 * reading other than the one it had, that's the answer; once the step under way is over, it asks
 * again. Past `WAIT_MS` the refusal stands.
 */
export async function readWhenFree(
  before: Floorplan['reading'],
  { read, fetch, sleep: wait = sleep, now = Date.now }: Deps,
): Promise<Floorplan> {
  const deadline = now() + WAIT_MS;
  const was = JSON.stringify(before);
  for (;;) {
    try {
      return await read();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'busy') || now() > deadline) throw e;
    }
    await wait(RETRY_MS);
    const plan = await fetch();
    if (plan.reading !== null && JSON.stringify(plan.reading) !== was) return plan;
  }
}
