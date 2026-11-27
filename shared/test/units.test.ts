/** Lab 7 unit tests in TypeScript: the simulation's building blocks with known inputs. */
import { afterEach, describe, expect, test, vi } from "vitest";
import { Bus } from "../src/bus.ts";
import { asEntityId, asPlayerId, asSeq, asSlot, asTick, isEntityId, isSlot } from "../src/ids.ts";
import { integrateRun, mathFingerprints, worldHashes } from "../src/net/crossengine.ts";
import { torusDelta, wrapCoord, wrapDelta, wrapPosition } from "../src/sim/arena.ts";
import { Bullet, pooledBullets } from "../src/sim/bullet.ts";
import { circlesOverlap, findCollisionsNaive } from "../src/sim/collision.ts";
import { IDLE, toTurn } from "../src/sim/controls.ts";
import { Explosion, pooledParticles } from "../src/sim/explosion.ts";
import { homing } from "../src/sim/homing.ts";
import { addPlayer, spawnShipFor } from "../src/sim/players.ts";
import { mulberry32 } from "../src/sim/random.ts";
import { integrate, normalizeAngle, SHIP } from "../src/sim/ship.ts";
import { Vector2 } from "../src/sim/vector.ts";
import { World } from "../src/sim/world.ts";

const arena = { width: 1600, height: 900 };

describe("Vector2", () => {
  test("arithmetic returns new vectors and leaves the operands alone", () => {
    const a = new Vector2(3, 4);
    const b = new Vector2(1, -2);
    expect(a.add(b)).toEqual(new Vector2(4, 2));
    expect(a.sub(b)).toEqual(new Vector2(2, 6));
    expect(a.scale(2)).toEqual(new Vector2(6, 8));
    expect(a.dot(b)).toBe(-5);
    expect([a.x, a.y, b.x, b.y]).toEqual([3, 4, 1, -2]);
  });

  test("length, normalize (the zero vector stays zero), clampLength, angle, rotate", () => {
    const a = new Vector2(3, 4);
    expect(a.length()).toBe(5);
    expect(a.lengthSq()).toBe(25);
    expect(a.normalize().length()).toBeCloseTo(1, 12);
    expect(Vector2.ZERO.normalize()).toEqual(new Vector2(0, 0));
    expect(a.clampLength(10)).toBe(a);
    expect(a.clampLength(1).length()).toBeCloseTo(1, 12);
    expect(new Vector2(0, 1).angle()).toBeCloseTo(Math.PI / 2, 12);
    const r = new Vector2(1, 0).rotate(Math.PI / 2);
    expect(r.x).toBeCloseTo(0, 12);
    expect(r.y).toBeCloseTo(1, 12);
    expect(Vector2.fromAngle(0, 2)).toEqual(new Vector2(2, 0));
    expect(a.equals(new Vector2(3, 4))).toBe(true);
    expect(String(a)).toBe("(3, 4)");
  });

  test("Vector2.ZERO is frozen", () => {
    expect(Object.isFrozen(Vector2.ZERO)).toBe(true);
  });
});

describe("arena and angles", () => {
  test("wrapping on the torus", () => {
    expect(wrapCoord(-1, 100)).toBe(99);
    expect(wrapCoord(100, 100)).toBe(0);
    expect(wrapDelta(90, 100)).toBe(-10);
    expect(wrapDelta(-50, 100)).toBe(50);
    expect(torusDelta({ x: 1590, y: 10 }, { x: 10, y: 890 }, arena)).toEqual(new Vector2(20, -20));
    const p = new Vector2(10, 10);
    expect(wrapPosition(p, arena)).toBe(p); // unchanged → the same object, no allocation
    expect(wrapPosition(new Vector2(-5, 905), arena)).toEqual(new Vector2(1595, 5));
  });

  test("normalizeAngle keeps (-π, π]", () => {
    expect(normalizeAngle(Math.PI)).toBe(Math.PI);
    expect(normalizeAngle(-Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(normalizeAngle(3 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(toTurn(-0.3)).toBe(-1);
    expect(toTurn(0)).toBe(0);
    expect(toTurn(7)).toBe(1);
  });
});

describe("integrate with known inputs", () => {
  const rest = { pos: new Vector2(0, 0), vel: new Vector2(0, 0), angle: 0 };
  const dt = 1 / 30;

  test("one step of thrust from rest: v = thrust·dt·(1 − drag·dt), x = v·dt", () => {
    const next = integrate(rest, { ...IDLE, thrust: true }, dt);
    const v = SHIP.thrust * dt * (1 - SHIP.drag * dt);
    expect(next.vel.x).toBeCloseTo(v, 12);
    expect(next.vel.y).toBe(0);
    expect(next.pos.x).toBeCloseTo(v * dt, 12);
  });

  test("turning without thrust only turns", () => {
    const next = integrate(rest, { ...IDLE, turn: 1 }, dt);
    expect(next.angle).toBeCloseTo(SHIP.turnRate * dt, 12);
    expect(next.vel).toEqual(new Vector2(0, 0));
  });

  test("thrust forever converges to the speed cap, never above it", () => {
    let body = rest;
    for (let i = 0; i < 2000; i++) body = integrate(body, { ...IDLE, thrust: true }, dt);
    expect(body.vel.length()).toBeLessThanOrEqual(SHIP.maxSpeed);
    expect(body.vel.length()).toBeGreaterThan(SHIP.maxSpeed * 0.99);
  });

  test("brake pushes backwards, drag alone slows down", () => {
    const moving = { ...rest, vel: new Vector2(100, 0) };
    expect(integrate(moving, { ...IDLE, brake: true }, dt).vel.x).toBeLessThan(
      integrate(moving, IDLE, dt).vel.x,
    );
    expect(integrate(moving, IDLE, dt).vel.x).toBeLessThan(100);
  });
});

describe("collisions", () => {
  const circle = (x: number, y: number, radius: number) => ({ pos: new Vector2(x, y), radius });

  test("touching is not overlapping; overlapping and missing; through the seam", () => {
    expect(circlesOverlap(circle(0, 0, 10), circle(20, 0, 10), arena)).toBe(false); // touching
    expect(circlesOverlap(circle(0, 0, 10), circle(19.9, 0, 10), arena)).toBe(true);
    expect(circlesOverlap(circle(0, 0, 10), circle(100, 0, 10), arena)).toBe(false);
    expect(circlesOverlap(circle(2, 450, 10), circle(1595, 450, 10), arena)).toBe(true);
  });

  test("the naive broad phase finds every overlapping pair once", () => {
    const world = new World();
    const ships = [10, 25, 40, 500].map((x) => {
      addPlayer(world, { id: asPlayerId(`p${x}`), name: "P" });
      return spawnShipFor(world, asPlayerId(`p${x}`), { x, y: 100 });
    });
    const pairs = findCollisionsNaive(ships, world);
    expect(pairs.map(([a, b]) => [a.pos.x, b.pos.x])).toEqual([
      [10, 25],
      [25, 40],
    ]);
  });

  /**
   * Tunnelling: collisions are checked at the end of each step, not along the path. A bullet and a
   * ship overlap while their centres are < 17 px apart, a 34 px window. At 30 Hz (the server) a
   * bullet fired head-on at a ship flying at it closes 560 + 480 = 1 040 px/s = 34.7 px per step —
   * so it *can* jump the window; at 60 Hz (offline) a step is 17.3 px and it can't.
   */
  test("tunnelling: at 30 Hz a head-on bullet can skip a ship; at 60 Hz it can't", () => {
    const hits = (hz: number, start: number) => {
      const world = new World({ width: 4000, height: 900 });
      const target = asPlayerId("t");
      addPlayer(world, { id: target, name: "T" });
      const ship = spawnShipFor(world, target, { x: 2000, y: 450, angle: 0 });
      ship.invulnerable = 0;
      world.spawn(new Bullet({ x: 2000 - start, y: 450, vx: 1040, vy: 0, ttl: 2 }));
      let hit = false;
      world.on("hit", () => {
        hit = true;
      });
      for (let i = 0; i < hz; i++) world.step(1 / hz, new Map([[target, { ...IDLE, turn: 0 }]]));
      return hit;
    };
    // a bullet that ends a step 17.2 px before the centre ends the next one 17.5 px past it
    const skipped = [];
    for (let start = 300; start < 340; start += 0.25) if (!hits(30, start)) skipped.push(start);
    expect(skipped.length).toBeGreaterThan(0);
    for (let start = 300; start < 340; start += 0.25) expect(hits(60, start)).toBe(true);
  });
});

describe("World", () => {
  test("two worlds with the same seed and inputs agree to the last bit after 1 000 steps", () => {
    const a = worldHashes(1000);
    const b = worldHashes(1000);
    expect(a.final).toBe(b.final);
    expect(a.perTick).toEqual(b.perTick);
    expect(a.final).toBe("22f7cef2");
  });

  test("cross-engine helpers are deterministic within one engine", () => {
    expect(integrateRun(500)).toEqual(integrateRun(500));
    const m = mathFingerprints(100);
    expect(Object.keys(m).sort()).toEqual(["atan2", "cos", "exp", "hypot", "pow", "sin", "sqrt"]);
    expect(m.sin).toEqual(mathFingerprints(100).sin);
  });
});

describe("object pools (Lab 7)", () => {
  test("a dead bullet goes back to the pool when the sweep removes it, and comes back as good as new", () => {
    const world = new World({ seed: 1, ...arena });
    const first = world.spawn(Bullet.take({ x: 10, y: 10, vx: 100, vy: 0, ttl: 0.05 }));
    first.homing = homing({ targets: ["ship"], turnRate: 4, range: 100 });
    const before = pooledBullets();
    for (let i = 0; i < 5; i++) world.step(1 / 60, new Map()); // ttl runs out, the sweep removes it
    expect(world.get(first.id)).toBeUndefined();
    expect(pooledBullets()).toBe(before + 1);
    expect(first.world).toBeNull(); // a pooled bullet must not keep its world alive

    const again = Bullet.take({
      x: 50,
      y: 60,
      vx: 0,
      vy: -200,
      ownerId: asPlayerId("p"),
      ttl: 1,
      seq: asSeq(9),
    });
    expect(again).toBe(first); // the same object…
    const fresh = new Bullet({
      x: 50,
      y: 60,
      vx: 0,
      vy: -200,
      ownerId: asPlayerId("p"),
      ttl: 1,
      seq: asSeq(9),
    });
    // …indistinguishable from a new one: every field, and the same key order (the same hidden class)
    const { ...a } = again;
    const { ...b } = fresh;
    expect(a).toEqual(b);
    expect(Object.keys(again)).toEqual(Object.keys(fresh));
    expect(again.homing).toBeNull();
    expect(again.alive).toBe(true);
  });

  test("particles: a dead explosion returns them, the next one reuses them", () => {
    const random = mulberry32(3);
    const a = new Explosion({ x: 0, y: 0, count: 12, random });
    const objects = new Set(a.particles);
    const before = pooledParticles();
    a.destroy();
    expect(a.particles).toHaveLength(0);
    expect(pooledParticles()).toBe(before + 12);
    a.destroy(); // twice is harmless: nothing is returned twice
    expect(pooledParticles()).toBe(before + 12);
    const b = new Explosion({ x: 5, y: 5, count: 12, random });
    expect(b.particles.every((p) => objects.has(p))).toBe(true);
    expect(pooledParticles()).toBe(before);
  });
});

describe("branded ids", () => {
  test("guards and constructors check the range", () => {
    expect(isEntityId(0)).toBe(false);
    expect(isEntityId(65535)).toBe(true);
    expect(() => asEntityId(70000)).toThrow(RangeError);
    expect(isSlot(8)).toBe(false);
    expect(asSlot(7)).toBe(7);
    expect(() => asTick(-1)).toThrow(RangeError);
    expect(() => asSeq(2 ** 32)).toThrow(RangeError);
    expect(() => asPlayerId("")).toThrow(RangeError);
  });
});

describe("Bus", () => {
  afterEach(() => vi.restoreAllMocks());
  type Events = { ping: number; pong: { text: string } };

  test("listeners run in order; once; off; an aborted signal removes them", () => {
    const bus = new Bus<Events>();
    const log: string[] = [];
    bus.on("ping", (n) => log.push(`a${n}`));
    bus.on("ping", (n) => log.push(`b${n}`), { once: true });
    const off = bus.on("ping", (n) => log.push(`c${n}`));
    const c = new AbortController();
    bus.on("pong", (p) => log.push(p.text), { signal: c.signal });
    bus.emit("ping", 1);
    off();
    bus.emit("ping", 2);
    bus.emit("pong", { text: "x" });
    c.abort();
    bus.emit("pong", { text: "y" });
    expect(log).toEqual(["a1", "b1", "c1", "a2", "x"]);
    expect(bus.listenerCount("ping")).toBe(1);
    expect(bus.listenerCount("pong")).toBe(0);
    expect(bus.on("ping", () => {}, { signal: c.signal })).toBeTypeOf("function"); // already aborted
    expect(bus.listenerCount("ping")).toBe(1);
  });

  test("a throwing listener doesn't stop the others; the error is re-thrown on a microtask", () => {
    const rethrown: Array<() => void> = [];
    vi.spyOn(globalThis, "queueMicrotask").mockImplementation((fn) => {
      rethrown.push(fn);
    });
    const bus = new Bus<Events>();
    const log: number[] = [];
    bus.on("ping", () => {
      throw new Error("boom");
    });
    bus.on("ping", (n) => log.push(n));
    bus.emit("ping", 7);
    expect(log).toEqual([7]);
    expect(rethrown).toHaveLength(1);
    expect(() => rethrown[0]?.()).toThrow("boom");
  });
});
