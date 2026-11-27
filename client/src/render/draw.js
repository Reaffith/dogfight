import { lerpAngle, lerpWrapped } from "@dogfight/shared/net/interpolate.js";
import { wrapCoord } from "@dogfight/shared/sim/arena.js";
import { mulberry32 } from "@dogfight/shared/sim/random.js";

const GRID = 100; // world px between grid lines
const FONT = "ui-monospace, Consolas, 'DejaVu Sans Mono', monospace";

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

export const PLAYER_COLORS = {
  p1: { fill: "#d8e6ff", stroke: "#7fb3ff", cockpit: "#2d6cdf" },
  bot: { fill: "#ffd9c2", stroke: "#eb6834", cockpit: "#9c3a12" },
};
const EFFECT_COLORS = { shield: "#5ce1e6", rapid: "#ffd166", homing: "#e36ad6" };
const EFFECT_LETTERS = { shield: "S", rapid: "R", homing: "H" };

/**
 * Draws one frame of a sprite sheet centred at (x, y), rotated by `angle`. Sheets are drawn at
 * `sheet.scale` pixels per world unit, so the frame is scaled back to world size here.
 * Returns false if the sheet or frame is missing (an optional sheet failed to load) — the caller
 * then falls back to vector drawing.
 */
function blit(ctx, sheet, name, x, y, angle = 0, scale = 1) {
  const f = sheet?.frames[name];
  if (!f) return false;
  const k = scale / sheet.scale;
  ctx.save();
  ctx.translate(x, y);
  if (angle) ctx.rotate(angle);
  ctx.drawImage(sheet.image, f.x, f.y, f.w, f.h, (-f.w * k) / 2, (-f.h * k) / 2, f.w * k, f.h * k);
  ctx.restore();
  return true;
}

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

/**
 * Calls `draw(x, y)` at the entity's position and, near an edge, at its copies on the other side:
 * on a torus an object half-way through the seam is visible on both edges.
 */
function drawWrapped(arena, x, y, reach, draw) {
  const xs = [x];
  const ys = [y];
  if (x < reach) xs.push(x + arena.width);
  if (x > arena.width - reach) xs.push(x - arena.width);
  if (y < reach) ys.push(y + arena.height);
  if (y > arena.height - reach) ys.push(y - arena.height);
  for (const cx of xs) for (const cy of ys) draw(cx, cy);
}

/** The hull is drawn at the origin pointing along +x; translate/rotate place it in the world. */
function drawHull(ctx, thrust, colors, time) {
  if (thrust) {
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
  ctx.fillStyle = colors.fill;
  ctx.strokeStyle = colors.stroke;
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
  ctx.fillStyle = colors.cockpit;
  ctx.beginPath();
  ctx.ellipse(4, 0, 5, 3, 0, 0, Math.PI * 2);
  ctx.fill();
}

function drawShipEntity(ctx, e, x, y, angle, arena, time, sprites) {
  const colors = PLAYER_COLORS[e.playerId] ?? PLAYER_COLORS.p1;
  const blink = e.invulnerable > 0 && Math.floor(time / 90) % 2 === 0;
  const frame = `ship-${e.playerId in PLAYER_COLORS ? e.playerId : "p1"}${e.thrust ? "-thrust" : ""}`;
  drawWrapped(arena, x, y, 40, (cx, cy) => {
    ctx.save();
    ctx.translate(cx, cy);
    if (e.effects?.has("shield")) {
      ctx.strokeStyle = EFFECT_COLORS.shield;
      ctx.globalAlpha = 0.5 + 0.3 * Math.sin(time * 0.01);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, e.radius + 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (blink) ctx.globalAlpha = 0.35;
    if (!blit(ctx, sprites?.ships, frame, 0, 0, angle)) {
      ctx.rotate(angle);
      drawHull(ctx, e.thrust, colors, time);
    }
    ctx.restore();
  });
}

function drawBullet(ctx, e, x, y, angle, arena, sprites) {
  const color = e.homing ? EFFECT_COLORS.homing : e.ownerId === "bot" ? "#ff9b6a" : "#fff3b0";
  const frame = e.homing ? "bullet-homing" : e.ownerId === "bot" ? "bullet-bot" : "bullet-p1";
  drawWrapped(arena, x, y, 12, (cx, cy) => {
    if (blit(ctx, sprites?.ships, frame, cx, cy, angle)) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-7, 0);
    ctx.lineTo(3, 0);
    ctx.stroke();
    ctx.restore();
  });
}

// Asteroid outlines are generated once per asteroid from its shape seed; the cache forgets an
// asteroid as soon as nothing else references it (WeakMap keys don't keep objects alive).
const outlines = new WeakMap();
function outlineOf(e) {
  let pts = outlines.get(e);
  if (!pts) {
    const rand = mulberry32(e.shape);
    const n = 9 + Math.floor(rand() * 4);
    pts = Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      const r = e.radius * (0.78 + rand() * 0.3);
      return [Math.cos(a) * r, Math.sin(a) * r];
    });
    outlines.set(e, pts);
  }
  return pts;
}

function drawAsteroid(ctx, e, x, y, angle, arena, sprites) {
  const frame = `rock-${e.size}-${e.shape % 4}${e.homing ? "-hunter" : ""}`;
  if (sprites?.rocks?.frames[frame]) {
    drawWrapped(arena, x, y, e.radius + 4, (cx, cy) =>
      blit(ctx, sprites.rocks, frame, cx, cy, angle),
    );
    return;
  }
  const pts = outlineOf(e);
  drawWrapped(arena, x, y, e.radius + 4, (cx, cy) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.fillStyle = "#2a2f3d";
    ctx.strokeStyle = e.homing ? "#ff6b6b" : "#9aa3b5";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const [px, py] of pts.slice(1)) ctx.lineTo(px, py);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  });
}

function drawPickup(ctx, e, x, y, _angle, arena, time, sprites) {
  const effect = e.pickup.effect;
  if (e.ttl < 3 && Math.floor(time / 150) % 2 === 0) return; // about to vanish
  const pulse = 1 + 0.12 * Math.sin(time * 0.006);
  drawWrapped(arena, x, y, e.radius + 6, (cx, cy) => {
    if (blit(ctx, sprites?.ships, `pickup-${effect}`, cx, cy, 0, pulse)) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(pulse, pulse);
    ctx.fillStyle = "rgba(11, 16, 32, 0.85)";
    ctx.strokeStyle = EFFECT_COLORS[effect];
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(0, 0, e.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = EFFECT_COLORS[effect];
    ctx.font = `bold 15px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(EFFECT_LETTERS[effect], 0, 1);
    ctx.restore();
  });
}

function drawExplosion(ctx, e, arena, sprites) {
  const hot = e.tint === "ship";
  const fx = sprites?.fx;
  for (const p of e.particles) {
    if (p.life <= 0) continue;
    const a = Math.min(1, p.life / (e.duration * 0.6));
    if (fx) {
      ctx.globalAlpha = a;
      blit(
        ctx,
        fx,
        hot ? "spark" : "dust",
        wrapCoord(p.x, arena.width),
        wrapCoord(p.y, arena.height),
        0,
        hot ? 0.9 : 0.7,
      );
      ctx.globalAlpha = 1;
      continue;
    }
    ctx.fillStyle = hot
      ? `rgba(255, ${Math.round(150 + 100 * a)}, ${Math.round(70 * a)}, ${a})`
      : `rgba(170, 178, 195, ${a})`;
    const s = hot ? 3 : 2.5;
    ctx.fillRect(wrapCoord(p.x, arena.width) - s / 2, wrapCoord(p.y, arena.height) - s / 2, s, s);
  }
}

/**
 * Draws every entity at lerp(previous, current, alpha); dispatch by kind, no draw() in sim/.
 * `sprites` are the loaded sheets; any missing sheet falls back to vector drawing.
 */
export function drawEntities(ctx, world, alpha, time, sprites = null) {
  for (const e of world) {
    if (!e.alive && e.kind !== "explosion") continue;
    const x = lerpWrapped(e.prevPos.x, e.pos.x, alpha, world.width);
    const y = lerpWrapped(e.prevPos.y, e.pos.y, alpha, world.height);
    const angle = lerpAngle(e.prevAngle, e.angle, alpha);
    switch (e.kind) {
      case "ship":
        drawShipEntity(ctx, e, x, y, angle, world, time, sprites);
        break;
      case "bullet":
        drawBullet(ctx, e, x, y, angle, world, sprites);
        break;
      case "asteroid":
        drawAsteroid(ctx, e, x, y, angle, world, sprites);
        break;
      case "pickup":
        drawPickup(ctx, e, x, y, angle, world, time, sprites);
        break;
      case "explosion":
        drawExplosion(ctx, e, world, sprites);
        break;
    }
  }
}

function panel(ctx, x, y, lines, colors = []) {
  ctx.font = `13px ${FONT}`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  const w = 16 + Math.max(...lines.map((l) => ctx.measureText(l).width));
  const h = 12 + lines.length * 18;
  ctx.fillStyle = "rgba(5, 7, 13, 0.72)";
  ctx.fillRect(x, y, w, h);
  lines.forEach((l, i) => {
    ctx.fillStyle = colors[i] ?? "#cfe0ff";
    ctx.fillText(l, x + 8, y + 7 + i * 18);
  });
  return { w, h };
}

/** Loop statistics, top-left, in CSS pixels (the caller has reset the arena transform). */
export function drawHud(ctx, stats, extra = []) {
  const lines = [
    `steps/s   ${stats.stepsPerSecond.toFixed(1)}`,
    `frames/s  ${stats.framesPerSecond.toFixed(1)}`,
    `frame     ${stats.frameMs.toFixed(1)} ms  (worst/1 s ${stats.frameMsWorst.toFixed(1)} ms)`,
    `work      ${stats.workMs.toFixed(2)} ms`,
    `loop      ${stats.scheduler === "raf" ? "rAF" : "setInterval"} · ${stats.timestep} step`,
    ...extra,
  ];
  panel(ctx, 10, 10, lines);
}

/** Scores, hit points and active effects for every player, top centre. */
export function drawScoreboard(ctx, view, world) {
  const lines = [];
  const colors = [];
  for (const p of world.players.values()) {
    const ship = world.get(p.shipId);
    let status = "respawning…";
    if (ship?.alive) {
      const fx = [...ship.effects].map(([name, left]) => `${name} ${left.toFixed(1)}s`).join(" ");
      status = `hp ${String(ship.hp).padStart(3)}${fx ? `  ${fx}` : ""}`;
    }
    lines.push(
      `${p.name.padEnd(4)} ${String(p.score).padStart(5)}  K${p.kills} D${p.deaths}  ${status}`,
    );
    colors.push(PLAYER_COLORS[p.id]?.stroke ?? "#cfe0ff");
  }
  ctx.font = `13px ${FONT}`;
  const w = 16 + Math.max(...lines.map((l) => ctx.measureText(l).width));
  panel(ctx, (view.width - w) / 2, 10, lines, colors);
}

/** Last few events ("You destroyed Bot +200"), bottom-left. */
export function drawFeed(ctx, view, feed) {
  if (!feed.length) return;
  ctx.font = `13px ${FONT}`;
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";
  feed.forEach((item, i) => {
    ctx.fillStyle = `rgba(207, 224, 255, ${Math.max(0.25, 1 - item.age / 4)})`;
    ctx.fillText(item.text, 14, view.height - 40 - (feed.length - 1 - i) * 18);
  });
}

/** "+50" over the place that earned it, rising and fading (world coordinates). */
export function drawPopups(ctx, popups) {
  ctx.font = `bold 16px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const p of popups) {
    const a = Math.max(0, 1 - p.age / 1.2);
    ctx.fillStyle = p.player === "bot" ? `rgba(235, 104, 52, ${a})` : `rgba(255, 241, 184, ${a})`;
    ctx.fillText(p.text, p.x, p.y - 20 - p.age * 30);
  }
}

export const HELP = {
  offline: "← → turn   ↑ thrust   ↓ brake   Space fire   P pause   M mute   H hide HUD   Esc lobby",
  online:
    "← → turn   ↑ thrust   ↓ brake   Space fire   Enter chat   1 2 3 netcode   [ ] delay   L lag   N netgraph   Esc lobby",
};

/** Controls hint at the bottom centre. */
export function drawHelp(ctx, view, text = HELP.offline) {
  ctx.font = `13px ${FONT}`;
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";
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
  ctx.font = `11px ${FONT}`;
  ctx.fillStyle = "#cfe0ff";
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillText(`frame time, last ${n} (0–${maxMs} ms)`, x0 + 4, y0 + height + 3);
}
