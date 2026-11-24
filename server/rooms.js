/**
 * GET /api/rooms — the lobby's room list. For Lab 3 it runs as middleware inside the Vite dev and
 * preview servers (vite.config.js); Lab 4 moves it into a real Node server.
 *
 * Player counts drift over time so that the lobby's periodic refresh has something to show.
 * `?fault=slow` answers after 8 s and `?fault=500` fails — for the lobby's timeout/error handling.
 */
export const ROOMS = [
  { id: "classic-1", name: "Classic #1", arena: "classic", maxPlayers: 8 },
  { id: "belt-1", name: "Asteroid Belt", arena: "belt", maxPlayers: 6 },
  { id: "open-1", name: "Open Space", arena: "open", maxPlayers: 10 },
  { id: "classic-2", name: "Classic #2 (duel)", arena: "classic", maxPlayers: 2 },
];

/** Room list at a given time: player counts change every 5 s, deterministically. */
export function listRooms(now = Date.now()) {
  const tick = Math.floor(now / 5000);
  return ROOMS.map((room, i) => {
    const wave = Math.abs(Math.sin(tick * 0.7 + i * 1.9));
    return { ...room, players: Math.round(wave * room.maxPlayers) };
  });
}

/** Connect-style middleware (works in Vite's dev and preview servers and in plain node:http). */
export function roomsMiddleware(req, res, next) {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/api/rooms") return next();
  const fault = url.searchParams.get("fault");
  const send = () => {
    if (fault === "500") {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "rooms service unavailable" }));
      return;
    }
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify({ rooms: listRooms(), updatedAt: new Date().toISOString() }));
  };
  if (fault === "slow") setTimeout(send, 8000);
  else send();
}
