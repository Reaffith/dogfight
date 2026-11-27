import { assertNever } from "@dogfight/shared/ids.ts";
import { lerpAngle, lerpWrapped } from "@dogfight/shared/net/interpolate.ts";
import { type ArenaSize, wrapCoord } from "@dogfight/shared/sim/arena.ts";
import type { EffectName } from "@dogfight/shared/sim/pickup.ts";
import { mulberry32 } from "@dogfight/shared/sim/random.ts";
import type { SpriteSheet, Sprites } from "../assets/assets.ts";
import type { LoopStats } from "../loop.ts";
import type { Popup } from "../ui/hud.ts";
import type {
  Drawable,
  PlayerView,
  RenderAsteroid,
  RenderBullet,
  RenderEntity,
  RenderExplosion,
  RenderPickup,
  RenderShip,
} from "../view.ts";
import type { View } from "./canvas.ts";

type Ctx = CanvasRenderingContext2D;

const GRID = 100; // world px between grid lines
const FONT = "ui-monospace, Consolas, 'DejaVu Sans Mono', monospace";

// Module scope runs once, however many files import draw.ts: the stars are generated once — and
// (Lab 7) their colour strings with them: building 260 `rgba(…)` strings every frame was the top
// allocator of the whole game (38 % of everything allocated in a 30-s profile).
const STARS = (() => {
  const rand = mulberry32(2026);
  return Array.from({ length: 260 }, () => {
    const x = rand();
    const y = rand();
    const size = rand() < 0.85 ? 1.5 : 2.5;
    const alpha = 0.25 + rand() * 0.6;
    return { x, y, size, style: `rgba(220, 230, 255, ${alpha})` };
  });
})();

interface ShipColors {
  readonly fill: string;
  readonly stroke: string;
  readonly cockpit: string;
}
export const PLAYER_COLORS: Readonly<Record<"p1" | "bot", ShipColors>> = {
  p1: { fill: "#d8e6ff", stroke: "#7fb3ff", cockpit: "#2d6cdf" },
  bot: { fill: "#ffd9c2", stroke: "#eb6834", cockpit: "#9c3a12" },
};
/** "p1" is the local player (blue); every other player is "them" (orange). */
const colorKey = (id: string | null): "p1" | "bot" => (id === "p1" ? "p1" : "bot");
const EFFECT_COLORS: Readonly<Record<EffectName, string>> = {
  shield: "#5ce1e6",
  rapid: "#ffd166",
  homing: "#e36ad6",
};
const EFFECT_LETTERS: Readonly<Record<EffectName, string>> = {
  shield: "S",
  rapid: "R",
  homing: "H",
};

/**
 * Draws one frame of a sprite sheet centred at (x, y), rotated by `angle`. Sheets are drawn at
 * `sheet.scale` pixels per world unit, so the frame is scaled back to world size here.
 * Returns false if the sheet or frame is missing (an optional sheet failed to load) — the caller
 * then falls back to vector drawing.
 */
function blit(
  ctx: Ctx,
  sheet: SpriteSheet | null | undefined,
  name: string,
  x: number,
  y: number,
  angle = 0,
  scale = 1,
): boolean {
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

/** Background, grid and stars in world coordinates, drawn with vector calls. */
function paintArena(ctx: Ctx, arena: ArenaSize): void {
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
    ctx.fillStyle = s.style;
    ctx.fillRect(s.x * arena.width, s.y * arena.height, s.size, s.size);
  }

  ctx.strokeStyle = "rgba(127, 179, 255, 0.45)";
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, arena.width - 2, arena.height - 2);
}

let backdrop: { canvas: HTMLCanvasElement; key: string } | null = null;

/**
 * The background never changes during a match (Lab 7): it is painted once into an off-screen canvas
 * at the screen's resolution (`pixelScale` = arena-to-device scale) and copied with one drawImage
 * per frame. Repainted only when the arena or the scale changes (a resize, another monitor).
 */
export function drawArena(ctx: Ctx, arena: ArenaSize, pixelScale = 1): void {
  const key = `${arena.width}x${arena.height}@${pixelScale.toFixed(3)}`;
  if (backdrop?.key !== key) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(arena.width * pixelScale);
    canvas.height = Math.ceil(arena.height * pixelScale);
    const off = canvas.getContext("2d");
    if (!off) {
      paintArena(ctx, arena);
      return;
    }
    off.scale(pixelScale, pixelScale);
    paintArena(off, arena);
    backdrop = { canvas, key };
  }
  ctx.drawImage(backdrop.canvas, 0, 0, arena.width, arena.height);
}

/**
 * Calls `draw(x, y)` at the entity's position and, near an edge, at its copies on the other side:
 * on a torus an object half-way through the seam is visible on both edges.
 */
function drawWrapped(
  arena: ArenaSize,
  x: number,
  y: number,
  reach: number,
  draw: (x: number, y: number) => void,
): void {
  // Lab 7: two small arrays per entity per frame were 5 % of all allocations; offsets instead
  const dx = x < reach ? arena.width : x > arena.width - reach ? -arena.width : 0;
  const dy = y < reach ? arena.height : y > arena.height - reach ? -arena.height : 0;
  draw(x, y);
  if (dy) draw(x, y + dy);
  if (dx) {
    draw(x + dx, y);
    if (dy) draw(x + dx, y + dy);
  }
}

/** The hull is drawn at the origin pointing along +x; translate/rotate place it in the world. */
function drawHull(ctx: Ctx, thrust: boolean, colors: ShipColors, time: number): void {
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

function drawShipEntity(
  ctx: Ctx,
  e: RenderShip,
  x: number,
  y: number,
  angle: number,
  arena: ArenaSize,
  time: number,
  sprites: Sprites | null,
): void {
  const key = colorKey(e.playerId);
  const colors = PLAYER_COLORS[key];
  const blink = e.invulnerable > 0 && Math.floor(time / 90) % 2 === 0;
  const frame = `ship-${key}${e.thrust ? "-thrust" : ""}`;
  drawWrapped(arena, x, y, 40, (cx, cy) => {
    ctx.save();
    ctx.translate(cx, cy);
    if (e.effects.has("shield")) {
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

function drawBullet(
  ctx: Ctx,
  e: RenderBullet,
  x: number,
  y: number,
  angle: number,
  arena: ArenaSize,
  sprites: Sprites | null,
): void {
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
const outlines = new WeakMap<RenderAsteroid, Array<readonly [number, number]>>();
function outlineOf(e: RenderAsteroid): Array<readonly [number, number]> {
  let pts = outlines.get(e);
  if (!pts) {
    const rand = mulberry32(e.shape);
    const n = 9 + Math.floor(rand() * 4);
    pts = Array.from({ length: n }, (_, i): readonly [number, number] => {
      const a = (i / n) * Math.PI * 2;
      const r = e.radius * (0.78 + rand() * 0.3);
      return [Math.cos(a) * r, Math.sin(a) * r];
    });
    outlines.set(e, pts);
  }
  return pts;
}

function drawAsteroid(
  ctx: Ctx,
  e: RenderAsteroid,
  x: number,
  y: number,
  angle: number,
  arena: ArenaSize,
  sprites: Sprites | null,
): void {
  const frame = `rock-${e.size}-${e.shape % 4}${e.homing ? "-hunter" : ""}`;
  const rocks = sprites?.rocks;
  if (rocks?.frames[frame]) {
    drawWrapped(arena, x, y, e.radius + 4, (cx, cy) => blit(ctx, rocks, frame, cx, cy, angle));
    return;
  }
  const [first, ...rest] = outlineOf(e);
  if (!first) return;
  drawWrapped(arena, x, y, e.radius + 4, (cx, cy) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.fillStyle = "#2a2f3d";
    ctx.strokeStyle = e.homing ? "#ff6b6b" : "#9aa3b5";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(first[0], first[1]);
    for (const [px, py] of rest) ctx.lineTo(px, py);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  });
}

function drawPickup(
  ctx: Ctx,
  e: RenderPickup,
  x: number,
  y: number,
  arena: ArenaSize,
  time: number,
  sprites: Sprites | null,
): void {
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

/** Particle colours by brightness, built once (Lab 7: a template string per particle per frame). */
const SHADES = 16;
const HOT = Array.from({ length: SHADES + 1 }, (_, i) => {
  const a = i / SHADES;
  return `rgba(255, ${Math.round(150 + 100 * a)}, ${Math.round(70 * a)}, ${a})`;
});
const DUST = Array.from({ length: SHADES + 1 }, (_, i) => `rgba(170, 178, 195, ${i / SHADES})`);

function drawExplosion(
  ctx: Ctx,
  e: RenderExplosion,
  arena: ArenaSize,
  sprites: Sprites | null,
): void {
  const hot = e.tint === "ship";
  const fx = sprites?.fx;
  const shades = hot ? HOT : DUST;
  const size = hot ? 3 : 2.5;
  for (const p of e.particles) {
    if (p.life <= 0) continue;
    const a = Math.min(1, p.life / (e.duration * 0.6));
    const px = wrapCoord(p.x, arena.width);
    const py = wrapCoord(p.y, arena.height);
    if (fx) {
      ctx.globalAlpha = a;
      blit(ctx, fx, hot ? "spark" : "dust", px, py, 0, hot ? 0.9 : 0.7);
      ctx.globalAlpha = 1;
      continue;
    }
    ctx.fillStyle = shades[Math.round(a * SHADES)] ?? "#fff";
    // whole pixels: a fractional double passed to a canvas call is boxed (a HeapNumber per argument)
    ctx.fillRect(Math.round(px - size / 2), Math.round(py - size / 2), size, size);
  }
}

/**
 * Draws every entity at lerp(previous, current, alpha); dispatch by kind, no draw() in sim/.
 * `sprites` are the loaded sheets; any missing sheet falls back to vector drawing.
 */
export function drawEntities(
  ctx: Ctx,
  world: Drawable,
  alpha: number,
  time: number,
  sprites: Sprites | null = null,
): void {
  world.forEachEntity((e) => drawEntity(ctx, e, world, alpha, time, sprites));
}

function drawEntity(
  ctx: Ctx,
  e: RenderEntity,
  world: Drawable,
  alpha: number,
  time: number,
  sprites: Sprites | null,
): void {
  {
    if (!e.alive && e.kind !== "explosion") return;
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
        drawPickup(ctx, e, x, y, world, time, sprites);
        break;
      case "explosion":
        drawExplosion(ctx, e, world, sprites);
        break;
      default:
        assertNever(e, "entity kind");
    }
  }
}

const FONT_13 = `13px ${FONT}`;
const FONT_11 = `11px ${FONT}`;
const FONT_16B = `bold 16px ${FONT}`;

/** A text panel: the lines are built and measured at most every `PANEL_MS` (Lab 7, see below). */
interface Panel {
  at: number;
  lines: readonly string[];
  colors: readonly string[];
  w: number;
}
const PANEL_MS = 200;
const panels = new Map<string, Panel>();

/**
 * Text that changes every frame but is read by a human: rebuilt and re-measured five times a second.
 * Lab 7: the HUD, the scoreboard and the netgraph built ~30 strings and ~30 TextMetrics objects per
 * frame — 10 % of the room session's allocations — to show numbers nobody can read at 60 Hz.
 */
function cachedPanel(
  ctx: Ctx,
  id: string,
  now: number,
  build: () => { lines: readonly string[]; colors?: readonly string[] },
): Panel {
  let p = panels.get(id);
  if (!p || now - p.at >= PANEL_MS) {
    const { lines, colors = [] } = build();
    ctx.font = FONT_13;
    let w = 0;
    for (const l of lines) w = Math.max(w, ctx.measureText(l).width);
    p = { at: now, lines, colors, w: 16 + w };
    panels.set(id, p);
  }
  return p;
}

function drawPanel(ctx: Ctx, x: number, y: number, p: Panel): void {
  ctx.font = FONT_13;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillStyle = "rgba(5, 7, 13, 0.72)";
  ctx.fillRect(x, y, p.w, 12 + p.lines.length * 18);
  for (let i = 0; i < p.lines.length; i++) {
    ctx.fillStyle = p.colors[i] ?? "#cfe0ff";
    ctx.fillText(p.lines[i] ?? "", x + 8, y + 7 + i * 18);
  }
}

/** Loop statistics, top-left, in CSS pixels (the caller has reset the arena transform). */
export function drawHud(
  ctx: Ctx,
  stats: LoopStats,
  extra: () => readonly string[] = () => [],
  now = performance.now(),
): void {
  const p = cachedPanel(ctx, "hud", now, () => ({
    lines: [
      `steps/s   ${stats.stepsPerSecond.toFixed(1)}`,
      `frames/s  ${stats.framesPerSecond.toFixed(1)}`,
      `frame     ${stats.frameMs.toFixed(1)} ms  (worst/1 s ${stats.frameMsWorst.toFixed(1)} ms)`,
      `work      ${stats.workMs.toFixed(2)} ms`,
      `loop      ${stats.scheduler === "raf" ? "rAF" : "setInterval"} · ${stats.timestep} step`,
      ...extra(),
    ],
  }));
  drawPanel(ctx, 10, 10, p);
}

/** Scores, hit points and active effects for every player, top centre. */
export function drawScoreboard(
  ctx: Ctx,
  view: Readonly<View>,
  world: Pick<Drawable, "get"> & { readonly players: { values(): Iterable<PlayerView> } },
  now = performance.now(),
): void {
  const p = cachedPanel(ctx, "scores", now, () => {
    const lines: string[] = [];
    const colors: string[] = [];
    for (const pl of world.players.values()) {
      const ship = world.get(pl.shipId);
      let status = "respawning…";
      if (ship?.kind === "ship" && ship.alive) {
        const fx = [...ship.effects].map(([name, left]) => `${name} ${left.toFixed(1)}s`).join(" ");
        status = `hp ${String(ship.hp).padStart(3)}${fx ? `  ${fx}` : ""}`;
      }
      lines.push(
        `${pl.name.padEnd(4)} ${String(pl.score).padStart(5)}  K${pl.kills} D${pl.deaths}  ${status}`,
      );
      colors.push(PLAYER_COLORS[colorKey(pl.id)].stroke);
    }
    return { lines, colors };
  });
  drawPanel(ctx, (view.width - p.w) / 2, 10, p);
}

/** Last few events ("You destroyed Bot +200"), bottom-left. */
export function drawFeed(
  ctx: Ctx,
  view: Readonly<View>,
  feed: ReadonlyArray<{ readonly text: string; readonly age: number }>,
): void {
  if (!feed.length) return;
  ctx.font = FONT_13;
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";
  feed.forEach((item, i) => {
    ctx.fillStyle = `rgba(207, 224, 255, ${Math.max(0.25, 1 - item.age / 4)})`;
    ctx.fillText(item.text, 14, view.height - 40 - (feed.length - 1 - i) * 18);
  });
}

/** "+50" over the place that earned it, rising and fading (world coordinates). */
export function drawPopups(
  ctx: Ctx,
  popups: ReadonlyArray<Popup & { readonly age: number }>,
): void {
  ctx.font = FONT_16B;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const p of popups) {
    const a = Math.max(0, 1 - p.age / 1.2);
    ctx.fillStyle = p.mine ? `rgba(255, 241, 184, ${a})` : `rgba(235, 104, 52, ${a})`;
    ctx.fillText(p.text, p.x, p.y - 20 - p.age * 30);
  }
}

export const HELP: Readonly<{ offline: string; online: string }> = {
  offline: "← → turn   ↑ thrust   ↓ brake   Space fire   P pause   M mute   H hide HUD   Esc lobby",
  online:
    "← → turn   ↑ thrust   ↓ brake   Space fire   Enter chat   1 2 3 netcode   [ ] delay   L lag   N netgraph   Esc lobby",
};

/** Controls hint at the bottom centre. */
export function drawHelp(ctx: Ctx, view: Readonly<View>, text: string = HELP.offline): void {
  ctx.font = FONT_13;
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
export function drawFrameGraph(
  ctx: Ctx,
  view: Readonly<View>,
  samples: Float32Array,
  head: number,
  { width = 240, height = 64 }: { width?: number; height?: number } = {},
): void {
  const x0 = view.width - width - 10;
  const y0 = 10;
  const maxMs = 50;
  const n = samples.length;
  const barW = width / n;
  ctx.fillStyle = "rgba(5, 7, 13, 0.72)";
  ctx.fillRect(x0, y0, width, height);
  for (let i = 0; i < n; i++) {
    const ms = samples[(head + i) % n] ?? 0;
    if (ms <= 0) continue;
    const h = Math.round((Math.min(ms, maxMs) / maxMs) * height);
    ctx.fillStyle = ms > 20 ? "#ff5b5b" : "#59d98e";
    // whole pixels (Lab 7): 480 fractional doubles per frame were boxed on their way into fillRect
    ctx.fillRect(
      Math.round(x0 + i * barW),
      y0 + height - h,
      Math.max(1, Math.round(barW - 0.5)),
      h,
    );
  }
  const budgetY = y0 + height - (16.7 / maxMs) * height;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.5)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x0, budgetY);
  ctx.lineTo(x0 + width, budgetY);
  ctx.stroke();
  ctx.font = FONT_11;
  ctx.fillStyle = "#cfe0ff";
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillText(`frame time, last ${n} (0–${maxMs} ms)`, x0 + 4, y0 + height + 3);
}
