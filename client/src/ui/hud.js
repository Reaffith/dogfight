/**
 * HUD state built from world events: a kill feed and "+50" score pop-ups. Like the sound module,
 * it listens to the world; the simulation doesn't know it exists. Drawing is in render/draw.js.
 */
export function attachHud(world, { signal } = {}) {
  const hud = { feed: [], popups: [] };
  const name = (id) => world.players.get(id)?.name ?? "?";
  const say = (text) => {
    hud.feed.push({ text, at: world.time });
    if (hud.feed.length > 5) hud.feed.shift();
  };
  const on = (type, fn) => world.addEventListener(type, (e) => fn(e.detail), { signal });

  on("kill", (d) => {
    if (d.killer != null) say(`${name(d.killer)} destroyed ${name(d.victim)}  +200`);
    else say(`${name(d.victim)} crashed into an asteroid`);
  });
  on("pickup", (d) => say(`${name(d.player)} picked up ${d.effect}`));
  on("score", (d) => {
    hud.popups.push({ text: `+${d.delta}`, x: d.x, y: d.y, at: world.time, player: d.player });
    if (hud.popups.length > 12) hud.popups.shift();
  });
  return hud;
}

/** Items younger than `seconds` of game time, with their age. */
export function recent(list, now, seconds) {
  return list
    .filter((item) => now - item.at < seconds)
    .map((item) => ({ ...item, age: now - item.at }));
}
