import type { ItemStatus, LoadItem } from "../assets/loader.ts";
import type { View } from "./canvas.ts";

const FONT = "ui-monospace, Consolas, 'DejaVu Sans Mono', monospace";

export type LoadPhase = "loading" | "done" | "error" | "aborted";

/** What the loading screen shows: the loader's progress plus the phase and a message. */
export interface LoadState {
  phase: LoadPhase;
  done: number;
  total: number;
  items: readonly LoadItem[];
  elapsed: number;
  message: string;
  started: number;
}

const ICON: Readonly<Record<ItemStatus, string>> = {
  pending: "·",
  loading: "…",
  retrying: "↻",
  done: "✓",
  failed: "✗",
  aborted: "⊘",
};
const COLOR: Readonly<Record<ItemStatus, string>> = {
  pending: "#6b7794",
  loading: "#cfe0ff",
  retrying: "#ffd166",
  done: "#59d98e",
  failed: "#ff6b6b",
  aborted: "#ff9b6a",
};

/**
 * The loading screen, drawn on the canvas every frame while assets load: a real progress bar
 * (items settled / total) and the state of every file. `load` is the loader's progress snapshot.
 */
export function drawLoading(
  ctx: CanvasRenderingContext2D,
  view: Readonly<View>,
  load: Readonly<LoadState>,
  time: number,
): number {
  const w = Math.min(560, view.width - 40);
  const x = (view.width - w) / 2;
  let y = Math.max(40, view.height / 2 - 200);

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#cfe0ff";
  ctx.font = `bold 34px ${FONT}`;
  ctx.fillText("dogfight", view.width / 2, y);
  y += 34;
  ctx.font = `14px ${FONT}`;
  ctx.fillStyle = "#8ea2c8";
  const title =
    load.phase === "error"
      ? "loading failed"
      : load.phase === "aborted"
        ? "loading cancelled"
        : "loading assets…";
  ctx.fillText(title, view.width / 2, y);
  y += 22;

  // progress bar
  const frac = load.total ? load.done / load.total : 0;
  ctx.fillStyle = "rgba(127, 179, 255, 0.15)";
  ctx.fillRect(x, y, w, 14);
  ctx.fillStyle =
    load.phase === "error" ? "#ff6b6b" : load.phase === "aborted" ? "#ff9b6a" : "#7fb3ff";
  ctx.fillRect(x, y, w * frac, 14);
  if (load.phase === "loading") {
    // a moving sheen so a slow file still looks alive
    const sx = x + ((time / 4) % (w + 80)) - 80;
    ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
    ctx.fillRect(Math.max(x, sx), y, Math.min(80, x + w - Math.max(x, sx)), 14);
  }
  ctx.strokeStyle = "rgba(127, 179, 255, 0.5)";
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, 13);
  y += 32;
  ctx.textAlign = "left";
  ctx.font = `13px ${FONT}`;
  ctx.fillStyle = "#cfe0ff";
  ctx.fillText(`${load.done}/${load.total} files · ${Math.round(load.elapsed)} ms`, x, y);
  y += 22;

  for (const item of load.items) {
    ctx.fillStyle = COLOR[item.status];
    const busy =
      item.status === "pending" || item.status === "loading" || item.status === "retrying";
    const ms = busy ? "" : `${Math.round(item.ms)} ms`;
    const tries = item.attempts > 1 ? ` ×${item.attempts}` : "";
    const opt = item.required ? "" : " (optional)";
    ctx.fillText(`${ICON[item.status]} ${item.url}${opt}`, x, y);
    ctx.textAlign = "right";
    ctx.fillText(`${ms}${tries}`, x + w, y);
    ctx.textAlign = "left";
    y += 18;
  }
  if (load.message) {
    y += 8;
    ctx.fillStyle = load.phase === "error" ? "#ff6b6b" : "#ffd166";
    for (const line of wrap(ctx, load.message, w)) {
      ctx.fillText(line, x, y);
      y += 18;
    }
  }
  return y; // bottom of the drawn content, so the Retry button can sit right below it
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > width && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}
