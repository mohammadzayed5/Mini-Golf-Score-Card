// Game engine: owns the canvas, input, one requestAnimationFrame loop and a
// fixed-timestep physics accumulator. Talks to React only through onEvent().

import { createWorld, stepWorld, shoot, FIXED_DT, MAX_SPEED } from './physics.js';
import { renderGame, computeView, screenToWorld, DEFAULT_THEME } from './render.js';

export const MAX_STROKES = 6;
export const MAXED_SCORE = 7;

const THEME_VARS = {
  bg: '--dg-bg',
  turf: '--dg-turf',
  turfStripe: '--dg-turf-stripe',
  frame: '--dg-frame',
  frameEdge: '--dg-frame-edge',
  block: '--dg-block',
  blockEdge: '--dg-block-edge',
  rail: '--dg-rail',
  sand: '--dg-sand',
  sandDot: '--dg-sand-dot',
  water: '--dg-water',
  waterLine: '--dg-water-line',
  bumper: '--dg-bumper',
  house: '--dg-house',
  roof: '--dg-roof',
  shadow: '--dg-shadow',
  tee: '--dg-tee',
};

function readTheme(el) {
  const cs = getComputedStyle(el);
  const th = { ...DEFAULT_THEME };
  for (const [k, v] of Object.entries(THEME_VARS)) {
    const val = cs.getPropertyValue(v).trim();
    if (val) th[k] = val;
  }
  return th;
}

/**
 * createGame(canvas, { onEvent, reducedMotion })
 * Events: { type: 'shot'|'water'|'lipout'|'bumper'|'wall'|'blade'|'sunk'|'maxed'|'ready', strokes, score? }
 */
export function createGame(canvas, opts = {}) {
  const ctx = canvas.getContext('2d');
  const onEvent = opts.onEvent || (() => {});
  let reducedMotion = !!opts.reducedMotion;
  let theme = readTheme(canvas);
  let view = computeView(1, 1, 1);
  let hole = null;
  let world = null;
  let strokes = 0;
  let status = 'idle'; // idle | aim | rolling | sinking | done
  let acc = 0;
  let last = 0;
  let raf = 0;
  let destroyed = false;
  const aim = { active: false, pointerId: null, sx: 0, sy: 0, angle: -Math.PI / 2, power: 0, keyboard: false };
  let trail = [];
  let particles = [];
  let bumperFlash = [];

  // ---------- sizing ----------
  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    view = computeView(w, h, dpr);
  }
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(canvas);
  window.addEventListener('resize', resize);
  const dprQuery = () => resize();
  // devicePixelRatio changes (zoom / moving windows between screens)
  let mq = null;
  const watchDpr = () => {
    if (mq) mq.removeEventListener('change', onDprChange);
    mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    mq.addEventListener('change', onDprChange);
  };
  function onDprChange() {
    dprQuery();
    watchDpr();
  }
  watchDpr();
  const schemeMq = window.matchMedia('(prefers-color-scheme: dark)');
  const onScheme = () => {
    theme = readTheme(canvas);
  };
  schemeMq.addEventListener('change', onScheme);
  resize();

  // ---------- input ----------
  function maxDragPx() {
    return Math.max(110, Math.min(260, Math.min(view.cssW, view.cssH) * 0.4));
  }

  function localPoint(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onPointerDown(e) {
    if (status !== 'aim' || aim.active) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const p = localPoint(e);
    aim.active = true;
    aim.keyboard = false;
    aim.pointerId = e.pointerId;
    aim.sx = p.x;
    aim.sy = p.y;
    aim.power = 0;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }

  function onPointerMove(e) {
    if (!aim.active || aim.keyboard || e.pointerId !== aim.pointerId) return;
    e.preventDefault();
    const p = localPoint(e);
    // Slingshot: pull back from the ball, the shot goes the other way.
    const dx = aim.sx - p.x;
    const dy = aim.sy - p.y;
    const len = Math.hypot(dx, dy);
    if (len < 8) {
      aim.power = 0;
      return;
    }
    aim.angle = Math.atan2(dy, dx);
    aim.power = Math.min(1, (len - 8) / maxDragPx());
  }

  function onPointerUp(e) {
    if (!aim.active || aim.keyboard || e.pointerId !== aim.pointerId) return;
    e.preventDefault();
    const power = aim.power;
    aim.active = false;
    aim.pointerId = null;
    if (power > 0.03) takeShot(aim.angle, power);
    aim.power = 0;
  }

  function onPointerCancel(e) {
    if (e.pointerId !== aim.pointerId) return;
    aim.active = false;
    aim.pointerId = null;
    aim.power = 0;
  }

  // iOS: make sure a drag on the canvas never scrolls / bounces the page.
  const stopTouch = (e) => {
    if (e.cancelable) e.preventDefault();
  };

  function onKeyDown(e) {
    if (status !== 'aim') return;
    const step = e.shiftKey ? 0.15 : 0.05;
    let handled = true;
    if (e.key === 'ArrowLeft') aim.angle -= step;
    else if (e.key === 'ArrowRight') aim.angle += step;
    else if (e.key === 'ArrowUp') aim.power = Math.min(1, (aim.keyboard ? aim.power : 0.3) + 0.05);
    else if (e.key === 'ArrowDown') aim.power = Math.max(0.05, (aim.keyboard ? aim.power : 0.3) - 0.05);
    else if (e.key === ' ' || e.key === 'Enter') {
      if (aim.keyboard && aim.power > 0) {
        const p = aim.power;
        aim.active = false;
        aim.keyboard = false;
        takeShot(aim.angle, p);
        aim.power = 0;
      } else handled = false;
    } else if (e.key === 'Escape') {
      aim.active = false;
      aim.keyboard = false;
      aim.power = 0;
    } else handled = false;
    if (handled) {
      e.preventDefault();
      if (e.key.startsWith('Arrow')) {
        aim.active = true;
        aim.keyboard = true;
        if (!aim.power) aim.power = 0.3;
      }
    }
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('lostpointercapture', onPointerCancel);
  canvas.addEventListener('touchstart', stopTouch, { passive: false });
  canvas.addEventListener('touchmove', stopTouch, { passive: false });
  canvas.addEventListener('keydown', onKeyDown);

  // ---------- game flow ----------
  function takeShot(angle, power) {
    if (status !== 'aim') return;
    strokes += 1;
    const speed = MAX_SPEED * Math.pow(power, 1.3);
    shoot(world, angle, Math.max(6, speed));
    status = 'rolling';
    trail = [];
    onEvent({ type: 'shot', strokes, power });
  }

  function spawn(kind, x, y, color, n, size, life) {
    if (reducedMotion) return;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      particles.push({
        kind,
        x,
        y,
        vx: kind === 'ring' ? 0 : Math.cos(a) * (10 + (i % 3) * 6),
        vy: kind === 'ring' ? 0 : Math.sin(a) * (10 + (i % 3) * 6),
        size: kind === 'ring' ? size * (1 + i * 0.6) : size,
        life: life + i * 0.08,
        age: 0,
        color,
      });
    }
  }

  function handleEvents(events) {
    for (const ev of events) {
      if (ev.type === 'water') {
        strokes += 1;
        spawn('ring', ev.x, ev.y, theme.waterLine || '#8cc8f5', 3, 6, 0.7);
        onEvent({ type: 'water', strokes });
      } else if (ev.type === 'bumper') {
        bumperFlash[ev.index] = 1;
        onEvent({ type: 'bumper', strokes });
      } else if (ev.type === 'lipout') {
        onEvent({ type: 'lipout', strokes });
      } else if (ev.type === 'blade') {
        onEvent({ type: 'blade', strokes });
      } else if (ev.type === 'wall') {
        onEvent({ type: 'wall', strokes, speed: ev.speed });
      } else if (ev.type === 'sinkStart') {
        status = 'sinking';
      } else if (ev.type === 'sunk') {
        status = 'done';
        spawn('dot', hole.cup.x, hole.cup.y, '#7cf7c1', 10, 0.8, 0.6);
        spawn('ring', hole.cup.x, hole.cup.y, '#ffffff', 2, 7, 0.6);
        onEvent({ type: 'sunk', strokes, score: strokes });
      } else if (ev.type === 'stop') {
        if (status === 'rolling') {
          if (strokes >= MAX_STROKES) {
            status = 'done';
            onEvent({ type: 'maxed', strokes, score: MAXED_SCORE });
          } else {
            status = 'aim';
            onEvent({ type: 'ready', strokes });
          }
        }
      }
    }
  }

  function update(dt) {
    if (!world) return;
    const events = stepWorld(world, dt);
    if (events.length) handleEvents(events);
    for (let i = 0; i < bumperFlash.length; i++) if (bumperFlash[i]) bumperFlash[i] = Math.max(0, bumperFlash[i] - dt * 4);
    for (const p of particles) {
      p.age += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    if (particles.length) particles = particles.filter((p) => p.age < p.life);
  }

  let trailTick = 0;
  function frame(ts) {
    if (destroyed) return;
    raf = requestAnimationFrame(frame);
    if (!last) last = ts;
    let dt = (ts - last) / 1000;
    last = ts;
    if (dt > 0.1) dt = 0.1; // tab was hidden / long frame: don't spiral
    acc += dt;
    let steps = 0;
    while (acc >= FIXED_DT && steps < 60) {
      update(FIXED_DT);
      acc -= FIXED_DT;
      steps++;
    }
    if (world && world.ball.moving) {
      trailTick += dt;
      if (trailTick > 1 / 60) {
        trailTick = 0;
        trail.push({ x: world.ball.x, y: world.ball.y });
        if (trail.length > 10) trail.shift();
      }
    } else if (trail.length) trail = [];
    renderGame(ctx, {
      hole,
      world,
      view,
      theme,
      aim,
      trail,
      particles,
      bumperFlash,
      reducedMotion,
      showHint: status === 'aim' && strokes === 0,
    });
  }
  raf = requestAnimationFrame(frame);

  const onVisibility = () => {
    last = 0; // resume cleanly after being backgrounded
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    loadHole(h, startStrokes = 0) {
      hole = h;
      world = createWorld(h);
      strokes = startStrokes;
      status = 'aim';
      aim.active = false;
      aim.power = 0;
      aim.angle = Math.atan2(h.cup.y - h.tee.y, h.cup.x - h.tee.x);
      trail = [];
      particles = [];
      bumperFlash = h.bumpers.map(() => 0);
      acc = 0;
      resize();
    },
    setReducedMotion(v) {
      reducedMotion = !!v;
    },
    refreshTheme() {
      theme = readTheme(canvas);
    },
    getStrokes: () => strokes,
    getStatus: () => status,
    /** test hook: fire a shot programmatically */
    debugShoot(angle, power) {
      takeShot(angle, power);
    },
    debugState: () => ({ hole, world, strokes, status, view }),
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      if (ro) ro.disconnect();
      window.removeEventListener('resize', resize);
      if (mq) mq.removeEventListener('change', onDprChange);
      schemeMq.removeEventListener('change', onScheme);
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('lostpointercapture', onPointerCancel);
      canvas.removeEventListener('touchstart', stopTouch);
      canvas.removeEventListener('touchmove', stopTouch);
      canvas.removeEventListener('keydown', onKeyDown);
    },
  };
}

export { screenToWorld };
