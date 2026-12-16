import { isTraced } from '@roomie/geometry';
import type { Floorplan, RefusalCode } from '@roomie/schema';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchFloorplan, readFloorplan } from './api';
import { signOut, supabase } from './auth';
import { DEMO_ID } from './plans';
import { useAccount } from './stores/account';
import { useEditor } from './stores/editor';
import { useFloorplan } from './stores/floorplan';
import { readWhenFree } from './waiting';

export type ReadState =
  | { state: 'idle' }
  /** Waiting for the user to sign in, which reading needs (PLAN.md M6). */
  | { state: 'signIn'; replace: boolean }
  | { state: 'reading'; replace: boolean }
  | {
      state: 'failed';
      message: string;
      replace: boolean;
      noReader: boolean;
      /** Why the API refused, when it did (signed out, the daily limit). */
      code?: RefusalCode;
    };

/** Plans this page has started reading, so one that fails isn't read again and again. */
const started = new Set<string>();

/**
 * Has the plan reader read the plan: once by itself for a new upload, and again on request
 * (replacing what's traced, as one edit to undo). Signed out, it waits for sign-in, then reads.
 */
export function usePlanReader(id: string, plan: Floorplan | undefined) {
  const [read, setRead] = useState<ReadState>({ state: 'idle' });
  const email = useAccount((s) => s.email);
  // Whether the user has to sign in first: not where sign-in isn't set up (the API says then).
  const signedOut = supabase !== undefined && email === null;

  const run = useCallback(
    async (replace: boolean) => {
      if (signedOut) return setRead({ state: 'signIn', replace });
      setRead({ state: 'reading', replace });
      try {
        // A reading already under way (started before a reload, or in another tab) is waited
        // for, not reported as a failure.
        const result = await readWhenFree(useFloorplan.getState().plan?.reading ?? null, {
          read: () => readFloorplan(id, replace),
          fetch: () => fetchFloorplan(id),
        });
        const store = useFloorplan.getState();
        // A reading takes minutes: if another plan is open by now, this one is saved and done.
        if (store.plan?.id !== result.id) return;
        if (replace) store.replace(result);
        else store.load(result);
        const editor = useEditor.getState();
        editor.select([]);
        editor.setTool(result.scale ? 'select' : 'measure');
        setRead({ state: 'idle' });
      } catch (e) {
        // The browser thought it was signed in, but the session has run out: sign in again.
        // Signing out drops the stale session, so the reading waits for a fresh one (below).
        if (e instanceof ApiError && e.code === 'sign_in_required') {
          await signOut();
          return setRead({ state: 'signIn', replace });
        }
        setRead({
          state: 'failed',
          message: e instanceof Error ? e.message : String(e),
          replace,
          noReader: e instanceof ApiError && e.status === 503 && e.code === undefined,
          ...(e instanceof ApiError && e.code && { code: e.code }),
        });
      } finally {
        // What the reading cost, in the account line.
        void useAccount.getState().refresh();
      }
    },
    [id, signedOut],
  );

  // Once signed in, a reading that waited for it goes ahead.
  const waiting = read.state === 'signIn' ? read : undefined;
  useEffect(() => {
    if (!waiting || !email) return;
    // A tick later, so state isn't set while the effect runs.
    const t = setTimeout(() => void run(waiting.replace));
    return () => clearTimeout(t);
  }, [waiting, email, run]);

  const fresh =
    plan !== undefined && plan.image !== null && plan.reading === null && !isTraced(plan);
  useEffect(() => {
    // Not before it's known whether anyone is signed in.
    if (id === DEMO_ID || !fresh || started.has(id) || email === undefined) return;
    // A tick later, so state isn't set while the effect runs, and only then marked started: a
    // development double run (StrictMode) clears the first timer before it fires.
    const t = setTimeout(() => {
      started.add(id);
      void run(false);
    });
    return () => clearTimeout(t);
  }, [id, fresh, run, email]);

  return { read, run, dismiss: () => setRead({ state: 'idle' }) };
}
