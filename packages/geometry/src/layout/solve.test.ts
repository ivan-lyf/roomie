import { Floorplan, LayoutIntent, Product } from '@roomie/schema';
import { describe, expect, it } from 'vitest';
import catalog from '../../../../fixtures/catalog/products.json';
import demoIntent from '../../../../fixtures/plans/00-demo-1br/intent.json';
import demo from '../../../../fixtures/plans/00-demo-1br/floorplan.json';
import studioIntent from '../../../../fixtures/plans/01-demo-studio-metric/intent.json';
import studio from '../../../../fixtures/plans/01-demo-studio-metric/floorplan.json';
import { roomContext } from './room';
import { relationScore } from './score';
import { turn } from './snap';
import { solveRoom } from './solve';
import { validateLayout } from './validate';

const products = new Map(
  Product.array()
    .parse(catalog)
    .map((p) => [p.articleNo, p]),
);

describe('solveRoom', () => {
  it.each([
    ['the demo one-bedroom', demo, demoIntent],
    ['the L-shaped studio', studio, studioIntent],
  ])('furnishes %s from its intent, valid and true to it', (_, planJson, intentJson) => {
    const plan = Floorplan.parse(planJson);
    const intent = LayoutIntent.parse(intentJson);
    const solved = intent.rooms.map((room) => solveRoom(plan, room, products, { seed: 1 }));
    for (const room of solved) {
      expect(room.unplaced).toEqual([]);
      expect(room.breakdown.relations).toBeGreaterThan(0.6);
      expect(room.score).toBeGreaterThan(0.6);
    }
    const furniture = solved.flatMap((r) => r.placements);
    expect(validateLayout(plan, furniture, products)).toEqual([]);
  });

  it('gives the same layout for the same seed', () => {
    const plan = Floorplan.parse(demo);
    const room = LayoutIntent.parse(demoIntent).rooms[1]!;
    const once = solveRoom(plan, room, products, { seed: 7, steps: 40 });
    expect(solveRoom(plan, room, products, { seed: 7, steps: 40 })).toEqual(once);
  });

  it('says which items have no spot, and why', () => {
    const plan = Floorplan.parse(demo);
    const queen = { articleNo: '900.000.10', why: '' };
    const room = {
      roomId: 'r1',
      items: ['a', 'b', 'c'].map((ref) => ({ ...queen, ref })),
      relations: [],
    };
    const solved = solveRoom(plan, room, products, { seed: 1, steps: 0 });
    expect(solved.placements.length).toBeGreaterThan(0);
    expect(solved.unplaced.at(-1)).toEqual({
      ref: 'c',
      reason: 'The 1.60 × 2.10 m bed has no spot left in the Bedroom once the rest is in.',
    });
    expect(validateLayout(plan, solved.placements, products)).toEqual([]);
  });

  it('moves the pieces it must, to rearrange a room', () => {
    const plan = Floorplan.parse(demo);
    const room = LayoutIntent.parse(demoIntent).rooms[0]!;
    const first = solveRoom(plan, room, products, { seed: 1 });
    const bed = first.placements.find((p) => p.id === 'bed')!;
    for (const seed of [1, 2, 3]) {
      const again = solveRoom(plan, room, products, { seed, avoid: [bed] });
      const moved = again.placements.find((p) => p.id === 'bed')!;
      const turned = Math.abs(turn(moved.rotation, -bed.rotation)) > 0.01;
      expect(turned || Math.hypot(moved.x - bed.x, moved.y - bed.y) >= 0.5).toBe(true);
      expect(validateLayout(plan, again.placements, products)).toEqual([]);
    }
  });

  it('finds every item a spot when it must, even away from the item it goes by', () => {
    const plan = Floorplan.parse(demo);
    const nightstand = { articleNo: '900.000.12', why: '' };
    const room = {
      roomId: 'r1',
      items: [
        { ref: 'bed', articleNo: '900.000.10', why: '' },
        ...['ns_a', 'ns_b', 'ns_c'].map((ref) => ({ ...nightstand, ref })),
      ],
      relations: ['ns_a', 'ns_b', 'ns_c'].map((item) => ({
        kind: 'beside' as const,
        item,
        target: 'bed',
        side: 'either' as const,
      })),
    };
    // A bed has two sides: the third nightstand has no room by it.
    const strict = solveRoom(plan, room, products, { seed: 1 });
    expect(strict.unplaced.map((u) => u.ref)).toEqual(['ns_c']);
    const all = solveRoom(plan, room, products, { seed: 1, placeAll: true });
    expect(all.unplaced).toEqual([]);
    expect(validateLayout(plan, all.placements, products)).toEqual([]);
  });

  it("keeps clear of the furniture in a room it's open to", () => {
    // The kitchen made a dining area: the living room is open to it along 4.6 m down.
    const plan = Floorplan.parse(demo);
    const open = {
      ...plan,
      rooms: plan.rooms.map((r) =>
        r.id === 'r3' ? { ...r, roomType: 'dining_area' as const, furnishable: true } : r,
      ),
    };
    const dining = {
      roomId: 'r3',
      items: [
        { ref: 'table', articleNo: '900.000.23', why: '' },
        { ref: 'chair_a', articleNo: '900.000.24', why: '' },
        { ref: 'chair_b', articleNo: '900.000.24', why: '' },
      ],
      relations: [{ kind: 'around' as const, items: ['chair_a', 'chair_b'], target: 'table' }],
    };
    const first = solveRoom(open, dining, products, { seed: 1 });
    const others = first.placements.map((p) => ({ ...p, id: `r3:${p.id}` }));
    const living = LayoutIntent.parse(demoIntent).rooms[1]!;
    const second = solveRoom(open, living, products, { seed: 1, others });
    expect(second.unplaced).toEqual([]);
    expect(validateLayout(open, [...others, ...second.placements], products)).toEqual([]);
  });

  it.each([
    ['the demo one-bedroom', demo, demoIntent],
    ['the L-shaped studio', studio, studioIntent],
  ])(
    'keeps items next to what they hang off in %s, or leaves them out',
    (_, planJson, intentJson) => {
      const plan = Floorplan.parse(planJson);
      for (const room of LayoutIntent.parse(intentJson).rooms) {
        const ctx = roomContext(plan, room.roomId)!;
        for (let seed = 1; seed <= 6; seed++) {
          const solved = solveRoom(plan, room, products, { seed, steps: 60 });
          const pieces = new Map(
            solved.placements.map((p) => [
              p.id,
              { ref: p.id, placement: p, product: products.get(p.articleNo)! },
            ]),
          );
          for (const r of room.relations) {
            if (r.kind !== 'beside' && r.kind !== 'in_front_of') continue;
            if (!pieces.has(r.item)) continue;
            expect(
              relationScore(r, pieces, ctx),
              `${r.kind} ${r.item}, seed ${seed}`,
            ).toBeGreaterThan(0.5);
          }
        }
      }
    },
  );
});

describe('solveRoom with other weights', () => {
  const plan = Floorplan.parse(demo);
  const living = LayoutIntent.parse(demoIntent).rooms.find((r) => r.roomId === 'r2')!;
  // Every weight on how well the pieces spread through the room, none on anything else.
  const spreadOnly = {
    relations: 0,
    walls: 0,
    focal: 0,
    tv_view: 0,
    armchairs: 0,
    walkway: 0,
    bed_head: 0,
    desk_window: 0,
    windows: 0,
    conversation: 0,
    bed_door: 0,
    sofa_back: 0,
    desk_light: 0,
    nightstands: 0,
    spread: 1,
  };

  it('scores by the weights given, and places items by them', () => {
    let better = 0;
    for (const seed of [1, 2, 3]) {
      const usual = solveRoom(plan, living, products, { seed });
      const spread = solveRoom(plan, living, products, { seed, weights: spreadOnly });
      // The score is the spread alone: the only feature with any weight.
      expect(spread.score).toBeCloseTo(spread.breakdown.spread!, 9);
      expect(validateLayout(plan, spread.placements, products)).toEqual([]);
      if (spread.breakdown.spread! > usual.breakdown.spread! + 1e-6) better++;
      expect(spread.breakdown.spread!).toBeGreaterThanOrEqual(usual.breakdown.spread! - 0.05);
    }
    // Weighed for it, the pieces spread better at least once.
    expect(better).toBeGreaterThan(0);
  });
});
