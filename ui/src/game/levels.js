// Procedural hole generation + validation.
// generateHole(seed, { difficulty }) is fully deterministic: same seed, same hole.

import { createRng, hashString } from './random.js';
import { polygonEdges, pointInShape, pointInPolygon, distToSegment, clamp, shapeBounds } from './geom.js';
import { W, H, BALL_R, CUP_R } from './physics.js';

const RAIL_T = 1.3;
const GRID = 2; // validation grid cell size (world units)

const HOLE_NAMES = {
  open: ['The Meadow', 'Straightaway', 'Long Green', 'Open Fairway'],
  dogleg: ['The Elbow', 'Dogleg', 'Corner Pocket', 'Hook Lane'],
  waist: ['The Funnel', 'Hourglass', 'Bottleneck', 'Narrows'],
  zigzag: ['Switchback', 'Zig Zag', 'Serpentine', 'Double Bend'],
  windmill: ['Old Windmill', 'The Mill', 'Breezy Mill', 'Windmill Way'],
};

function mirrorPts(pts) {
  return pts.map(([x, y]) => [W - x, y]);
}

function buildLayout(rng, kind) {
  const blocks = [];
  let teeZone = { x0: 22, x1: 78, y0: 141, y1: 150 };
  let cupZone = { x0: 16, x1: 84, y0: 14, y1: 40 };
  let featureZone = { x0: 10, x1: 90, y0: 52, y1: 128 };
  let avoidY = null;

  if (kind === 'dogleg') {
    const left = rng.chance(0.5);
    const bw = rng.range(50, 60);
    const by = rng.range(56, 76);
    const cut = rng.range(0, 12);
    let pts = [[0, by], [bw - cut, by], [bw, by + cut], [bw, H], [0, H]];
    if (!left) pts = mirrorPts(pts);
    blocks.push(pts);
    const laneX0 = bw + 8;
    teeZone = left ? { x0: laneX0, x1: W - 8, y0: 140, y1: 150 } : { x0: 8, x1: W - laneX0, y0: 140, y1: 150 };
    cupZone = left ? { x0: 10, x1: bw - 6, y0: 14, y1: by - 16 } : { x0: W - bw + 6, x1: W - 10, y0: 14, y1: by - 16 };
    featureZone = left ? { x0: bw + 6, x1: W - 6, y0: 30, y1: 130 } : { x0: 6, x1: W - bw - 6, y0: 30, y1: 130 };
    if (rng.chance(0.5)) featureZone = { x0: 8, x1: 92, y0: 18, y1: by - 6 };
  } else if (kind === 'waist') {
    const wy = rng.range(70, 92);
    const cw = rng.range(22, 34);
    const cx = rng.range(cw / 2 + 18, W - cw / 2 - 18);
    const lx = cx - cw / 2;
    const rx = cx + cw / 2;
    blocks.push([[0, wy - 10], [lx - 7, wy - 10], [lx, wy], [lx - 7, wy + 10], [0, wy + 10]]);
    blocks.push([[W, wy - 10], [rx + 7, wy - 10], [rx, wy], [rx + 7, wy + 10], [W, wy + 10]]);
    featureZone = rng.chance(0.5) ? { x0: 10, x1: 90, y0: 102, y1: 132 } : { x0: 10, x1: 90, y0: 40, y1: 60 };
    avoidY = [wy - 16, wy + 16];
  } else if (kind === 'zigzag') {
    const flip = rng.chance(0.5);
    const ya = rng.range(96, 108);
    const wa = rng.range(50, 58);
    const yb = rng.range(44, 56);
    const wb = rng.range(50, 58);
    let a = [[0, ya], [wa, ya], [wa + 6, ya + 8], [wa, ya + 16], [0, ya + 16]];
    let b = mirrorPts([[0, yb], [wb, yb], [wb + 6, yb + 8], [wb, yb + 16], [0, yb + 16]]);
    if (flip) {
      a = mirrorPts(a);
      b = mirrorPts(b);
    }
    blocks.push(a, b);
    teeZone = { x0: 14, x1: 86, y0: 140, y1: 150 };
    cupZone = flip ? { x0: 54, x1: 88, y0: 14, y1: 32 } : { x0: 12, x1: 46, y0: 14, y1: 32 };
    featureZone = { x0: 10, x1: 90, y0: yb + 22, y1: ya - 6 };
  }
  return { blocks, teeZone, cupZone, featureZone, avoidY };
}

function inZone(rng, z) {
  return { x: rng.range(z.x0, z.x1), y: rng.range(z.y0, z.y1) };
}

function placeFeature(rng, type, zone, hole, avoidY) {
  const p = inZone(rng, zone);
  if (avoidY && p.y > avoidY[0] && p.y < avoidY[1]) p.y = rng.chance(0.5) ? avoidY[0] - 4 : avoidY[1] + 4;
  if (type === 'rail') {
    const len = rng.range(16, 28);
    let ang = rng.range(0, Math.PI);
    // Mostly diagonal "bank" walls; avoid near-vertical ones that just split the green.
    if (Math.abs(ang - Math.PI / 2) < 0.35) ang += 0.6;
    const dx = (Math.cos(ang) * len) / 2;
    const dy = (Math.sin(ang) * len) / 2;
    hole.rails.push({
      ax: clamp(p.x - dx, 4, W - 4),
      ay: clamp(p.y - dy, 4, H - 4),
      bx: clamp(p.x + dx, 4, W - 4),
      by: clamp(p.y + dy, 4, H - 4),
      t: RAIL_T,
    });
  } else if (type === 'bumpers') {
    const n = rng.int(1, 3);
    for (let i = 0; i < n; i++) {
      const r = rng.range(3.2, 4.6);
      const q = i === 0 ? p : { x: clamp(p.x + rng.range(-18, 18), 8, W - 8), y: clamp(p.y + rng.range(-14, 14), 8, H - 8) };
      if (hole.bumpers.every((o) => Math.hypot(o.x - q.x, o.y - q.y) > o.r + r + 2 * BALL_R + 3)) {
        hole.bumpers.push({ x: q.x, y: q.y, r });
      }
    }
  } else if (type === 'sand') {
    if (rng.chance(0.55)) hole.sand.push({ kind: 'ellipse', cx: p.x, cy: p.y, rx: rng.range(8, 15), ry: rng.range(6, 11) });
    else {
      const w = rng.range(16, 28);
      const h = rng.range(10, 16);
      hole.sand.push({ kind: 'rect', x: p.x - w / 2, y: p.y - h / 2, w, h, r: 5 });
    }
  } else if (type === 'water') {
    if (rng.chance(0.6)) hole.water.push({ kind: 'ellipse', cx: p.x, cy: p.y, rx: rng.range(9, 17), ry: rng.range(6, 11) });
    else {
      const w = rng.range(18, 32);
      const h = rng.range(9, 14);
      hole.water.push({ kind: 'rect', x: p.x - w / 2, y: p.y - h / 2, w, h, r: 4 });
    }
  }
}

function addWindmill(rng, hole) {
  const houseW = 28;
  const houseH = 14;
  const tunnelW = 11;
  const cx = rng.range(30, 70);
  const cy = rng.range(72, 92);
  const x0 = cx - houseW / 2;
  const x1 = cx + houseW / 2;
  const y0 = cy - houseH / 2;
  const y1 = cy + houseH / 2;
  const tl = cx - tunnelW / 2;
  const tr = cx + tunnelW / 2;
  // House: two solid halves either side of the tunnel.
  hole.blocks.push([[x0, y0], [tl, y0], [tl, y1], [x0, y1]]);
  hole.blocks.push([[tr, y0], [x1, y0], [x1, y1], [tr, y1]]);
  // Divider fence across the rest of the course.
  hole.rails.push({ ax: 0, ay: cy, bx: x0, by: cy, t: RAIL_T });
  hole.rails.push({ ax: x1, ay: cy, bx: W, by: cy, t: RAIL_T });
  hole.windmill = {
    cx,
    cy,
    houseW,
    houseH,
    tunnelW,
    bladeLen: 15,
    speed: rng.range(1.1, 1.6) * (rng.chance(0.5) ? 1 : -1),
    phase: rng.range(0, Math.PI * 2),
  };
  return { avoidY: [y0 - 12, y1 + 12] };
}

function finalizeWalls(hole) {
  const walls = [
    { ax: 0, ay: 0, bx: W, by: 0, t: 0 },
    { ax: W, ay: 0, bx: W, by: H, t: 0 },
    { ax: W, ay: H, bx: 0, by: H, t: 0 },
    { ax: 0, ay: H, bx: 0, by: 0, t: 0 },
  ];
  for (const b of hole.blocks) walls.push(...polygonEdges(b, 0));
  walls.push(...hole.rails);
  hole.walls = walls;
}

function buildCandidate(rng, difficulty, opts) {
  const wantWindmill = opts.windmill ?? rng.chance(0.1 + 0.2 * difficulty);
  const kind = wantWindmill
    ? 'open'
    : rng.weighted({ open: 2.5 - difficulty, dogleg: 3, waist: 2, zigzag: 0.6 + 2 * difficulty });
  const layout = buildLayout(rng, kind);
  const hole = {
    width: W,
    height: H,
    kind: wantWindmill ? 'windmill' : kind,
    blocks: layout.blocks.slice(),
    rails: [],
    bumpers: [],
    sand: [],
    water: [],
    windmill: null,
    walls: [],
    tee: null,
    cup: null,
  };

  let { featureZone, avoidY, teeZone, cupZone } = layout;
  if (wantWindmill) {
    const wm = addWindmill(rng, hole);
    avoidY = wm.avoidY;
    cupZone = { x0: 14, x1: 86, y0: 14, y1: hole.windmill.cy - 26 };
  }

  let count = 1 + (difficulty > 0.35 ? 1 : 0) + (difficulty > 0.7 ? 1 : 0) + (rng.chance(0.25) ? 1 : 0);
  if (wantWindmill) count -= 1;
  count = clamp(count, 0, 3);
  const pool = { rail: 3, bumpers: 2, sand: 2, water: 1 + 2 * difficulty };
  for (let i = 0; i < count; i++) {
    const type = rng.weighted(pool);
    pool[type] *= 0.4; // prefer variety
    const zone = wantWindmill && rng.chance(0.5) ? { x0: 10, x1: 90, y0: 100, y1: 132 } : featureZone;
    placeFeature(rng, type, zone, hole, avoidY);
  }

  hole.tee = inZone(rng, teeZone);
  hole.cup = inZone(rng, cupZone);
  finalizeWalls(hole);
  return hole;
}

// ---------- validation ----------

function clearance(hole, x, y) {
  let m = Infinity;
  for (const s of hole.walls) m = Math.min(m, distToSegment(x, y, s) - (s.t || 0));
  for (const b of hole.bumpers) m = Math.min(m, Math.hypot(x - b.x, y - b.y) - b.r);
  return m;
}

function inBlock(hole, x, y) {
  return hole.blocks.some((b) => pointInPolygon(x, y, b));
}

function nearShapes(shapes, x, y, pad) {
  return shapes.some((s) => pointInShape(x, y, s, pad));
}

/** Dijkstra over a coarse grid of positions the ball centre can occupy. */
function shortestPath(hole) {
  const cols = Math.floor(W / GRID);
  const rows = Math.floor(H / GRID);
  const free = new Uint8Array(cols * rows);
  const need = BALL_R + 0.5;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = (c + 0.5) * GRID;
      const y = (r + 0.5) * GRID;
      if (inBlock(hole, x, y)) continue;
      if (nearShapes(hole.water, x, y, 0.5)) continue;
      if (clearance(hole, x, y) < need) continue;
      free[r * cols + c] = 1;
    }
  }
  const idx = (p) => clamp(Math.floor(p.y / GRID), 0, rows - 1) * cols + clamp(Math.floor(p.x / GRID), 0, cols - 1);
  const start = idx(hole.tee);
  const goal = idx(hole.cup);
  if (!free[start] || !free[goal]) return null;

  const dist = new Float64Array(cols * rows).fill(Infinity);
  dist[start] = 0;
  // Binary heap of [d, i]
  const heap = [[0, start]];
  const push = (item) => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  const dirs = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.4142], [1, -1, 1.4142], [-1, 1, 1.4142], [-1, -1, 1.4142]];
  while (heap.length) {
    const [d, i] = pop();
    if (d > dist[i]) continue;
    if (i === goal) return d * GRID;
    const c = i % cols;
    const r = (i / cols) | 0;
    for (const [dc, dr, w] of dirs) {
      const nc = c + dc;
      const nr = r + dr;
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
      const j = nr * cols + nc;
      if (!free[j]) continue;
      if (dc && dr && (!free[r * cols + nc] || !free[nr * cols + c])) continue; // no corner cutting
      const nd = d + w;
      if (nd < dist[j]) {
        dist[j] = nd;
        push([nd, j]);
      }
    }
  }
  return null;
}

/** Returns { ok, reason?, pathLen? } */
export function validateHole(hole) {
  const { tee, cup } = hole;
  if (Math.hypot(tee.x - cup.x, tee.y - cup.y) < 70) return { ok: false, reason: 'too-close' };
  if (inBlock(hole, cup.x, cup.y) || inBlock(hole, tee.x, tee.y)) return { ok: false, reason: 'inside-block' };
  if (clearance(hole, cup.x, cup.y) < CUP_R + 2 * BALL_R + 1) return { ok: false, reason: 'cup-crowded' };
  if (clearance(hole, tee.x, tee.y) < BALL_R + 4) return { ok: false, reason: 'tee-crowded' };
  if (nearShapes(hole.water, cup.x, cup.y, 7) || nearShapes(hole.sand, cup.x, cup.y, CUP_R + 1)) {
    return { ok: false, reason: 'cup-hazard' };
  }
  if (nearShapes(hole.water, tee.x, tee.y, 9) || nearShapes(hole.sand, tee.x, tee.y, 3)) {
    return { ok: false, reason: 'tee-hazard' };
  }
  // Hazards must stay on the green and not sit on top of walls.
  for (const s of [...hole.water, ...hole.sand]) {
    const cx = s.kind === 'ellipse' ? s.cx : s.x + s.w / 2;
    const cy = s.kind === 'ellipse' ? s.cy : s.y + s.h / 2;
    if (inBlock(hole, cx, cy) || cx < 6 || cx > W - 6 || cy < 6 || cy > H - 6) return { ok: false, reason: 'hazard-oob' };
  }
  for (const b of hole.bumpers) {
    if (inBlock(hole, b.x, b.y) || b.x < b.r + 5 || b.x > W - b.r - 5) return { ok: false, reason: 'bumper-oob' };
    if (nearShapes(hole.water, b.x, b.y, b.r + 1)) return { ok: false, reason: 'bumper-water' };
  }
  for (const r of hole.rails) {
    const mx = (r.ax + r.bx) / 2;
    const my = (r.ay + r.by) / 2;
    if (inBlock(hole, mx, my)) return { ok: false, reason: 'rail-in-block' };
    // Rails must not run across ponds or bunkers (reads as a mess, not a hole).
    for (let k = 0; k <= 8; k++) {
      const x = r.ax + ((r.bx - r.ax) * k) / 8;
      const y = r.ay + ((r.by - r.ay) * k) / 8;
      if (nearShapes(hole.water, x, y, 3) || nearShapes(hole.sand, x, y, 2)) return { ok: false, reason: 'rail-hazard' };
    }
  }
  // Hazards shouldn't pile on top of each other.
  const hz = [...hole.water, ...hole.sand].map(shapeBounds);
  for (let i = 0; i < hz.length; i++) {
    for (let j = i + 1; j < hz.length; j++) {
      const a = hz[i];
      const b = hz[j];
      if (a.x0 < b.x1 + 3 && b.x0 < a.x1 + 3 && a.y0 < b.y1 + 3 && b.y0 < a.y1 + 3) return { ok: false, reason: 'hazard-overlap' };
    }
  }
  for (const b of hole.bumpers) {
    if (nearShapes(hole.sand, b.x, b.y, b.r + 1)) return { ok: false, reason: 'bumper-sand' };
    for (const r of hole.rails) if (distToSegment(b.x, b.y, r) < b.r + r.t + 2 * BALL_R + 1) return { ok: false, reason: 'bumper-rail' };
  }
  if (hole.windmill) {
    const wm = hole.windmill;
    if (!(cup.y < wm.cy - wm.houseH / 2 - 12 && tee.y > wm.cy + wm.houseH / 2 + 12)) return { ok: false, reason: 'windmill-side' };
    // Keep the tunnel approach clear so the blade is the obstacle, not a pile-up.
    const mouth = { x: wm.cx, y: wm.cy + wm.houseH / 2 + 6 };
    if (clearance(hole, mouth.x, mouth.y) < BALL_R + 3) return { ok: false, reason: 'mouth-crowded' };
    if (nearShapes(hole.water, mouth.x, mouth.y, 6) || nearShapes(hole.sand, mouth.x, mouth.y, 2)) return { ok: false, reason: 'mouth-hazard' };
  }
  const pathLen = shortestPath(hole);
  if (pathLen == null) return { ok: false, reason: 'no-path' };
  return { ok: true, pathLen };
}

/**
 * Par: 2 for a clean look at the cup, +1 when the route has to bend
 * (path noticeably longer than the straight line, or just long), +1 for the
 * windmill (timing) or lots of hazards on a long hole. Clamped to 2..4.
 */
export function computePar(hole, pathLen) {
  const straight = Math.hypot(hole.tee.x - hole.cup.x, hole.tee.y - hole.cup.y);
  const detour = pathLen / straight;
  let par = 2;
  if (detour > 1.18 || pathLen > 150) par += 1;
  if (detour > 1.6) par += 1;
  if (hole.windmill) par += 1;
  const hazards = hole.water.length + hole.sand.length + hole.bumpers.length + hole.rails.length;
  if (par === 2 && hazards >= 3) par += 1;
  return clamp(par, 2, 4);
}

function fallbackHole(seed) {
  const hole = {
    width: W,
    height: H,
    kind: 'open',
    blocks: [],
    rails: [{ ax: 30, ay: 80, bx: 52, by: 70, t: RAIL_T }],
    bumpers: [],
    sand: [],
    water: [],
    windmill: null,
    walls: [],
    tee: { x: 50, y: 146 },
    cup: { x: 50, y: 24 },
  };
  finalizeWalls(hole);
  hole.seed = seed;
  hole.par = 2;
  hole.name = 'Practice Green';
  hole.pathLen = 122;
  return hole;
}

export function generateHole(seed, opts = {}) {
  const difficulty = clamp(opts.difficulty ?? 0.5, 0, 1);
  const rng = createRng(seed >>> 0);
  for (let attempt = 0; attempt < 80; attempt++) {
    const hole = buildCandidate(rng, difficulty, opts);
    const res = validateHole(hole);
    if (res.ok) {
      hole.seed = seed >>> 0;
      hole.pathLen = Math.round(res.pathLen);
      hole.par = computePar(hole, res.pathLen);
      hole.name = rng.pick(HOLE_NAMES[hole.kind] || HOLE_NAMES.open);
      return hole;
    }
  }
  return fallbackHole(seed >>> 0);
}

function dedupeNames(holes) {
  const used = new Set();
  for (const h of holes) {
    if (used.has(h.name)) {
      const options = (HOLE_NAMES[h.kind] || HOLE_NAMES.open).filter((n) => !used.has(n));
      if (options.length) h.name = options[h.seed % options.length];
    }
    used.add(h.name);
  }
}

/** The three daily holes: same for everyone on a given local date. */
export function dailyHoles(dateKey) {
  const diffs = [0.2, 0.5, 0.85];
  const holes = diffs.map((difficulty, i) =>
    generateHole(hashString(`mgst-daily:${dateKey}:${i}`), { difficulty, windmill: i === 2 ? true : undefined }),
  );
  dedupeNames(holes);
  return holes;
}

export function arcadeHole(runSeed, index) {
  const difficulty = clamp(0.15 + index * 0.09, 0, 1);
  return generateHole(hashString(`mgst-arcade:${runSeed}:${index}`), { difficulty });
}
