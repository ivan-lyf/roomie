import type { PlanReader } from './reader';
import { ReaderError } from './reader';

// Gemini is asked first, and Claude when it can't answer: out of its free quota, too busy, too
// slow, or without a usable answer.

/**
 * How long the first model gets when there's a backup, so the backup still has time to answer
 * within the API's 300 s on Vercel. Gemini takes about two minutes over a plan.
 */
export const FIRST_TIMEOUT_MS = 180_000;

const usedAny = (e: ReaderError) =>
  e.usage !== undefined && e.usage.inputTokens + e.usage.outputTokens > 0;

/** Why both failed, with what was used by the one that can be paid for, if it got that far. */
function bothFailed(
  first: unknown,
  second: unknown,
  models: { first: string; second: string },
): unknown {
  if (!(first instanceof ReaderError) || !(second instanceof ReaderError)) return second;
  const error = new ReaderError(
    `${first.message} The backup failed too: ${second.message}`,
    first.status,
    first.unavailable && second.unavailable,
  );
  const spender = usedAny(second) ? second : first;
  error.usage = spender.usage;
  error.model = spender.model ?? (spender === second ? models.second : models.first);
  return error;
}

/**
 * Asks the first model, then the backup when that fails; not when whoever asked has gone. What a
 * failed first try used isn't counted once the backup answers: the first model is a free one.
 */
export async function orBackup<T>(
  models: { first: string; second: string },
  first: () => Promise<T>,
  second: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await first();
  } catch (e) {
    if (signal?.aborted) throw e;
    console.warn(
      `${models.first} failed, asking ${models.second}: ${e instanceof Error ? e.message : String(e)}`,
    );
    try {
      return await second();
    } catch (e2) {
      throw bothFailed(e, e2, models);
    }
  }
}

/** A reader that has `backup` read what `first` can't; the result says which one answered. */
export function readerWithBackup(first: PlanReader, backup: PlanReader): PlanReader {
  return {
    ...first,
    read: (image, signal) =>
      orBackup(
        { first: first.model, second: backup.model },
        () => first.read(image, signal),
        async () => ({ ...(await backup.read(image, signal)), reader: backup }),
        signal,
      ),
  };
}
