// Canvas drawing. Reads game state, never mutates it.

import { W, H, BALL_R, CUP_R, windmillAngle, windmillBlocked } from './physics.js';

export const FRAME = 2.6; // outer wall thickness drawn outside the green (world units)

export const DEFAULT_THEME = {
  bg: '#0f1b19',
  turf: '#1c8f63',
  turfStripe: '#1f9a6b',
  frame: '#14b8a6',
  frameEdge: '#0d7f73',
  block: '#123532',
  blockEdge: '#14b8a6',
  rail: '#5eead4',
  sand: '#e9d29a',
  sandDot: '#cdb173',
  water: '#2f80c9',
  waterLine: '#8cc8f5',
  bumper: '#fb7185',
  bumperRing: '#ffe4e6',
  cup: '#06231c',
  flag: '#7cf7c1',
  pole: '#f1f5f9',
  ball: '#ffffff',
  shadow: 'rgba(0,0,0,0.28)',
  house: '#f3efe6',
  roof: '#0f766e',
  blade: '#f8fafc',
  bladeEdge: '#0f766e',
  tee: 'rgba(255,255,255,0.16)',
  aim: '#ffffff',
};

/** Fit the course (plus frame) into the canvas, centred. */
export function computeView(cssW, cssH, dpr) {
  const pad = 4;
  const totalW = W + FRAME * 2;
  const totalH = H + FRAME * 2;
  const scale = Math.max(0.1, Math.min((cssW - pad * 2) / totalW, (cssH - pad * 2) / totalH));
  const ox = (cssW - W * scale) / 2;
  const oy = (cssH - H * scale) / 2;
  return { scale, ox, oy, dpr, cssW, cssH };
}

export function screenToWorld(view, sx, sy) {
  return { x: (sx - view.ox) / view.scale, y: (sy - view.oy) / view.scale };
}

function shapePath(ctx, s) {
  ctx.beginPath();
  if (s.kind === 'ellipse') ctx.ellipse(s.cx, s.cy, s.rx, s.ry, 0, 0, Math.PI * 2);
  else if (s.kind === 'rect') roundRect(ctx, s.x, s.y, s.w, s.h, s.r || 0);
  else polyPath(ctx, s.pts);
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function polyPath(ctx, pts) {
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

function powerColor(p) {
  if (p < 0.5) return lerpColor([124, 247, 193], [251, 191, 36], p / 0.5);
  return lerpColor([251, 191, 36], [251, 113, 133], (p - 0.5) / 0.5);
}

function lerpColor(a, b, t) {
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function drawWindmill(ctx, wm, time, th, reducedMotion) {
  const { cx, cy, houseW, houseH, tunnelW } = wm;
  const x0 = cx - houseW / 2;
  const y0 = cy - houseH / 2;
  // shadow
  ctx.fillStyle = th.shadow;
  ctx.beginPath();
  roundRect(ctx, x0 + 1.2, y0 + 1.6, houseW, houseH, 2);
  ctx.fill();
  // house walls
  ctx.fillStyle = th.house;
  ctx.beginPath();
  roundRect(ctx, x0, y0, houseW, houseH, 2);
  ctx.fill();
  // roof ridge
  ctx.fillStyle = th.roof;
  ctx.beginPath();
  roundRect(ctx, x0 + 2, y0 + 2, houseW - 4, houseH - 4, 1.5);
  ctx.fill();
  // tunnel mouth (dark opening on the tee side)
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(cx - tunnelW / 2, y0 + houseH - 2.2, tunnelW, 2.2);
  ctx.fillRect(cx - tunnelW / 2, y0, tunnelW, 2.2);

  // Blades: four plain paddles, no lattice detail.
  const a = windmillAngle(wm, time);
  const blocked = windmillBlocked(wm, time);
  const L = wm.bladeLen;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(a);
  ctx.globalAlpha = 0.95;
  for (let k = 0; k < 4; k++) {
    ctx.save();
    ctx.rotate((k * Math.PI) / 2);
    ctx.fillStyle = th.blade;
    ctx.strokeStyle = th.bladeEdge;
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    roundRect(ctx, 2.5, -2.1, L - 2.5, 4.2, 1.2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = th.bladeEdge;
  ctx.beginPath();
  ctx.arc(0, 0, 2.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  if (blocked && !reducedMotion) {
    ctx.strokeStyle = 'rgba(251,113,133,0.55)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(cx - tunnelW / 2, y0 + houseH + 0.4);
    ctx.lineTo(cx + tunnelW / 2, y0 + houseH + 0.4);
    ctx.stroke();
  }
}

/**
 * state: { hole, world, view, theme, aim, trail, particles, bumperFlash, reducedMotion, time, showHint }
 */
export function renderGame(ctx, state) {
  const { hole, world, view, aim, reducedMotion } = state;
  const th = state.theme || DEFAULT_THEME;
  const { dpr, scale, ox, oy, cssW, cssH } = view;
  const t = world ? world.time : 0;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  if (!hole) return;

  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * ox, dpr * oy);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Frame (outer wall) + green
  ctx.fillStyle = th.frameEdge;
  ctx.beginPath();
  roundRect(ctx, -FRAME, -FRAME, W + FRAME * 2, H + FRAME * 2, 3.5);
  ctx.fill();
  ctx.fillStyle = th.frame;
  ctx.beginPath();
  roundRect(ctx, -FRAME + 0.6, -FRAME + 0.6, W + FRAME * 2 - 1.2, H + FRAME * 2 - 1.2, 3);
  ctx.fill();
  ctx.fillStyle = th.turf;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = th.turfStripe;
  for (let y = 0; y < H; y += 20) ctx.fillRect(0, y, W, 10);

  // Tee mat
  ctx.fillStyle = th.tee;
  ctx.beginPath();
  roundRect(ctx, hole.tee.x - 5, hole.tee.y - 3.5, 10, 7, 1.5);
  ctx.fill();

  // Sand
  for (const s of hole.sand) {
    ctx.fillStyle = th.sand;
    shapePath(ctx, s);
    ctx.fill();
    ctx.save();
    shapePath(ctx, s);
    ctx.clip();
    ctx.fillStyle = th.sandDot;
    const b = s.kind === 'ellipse' ? { x: s.cx - s.rx, y: s.cy - s.ry, w: s.rx * 2, h: s.ry * 2 } : { x: s.x, y: s.y, w: s.w, h: s.h };
    for (let yy = b.y + 1.5; yy < b.y + b.h; yy += 3) {
      for (let xx = b.x + ((yy * 7) % 3); xx < b.x + b.w; xx += 3.4) ctx.fillRect(xx, yy, 0.5, 0.5);
    }
    ctx.restore();
  }

  // Water
  for (const s of hole.water) {
    ctx.fillStyle = th.water;
    shapePath(ctx, s);
    ctx.fill();
    ctx.save();
    shapePath(ctx, s);
    ctx.clip();
    ctx.strokeStyle = th.waterLine;
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 0.5;
    const b = s.kind === 'ellipse' ? { x: s.cx - s.rx, y: s.cy - s.ry, w: s.rx * 2, h: s.ry * 2 } : { x: s.x, y: s.y, w: s.w, h: s.h };
    const drift = reducedMotion ? 0 : Math.sin(t * 1.4) * 1.2;
    for (let yy = b.y + 2.5; yy < b.y + b.h; yy += 3.5) {
      ctx.beginPath();
      for (let xx = b.x; xx <= b.x + b.w; xx += 2) {
        const wy = yy + Math.sin((xx + drift * 2) * 0.6) * 0.5;
        if (xx === b.x) ctx.moveTo(xx, wy);
        else ctx.lineTo(xx, wy);
      }
      ctx.stroke();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 0.6;
    shapePath(ctx, s);
    ctx.stroke();
  }

  // Cup
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath();
  ctx.arc(hole.cup.x, hole.cup.y, CUP_R + 0.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = th.cup;
  ctx.beginPath();
  ctx.arc(hole.cup.x, hole.cup.y, CUP_R, 0, Math.PI * 2);
  ctx.fill();

  // Solid blocks (skip windmill halves, the house draws itself)
  const blockCount = hole.windmill ? hole.blocks.length - 2 : hole.blocks.length;
  for (let i = 0; i < blockCount; i++) {
    const pts = hole.blocks[i];
    ctx.fillStyle = th.block;
    ctx.beginPath();
    polyPath(ctx, pts);
    ctx.fill();
    ctx.strokeStyle = th.blockEdge;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // Rails (angled walls, windmill fence), clipped so fence caps don't spill onto the frame
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.clip();
  for (const r of hole.rails) {
    ctx.strokeStyle = th.shadow;
    ctx.lineWidth = r.t * 2;
    ctx.beginPath();
    ctx.moveTo(r.ax + 0.6, r.ay + 0.9);
    ctx.lineTo(r.bx + 0.6, r.by + 0.9);
    ctx.stroke();
    ctx.strokeStyle = th.rail;
    ctx.beginPath();
    ctx.moveTo(r.ax, r.ay);
    ctx.lineTo(r.bx, r.by);
    ctx.stroke();
  }
  ctx.restore();

  // Bumpers
  hole.bumpers.forEach((b, i) => {
    const flash = state.bumperFlash ? state.bumperFlash[i] || 0 : 0;
    ctx.fillStyle = th.shadow;
    ctx.beginPath();
    ctx.arc(b.x + 0.6, b.y + 0.9, b.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = th.bumper;
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r + (reducedMotion ? 0 : flash * 0.8), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = th.bumperRing;
    ctx.lineWidth = 0.8;
    ctx.globalAlpha = 0.6 + flash * 0.4;
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r * 0.55, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  });

  // Ball trail
  if (!reducedMotion && state.trail && state.trail.length > 1) {
    for (let i = 0; i < state.trail.length; i++) {
      const p = state.trail[i];
      ctx.globalAlpha = (i / state.trail.length) * 0.25;
      ctx.fillStyle = th.ball;
      ctx.beginPath();
      ctx.arc(p.x, p.y, BALL_R * (0.5 + (0.5 * i) / state.trail.length), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // Ball
  if (world && !world.ball.sunk) {
    const b = world.ball;
    let r = BALL_R;
    if (b.sinking > 0) r = BALL_R * Math.max(0.15, 1 - b.sinking / 0.32);
    ctx.fillStyle = th.shadow;
    ctx.beginPath();
    ctx.arc(b.x + 0.5, b.y + 0.8, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = th.ball;
    ctx.beginPath();
    ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.beginPath();
    ctx.arc(b.x + r * 0.25, b.y + r * 0.25, r * 0.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = th.ball;
    ctx.beginPath();
    ctx.arc(b.x - r * 0.15, b.y - r * 0.15, r * 0.7, 0, Math.PI * 2);
    ctx.fill();
  }

  // Windmill on top (ball rolls under the roof through the tunnel)
  if (hole.windmill) drawWindmill(ctx, hole.windmill, t, th, reducedMotion);

  // Flag (on top so it stays visible)
  const fx = hole.cup.x;
  const fy = hole.cup.y;
  const near = world && Math.hypot(world.ball.x - fx, world.ball.y - fy) < 14;
  ctx.globalAlpha = near ? 0.35 : 1;
  ctx.strokeStyle = th.pole;
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  ctx.moveTo(fx, fy);
  ctx.lineTo(fx, fy - 13);
  ctx.stroke();
  ctx.fillStyle = th.flag;
  const wave = reducedMotion ? 0 : Math.sin(t * 3) * 0.8;
  ctx.beginPath();
  ctx.moveTo(fx, fy - 13);
  ctx.quadraticCurveTo(fx + 4, fy - 12.5 + wave, fx + 8, fy - 11);
  ctx.lineTo(fx, fy - 8.5);
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = 1;

  // Particles (splash rings, sparkles)
  if (state.particles) {
    for (const p of state.particles) {
      const k = p.age / p.life;
      ctx.globalAlpha = Math.max(0, 1 - k);
      if (p.kind === 'ring') {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1 + k * p.size, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (1 - k * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  // Aim: pull band behind the ball, dotted aim line ahead, power ring around it.
  if (aim && aim.active && aim.power > 0 && world) {
    const b = world.ball;
    const p = aim.power;
    const col = powerColor(p);
    const dx = Math.cos(aim.angle);
    const dy = Math.sin(aim.angle);
    const back = 6 + p * 22;
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(b.x - dx * back, b.y - dy * back);
    ctx.stroke();

    const len = 10 + p * 48;
    ctx.fillStyle = col;
    for (let d = BALL_R + 3; d < len; d += 3.2) {
      const a = 1 - (d / len) * 0.7;
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.arc(b.x + dx * d, b.y + dy * d, 0.75, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // arrow head
    const hx = b.x + dx * len;
    const hy = b.y + dy * len;
    ctx.beginPath();
    ctx.moveTo(hx + dx * 2.6, hy + dy * 2.6);
    ctx.lineTo(hx - dy * 1.8, hy + dx * 1.8);
    ctx.lineTo(hx + dy * 1.8, hy - dx * 1.8);
    ctx.closePath();
    ctx.fill();

    // power ring
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(b.x, b.y, BALL_R + 3.4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = col;
    ctx.beginPath();
    ctx.arc(b.x, b.y, BALL_R + 3.4, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2);
    ctx.stroke();
  } else if (state.showHint && world && !world.ball.moving && !reducedMotion) {
    // gentle pulse around the ball when it's ready to putt
    const b = world.ball;
    const k = (Math.sin(t * 3) + 1) / 2;
    ctx.strokeStyle = 'rgba(255,255,255,' + (0.25 + 0.35 * k) + ')';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.arc(b.x, b.y, BALL_R + 2.5 + k * 1.5, 0, Math.PI * 2);
    ctx.stroke();
  }
}
