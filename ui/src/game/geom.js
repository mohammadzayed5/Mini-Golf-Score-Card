// Geometry helpers shared by physics, level validation and rendering.
// Shapes: { kind: 'rect', x, y, w, h, r } | { kind: 'ellipse', cx, cy, rx, ry } | { kind: 'poly', pts: [[x,y],...] }

export function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}

/** Closest point on segment AB to P. Returns {x, y, t}. */
export function closestOnSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const len2 = abx * abx + aby * aby;
  let t = len2 > 0 ? ((px - ax) * abx + (py - ay) * aby) / len2 : 0;
  t = clamp(t, 0, 1);
  return { x: ax + abx * t, y: ay + aby * t, t };
}

export function distToSegment(px, py, s) {
  const q = closestOnSegment(px, py, s.ax, s.ay, s.bx, s.by);
  return Math.hypot(px - q.x, py - q.y);
}

export function pointInPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Is (x, y) inside shape, optionally inflated by `pad` world units. */
export function pointInShape(x, y, s, pad = 0) {
  if (s.kind === 'ellipse') {
    const dx = (x - s.cx) / (s.rx + pad);
    const dy = (y - s.cy) / (s.ry + pad);
    return dx * dx + dy * dy <= 1;
  }
  if (s.kind === 'rect') {
    const r = Math.min(s.r || 0, s.w / 2, s.h / 2);
    const cx = clamp(x, s.x + r, s.x + s.w - r);
    const cy = clamp(y, s.y + r, s.y + s.h - r);
    return Math.hypot(x - cx, y - cy) <= r + pad;
  }
  if (s.kind === 'poly') {
    if (pointInPolygon(x, y, s.pts)) return true;
    if (pad <= 0) return false;
    for (const seg of polygonEdges(s.pts)) if (distToSegment(x, y, seg) <= pad) return true;
    return false;
  }
  return false;
}

export function polygonEdges(pts, t = 0) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    out.push({ ax, ay, bx, by, t });
  }
  return out;
}

export function shapeBounds(s) {
  if (s.kind === 'ellipse') return { x0: s.cx - s.rx, y0: s.cy - s.ry, x1: s.cx + s.rx, y1: s.cy + s.ry };
  if (s.kind === 'rect') return { x0: s.x, y0: s.y, x1: s.x + s.w, y1: s.y + s.h };
  const xs = s.pts.map((p) => p[0]);
  const ys = s.pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
