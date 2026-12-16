import { type Floorplan } from '@roomie/schema';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { readWhenFree, RETRY_MS, WAIT_MS } from './waiting';

const reading = (model: string) => ({ model }) as unknown as Floorplan['reading'];
const plan = (r: Floorplan['reading']) => ({ id: 'p1', reading: r }) as Floorplan;
const busy = () => new ApiError('Wait for the AI step under way to finish.', 409, 'busy');

/** A clock that moves only when it's waited on. */
function clock() {
  let t = 0;
  return { now: () => t, sleep: vi.fn(async (ms: number) => void (t += ms)) };
}

describe('reading a plan while an AI step is under way', () => {
  it('reads at once when nothing is', async () => {
    const read = vi.fn(async () => plan(reading('a')));
    const fetch = vi.fn();
    expect(await readWhenFree(null, { read, fetch, ...clock() })).toEqual(plan(reading('a')));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('takes the reading the earlier request saved, without asking for another', async () => {
    const read = vi.fn(async () => Promise.reject(busy()));
    const fetch = vi
      .fn<() => Promise<Floorplan>>()
      .mockResolvedValueOnce(plan(null))
      .mockResolvedValueOnce(plan(reading('a')));
    const c = clock();
    expect(await readWhenFree(null, { read, fetch, ...c })).toEqual(plan(reading('a')));
    expect(read).toHaveBeenCalledTimes(2);
    expect(c.sleep).toHaveBeenCalledWith(RETRY_MS);
  });

  it('reads again itself once the step under way is over without a reading', async () => {
    const read = vi
      .fn<() => Promise<Floorplan>>()
      .mockRejectedValueOnce(busy())
      .mockResolvedValueOnce(plan(reading('b')));
    const fetch = vi.fn(async () => plan(null));
    expect(await readWhenFree(null, { read, fetch, ...clock() })).toEqual(plan(reading('b')));
  });

  it('waits for a new reading when one is replaced, not the one it had', async () => {
    const old = reading('a');
    const read = vi.fn(async () => Promise.reject(busy()));
    const fetch = vi
      .fn<() => Promise<Floorplan>>()
      .mockResolvedValueOnce(plan(old))
      .mockResolvedValueOnce(plan(reading('b')));
    expect(await readWhenFree(old, { read, fetch, ...clock() })).toEqual(plan(reading('b')));
  });

  it('gives up past the wait, and passes on any other error at once', async () => {
    const c = clock();
    const stuck = readWhenFree(null, {
      read: async () => Promise.reject(busy()),
      fetch: async () => plan(null),
      ...c,
    });
    await expect(stuck).rejects.toMatchObject({ code: 'busy' });
    expect(c.now()).toBeGreaterThan(WAIT_MS);

    const other = new ApiError('No.', 500);
    const fetch = vi.fn();
    await expect(readWhenFree(null, { read: async () => Promise.reject(other), fetch, ...clock() })).rejects.toBe(other);
    expect(fetch).not.toHaveBeenCalled();
  });
});
