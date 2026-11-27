import type { NetGame } from "../net/net-game.ts";
import type { View } from "./canvas.ts";

type Ctx = CanvasRenderingContext2D;
const FONT = "ui-monospace, Consolas, 'DejaVu Sans Mono', monospace";
const FONT_12 = `12px ${FONT}`;
const INK = "#cfe0ff";
const MUTED = "#8a97b8";
const BLUE = "#7fb3ff";
const ORANGE = "#eb6834";

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
const on = (flag: boolean) => (flag ? "on " : "OFF");

/** A tiny line chart of the last N samples, scaled to its own maximum (at least `floor`). */
function sparkline(
  ctx: Ctx,
  x: number,
  y: number,
  w: number,
  h: number,
  values: readonly number[],
  color: string,
  floor: number,
): number {
  ctx.fillStyle = "rgba(255,255,255,0.04)";
  ctx.fillRect(x, y, w, h);
  if (values.length < 2) return 0;
  let max = floor;
  for (const v of values) max = Math.max(max, v);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i < values.length; i++) {
    const px = x + (i / (values.length - 1)) * w;
    const py = y + h - ((values[i] ?? 0) / max) * h;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  return max;
}

/**
 * The Lab 5 instrument, top-right: RTT, snapshot age, render delay, bytes per second, pending
 * inputs, reconciliation corrections, interpolation delay, the injected network conditions and the
 * three netcode switches — with the last 5 s of RTT and corrections as sparklines.
 */
/** The text part, rebuilt and measured five times a second (Lab 7: strings and TextMetrics per frame). */
let cache: { at: number; lines: Array<[string, string]>; w: number } | null = null;

export function drawNetgraph(
  ctx: Ctx,
  view: Readonly<View>,
  game: NetGame,
  now = performance.now(),
): void {
  if (!cache || now - cache.at >= 200) cache = netgraphText(ctx, game, now);
  const { lines, w } = cache;
  drawPanel(ctx, view, game, lines, w);
}

function netgraphText(ctx: Ctx, game: NetGame, now: number) {
  const n = game.net;
  const s = game.settings;
  const sim = game.netsim;
  const latest = game.buffer.latest;
  const lines: Array<[string, string]> = [
    [`NET  ${game.codec.name} · 30 Hz · tick ${latest?.tick ?? "–"}`, INK],
    [`rtt         ${n.rtt.toFixed(0)} ms`, INK],
    [
      `snapshot    age ${n.snapshotAgeMs.toFixed(0)} ms · render delay ${n.renderDelayMs.toFixed(0)} ms`,
      INK,
    ],
    [`bytes/s     in ${kb(n.bytesInPerSec)} · out ${kb(n.bytesOutPerSec)}`, INK],
    [`inputs      pending ${game.pending.length} · seq ${game.seq} · ack ${latest?.ack ?? 0}`, INK],
    [
      `correction  ${n.correction.toFixed(2)} px · max 1 s ${n.correctionMax.toFixed(2)} px`,
      n.correctionMax > 1 ? ORANGE : INK,
    ],
    [
      `interp      ${s.interpDelayTicks} ticks = ${(s.interpDelayTicks * 33.3).toFixed(0)} ms [ ] · starved ${n.starvedFrames}`,
      INK,
    ],
    [
      `netsim [L]  lag ${sim.lag} ± ${sim.jitter} ms · drop ${sim.drop} %`,
      sim.lag || sim.drop ? ORANGE : MUTED,
    ],
    [
      `[1] predict ${on(s.predict)} [2] reconcile ${on(s.reconcile)} [3] interp ${on(s.interpolate)}`,
      MUTED,
    ],
  ];
  if (s.nondeterministic)
    lines.push(["?nondet: Math.random() in the client's integrate (thrust, drag)", ORANGE]);

  ctx.font = FONT_12;
  let widest = 300;
  for (const [l] of lines) widest = Math.max(widest, ctx.measureText(l).width);
  return { at: now, lines, w: 16 + widest };
}

function drawPanel(
  ctx: Ctx,
  view: Readonly<View>,
  game: NetGame,
  lines: ReadonlyArray<readonly [string, string]>,
  w: number,
): void {
  const n = game.net;
  ctx.font = FONT_12;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  const chartH = 34;
  const h = 12 + lines.length * 16 + 2 * (chartH + 18);
  const x = view.width - w - 10;
  const y = 104; // under the frame-time strip
  ctx.fillStyle = "rgba(5, 7, 13, 0.78)";
  ctx.fillRect(x, y, w, h);
  for (let i = 0; i < lines.length; i++) {
    const [text, color] = lines[i] ?? ["", INK];
    ctx.fillStyle = color;
    ctx.fillText(text, x + 8, y + 7 + i * 16);
  }
  let cy = y + 12 + lines.length * 16;
  const rttMax = sparkline(ctx, x + 8, cy + 14, w - 16, chartH, n.history.rtt, BLUE, 50);
  ctx.fillStyle = MUTED;
  ctx.fillText(`rtt, last 5 s (top = ${rttMax.toFixed(0)} ms)`, x + 8, cy);
  cy += chartH + 18;
  const cMax = sparkline(ctx, x + 8, cy + 14, w - 16, chartH, n.history.correction, ORANGE, 1);
  ctx.fillStyle = MUTED;
  ctx.fillText(`correction per snapshot (top = ${cMax.toFixed(1)} px)`, x + 8, cy);
}
