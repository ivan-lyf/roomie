import { roomScoreOf } from '@roomie/geometry';
import { LoggedIntent, Placement } from '@roomie/schema';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client';
import { floorplans, layouts } from '../db/schema';
import type { Version } from './pairs';

const Placements = z.array(Placement);

/** Every room of every layout of the test homes, with its score as logged (PLAN.md M7). */
export async function roomVersions(db: Db): Promise<Version[]> {
  const rows = await db
    .select({
      id: layouts.id,
      floorplanId: layouts.floorplanId,
      placements: layouts.placements,
      breakdown: layouts.scoreBreakdown,
      status: layouts.status,
      llmIntent: layouts.llmIntent,
    })
    .from(layouts)
    .innerJoin(floorplans, eq(floorplans.id, layouts.floorplanId))
    .where(eq(floorplans.source, 'test_set'))
    // In a set order, so a layout that repeats another always gives way to the same one.
    .orderBy(layouts.createdAt, layouts.id);
  return rows.flatMap((row) => {
    const placements = Placements.parse(row.placements);
    const logged = LoggedIntent.safeParse(row.llmIntent);
    const made = {
      winner: row.status === 'winner',
      ...(logged.success && logged.data.weights && { weights: logged.data.weights }),
      ...(logged.success && { run: (logged.data.seeds ?? []).join(',') }),
    };
    return [...new Set(placements.map((p) => p.roomId))].flatMap((roomId) => {
      const scored = roomScoreOf(row.breakdown, roomId);
      if (!scored) return [];
      const room = placements.filter((p) => p.roomId === roomId);
      return [
        {
          layoutId: row.id,
          floorplanId: row.floorplanId,
          roomId,
          placements: room,
          score: scored.score,
          ...made,
        },
      ];
    });
  });
}
