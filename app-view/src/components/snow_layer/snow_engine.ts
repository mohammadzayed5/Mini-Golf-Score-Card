/**
 * Snow simulation, ported to TypeScript from Macro Caulculator's
 * landing/assets/snow.js (the shared December snow on Mohammad's sites), with
 * LineReady's "light" frame-pacing fallback for slow machines.
 *
 * - Flakes fall on a fixed canvas behind the page content (z-index -1).
 * - Snow piles up on the top edge of ONE element (SNOW_CONFIG.pileTarget); the
 *   cursor brushes it off and a press on it scoops a snowball.
 * - Mini Golf extra: press and hold on any empty page area to gather nearby
 *   flakes into a snowball (long-press on touch), then release to throw it.
 *
 * Input comes from window listeners. Both canvases are pointer-events: none,
 * so clicks, text selection and scrolling keep working outside a grab.
 */
import { SNOW_CONFIG, type SnowPalette } from "./snow_config";

type Flake = {
  x: number;
  y: number;
  s: number;
  pts: number[];
  rot: number;
  spin: number;
  vy: number;
  drift: number;
  sway: number;
  swayF: number;
  ph: number;
  a: number;
};

type Clump = {
  x: number;
  y: number;
  r: number;
  pts: number[];
  rot: number;
  spin: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
};

type Point = { x: number; y: number; t: number };

type Ball = {
  held: boolean;
  area: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Outline wobble, fixed per ball. */
  j: number[];
  trail: Point[];
  /** Before this time a held ball is invisible; releasing earlier is a plain click/tap. */
  visibleAt: number;
  pointerId: number;
  isTouch: boolean;
};

type Pile = {
  w: number;
  r: number;
  xs: number;
  n: number;
  h: Float32Array;
  prof: Float32Array;
  cap: Float32Array;
  ov: Float32Array;
  t: number;
};

type PendingTouch = { id: number; x: number; y: number; timer: number };

type Level = "healthy" | "light";

const TAU = Math.PI * 2;
const THIN = 1.2;
const COL = 2;
const MAX_DPR = 2;
const BALL = SNOW_CONFIG.ball;
/** Flakes are 1.3x the reference size: the dark green page needs a little more to read as snow. */
const FLAKE_SCALE = 1.3;
const FULL_BALL_AREA = Math.PI * Math.pow(BALL.maxDiameter / 2, 2);
const AIR_GROWTH_PER_SECOND = 70; // area/s a held ball gains on its own while gathering

/** Pressing on any of these keeps its normal meaning; no snowball. */
const INTERACTIVE_SELECTOR = [
  "a",
  "button",
  "input",
  "textarea",
  "select",
  "option",
  "label",
  "summary",
  "details",
  "video",
  "audio",
  "img",
  "svg",
  "iframe",
  "[role='button']",
  "[role='link']",
  "[role='tab']",
  "[role='checkbox']",
  "[role='switch']",
  "[role='slider']",
  "[role='menuitem']",
  "[contenteditable]:not([contenteditable='false'])",
  "[tabindex]:not([tabindex='-1'])",
  "[draggable='true']",
].join(",");

const rnd = Math.random;

// ---- Small helpers ---------------------------------------------------------

let probe: CanvasRenderingContext2D | null = null;

/** 0..1 luminance of any CSS color (oklch included, via a 1px canvas), or null if see-through. */
function luminance(color: string): number | null {
  if (!probe) {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    probe = c.getContext("2d", { willReadFrequently: true });
  }
  if (!probe) return null;
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "rgba(0,0,0,0)";
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  if (a < 128) return null; // see-through: look further up
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function isDark(start: Element | null): boolean {
  for (let el = start; el && el !== document.documentElement; el = el.parentElement) {
    const l = luminance(getComputedStyle(el).backgroundColor);
    if (l !== null) return l < 0.4;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function palette(dark: boolean): SnowPalette {
  return dark ? SNOW_CONFIG.colors.dark : SNOW_CONFIG.colors.light;
}

function shape(n: number, r: number, rough: number): number[] {
  const pts: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = ((i + rnd() * 0.7) / n) * TAU;
    const d = r * (1 - rough + rnd() * rough * 2);
    pts.push(Math.cos(a) * d, Math.sin(a) * d);
  }
  return pts;
}

function poly(ctx: CanvasRenderingContext2D, pts: number[]) {
  ctx.beginPath();
  ctx.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
  ctx.closePath();
}

function isPointOverText(x: number, y: number): boolean {
  let node: Node | null = null;
  if (typeof document.caretPositionFromPoint === "function") {
    node = document.caretPositionFromPoint(x, y)?.offsetNode ?? null;
  } else if (typeof document.caretRangeFromPoint === "function") {
    node = document.caretRangeFromPoint(x, y)?.startContainer ?? null;
  }
  if (!node || node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) return false;

  // The caret APIs snap to the nearest text, so confirm the point is on a line box.
  const range = document.createRange();
  range.selectNodeContents(node);
  const pad = 3;
  for (const rect of Array.from(range.getClientRects())) {
    if (x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad) {
      return true;
    }
  }
  return false;
}

function isEmptySpot(target: EventTarget | null, x: number, y: number): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(INTERACTIVE_SELECTOR)) return false;
  return !isPointOverText(x, y);
}

// ---- Engine ----------------------------------------------------------------

export function startSnow(sky: HTMLCanvasElement, fx: HTMLCanvasElement): () => void {
  const skyMaybe = sky.getContext("2d");
  const fxMaybe = fx.getContext("2d");
  if (!skyMaybe || !fxMaybe) return () => {};
  const skyCtx: CanvasRenderingContext2D = skyMaybe;
  const fxCtx: CanvasRenderingContext2D = fxMaybe;

  const html = document.documentElement;
  const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");

  let W = 0;
  let H = 0;
  let dpr = 1;
  let level: Level = "healthy";
  let flakes: Flake[] = [];

  let target: HTMLElement | null = null;
  let P: Pile | null = null;
  let rect: DOMRect | null = null;
  const clumps: Clump[] = []; // pile clumps, in the target's coordinates
  const fxClumps: Clump[] = []; // burst clumps, in viewport coordinates

  let held: Ball | null = null;
  const flying: Ball[] = [];
  let pendingTouch: PendingTouch | null = null;
  let mouse: Point | null = null;
  let touch: Point | null = null;

  let pageDark = isDark(document.body);
  let targetDark = false;
  const grainCache = new Map<SnowPalette, HTMLCanvasElement>();
  const patternCache = new Map<string, CanvasPattern>();

  let raf = 0;
  let last = 0;
  let running = false;
  let ema = 16;
  let slowSince = 0;
  let fastSince = 0;

  // ---- Falling flakes ------------------------------------------------------

  function flakeCount(): number {
    const base = W >= 900 ? 60 : W <= 640 ? 30 : 30 + (30 * (W - 640)) / 260;
    return Math.round(base * SNOW_CONFIG.density * (level === "light" ? 0.5 : 1));
  }

  function makeFlake(anywhere: boolean): Flake {
    const k = Math.pow(rnd(), 1.7); // most flakes are small
    const s = (2 + k * 2.2) * FLAKE_SCALE;
    return {
      x: rnd() * W,
      y: anywhere ? rnd() * H : -6 - rnd() * 40,
      s,
      pts: shape(3 + ((rnd() * 3) | 0), s / 2, 0.38),
      rot: rnd() * TAU,
      spin: (rnd() - 0.5) * 0.5,
      vy: (20 + 30 * k) * (0.9 + rnd() * 0.2) * SNOW_CONFIG.speed, // bigger = faster
      drift: (rnd() - 0.5) * 12,
      sway: 3 + rnd() * 7,
      swayF: 0.3 + rnd() * 0.5,
      ph: rnd() * TAU,
      a: Math.min(1, 0.32 + 0.5 * k + rnd() * 0.16), // bigger = brighter
    };
  }

  function sizeCanvas(c: HTMLCanvasElement, ratio: number) {
    c.width = Math.max(1, Math.round(W * ratio));
    c.height = Math.max(1, Math.round(H * ratio));
  }

  function resize() {
    W = window.innerWidth;
    H = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    sizeCanvas(sky, skyDpr());
    sizeCanvas(fx, dpr);
    const n = flakeCount();
    while (flakes.length < n) flakes.push(makeFlake(true));
    flakes.length = n;
    if (P && target && target.offsetWidth !== P.w) buildPile(P);
  }

  function skyDpr(): number {
    return level === "light" ? 1 : dpr;
  }

  function gather(f: Flake, ball: Ball, r: number, dt: number): boolean {
    const dx = ball.x - f.x;
    const dy = ball.y - f.y;
    const d = Math.hypot(dx, dy);
    if (d < r + 4) {
      ball.area = Math.min(FULL_BALL_AREA, ball.area + f.s * f.s * 3);
      return true; // absorbed
    }
    if (d < BALL.pullRadius) {
      const pull = (120 + 620 * (1 - d / BALL.pullRadius)) * dt;
      f.x += (dx / d) * pull;
      f.y += (dy / d) * pull;
    }
    return false;
  }

  function stepFlakes(dt: number, t: number, now: number) {
    const gathering = held && now >= held.visibleAt ? held : null;
    const r = gathering ? ballRadius(gathering) : 0;
    for (let i = 0; i < flakes.length; i++) {
      const f = flakes[i];
      if (gathering && Math.hypot(gathering.x - f.x, gathering.y - f.y) < BALL.pullRadius) {
        if (gather(f, gathering, r, dt)) flakes[i] = makeFlake(false);
        continue;
      }
      f.y += f.vy * dt;
      f.x += (f.drift + Math.cos(t * f.swayF + f.ph) * f.sway * f.swayF) * dt;
      f.rot += f.spin * dt;
      if (f.x < -6) f.x += W + 12;
      else if (f.x > W + 6) f.x -= W + 12;
      if (f.y > H + 6 || landed(f)) flakes[i] = makeFlake(false);
    }
  }

  function drawFlakes() {
    const ratio = skyDpr();
    skyCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
    skyCtx.clearRect(0, 0, W, H);
    skyCtx.fillStyle = palette(pageDark).flake;
    for (const f of flakes) {
      const c = Math.cos(f.rot) * ratio;
      const s = Math.sin(f.rot) * ratio;
      skyCtx.setTransform(c, s, -s, c, f.x * ratio, f.y * ratio);
      skyCtx.globalAlpha = f.a * Math.max(0, Math.min(1, (f.y + 6) / 90)); // fade in near the top
      poly(skyCtx, f.pts);
      skyCtx.fill();
    }
    skyCtx.globalAlpha = 1;
  }

  // ---- The pile on the target's top edge -----------------------------------

  function buildPile(keep: Pile | null) {
    if (!target) return;
    const w = target.offsetWidth;
    const r = Math.min(parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0, w / 2);
    const xs = Math.max(-1.5, r * 0.5 - 1.5);
    const xe = w - xs; // ends follow the corner
    const n = Math.max(2, Math.floor((xe - xs) / COL) + 1);
    const p: Pile = {
      w,
      r,
      xs,
      n,
      h: new Float32Array(n),
      prof: new Float32Array(n),
      cap: new Float32Array(n),
      ov: new Float32Array(n),
      t: keep ? keep.t : 0,
    };
    const capLen = Math.min(12, (xe - xs) / 6);
    const ph1 = rnd() * TAU;
    const ph2 = rnd() * TAU;
    const ph3 = rnd() * TAU;
    for (let i = 0; i < n; i++) {
      const x = xs + i * COL;
      const d = Math.min(x - xs, xe - x);
      const e = d >= capLen ? 1 : Math.sqrt(1 - Math.pow(1 - d / capLen, 2));
      p.cap[i] = e; // rounded ends
      p.prof[i] = 0.84 + 0.09 * Math.sin(x / 31 + ph1) + 0.05 * Math.sin(x / 13 + ph2) + 0.02 * Math.sin(x / 5.5 + ph3);
      p.ov[i] = (2.6 + 1.1 * Math.sin(x / 9 + ph2)) * e; // wavy bottom, overlaps the border a few px
      p.h[i] = keep ? keep.h[Math.min(keep.n - 1, Math.round((i / (n - 1)) * (keep.n - 1)))] : THIN;
    }
    P = p;
  }

  /** How far the target's top edge sits below its top line at x (rounded corners). */
  function edge(p: Pile, x: number): number {
    const r = p.r;
    const d = x < r ? r - x : x > p.w - r ? x - (p.w - r) : 0;
    if (!d) return 0;
    const m = Math.min(d, r);
    return r - Math.sqrt(Math.max(0, r * r - m * m));
  }
  const colAt = (p: Pile, x: number) => Math.round((x - p.xs) / COL);
  const topAt = (p: Pile, i: number) => edge(p, p.xs + i * COL) - p.h[i] * p.cap[i];

  function pileLevel(t: number): number {
    const u = t <= 40 ? t / 60 : (20 + 10 * (1 - Math.exp(-(t - 40) / 14))) / 30;
    return u * SNOW_CONFIG.maxPile;
  }

  /** Viewport point → the target's own coordinates (0,0 = its top left). */
  function toTarget(cx: number, cy: number): [number, number] {
    return rect ? [cx - rect.left, cy - rect.top] : [-1e6, -1e6];
  }

  function nearPile(x: number, y: number): boolean {
    return !!rect && x >= rect.left - 20 && x <= rect.right + 20 && y >= rect.top - SNOW_CONFIG.maxPile - 20 && y <= rect.top + 30;
  }

  function landed(f: Flake): boolean {
    if (!P || !rect || !nearPile(f.x, f.y)) return false;
    const q = toTarget(f.x, f.y);
    const i = colAt(P, q[0]);
    if (i < 0 || i >= P.n) return false;
    const e = edge(P, q[0]);
    if (q[1] < e - P.h[i] * P.cap[i] || q[1] > e + 6) return false;
    addSnow(P, i, 0.35, 3);
    return true;
  }

  function addSnow(p: Pile, i: number, amount: number, spread: number) {
    for (let j = -spread; j <= spread; j++) {
      const k = i + j;
      if (k < 0 || k >= p.n) continue;
      p.h[k] = Math.min(SNOW_CONFIG.maxPile + 4, p.h[k] + amount * (1 - Math.abs(j) / (spread + 1)));
    }
  }

  function stepPile(p: Pile, dt: number) {
    p.t += dt;
    const L = pileLevel(p.t);
    const refill = ((0.85 * SNOW_CONFIG.maxPile) / 30) * dt;
    const h = p.h;
    const n = p.n;
    for (let i = 0; i < n; i++) {
      const want = Math.max(THIN, L * p.prof[i]);
      if (h[i] < want) h[i] += Math.min(want - h[i], refill); // grows; cleared spots slowly refill
    }
    const lim = 0.7 * COL;
    const k = Math.min(1, dt * 14) * 0.5;
    for (let pass = 0; pass < 3; pass++) {
      // cut edges slump into soft slopes
      for (let i = 0; i < n - 1; i++) {
        let d = h[i] - h[i + 1];
        if (d > lim) {
          d = (d - lim) * k;
          h[i] -= d;
          h[i + 1] += d;
        } else if (d < -lim) {
          d = (-d - lim) * k;
          h[i] += d;
          h[i + 1] -= d;
        }
      }
    }
    const soft = Math.min(0.2, dt * 5);
    let prev = h[0];
    for (let i = 1; i < n - 1; i++) {
      // sharp peaks round off
      const d = (prev + h[i + 1] - 2 * h[i]) * soft;
      prev = h[i];
      h[i] += d;
    }
    for (let i = clumps.length - 1; i >= 0; i--) {
      const c = clumps[i];
      const wasY = c.y;
      c.vy += 900 * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.rot += c.spin * dt;
      c.life -= dt;
      const ci = colAt(p, c.x);
      if (c.vy > 0 && ci >= 0 && ci < n && wasY < topAt(p, ci) && c.y >= topAt(p, ci)) {
        addSnow(p, ci, c.r * 0.5, 2);
        clumps.splice(i, 1);
      } else if (c.life <= 0 || c.y > 70) {
        clumps.splice(i, 1);
      }
    }
  }

  function makeClump(x: number, y: number, vx: number, vy: number, life: number, max: number): Clump {
    const r = 1.4 + rnd() * 2.3;
    return { x, y, r, pts: shape(5, r, 0.3), rot: rnd() * TAU, spin: (rnd() - 0.5) * 9, vx, vy, life, max };
  }

  function tossClumps(x: number, y: number, count: number, pvx: number, pvy: number) {
    for (let i = 0; i < count && clumps.length < 90; i++) {
      clumps.push(
        makeClump(
          x + (rnd() - 0.5) * 10,
          y - rnd() * 4,
          pvx * 0.22 + (rnd() - 0.5) * 90,
          -70 - rnd() * 130 + Math.min(0, pvy * 0.15),
          0.8 + rnd() * 0.5,
          1.3,
        ),
      );
    }
  }

  /** Is this target-space point inside the pile band? Returns the column, or -1. */
  function touching(p: Pile, q: [number, number]): number {
    const i = colAt(p, q[0]);
    if (i < 0 || i >= p.n) return -1;
    const e = edge(p, q[0]);
    return q[1] >= e - p.h[i] * p.cap[i] - 5 && q[1] <= e + 8 ? i : -1;
  }

  /** The pointer clears snow along its path, down to a thin line. */
  function brush(cx: number, cy: number, pvx: number, pvy: number) {
    if (!P || !nearPile(cx, cy)) return;
    const q = toTarget(cx, cy);
    const i = touching(P, q);
    if (i < 0) return;
    const R = 9;
    const was = P.h[i] * P.cap[i];
    let removed = 0;
    for (let j = Math.max(0, i - 5); j <= Math.min(P.n - 1, i + 5); j++) {
      const dx = Math.abs(P.xs + j * COL - q[0]) / R;
      if (dx >= 1) continue;
      const nh = Math.max(THIN, P.h[j] * dx * dx);
      removed += P.h[j] - nh;
      P.h[j] = nh;
    }
    if (removed > 2) tossClumps(q[0], edge(P, q[0]) - was - 1, Math.min(5, Math.ceil(removed / 9)), pvx, pvy);
  }

  /** The held ball takes height from the pile and grows by what it took. */
  function scoop(cx: number, cy: number, R: number): boolean {
    if (!P || !held || !nearPile(cx, cy)) return false;
    const q = toTarget(cx, cy);
    const i = touching(P, q);
    if (i < 0) return false;
    if (held.area >= FULL_BALL_AREA) return true;
    const reach = Math.ceil(R / COL);
    for (let j = Math.max(0, i - reach); j <= Math.min(P.n - 1, i + reach) && held.area < FULL_BALL_AREA; j++) {
      const dx = Math.abs(P.xs + j * COL - q[0]) / R;
      if (dx >= 1) continue;
      const nh = Math.max(THIN, P.h[j] * dx * dx);
      const take = P.h[j] - nh;
      P.h[j] = nh;
      held.area += take * COL * 0.6;
    }
    return true;
  }

  /** Is a press here on the pile, with enough snow to scoop? */
  function pressOnPile(x: number, y: number): boolean {
    if (!P || !nearPile(x, y)) return false;
    const q = toTarget(x, y);
    const i = colAt(P, q[0]);
    if (i < 0 || i >= P.n) return false;
    const ed = edge(P, q[0]);
    let near = 0;
    for (let c = Math.max(0, i - 8); c <= Math.min(P.n - 1, i + 8); c++) near = Math.max(near, P.h[c] * P.cap[c]);
    return near >= 3 && q[1] >= ed - near - 5 && q[1] <= ed + 8;
  }

  function grainPattern(ctx: CanvasRenderingContext2D, pal: SnowPalette, key: string): CanvasPattern | string {
    let tile = grainCache.get(pal);
    if (!tile) {
      tile = document.createElement("canvas");
      tile.width = tile.height = 64;
      const g = tile.getContext("2d");
      if (g) {
        g.fillStyle = pal.grain;
        for (let i = 0; i < 150; i++) {
          g.globalAlpha = 0.4 + rnd() * 0.6;
          g.fillRect((rnd() * 64) | 0, (rnd() * 64) | 0, 1, 1);
        }
      }
      grainCache.set(pal, tile);
    }
    const cacheKey = key + (pal === SNOW_CONFIG.colors.dark ? "d" : "l");
    let pat = patternCache.get(cacheKey);
    if (!pat) {
      pat = ctx.createPattern(tile, "repeat") ?? undefined;
      if (!pat) return pal.pile;
      patternCache.set(cacheKey, pat);
    }
    return pat;
  }

  function drawPile(p: Pile, r: DOMRect) {
    const c = fxCtx;
    const pal = palette(targetDark);
    const n = p.n;
    c.setTransform(dpr, 0, 0, dpr, r.left * dpr, r.top * dpr);
    c.beginPath();
    c.moveTo(p.xs, edge(p, p.xs));
    for (let i = 0; i < n; i++) c.lineTo(p.xs + i * COL, topAt(p, i));
    for (let i = n - 1; i >= 0; i--) c.lineTo(p.xs + i * COL, edge(p, p.xs + i * COL) + p.ov[i]);
    c.closePath();
    c.lineJoin = "round";
    c.fillStyle = pal.pile;
    c.fill();
    c.save();
    c.clip();
    c.fillStyle = grainPattern(c, pal, "fx");
    c.fillRect(-20, -SNOW_CONFIG.maxPile - 20, p.w + 40, SNOW_CONFIG.maxPile + 40);
    c.restore();
    if (pal.edge) {
      c.strokeStyle = pal.edge;
      c.lineWidth = 1;
      c.stroke();
    }
    for (const k of clumps) drawClump(k, pal, r.left, r.top);
    c.globalAlpha = 1;
  }

  function drawClump(k: Clump, pal: SnowPalette, ox: number, oy: number) {
    const co = Math.cos(k.rot) * dpr;
    const si = Math.sin(k.rot) * dpr;
    fxCtx.setTransform(co, si, -si, co, (k.x + ox) * dpr, (k.y + oy) * dpr);
    fxCtx.globalAlpha = Math.max(0, Math.min(1, k.life / (k.max * 0.4)));
    poly(fxCtx, k.pts);
    fxCtx.fillStyle = pal.pile;
    fxCtx.fill();
    if (pal.edge) {
      fxCtx.strokeStyle = pal.edge;
      fxCtx.lineWidth = 0.75;
      fxCtx.stroke();
    }
  }

  // ---- Snowballs -----------------------------------------------------------

  function ballRadius(b: Ball): number {
    return Math.max(3, Math.min(BALL.maxDiameter / 2, Math.sqrt(b.area / Math.PI)));
  }

  function burst(x: number, y: number, area: number, vx: number, nx: number, ny: number) {
    const n = Math.max(5, Math.min(14, Math.round(area / 28)));
    for (let i = 0; i < n && fxClumps.length < 200; i++) {
      fxClumps.push(
        makeClump(
          x + (rnd() - 0.5) * 8,
          y - rnd() * 3,
          vx * 0.15 + (rnd() - 0.5) * 220 + nx * 160,
          (ny < 0 ? -90 - rnd() * 200 : (rnd() - 0.5) * 220) + ny * 60,
          0.6 + rnd() * 0.4,
          1,
        ),
      );
    }
  }

  function stepBalls(dt: number, now: number) {
    if (held && now >= held.visibleAt && held.area < FULL_BALL_AREA) {
      held.area = Math.min(FULL_BALL_AREA, held.area + AIR_GROWTH_PER_SECOND * dt);
    }
    for (let i = flying.length - 1; i >= 0; i--) {
      const b = flying[i];
      b.vy += BALL.gravity * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      const r = ballRadius(b);
      let done = false;
      if (P && rect && b.vy > 0 && nearPile(b.x, b.y + r)) {
        // lands on the pile: gives its snow back
        const q = toTarget(b.x, b.y + r);
        const ci = colAt(P, q[0]);
        if (ci >= 0 && ci < P.n && q[1] >= topAt(P, ci) && q[1] <= edge(P, q[0]) + 12) {
          addSnow(P, ci, b.area / 0.6 / COL / 8, 7);
          tossClumps(q[0], topAt(P, ci), Math.max(4, Math.min(9, Math.round(b.area / 40))), b.vx * 0.5, 0);
          done = true;
        }
      }
      if (!done) {
        if (b.y + r >= H) {
          burst(b.x, H - 2, b.area, b.vx, 0, -1);
          done = true;
        } else if (b.x - r <= 0) {
          burst(r, b.y, b.area, 0, 1, 0);
          done = true;
        } else if (b.x + r >= W) {
          burst(W - r, b.y, b.area, 0, -1, 0);
          done = true;
        }
      }
      if (done) flying.splice(i, 1);
    }
    for (let i = fxClumps.length - 1; i >= 0; i--) {
      const c = fxClumps[i];
      c.vy += 1300 * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.rot += c.spin * dt;
      c.life -= dt;
      if (c.life <= 0) fxClumps.splice(i, 1);
    }
  }

  function drawBall(b: Ball) {
    const pal = palette(pageDark);
    const r = ballRadius(b);
    const n = b.j.length;
    fxCtx.setTransform(dpr, 0, 0, dpr, b.x * dpr, b.y * dpr);
    fxCtx.beginPath(); // slightly uneven round outline
    for (let i = 0; i <= n; i++) {
      const a0 = ((i % n) / n) * TAU;
      const a1 = (((i + 1) % n) / n) * TAU;
      const r0 = r * b.j[i % n];
      const r1 = r * b.j[(i + 1) % n];
      const mx = (Math.cos(a0) * r0 + Math.cos(a1) * r1) / 2;
      const my = (Math.sin(a0) * r0 + Math.sin(a1) * r1) / 2;
      if (i === 0) fxCtx.moveTo(mx, my);
      else fxCtx.quadraticCurveTo(Math.cos(a0) * r0, Math.sin(a0) * r0, mx, my);
    }
    fxCtx.closePath();
    fxCtx.fillStyle = pal.pile;
    fxCtx.fill();
    fxCtx.save();
    fxCtx.clip();
    fxCtx.fillStyle = grainPattern(fxCtx, pal, "fx");
    fxCtx.fillRect(-r - 2, -r - 2, r * 2 + 4, r * 2 + 4);
    fxCtx.restore();
    // A soft outline keeps the ball visible on light and dark backgrounds alike.
    fxCtx.strokeStyle = pal.edge || "rgba(20,40,32,.28)";
    fxCtx.lineWidth = 1;
    fxCtx.stroke();
  }

  function drawFx(now: number) {
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fxCtx.clearRect(0, 0, W, H);
    if (P && rect && rect.bottom > -40 && rect.top < H + 40) drawPile(P, rect);
    for (const b of flying) drawBall(b);
    if (held && now >= held.visibleAt) drawBall(held);
    for (const k of fxClumps) drawClump(k, palette(pageDark), 0, 0);
    fxCtx.globalAlpha = 1;
  }

  // ---- Grab lifecycle ------------------------------------------------------

  function beginGrab(x: number, y: number, pointerId: number, isTouch: boolean, onPile: boolean) {
    const now = performance.now();
    const j: number[] = [];
    for (let k = 0; k < 14; k++) j.push(0.93 + rnd() * 0.14);
    held = {
      held: true,
      area: 0,
      x,
      y,
      vx: 0,
      vy: 0,
      j,
      trail: [{ x, y, t: now }],
      visibleAt: onPile || isTouch ? now : now + BALL.mouseHoldMs,
      pointerId,
      isTouch,
    };
    if (onPile) scoop(x, y, 16);
    html.classList.add("snow-grab");
  }

  function moveGrab(x: number, y: number) {
    if (!held) return;
    const now = performance.now();
    const prev = held.trail[held.trail.length - 1];
    held.x = x;
    held.y = y;
    held.trail.push({ x, y, t: now });
    while (held.trail.length > 2 && now - held.trail[0].t > 90) held.trail.shift();
    if (prev) along(prev, { x, y, t: now }, (px, py) => scoop(px, py, 10));
  }

  function endGrab(throwIt: boolean) {
    const b = held;
    if (!b) return;
    held = null;
    html.classList.remove("snow-grab");
    const now = performance.now();
    if (!throwIt || now < b.visibleAt || b.area < 8) return; // a quick click/tap does nothing

    const tr = b.trail;
    const a = tr[0];
    const z = tr[tr.length - 1];
    const dt = Math.max(0.016, (z.t - a.t) / 1000);
    let vx = (z.x - a.x) / dt;
    let vy = (z.y - a.y) / dt;
    let sp = Math.hypot(vx, vy);
    if (now - z.t > 120) {
      // held still before letting go: it just drops
      vx = 0;
      vy = 0;
      sp = 0;
    }
    if (sp > BALL.maxThrow) {
      vx *= BALL.maxThrow / sp;
      vy *= BALL.maxThrow / sp;
    }
    b.held = false;
    b.vx = vx;
    b.vy = vy;
    flying.push(b);
  }

  function cancelPendingTouch() {
    if (pendingTouch) window.clearTimeout(pendingTouch.timer);
    pendingTouch = null;
  }

  /** Walk the pointer's path so a fast move leaves no gaps. */
  function along(from: Point, to: Point, fn: (x: number, y: number, vx: number, vy: number) => void) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dist = Math.hypot(dx, dy);
    const dt = Math.max(0.001, (to.t - from.t) / 1000);
    const steps = Math.min(40, Math.max(1, Math.ceil(dist / 3)));
    for (let s = 1; s <= steps; s++) fn(from.x + (dx * s) / steps, from.y + (dy * s) / steps, dx / dt, dy / dt);
  }

  // ---- Mouse / pen ---------------------------------------------------------

  function onPointerDown(e: PointerEvent) {
    if (e.pointerType === "touch" || e.button !== 0 || held) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const onPile = pressOnPile(e.clientX, e.clientY);
    if (!onPile && !isEmptySpot(e.target, e.clientX, e.clientY)) return;
    if (onPile) e.preventDefault(); // no text selection or drag while holding pile snow
    beginGrab(e.clientX, e.clientY, e.pointerId, false, onPile);
  }

  function onPointerMove(e: PointerEvent) {
    if (e.pointerType === "touch") return;
    const now = performance.now();
    const pt: Point = { x: e.clientX, y: e.clientY, t: now };
    if (held && !held.isTouch && e.pointerId === held.pointerId) {
      moveGrab(pt.x, pt.y);
    } else if (!held && mouse && now - mouse.t < 120) {
      along(mouse, pt, brush);
    }
    mouse = pt;
  }

  function onPointerUp(e: PointerEvent) {
    if (!held || held.isTouch || e.pointerId !== held.pointerId) return;
    moveGrab(e.clientX, e.clientY);
    endGrab(true);
  }

  function onPointerCancel(e: PointerEvent) {
    if (held && !held.isTouch && e.pointerId === held.pointerId) endGrab(false);
  }

  function onBlur() {
    cancelPendingTouch();
    endGrab(false);
  }

  /** Stop a drag-selection or native drag from starting while a snowball is held. */
  function onSelectOrDragStart(e: Event) {
    if (held) e.preventDefault();
  }

  // ---- Touch: long-press to grab, so normal scrolling keeps working ---------

  function findTouch(list: TouchList, id: number): Touch | null {
    for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i];
    return null;
  }

  function onTouchStart(e: TouchEvent) {
    const t = e.touches[0];
    touch = t ? { x: t.clientX, y: t.clientY, t: performance.now() } : null;
    if (e.touches.length !== 1) {
      // a second finger means pinch or zoom: back off
      cancelPendingTouch();
      endGrab(false);
      return;
    }
    if (held || !t) return;
    const onPile = pressOnPile(t.clientX, t.clientY);
    if (!onPile && !isEmptySpot(e.target, t.clientX, t.clientY)) return;
    cancelPendingTouch();
    const { identifier: id, clientX: x, clientY: y } = t;
    pendingTouch = {
      id,
      x,
      y,
      timer: window.setTimeout(() => {
        pendingTouch = null;
        beginGrab(x, y, id, true, pressOnPile(x, y));
      }, BALL.touchHoldMs),
    };
  }

  function onTouchMove(e: TouchEvent) {
    const now = performance.now();
    if (pendingTouch) {
      const t = findTouch(e.touches, pendingTouch.id);
      if (!t || Math.hypot(t.clientX - pendingTouch.x, t.clientY - pendingTouch.y) > BALL.touchSlop) {
        cancelPendingTouch(); // the visitor is scrolling
      }
    }
    if (held && held.isTouch) {
      const t = findTouch(e.touches, held.pointerId);
      if (!t) return;
      if (e.cancelable) e.preventDefault(); // holding a snowball: don't scroll
      moveGrab(t.clientX, t.clientY);
      return;
    }
    // Brushing the pile never blocks a scroll or a tap.
    const t = e.touches[0];
    if (!t) return;
    const pt: Point = { x: t.clientX, y: t.clientY, t: now };
    if (touch) along(touch, pt, brush);
    touch = pt;
  }

  function onTouchEnd(e: TouchEvent) {
    touch = null;
    if (pendingTouch && !findTouch(e.touches, pendingTouch.id)) cancelPendingTouch();
    if (!held || !held.isTouch) return;
    const t = findTouch(e.changedTouches, held.pointerId);
    if (!t) return;
    moveGrab(t.clientX, t.clientY);
    endGrab(true);
  }

  function onTouchCancel() {
    touch = null;
    cancelPendingTouch();
    if (held?.isTouch) endGrab(false);
  }

  function onContextMenu(e: Event) {
    if (held?.isTouch || pendingTouch) e.preventDefault();
  }

  // ---- Frame loop, pacing, page plumbing -----------------------------------

  function setLevel(next: Level) {
    if (level === next) return;
    level = next;
    resize();
  }

  /** LineReady's back-off: a slow machine drops to half the flakes at 1x pixels. */
  function pace(frameMs: number, now: number) {
    ema += (frameMs - ema) * 0.08;
    if (level === "healthy") {
      if (ema > 28) {
        if (!slowSince) slowSince = now;
        if (now - slowSince >= 3000) {
          setLevel("light");
          fastSince = 0;
        }
      } else slowSince = 0;
    } else if (ema < 22) {
      if (!fastSince) fastSince = now;
      if (now - fastSince >= 4000) {
        setLevel("healthy");
        slowSince = 0;
      }
    } else fastSince = 0;
  }

  function frame(now: number) {
    raf = window.requestAnimationFrame(frame);
    const ms = now - last;
    last = now;
    if (ms <= 0) return;
    pace(ms, now);
    const dt = Math.min(0.05, ms / 1000); // clamp long gaps

    if (target && !target.isConnected) {
      target = null;
      P = null;
    }
    if (!target) findTarget();
    rect = target ? target.getBoundingClientRect() : null;
    if (P && target && target.offsetWidth !== P.w) buildPile(P);

    stepFlakes(dt, now / 1000, now);
    if (P) stepPile(P, dt);
    stepBalls(dt, now);
    drawFlakes();
    drawFx(now);
  }

  function findTarget() {
    const el = document.querySelector<HTMLElement>(SNOW_CONFIG.pileTarget);
    if (!el) return;
    target = el;
    targetDark = isDark(el);
    buildPile(null);
  }

  function start() {
    if (running) return;
    running = true;
    last = performance.now();
    raf = window.requestAnimationFrame(frame);
  }

  function stop() {
    running = false;
    window.cancelAnimationFrame(raf);
  }

  function onVisibility() {
    if (document.hidden) {
      onBlur();
      stop();
    } else {
      start();
    }
  }

  function onSchemeChange() {
    pageDark = isDark(document.body);
    if (target) targetDark = isDark(target);
  }

  resize();
  findTarget();

  window.addEventListener("resize", resize);
  document.addEventListener("visibilitychange", onVisibility);
  darkScheme.addEventListener("change", onSchemeChange);
  window.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerCancel);
  window.addEventListener("blur", onBlur);
  document.addEventListener("selectstart", onSelectOrDragStart);
  document.addEventListener("dragstart", onSelectOrDragStart);
  window.addEventListener("touchstart", onTouchStart, { passive: true });
  window.addEventListener("touchmove", onTouchMove, { passive: false });
  window.addEventListener("touchend", onTouchEnd, { passive: true });
  window.addEventListener("touchcancel", onTouchCancel, { passive: true });
  window.addEventListener("contextmenu", onContextMenu);

  if (!document.hidden) start();

  return () => {
    stop();
    cancelPendingTouch();
    held = null;
    flying.length = 0;
    flakes = [];
    html.classList.remove("snow-grab");
    window.removeEventListener("resize", resize);
    document.removeEventListener("visibilitychange", onVisibility);
    darkScheme.removeEventListener("change", onSchemeChange);
    window.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("blur", onBlur);
    document.removeEventListener("selectstart", onSelectOrDragStart);
    document.removeEventListener("dragstart", onSelectOrDragStart);
    window.removeEventListener("touchstart", onTouchStart);
    window.removeEventListener("touchmove", onTouchMove);
    window.removeEventListener("touchend", onTouchEnd);
    window.removeEventListener("touchcancel", onTouchCancel);
    window.removeEventListener("contextmenu", onContextMenu);
  };
}
