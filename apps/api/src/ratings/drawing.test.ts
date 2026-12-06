import { Floorplan, type Placement, Product } from '@roomie/schema';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import catalog from '../../../../fixtures/catalog/products.json';
import demo from '../../../../fixtures/plans/00-demo-1br/floorplan.json';
import { drawingPng, drawRoom } from './drawing';

const plan = Floorplan.parse(demo);
const products = new Map(
  Product.array()
    .parse(catalog)
    .map((p) => [p.articleNo, p]),
);

// The demo's living room: a sofa facing south toward a TV on the open kitchen side, a coffee
// table and rug between them, an armchair turned toward the table, a lamp in the corner.
const at = (id: string, articleNo: string, x: number, y: number, rotation: number): Placement => ({
  id,
  articleNo,
  roomId: 'r2',
  x,
  y,
  rotation,
});
const placements = [
  at('sofa', '900.000.15', 6.25, 1.05, 0),
  at('rug', '900.000.19', 6.25, 2.3, 0),
  at('coffee', '900.000.17', 6.25, 2.1, 0),
  at('tv', '900.000.18', 6.25, 4.3, Math.PI),
  at('armchair', '900.000.16', 7.9, 2.3, -Math.PI / 2),
  at('lamp', '900.000.20', 4.35, 0.85, 0),
  // In the bedroom, so not drawn.
  { ...at('bed', '900.000.10', 2, 2, 0), roomId: 'r1' },
];

describe('drawRoom', () => {
  const svg = drawRoom(plan, 'r2', placements, products);

  it('draws the room and its items from above', () => {
    expect(svg).toMatchSnapshot();
  });

  it('labels the room’s items and leaves out the others', () => {
    for (const name of ['sofa', 'rug', 'coffee table', 'tv unit', 'armchair', 'floor lamp']) {
      expect(svg).toContain(`>${name}</text>`);
    }
    expect(svg).not.toContain('>bed</text>');
  });

  it('refuses a room the plan doesn’t have', () => {
    expect(() => drawRoom(plan, 'r9', placements, products)).toThrow(/no room r9/);
  });

  it('renders to a PNG at 100 px a meter, with the scale bar below', async () => {
    // 4.34 × 4.0 m of floor inside the walls, 0.6 m around it, and 34 px for the scale bar.
    const meta = await sharp(await drawingPng(svg)).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['png', 554, 554]);
  });
});
