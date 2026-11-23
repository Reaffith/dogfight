const GRID = 100; // world px between grid lines

/** Small seeded PRNG (mulberry32): the starfield is the same on every load. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Module scope runs once, however many files import draw.js: the stars are generated once.
const STARS = (() => {
  const rand = mulberry32(2026);
  return Array.from({ length: 260 }, () => ({
    x: rand(),
    y: rand(),
    size: rand() < 0.85 ? 1.5 : 2.5,
    alpha: 0.25 + rand() * 0.6,
  }));
})();

/** Background, grid and stars in world coordinates (the caller has applied the arena transform). */
export function drawArena(ctx, arena) {
  ctx.fillStyle = "#0b1020";
  ctx.fillRect(0, 0, arena.width, arena.height);

  ctx.strokeStyle = "rgba(120, 150, 255, 0.10)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = GRID; x < arena.width; x += GRID) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, arena.height);
  }
  for (let y = GRID; y < arena.height; y += GRID) {
    ctx.moveTo(0, y);
    ctx.lineTo(arena.width, y);
  }
  ctx.stroke();

  for (const s of STARS) {
    ctx.fillStyle = `rgba(220, 230, 255, ${s.alpha})`;
    ctx.fillRect(s.x * arena.width, s.y * arena.height, s.size, s.size);
  }

  ctx.strokeStyle = "rgba(127, 179, 255, 0.45)";
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, arena.width - 2, arena.height - 2);
}

/** The hull is drawn at the origin pointing along +x; translate/rotate place it in the world. */
function drawHull(ctx, ship, time) {
  if (ship.thrust) {
    const flicker = 14 + 6 * Math.sin(time * 0.045) + 3 * Math.sin(time * 0.11);
    ctx.fillStyle = "#ffb347";
    ctx.beginPath();
    ctx.moveTo(-9, -5);
    ctx.lineTo(-9 - flicker, 0);
    ctx.lineTo(-9, 5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#fff1b8";
    ctx.beginPath();
    ctx.moveTo(-9, -2.5);
    ctx.lineTo(-9 - flicker * 0.5, 0);
    ctx.lineTo(-9, 2.5);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = "#d8e6ff";
  ctx.strokeStyle = "#7fb3ff";
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(20, 0);
  ctx.lineTo(-12, -12);
  ctx.lineTo(-6, 0);
  ctx.lineTo(-12, 12);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#2d6cdf";
  ctx.beginPath();
  ctx.ellipse(4, 0, 5, 3, 0, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Draws the ship; near an edge it is also drawn on the opposite side, so on a torus it slides
 * through the seam instead of popping from one edge to the other.
 */
export function drawShip(ctx, ship, arena, radius, time) {
  const xs = [ship.x];
  const ys = [ship.y];
  if (ship.x < radius * 2) xs.push(ship.x + arena.width);
  if (ship.x > arena.width - radius * 2) xs.push(ship.x - arena.width);
  if (ship.y < radius * 2) ys.push(ship.y + arena.height);
  if (ship.y > arena.height - radius * 2) ys.push(ship.y - arena.height);
  for (const x of xs) {
    for (const y of ys) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ship.angle);
      drawHull(ctx, ship, time);
      ctx.restore();
    }
  }
}

/** HUD in CSS pixels (the caller has reset the arena transform). */
export function drawHud(ctx, stats, extra = []) {
  const lines = [
    `steps/s   ${stats.stepsPerSecond.toFixed(1)}`,
    `frames/s  ${stats.framesPerSecond.toFixed(1)}`,
    `frame     ${stats.frameMs.toFixed(1)} ms  (worst/1 s ${stats.frameMsWorst.toFixed(1)} ms)`,
    `work      ${stats.workMs.toFixed(2)} ms`,
    `loop      ${stats.scheduler === "raf" ? "rAF" : "setInterval"} · ${stats.timestep} step`,
    ...extra,
  ];
  ctx.font = "13px ui-monospace, Consolas, 'DejaVu Sans Mono', monospace";
  ctx.textBaseline = "top";
  const w = 16 + Math.max(...lines.map((l) => ctx.measureText(l).width));
  const h = 12 + lines.length * 18;
  ctx.fillStyle = "rgba(5, 7, 13, 0.72)";
  ctx.fillRect(10, 10, w, h);
  ctx.fillStyle = "#cfe0ff";
  lines.forEach((l, i) => {
    ctx.fillText(l, 18, 17 + i * 18);
  });
}

/** Controls hint at the bottom centre. */
export function drawHelp(ctx, view) {
  const text = "← → turn   ↑ thrust   ↓ brake   P pause   H hide HUD";
  ctx.font = "13px ui-monospace, Consolas, 'DejaVu Sans Mono', monospace";
  ctx.textBaseline = "bottom";
  ctx.fillStyle = "rgba(207, 224, 255, 0.55)";
  const w = ctx.measureText(text).width;
  ctx.fillText(text, (view.width - w) / 2, view.height - 12);
}

/**
 * Frame-time strip: the last N frame intervals as bars, a line at the 16.7 ms budget, red bars for
 * frames that took noticeably longer (> 20 ms).
 */
export function drawFrameGraph(ctx, view, samples, head, { width = 240, height = 64 } = {}) {
  const x0 = view.width - width - 10;
  const y0 = 10;
  const maxMs = 50;
  const n = samples.length;
  const barW = width / n;
  ctx.fillStyle = "rgba(5, 7, 13, 0.72)";
  ctx.fillRect(x0, y0, width, height);
  for (let i = 0; i < n; i++) {
    const ms = samples[(head + i) % n];
    if (ms <= 0) continue;
    const h = (Math.min(ms, maxMs) / maxMs) * height;
    ctx.fillStyle = ms > 20 ? "#ff5b5b" : "#59d98e";
    ctx.fillRect(x0 + i * barW, y0 + height - h, Math.max(1, barW - 0.5), h);
  }
  const budgetY = y0 + height - (16.7 / maxMs) * height;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.5)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x0, budgetY);
  ctx.lineTo(x0 + width, budgetY);
  ctx.stroke();
  ctx.font = "11px ui-monospace, Consolas, 'DejaVu Sans Mono', monospace";
  ctx.fillStyle = "#cfe0ff";
  ctx.textBaseline = "top";
  ctx.fillText(`frame time, last ${n} (0–${maxMs} ms)`, x0 + 4, y0 + height + 3);
}
