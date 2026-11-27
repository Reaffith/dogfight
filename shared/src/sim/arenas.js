/**
 * The arenas the server can run. The client loads the same definitions as JSON assets
 * (client/public/assets/arenas/*.json, Lab 3); a test checks the two never drift apart.
 */
export const ARENAS = Object.freeze({
  classic: Object.freeze({
    id: "classic",
    name: "Classic",
    width: 1600,
    height: 900,
    asteroids: 5,
    hunters: 1,
    rockBudget: 20,
    pickupEvery: 9,
    maxPickups: 2,
  }),
  belt: Object.freeze({
    id: "belt",
    name: "Asteroid Belt",
    width: 1600,
    height: 900,
    asteroids: 9,
    hunters: 2,
    rockBudget: 36,
    pickupEvery: 7,
    maxPickups: 3,
  }),
  open: Object.freeze({
    id: "open",
    name: "Open Space",
    width: 2000,
    height: 1125,
    asteroids: 3,
    hunters: 0,
    rockBudget: 12,
    pickupEvery: 12,
    maxPickups: 2,
  }),
});
