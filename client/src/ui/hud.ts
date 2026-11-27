import type { WorldView } from "../view.ts";

export interface FeedItem {
  readonly text: string;
  readonly at: number;
}
export interface Popup {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly at: number;
  /** Earned by the local player (drawn yellow) or by someone else (orange). */
  readonly mine: boolean;
}
export interface Hud {
  readonly feed: FeedItem[];
  readonly popups: Popup[];
}

/**
 * HUD state built from world events: a kill feed and "+50" score pop-ups. Like the sound module,
 * it listens to the world; the simulation doesn't know it exists. Drawing is in render/draw.ts.
 *
 * Generic over `P`, how the world's events name players (Lab 6): offline they are PlayerIds, in a
 * server room they are slots. `isMe` answers "is that me?" in the world's own terms. Before Lab 6
 * the renderer decided the colour of a pop-up with `player === "bot"` — never true in a server room,
 * where `player` is a slot number, so everyone's points were drawn in my colour.
 */
export function attachHud<P>(
  world: WorldView<P>,
  { signal, isMe }: { signal?: AbortSignal; isMe: (player: P | null) => boolean },
): Hud {
  const hud: Hud = { feed: [], popups: [] };
  const name = (id: P | null) => (id == null ? "?" : (world.players.get(id)?.name ?? "?"));
  const say = (text: string) => {
    hud.feed.push({ text, at: world.time });
    if (hud.feed.length > 5) hud.feed.shift();
  };

  world.on(
    "kill",
    (d) => {
      if (d.killer != null) say(`${name(d.killer)} destroyed ${name(d.victim)}  +200`);
      else say(`${name(d.victim)} crashed into an asteroid`);
    },
    { signal },
  );
  world.on("pickup", (d) => say(`${name(d.player)} picked up ${d.effect}`), { signal });
  world.on(
    "score",
    (d) => {
      hud.popups.push({
        text: `+${d.delta}`,
        x: d.x,
        y: d.y,
        at: world.time,
        mine: isMe(d.player),
      });
      if (hud.popups.length > 12) hud.popups.shift();
    },
    { signal },
  );
  return hud;
}

/** Items younger than `seconds` of game time, with their age. */
export function recent<T extends { readonly at: number }>(
  list: readonly T[],
  now: number,
  seconds: number,
): Array<T & { age: number }> {
  return list
    .filter((item) => now - item.at < seconds)
    .map((item) => ({ ...item, age: now - item.at }));
}
