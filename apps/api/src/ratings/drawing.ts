import {
  doorSwing,
  itemOutline,
  type LayoutPlan,
  localToPlan,
  type ProductFit,
  pointAlong,
  roomContext,
  wallLength,
  wallOutline,
} from '@roomie/geometry';
import type { Placement, Vec2 } from '@roomie/schema';
import sharp from 'sharp';

// One furnished room from above, for the AI judge to look at (PLAN.md M7b): the floor, walls,
// doors with their swing, windows, and each item's footprint with its front marked and a short
// label. Plan space throughout, north up; meters become pixels only in `at`.

/** Pixels per meter: the same for every room, so sizes compare between drawings. */
const PX_PER_M = 100;
/** Floor shown around the room, in meters, so walls, doors and windows are in view. */
const MARGIN = 0.6;
/** Room below the plan for the scale bar, in pixels. */
const FOOTER = 34;

const COLORS = {
  background: '#ffffff',
  outside: '#ecebe8',
  floor: '#f6efe4',
  open: '#9a8f80',
  wall: '#444444',
  window: '#cfe6f5',
  door: '#7a6a58',
  item: '#9db7d0',
  itemStroke: '#2f4a63',
  rug: '#e3d3bb',
  obstacle: '#d8d4cc',
  front: '#c0392b',
  text: '#1d2a35',
};

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** A product's category as a label: "coffee table". */
const label = (product: ProductFit) => product.category.replaceAll('_', ' ');

/**
 * The room `roomId` from above as SVG, with the placements standing in it. Neighbouring rooms
 * show in grey at the edges; a side open to the next room is a dashed line.
 */
export function drawRoom(
  plan: LayoutPlan,
  roomId: string,
  placements: readonly Placement[],
  products: ReadonlyMap<string, ProductFit>,
): string {
  const ctx = roomContext(plan, roomId);
  if (!ctx) throw new Error(`There's no room ${roomId} on the plan.`);
  const xs = ctx.floor.map((p) => p.x);
  const ys = ctx.floor.map((p) => p.y);
  const min = { x: Math.min(...xs) - MARGIN, y: Math.min(...ys) - MARGIN };
  const max = { x: Math.max(...xs) + MARGIN, y: Math.max(...ys) + MARGIN };
  const width = Math.round((max.x - min.x) * PX_PER_M);
  const height = Math.round((max.y - min.y) * PX_PER_M);

  const px = (v: number) => (v * PX_PER_M).toFixed(1);
  const at = (p: Vec2) => `${px(p.x - min.x)},${px(p.y - min.y)}`;
  const xy = (p: Vec2, suffix = '') =>
    `x${suffix}="${px(p.x - min.x)}" y${suffix}="${px(p.y - min.y)}"`;
  const poly = (ps: readonly Vec2[], style: string) =>
    `<polygon points="${ps.map(at).join(' ')}" ${style}/>`;
  const line = (a: Vec2, b: Vec2, style: string) => `<line ${xy(a, '1')} ${xy(b, '2')} ${style}/>`;
  const text = (p: Vec2, content: string) =>
    `<text ${xy(p)} text-anchor="middle" dominant-baseline="middle">${escape(content)}</text>`;

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height + FOOTER}" ` +
      `viewBox="0 0 ${width} ${height + FOOTER}" font-family="DejaVu Sans, Arial, sans-serif" ` +
      `font-size="13">`,
    `<rect width="${width}" height="${height + FOOTER}" fill="${COLORS.background}"/>`,
    // Walls and neighbouring rooms reach past the margin: they stop at its edge.
    `<clipPath id="plan"><rect width="${width}" height="${height}"/></clipPath>`,
    '<g clip-path="url(#plan)">',
    `<rect width="${width}" height="${height}" fill="${COLORS.outside}"/>`,
    poly(ctx.floor, `fill="${COLORS.floor}"`),
  ];
  for (const strip of ctx.beyond) {
    parts.push(
      line(strip[0]!, strip[1]!, `stroke="${COLORS.open}" stroke-width="2" stroke-dasharray="8 6"`),
    );
  }
  for (const o of plan.obstacles) {
    parts.push(poly(o.polygon, `fill="${COLORS.obstacle}" stroke="${COLORS.open}"`));
  }

  // Walls, then each opening cut into its wall: a window as glass, a door as a gap with its
  // leaf open and the arc it sweeps, an open doorway as a gap. Each wall reaches half its
  // thickness past its ends, so two meeting at a corner close it.
  for (const w of plan.walls) {
    const ends = {
      a: pointAlong(w, -w.thickness / 2),
      b: pointAlong(w, wallLength(w) + w.thickness / 2),
    };
    parts.push(poly(wallOutline({ ...ends, thickness: w.thickness }), `fill="${COLORS.wall}"`));
  }
  for (const o of plan.openings) {
    const wall = plan.walls.find((w) => w.id === o.wallId);
    if (!wall) continue;
    const a = pointAlong(wall, o.offset);
    const b = pointAlong(wall, o.offset + o.width);
    const cut = wallOutline({ a, b, thickness: wall.thickness });
    if (o.kind === 'window') {
      parts.push(poly(cut, `fill="${COLORS.window}" stroke="${COLORS.wall}" stroke-width="1"`));
      parts.push(line(a, b, `stroke="${COLORS.wall}" stroke-width="1"`));
      continue;
    }
    parts.push(poly(cut, `fill="${COLORS.floor}"`));
    const swing = doorSwing(wall, o);
    if (!swing) continue;
    const { hinge, closed, open, radius } = swing;
    const leaf = { x: hinge.x + open.x * radius, y: hinge.y + open.y * radius };
    const shut = {
      x: hinge.x + closed.x * radius,
      y: hinge.y + closed.y * radius,
    };
    // Plan y runs down the page like the SVG's, so a positive turn is SVG's sweep 1.
    const sweep = open.x * closed.y - open.y * closed.x > 0 ? 1 : 0;
    const r = px(radius);
    parts.push(line(hinge, leaf, `stroke="${COLORS.door}" stroke-width="3"`));
    parts.push(
      `<path d="M${at(leaf)} A${r},${r} 0 0 ${sweep} ${at(shut)}" fill="none" ` +
        `stroke="${COLORS.door}" stroke-width="1.2" stroke-dasharray="4 3"/>`,
    );
  }

  // Rugs first, so what stands on them is drawn over them.
  const items = placements
    .filter((f) => f.roomId === roomId && products.has(f.articleNo))
    .map((f) => ({ f, p: products.get(f.articleNo)! }))
    .sort((a, b) => Number(b.p.category === 'rug') - Number(a.p.category === 'rug'));
  const labels: string[] = [];
  for (const { f, p } of items) {
    const rug = p.category === 'rug';
    parts.push(
      poly(
        itemOutline(f, p),
        `fill="${rug ? COLORS.rug : COLORS.item}" fill-opacity="${rug ? 0.8 : 0.9}" ` +
          `stroke="${COLORS.itemStroke}" stroke-width="1.5"`,
      ),
    );
    const { w, d } = p.dims;
    if (rug) {
      // A rug has no front, and its middle is usually under a table: its label goes in a corner.
      labels.push(text(localToPlan({ x: -w / 2 + 0.25, y: d / 2 - 0.15 }, f, f.rotation), 'rug'));
      continue;
    }
    // The front: the middle half of the front edge, on the outline for a round item too.
    const edge = p.shape === 'round' ? (d / 2) * Math.cos(Math.PI / 6) : d / 2;
    parts.push(
      line(
        localToPlan({ x: -w / 4, y: edge }, f, f.rotation),
        localToPlan({ x: w / 4, y: edge }, f, f.rotation),
        `stroke="${COLORS.front}" stroke-width="4" stroke-linecap="round"`,
      ),
    );
    labels.push(text(f, label(p)));
  }
  // Labels last, over every item, with a light halo to read on any fill.
  parts.push(
    `<g fill="${COLORS.text}" stroke="${COLORS.background}" stroke-width="3" ` +
      `paint-order="stroke" stroke-linejoin="round">`,
    ...labels,
    '</g>',
    '</g>',
  );

  // A 1 m scale bar and the north arrow, below the plan.
  const y = height + FOOTER / 2;
  const [x0, x1] = [10, 10 + PX_PER_M];
  parts.push(
    `<g fill="${COLORS.text}" stroke="${COLORS.text}" stroke-width="2">`,
    `<line x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" stroke-width="3"/>`,
    `<line x1="${x0}" y1="${y - 6}" x2="${x0}" y2="${y + 6}"/>`,
    `<line x1="${x1}" y1="${y - 6}" x2="${x1}" y2="${y + 6}"/>`,
    `<text x="${x1 + 8}" y="${y}" stroke="none" dominant-baseline="middle">1 m</text>`,
    `<text x="${width - 12}" y="${y}" stroke="none" text-anchor="end" ` +
      `dominant-baseline="middle">N ↑</text>`,
    '</g>',
    '</svg>',
  );
  return parts.join('\n');
}

/** An SVG drawing as a PNG, at one SVG pixel to one image pixel. */
export async function drawingPng(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg)).png().toBuffer();
}
