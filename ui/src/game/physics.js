// Ball physics. Pure functions over plain objects; no DOM, no React.
// World units: the course is W x H (100 x 160). Velocities are units/second.
// stepWorld() is always called with the same fixed dt, so the result does
// not depend on the display refresh rate.

import { closestOnSegment, pointInShape } from './geom.js';

export const W = 100;
export const H = 160;
export const BALL_R = 2;
export const CUP_R = 3.4;
export const FIXED_DT = 1 / 240;
export const MAX_SPEED = 235;

const GRASS_A = 52; // constant rolling resistance (u/s^2)
const GRASS_K = 0.55; // speed-proportional drag (1/s)
const SAND_A = 230;
const SAND_K = 2.6;
const STOP_SPEED = 1.6;
const WALL_E = 0.72; // restitution
const WALL_TANGENT_KEEP = 0.97;
const BUMPER_E = 1.0;
const BUMPER_KICK = 28;
const CUP_CAPTURE_SPEED = 72;
const CUP_PULL = 650;
const CUP_RIM_DRAG = 3.2;
const SINK_TIME = 0.32;
const MAX_ROLL_TIME = 14;

export const WINDMILL_BLOCK_HALF_ANGLE = 0.27; // radians either side of "blade down"

export function createWorld(hole) {
  return {
    hole,
    time: 0,
    ball: {
      x: hole.tee.x,
      y: hole.tee.y,
      vx: 0,
      vy: 0,
      moving: false,
      sinking: 0, // > 0 while dropping into the cup (seconds elapsed)
      sunk: false,
      overCup: false,
      rollTime: 0,
      inSand: false,
    },
    lastRest: { x: hole.tee.x, y: hole.tee.y },
  };
}

export function windmillAngle(wm, time) {
  return wm.phase + wm.speed * time;
}

/** Is a blade currently covering the tunnel mouth? */
export function windmillBlocked(wm, time) {
  const a = windmillAngle(wm, time);
  const target = Math.PI / 2; // blade pointing down (+y), towards the tee
  for (let k = 0; k < 4; k++) {
    let d = (a + (k * Math.PI) / 2 - target) % (Math.PI * 2);
    if (d < -Math.PI) d += Math.PI * 2;
    if (d > Math.PI) d -= Math.PI * 2;
    if (Math.abs(d) < WINDMILL_BLOCK_HALF_ANGLE) return true;
  }
  return false;
}

export function windmillGate(wm) {
  const y = wm.cy + wm.houseH / 2;
  return { ax: wm.cx - wm.tunnelW / 2, ay: y, bx: wm.cx + wm.tunnelW / 2, by: y, t: 0.6 };
}

export function shoot(world, angle, speed) {
  const b = world.ball;
  world.lastRest = { x: b.x, y: b.y };
  b.vx = Math.cos(angle) * speed;
  b.vy = Math.sin(angle) * speed;
  b.moving = true;
  b.rollTime = 0;
  b.overCup = false;
}

/** Resolve ball vs a capsule segment. Returns impact speed (>0) when it hit. */
function collideSegment(b, s, restitution) {
  const q = closestOnSegment(b.x, b.y, s.ax, s.ay, s.bx, s.by);
  let dx = b.x - q.x;
  let dy = b.y - q.y;
  const minD = BALL_R + (s.t || 0);
  const d2 = dx * dx + dy * dy;
  if (d2 >= minD * minD) return 0;
  let d = Math.sqrt(d2);
  if (d < 1e-6) {
    // Dead centre on the line: push back against the direction of travel.
    const sp = Math.hypot(b.vx, b.vy) || 1;
    dx = -b.vx / sp;
    dy = -b.vy / sp;
    d = 1;
  }
  const nx = dx / d;
  const ny = dy / d;
  b.x = q.x + nx * minD;
  b.y = q.y + ny * minD;
  const vn = b.vx * nx + b.vy * ny;
  if (vn >= 0) return 0;
  const tx = b.vx - vn * nx;
  const ty = b.vy - vn * ny;
  b.vx = tx * WALL_TANGENT_KEEP - vn * restitution * nx;
  b.vy = ty * WALL_TANGENT_KEEP - vn * restitution * ny;
  return -vn;
}

function collideBumper(b, bp) {
  let dx = b.x - bp.x;
  let dy = b.y - bp.y;
  const minD = BALL_R + bp.r;
  const d2 = dx * dx + dy * dy;
  if (d2 >= minD * minD) return false;
  const d = Math.sqrt(d2) || 1;
  const nx = dx / d;
  const ny = dy / d;
  b.x = bp.x + nx * minD;
  b.y = bp.y + ny * minD;
  const vn = b.vx * nx + b.vy * ny;
  if (vn >= 0) return false;
  b.vx -= (1 + BUMPER_E) * vn * nx;
  b.vy -= (1 + BUMPER_E) * vn * ny;
  b.vx += nx * BUMPER_KICK;
  b.vy += ny * BUMPER_KICK;
  const sp = Math.hypot(b.vx, b.vy);
  if (sp > MAX_SPEED) {
    b.vx *= MAX_SPEED / sp;
    b.vy *= MAX_SPEED / sp;
  }
  return true;
}

/**
 * Advance one fixed step. Returns an array of events:
 * { type: 'wall'|'bumper'|'water'|'lipout'|'sinkStart'|'sunk'|'stop', ... }
 */
export function stepWorld(world, dt = FIXED_DT) {
  const events = [];
  const { hole, ball: b } = world;
  world.time += dt;

  if (b.sinking > 0) {
    b.sinking += dt;
    const k = Math.min(1, dt * 18);
    b.x += (hole.cup.x - b.x) * k;
    b.y += (hole.cup.y - b.y) * k;
    if (b.sinking >= SINK_TIME && !b.sunk) {
      b.sunk = true;
      events.push({ type: 'sunk' });
    }
    return events;
  }
  if (!b.moving) return events;

  b.rollTime += dt;

  // Rolling friction (sand is much heavier).
  b.inSand = hole.sand.some((s) => pointInShape(b.x, b.y, s));
  const a = b.inSand ? SAND_A : GRASS_A;
  const k = b.inSand ? SAND_K : GRASS_K;
  let sp = Math.hypot(b.vx, b.vy);
  const ns = sp - (a + k * sp) * dt;
  if (ns <= STOP_SPEED || b.rollTime > MAX_ROLL_TIME) {
    b.vx = 0;
    b.vy = 0;
    sp = 0;
  } else {
    b.vx *= ns / sp;
    b.vy *= ns / sp;
    sp = ns;
  }

  b.x += b.vx * dt;
  b.y += b.vy * dt;

  // Static walls (outer frame, blocks, rails, windmill house).
  for (const s of hole.walls) {
    const hit = collideSegment(b, s, WALL_E);
    if (hit > 25) events.push({ type: 'wall', speed: hit });
  }
  for (let i = 0; i < hole.bumpers.length; i++) {
    if (collideBumper(b, hole.bumpers[i])) events.push({ type: 'bumper', index: i });
  }
  if (hole.windmill && windmillBlocked(hole.windmill, world.time)) {
    const hit = collideSegment(b, windmillGate(hole.windmill), 0.6);
    if (hit > 0) events.push({ type: 'blade', speed: hit });
  }

  // Water: back to where the shot was taken from, +1 stroke (engine adds it).
  if (hole.water.some((w) => pointInShape(b.x, b.y, w))) {
    events.push({ type: 'water', x: b.x, y: b.y });
    b.x = world.lastRest.x;
    b.y = world.lastRest.y;
    b.vx = 0;
    b.vy = 0;
    b.moving = false;
    b.overCup = false;
    events.push({ type: 'stop' });
    return events;
  }

  // Cup: slow enough over it drops; fast balls get pulled around the rim and lip out.
  const cdx = hole.cup.x - b.x;
  const cdy = hole.cup.y - b.y;
  const cd = Math.hypot(cdx, cdy);
  sp = Math.hypot(b.vx, b.vy);
  if (cd < CUP_R) {
    if (sp < CUP_CAPTURE_SPEED) {
      b.sinking = dt;
      b.moving = false;
      b.vx = 0;
      b.vy = 0;
      events.push({ type: 'sinkStart' });
      return events;
    }
    b.overCup = true;
    if (cd > 1e-4) {
      b.vx += (cdx / cd) * CUP_PULL * dt;
      b.vy += (cdy / cd) * CUP_PULL * dt;
    }
    const drag = 1 - CUP_RIM_DRAG * dt;
    b.vx *= drag;
    b.vy *= drag;
  } else if (b.overCup) {
    b.overCup = false;
    events.push({ type: 'lipout' });
  }

  if (sp === 0) {
    b.moving = false;
    events.push({ type: 'stop' });
  }
  return events;
}
