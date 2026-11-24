# dogfight

A real-time multiplayer arena for the browser, built lab by lab in the
[JavaScript course](https://github.com/rmalkevy/Programming-Practice-Projects/blob/main/courses/javascript/README.md).
Theme: spaceships in a wrap-around arena. After Lab 3 the game loads its sprites and sounds behind a
real progress bar, shows a lobby with rooms fetched over HTTP, and you fly against a bot among drifting
asteroids: shooting with sound, collisions, explosions, respawn, score, pickups and homing missiles.

![The match: sprites from the sheets, the scoreboard with an active pickup, the loop stats](docs/lab-03/game.png)

## Run it

```bash
nvm use            # Node 22 (see .nvmrc)
npm install
npm run dev        # http://localhost:5173
```

| Key       | Action                         |
| --------- | ------------------------------ |
| ← → / A D | turn                           |
| ↑ / W     | thrust                         |
| ↓ / S     | brake (gentle reverse thrust)  |
| Space     | fire                           |
| P         | pause the simulation           |
| M         | mute / unmute                  |
| H         | hide / show the HUD            |
| Esc       | cancel loading / back to lobby |

Pickups: **S** shield (no damage for 6 s), **R** rapid fire (6 s), **H** homing bullets (8 s).
Asteroids with a red outline hunt ships.

| Script                              | What it does                                                   |
| ----------------------------------- | -------------------------------------------------------------- |
| `npm run check`                     | Biome: lint + format check (`npm run format` fixes formatting) |
| `npm test`                          | `node --test`: 74 tests, no browser needed                     |
| `npm run build` / `npm run preview` | production build / serve it on :4173                           |

URL flags: `?seed=N` (world seed), `?autostart` (skip the lobby), `?sandbox` (Lab 1: one ship, empty
arena), `?thisbug` (Lab 2 demo), `?fault=404|spa|timeout|abort|badjson|flaky`, `?latency=MS`,
`?sequential`, `?lobbyFault=slow|500` (Lab 3 failure gallery, dev/preview server only), `?jank=100`,
`?scheduler=interval`, `?timestep=variable`, `?probe` (Lab 1 experiments).

## Layout

```
index.html               <canvas> + <script type="module" src="/src/main.js">
src/
  main.js                wires everything, starts the loop
  loop.js                createLoop({ step, simulate, render }) — rAF + clamped accumulator
  input.js               createInput(target) — closure over key state; readControls()
  sim/                   the simulation: no DOM, no Math.random, no clock
    vector.js            Vector2 — immutable, pure methods
    entity.js            class Entity — #id from a private static counter, pos/vel/angle/radius/kind
    ship.js              class Ship extends Entity — Lab 1 physics, #hp, fire()
    bullet.js asteroid.js pickup.js explosion.js   the other kinds, each `extends Entity`, one level
    world.js             class World — Map<id, Entity>, deferred spawn/despawn, *ofKind, step()
    collision.js         circle–circle on the torus; naive O(n²) pass returning pairs (swappable)
    rules.js             what a collision means: damage, bounce, split, pickup
    homing.js            homing component + system (bullets and asteroids)
    players.js           players, safe spawn spots, kills, respawn after 2 s
    game.js bot.js       a match: you + bot + asteroids + director; the bot's controls
    arena.js random.js controls.js
  assets/                loader.js (fetchJson, loadImage/Audio/Json, withRetry, loadAll), assets.js
  audio/sound.js         Web Audio: unlock on gesture, decoded buffers, listens to world events
  ui/hud.js              kill feed and score pop-ups, built from world events
  lobby/                 lobby.js (class Lobby extends EventTarget, no DOM), lobby-view.js (DOM only)
  render/                canvas setup, interpolation, drawing by kind (sprites or vector fallback), screens
  dev/                   URL flags, measurement probe, fault injection
public/assets/           manifest.json, sprite sheets + atlases, sounds, arenas (made by tools/make_assets.py)
server/                  /api/rooms and the /__dev/ fault routes (Vite middleware for now; Lab 4: Node)
test/                    node:test suites
tools/                   fake display, frame-rate table, world benchmark, browser measurements
docs/                    measured results and screenshots per lab
```

---

## Lab 1 — The Event Loop Is the Game Loop

_Numbers in this section were measured at tag `lab-01` (one ship, no asteroids); since Lab 2 the
experiments run with `?sandbox`, and `tools/framerate-table.js` checks the whole match._

### What I built

- **`createLoop`** (`src/loop.js`). `requestAnimationFrame` drives frames; the simulation runs in fixed
  1/60 s steps from an accumulator; the frame delta is clamped to 0.25 s, so a long hitch costs at most
  15 catch-up steps instead of a "spiral of death". `render(alpha)` gets `alpha = accumulator / step`.
  The loop exposes steps/s, frames/s, the last frame interval, the worst interval of the last second and
  the time spent inside the frame; the HUD shows them, and a strip in the corner draws the last 120 frame
  intervals (red above 20 ms).
- **`createInput`** (`src/input.js`) is a closure: the `Set`s of keys are private, the returned object is
  the API. `isDown` is level-triggered. `justPressed` is edge-triggered and is cleared by the
  **simulation step** (`endStep()`), not by the frame: at 144 Hz most frames run no step and the press
  would be lost, and in a catch-up frame with several steps it would fire several times. A tap shorter
  than one step is still seen once. `blur` releases all keys (Alt+Tab with a key held).
- **`integrate(ship, controls, dt)`** (`src/sim/ship.js`) is a pure function: rotation → thrust along the
  heading → drag → speed cap → position (semi-implicit Euler). It returns a new object; `sim/` imports
  nothing from the DOM. The arena has a fixed size in world units, so resizing the window never changes
  the physics; the renderer scales it to fit.
- **Rendering** keeps the previous and the current state and draws `lerp(prev, curr, alpha)`. Two classic
  interpolation bugs are handled: the heading is lerped along the shortest arc (179° → −179° is a 2° turn,
  not 358°), and a ship crossing the wrap seam is lerped across the seam instead of sweeping across the
  arena. Near an edge the ship is also drawn on the opposite side, so it slides through. The canvas
  backing store is `cssSize × devicePixelRatio` and follows both element resizes (`ResizeObserver`) and
  DPR changes (`matchMedia`).

### Ship tuning

| Parameter  | Value     | Why                                                                                                                                              |
| ---------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `turnRate` | 3.4 rad/s | a full turn in ~1.8 s: quick enough to dodge, slow enough to aim                                                                                 |
| `thrust`   | 380 px/s² | from rest to the speed cap in ~2.2 s                                                                                                             |
| `drag`     | 0.55 /s   | after releasing thrust the speed halves every ~1.3 s, so the ship drifts but stops                                                               |
| `maxSpeed` | 480 px/s  | crossing the 1600 px arena takes ~3.3 s; 8 px per step is less than the ship radius (14 px), so later collision checks can't skip through a ship |
| `reverse`  | 140 px/s² | ↓ slows the ship down instead of flipping it backwards                                                                                           |

Without the cap drag alone would limit the speed at 380 / 0.55 ≈ 690 px/s, which is too fast to read on
a 1600 px arena, so the cap is what the player feels at full thrust.

### Proof that the step does not depend on the display

`npm test` and `node tools/framerate-table.js` drive `createLoop` with a fake clock and a fake rAF at
30–240 Hz and fly a scripted manoeuvre (thrust, a 1 s right turn, coast):

| Display | renders in 5 s | `simulate` calls | ship after 5 s (fixed step) | ship after 5 s (variable step) |
| ------- | -------------: | ---------------: | --------------------------- | ------------------------------ |
| 30 Hz   |            150 |              300 | (1000.2208, 523.5454)       | (998.1875, 552.2254)           |
| 60 Hz   |            300 |              300 | (1000.2208, 523.5454)       | (979.5677, 529.6613)           |
| 120 Hz  |            600 |              300 | (1000.2208, 523.5454)       | (1000.8161, 529.9058)          |
| 144 Hz  |            720 |              300 | (1000.2208, 523.5454)       | (1001.5071, 521.3514)          |
| 240 Hz  |           1200 |              300 | (1000.2208, 523.5454)       | (1001.8342, 521.2250)          |

With the fixed step the state after step 300 is bit-identical at every rate (the test compares the whole
object with `deepEqual`, also with ±3 ms jitter on every frame). In a real Chromium with the frame-rate
limit off (`--disable-frame-rate-limit`) the loop ran at 244 frames/s and still made exactly 300 steps in
5 s of thrust, ending at the same `y = 267.52068280919093` as at 60 Hz.

### Experiments — break it on purpose, then measure

Every experiment is a URL flag (`?jank=100`, `?scheduler=interval`, `?timestep=variable`), off by default.
`node tools/measure.js` runs all of them in a headful Chromium 153 (Linux, Xvfb, 60 Hz) and writes
[`docs/lab-01/results.json`](docs/lab-01/results.json). Each measured window is 10 s.

#### 1. A 100 ms busy-wait in `render` every 60th frame

|                                                 |     baseline |               `?jank=100` |
| ----------------------------------------------- | -----------: | ------------------------: |
| frames/s                                        |        60.05 |                 **55.55** |
| steps/s                                         |        60.05 |                 **60.05** |
| frame interval mean ± sd, ms                    | 16.67 ± 0.06 |             18.02 ± 10.51 |
| longest frame, ms                               |         16.8 | **100.0** (9 such frames) |
| most steps in one frame                         |            2 |                     **6** |
| lateness of a 5 ms `setInterval` probe, max, ms |          5.9 |                   **106** |

![Frame intervals: baseline vs 100 ms jank](docs/lab-01/exp1-frametimes.png)

What the player sees: once a second the ship freezes for 100 ms and then jumps forward — six steps run
in one frame, 6 × 8 px = 48 px at full speed instead of 8 px. The HUD shows frames/s falling to ~55 and a
~100 ms frame, while steps/s stays 60: the accumulator receives 0.1 s and pays it back in one go, so the
simulation keeps real time but the motion is no longer smooth.

Why it can't be worked around from JavaScript on the same thread: the rAF callback is one piece of work on
the only thread, and JavaScript runs to completion. While it spins, the event loop can't take the next
task (the 5 ms timer waited 106 ms; key events wait the same way), can't drain anybody else's
microtasks, and the browser can't run style, layout or paint — the frame simply lasts 100 ms (6 vsyncs).
There is no preemption and no API to interrupt the running function. The only fixes are to not do the work
there: split it into chunks that return to the event loop between them, or move it to a Worker (another
thread).

#### 2. `setInterval(frame, 16)` instead of `requestAnimationFrame`

Tab visible, 10 s:

|                                                      |          rAF | `setInterval(frame, 16)` |
| ---------------------------------------------------- | -----------: | -----------------------: |
| renders/s on a 60 Hz display                         |        59.97 |                **62.48** |
| frame interval mean ± sd, ms                         | 16.67 ± 0.06 |             16.00 ± 0.21 |
| min … max, ms                                        |  16.5 … 16.8 |              13.9 … 18.1 |
| display refreshes with exactly one render            |    599 / 599 |                574 / 599 |
| display refreshes with two renders (one never shown) |            0 |           **25 (4.2 %)** |

![Frame interval distribution, rAF vs setInterval](docs/lab-01/exp2-intervals.png)

The timer is not tied to the display: 16 ms ≠ 16.67 ms, so it drifts against vsync and every ~0.4 s two
renders land in one refresh — one of them is computed and thrown away, and the interpolated position on
screen jumps by two frames' worth.

Tab hidden for 5 s (another tab opened in front, then the game tab activated again):

|                                       | rAF                                        | `setInterval`                                |
| ------------------------------------- | ------------------------------------------ | -------------------------------------------- |
| frames while hidden                   | **0**                                      | 6 (34, 808, 1000, 1000, 1000, 1000 ms apart) |
| first frame after return              | Δ = 5033 ms → clamped to 0.25 s → 15 steps | Δ = 197 ms → 12 steps                        |
| simulated time over the 7.05 s window | 2.28 s (the game paused)                   | 3.50 s (it crawled at ¼ speed)               |

![Frame intervals around a 5 s hidden period](docs/lab-01/exp2-background.png)

rAF stops completely in a background tab: no CPU, no battery, and on return the clamp turns the 5 s gap
into 15 steps — the game effectively paused. `setInterval` keeps waking the page, throttled by Chrome to
once a second, and draws frames nobody sees; each tick brings a 1 s delta, which the clamp cuts to 0.25 s,
so the world moves in slow motion. Three reasons rAF is the right tool: it runs once per display refresh,
right before paint (no double or missed frames, and 120/144 Hz work automatically); it pauses in hidden
tabs; its timestamp is the frame's time, so all rAF callbacks in a frame agree on "now".

#### 3. Variable timestep (`simulate(dt)` once per frame) under CPU throttling

Hold ↑ from rest; the probe logs the ship at the first step where 5 s of simulated thrust have passed.
Throttling is `Emulation.setCPUThrottlingRate`, the same mechanism as DevTools' 6× and 20× slowdown.

| Timestep | CPU          | frames/s | `simulate` calls | sim time at log, s |        y after 5 s |
| -------- | ------------ | -------: | ---------------: | -----------------: | -----------------: |
| fixed    | 1×           |     60.0 |              300 |              5.000 | 267.52068280919093 |
| fixed    | 1× (again)   |     60.0 |              300 |              5.000 | 267.52068280919093 |
| fixed    | 6×           |     59.6 |              300 |              5.000 | 267.52068280919093 |
| fixed    | 20×          |     16.1 |              300 |              5.000 | 267.52068280919093 |
| fixed    | uncapped fps |    244.5 |              300 |              5.000 | 267.52068280919093 |
| variable | 1×           |     60.1 |              301 |             5.0165 |  259.6006720989103 |
| variable | 1× (again)   |     60.0 |              301 |             5.0165 | 259.60080304822804 |
| variable | 6×           |     59.8 |              300 |             5.0164 |  259.6316565498671 |
| variable | 20×          |     23.5 |              118 |             5.0498 | 243.39253285592486 |
| variable | uncapped fps |    521.9 |             2607 |             5.0011 |  267.1484364651003 |

With the fixed step all five runs agree to the last digit: the simulation saw exactly the same 300 calls
with `dt = 1/60`. With the variable step no two runs agree, not even two unthrottled ones (rAF timestamps
jitter by 0.1–0.2 ms). At 6× our frame still fits in the budget (work ≤ 10.5 ms < 16.7 ms), so the frame
rate barely moved and the difference is small; at 20× the frame rate fell to 23.5 and the run made 118
steps of ~42 ms — the ship is logged 16 px away from the 1× position. Most of the visible gap is the
overshoot (a variable step can't stop at exactly 5.000 s), the rest is integration error: Euler with
drag gives a different answer for a different `dt`. The speed cap hides much of it here; with collisions
(Lab 2) a fraction of a pixel decides hit or miss, and in multiplayer (Lab 5) client and server must
compute the same state from the same inputs, which only a fixed step guarantees.

### Console experiments (Chromium 153)

| Snippet                                                     | Output                                     |
| ----------------------------------------------------------- | ------------------------------------------ |
| `log 1; setTimeout(2); Promise.then(3); log 4`              | `1 4 3 2`                                  |
| …plus `queueMicrotask(5)` after the promise                 | `1 4 3 5 2`                                |
| `setTimeout(timer, 0)` + 2 s `while` loop                   | `done` at 1999 ms, then `timer` at 2000 ms |
| `for (var i…) setTimeout(log i)` / same with `let`          | `3 3 3` / `0 1 2`                          |
| `this` in a classic script / in a module                    | `[object Window]` / `undefined`            |
| reading another module's top-level `const` without `import` | `ReferenceError: secret is not defined`    |
| rAF `now - last` over 100 frames                            | 16.5 … 16.8 ms, mean 16.666 ms             |

### What I learned

- "Single-threaded" is concrete: one 100 ms function costs 100 ms of everything — input, timers, paint.
  The loop must stay far under 16.7 ms, and heavy work has to be cut into pieces or moved off the thread.
- Microtasks run before the next task and before rendering, which is why `3` beats `2` and why an
  endless promise chain can freeze a page that an endless `setTimeout` chain cannot.
- The accumulator separates simulation time from display time: steps/s = 60 everywhere, frames/s = the
  display. The renderer's job is only to blend the last two states with `alpha`.
- Determinism is designed in: fixed `dt`, pure update function, fixed world size, no DOM or clock in the
  simulation. That is what will let the same code run on the server in Lab 5.

---

## Lab 2 — Objects, Prototypes, and `this`: The Entity Model

### What I built

| Class       | Extends  | Adds                                                                                                                                                                             |
| ----------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Vector2`   | —        | immutable 2D vector: `add`, `sub`, `scale`, `dot`, `length`, `normalize`, `rotate`, `fromAngle`; never mutates `this` or the argument                                            |
| `Entity`    | —        | `#id` from a private `static #nextId`, read-only `get id()`; `pos`, `vel`, `angle`, `radius`, `kind`, `alive`; default `update` (drift); `prevPos`/`prevAngle` for interpolation |
| `Ship`      | `Entity` | Lab 1 physics (`integrate` is still a pure function), private `#hp` with `get hp()` and no setter, private `#cooldown`, `fire()`, `damage()`, effects from pickups               |
| `Bullet`    | `Entity` | `ttl`, `damage`, `ownerId`                                                                                                                                                       |
| `Asteroid`  | `Entity` | three sizes, private `#hp`, splits in two when destroyed                                                                                                                         |
| `Pickup`    | `Entity` | stationary; carries a `pickup` component `{ effect, duration }`                                                                                                                  |
| `Explosion` | `Entity` | 8–48 particles (plain objects), not collidable                                                                                                                                   |

Inheritance is one level everywhere (a test checks `Object.getPrototypeOf(C.prototype) === Entity.prototype`
for every class).

**`World`** keeps entities in a `Map<id, Entity>`, is iterable (`*[Symbol.iterator]`), filters lazily with
the generator `*ofKind(kind)`, and never changes the Map while iterating it: `despawn` only marks an
entity dead and the sweep at the end of the step removes it; entities spawned during a step (bullets
fired in `Ship.update`) wait in a pending list and join after the sweep. One step runs:

```
save previous state → apply controls → homing system → update all → wrap
→ collision system (pairs) → collision rules → timers (respawn) → director → sweep dead → add pending
```

- **Collisions** (`sim/collision.js`) are a separate function: collidable entities in, overlapping pairs
  out, circle–circle on the torus (two ships can touch through the seam). It is injected into `World`
  (`new World({ broadphase })`), so Lab 7 can swap in a spatial hash. What a pair _means_ is in
  `sim/rules.js`: a list of `{ name, match, apply }` checked in order — bullet hits (damage, no friendly
  fire on yourself), ship rams asteroid (bounce + 25 damage), ship rams ship, asteroids bounce
  (momentum is conserved, a test checks it), pickups.
- **Damage and respawn:** `#hp` is private; `damage()` respects a short invulnerability after a hit and
  after spawning. A destroyed ship becomes an `Explosion`, the killer gets +200 and the player respawns
  after 2 s of _game_ time (`world.after(2, …)`, not `setTimeout`: pausing the game pauses the timer)
  at a random spot ≥ 180 px from everything (or the roomiest of 40 tries). Asteroids give 20/50/100 by size. The scoreboard shows score,
  kills, deaths, hp and active effects; a feed shows kills and pickups.
- **The opponent** is a bot that produces the same controls object as the keyboard: it turns to the
  nearest enemy ship (or asteroid), keeps its distance and fires when aligned.
- **Determinism is kept:** the simulation has no `Math.random()` (a seeded PRNG lives in the world),
  entities update in Map insertion order, and timers run on game time.

![A kill: the bot's ship becomes an explosion, +200 in the feed, "respawning…" on the scoreboard](docs/lab-02/kill.png)

### The `this` bug

`Ship.fire()` uses `this` (`this.#cooldown`, `this.pos`, `this.world`). Wiring it to the keyboard the
naive way:

```js
window.addEventListener("keydown", ship.fire); // passes the function, not the call
```

On the first key press the console shows
`TypeError: Cannot read private member #cooldown from an object whose class did not declare it`
(open the game with `?thisbug` and press any key — the error also appears in the feed).

![?thisbug: the TypeError in the feed](docs/lab-02/thisbug.png)

Why: `ship.fire` is just a function value; the object to the left of the dot is gone by the time it is
called. `this` is decided at the call site, and `addEventListener` calls listeners with
`this = currentTarget`, i.e. `window`. `window` has no `#cooldown`, so reading the private field throws.
(Called as a plain `fire()` it would be `undefined` — classes and modules are strict.) Private fields
make the bug loud; with a public `this.cooldown` it would silently read `window.cooldown` and misbehave.

The fix I use: **don't pass the method at all.** Firing is a control (`controls.fire`), read by the
simulation step and passed to `ship.update`, which calls `this.fire()` with the ship to the left of the
dot. That also keeps the step deterministic and rate-limited by the cooldown. Where a callback is
genuinely needed, the alternatives (all tested in `test/this-and-composition.test.js`):

| Fix               | Code                                             | Downside                                                                                                                                                                           |
| ----------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| arrow wrapper     | `addEventListener("keydown", () => ship.fire())` | a new function each time you write it, so `removeEventListener` needs the same reference stored somewhere                                                                          |
| `bind`            | `const fire = ship.fire.bind(ship)`              | a bound copy; `this` can never be changed again (not even by `.call`), and you still have to keep the reference to remove the listener                                             |
| arrow class field | `fire = () => { … }`                             | one function object per instance instead of one on the prototype: 1,000 bullets → 1,000 copies; it is also not on the prototype, so `super.fire` and overriding behave differently |

The same family of bug appears with timers: the respawn is `world.after(2, () => spawnShipFor(world, id))`,
not a detached method.

### Design write-up: composition instead of a deeper tree

Two features of this lab cut across the class tree: **homing** (a bullet that steers, an asteroid that
hunts ships) and **pickups** (stationary, collidable, not a ship). With inheritance alone the tree would
have to look like this:

```
Entity
├── MovingEntity
│   ├── Bullet
│   │   └── HomingBullet          ← homing logic, copy #1
│   ├── Asteroid
│   │   └── HuntingAsteroid       ← homing logic, copy #2 (or a shared HomingMovingEntity in between,
│   │                                which then forces Ship to inherit homing it doesn't use)
│   └── Ship
└── StaticEntity
    └── Pickup
        ├── ShieldPickup
        ├── RapidFirePickup
        └── HomingPickup
```

Four levels, homing written twice (or pushed up into a class everybody inherits), a subclass per pickup
effect, and the first new combination — an asteroid that drops a pickup when it breaks, a ship that is
itself a prize — needs yet another branch or multiple inheritance, which JavaScript doesn't have.

What I did instead (Nystrom's _Component_ pattern, the light version — components as fields, systems that
look for them):

- **`homing`** is plain data: `e.homing = homing({ targets, turnRate, range, ignorePlayer })`. One function,
  `homingSystem(world, dt)`, steers every entity that has the field, whatever its class. Hunter asteroids
  are ordinary `Asteroid`s with the component; bullets get it when the ship has the homing pickup; when a
  hunter splits, the pieces copy the component (`{ ...parent.homing }`) — it is data, so copying is trivial.
- **`pickup`** is plain data too: `{ effect, duration }`. The collision rule matches the _component_
  (`b.pickup != null`), not the class, so any entity carrying it is collected — a test attaches it to an
  asteroid and the ship picks it up. Effects are entries in `ship.effects` (a `Map` name → seconds left)
  read where they matter: `damage()` checks `shield`, `fire()` checks `rapid` and `homing`.
- **Collision behaviour is data:** the rules table pairs kinds/components with functions instead of
  overriding `onCollide` in every subclass.

Why this over the tree: each feature lives in one place; any combination is one more field, not one more
class; the classes stay one level deep and small; and components are plain JSON-able data, which is
exactly what Lab 5 has to send over the network. The cost: nothing stops a typo like `e.homnig` and
systems must check `if (e.homing)` — Lab 6 (TypeScript) is where that gets types.

### Determinism, again

`node tools/framerate-table.js` now runs the whole match — you, the bot, asteroids, bullets, pickups — for
5 s on fake displays and prints a fingerprint of the world:

| Timestep                                 | 30 Hz                    | 60 Hz                    | 75 Hz                    | 120 Hz                   | 144 Hz                   | 240 Hz                   |
| ---------------------------------------- | ------------------------ | ------------------------ | ------------------------ | ------------------------ | ------------------------ | ------------------------ |
| fixed: `simulate` calls / score / digest | 300 / 190:0 / `0ed953bd` | 300 / 190:0 / `0ed953bd` | 300 / 190:0 / `0ed953bd` | 300 / 190:0 / `0ed953bd` | 300 / 190:0 / `0ed953bd` | 300 / 190:0 / `0ed953bd` |
| variable: `simulate` calls / score       | 150 / 470:20             | 300 / 190:50             | 375 / 490:0              | 600 / 340:50             | 720 / 240:0              | 1200 / 240:0             |

With a variable step even the score depends on the monitor.

### World.step cost (baseline for Lab 7)

`node tools/bench-world.js`, N small asteroids, naive O(n²) collisions, Node 22:

| Entities | Pair checks | `World.step`, ms |
| -------: | ----------: | ---------------: |
|      100 |       4,950 |             0.14 |
|      500 |     124,750 |             1.47 |
|    1,000 |     499,500 |             5.81 |
|    2,000 |   1,999,000 |             25.5 |
|    5,000 |  12,497,500 |              157 |

A real match has ~20–40 entities (≈0.01 ms per step), so O(n²) is fine for now; it stops fitting the
16.7 ms frame somewhere between 1,000 and 2,000 entities.

### Console experiments (Chromium 153)

| Snippet                                                         | Result                                                                                                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `const b = Object.create(a)`, then change `a.hello`             | `b.hello()` returns the new value; `Object.hasOwn(b, "hello")` is `false` — lookup, not copy                                                     |
| `class A { m() { return this } }; const m = new A().m; m()`     | `undefined` (default binding, strict); `m.call(a) === a`                                                                                         |
| `const o = { "1": "x" }; o[1]` / `new Map([[1, "x"]]).get("1")` | `"x"` (object keys become strings) / `undefined` (Map keys keep their type)                                                                      |
| `({})["constructor"]` / `new Map().get("constructor")`          | a function (inherited key!) / `undefined`                                                                                                        |
| `new Ship()` chains                                             | `s → Ship.prototype → Entity.prototype → Object.prototype`; `Ship → Entity → Function.prototype`; `update` lives on `Ship.prototype`, not on `s` |
| `Ship()` without `new`                                          | `TypeError: Class constructor Ship cannot be invoked without 'new'`                                                                              |

### What I learned

- `this` belongs to the call, not to the function. Passing `obj.method` around is passing a function
  without its object; the private field turned that into an immediate, readable error.
- Classes are a good fit for the shared core (identity, motion, update) and a bad fit for features that
  cut across kinds; for those, data-only components plus systems are simpler and serialise for free.
- A `Map` as the entity store gives a stable order (determinism), numeric keys and no inherited keys;
  deferring spawn and despawn removes a whole class of "modified while iterating" bugs.

---

## Lab 3 — Asynchronous JavaScript: Promises, async/await, and the Loading Screen

### What I built

**Asset pipeline** (`src/assets/loader.js`). `public/assets/manifest.json` lists 13 files — three sprite
sheets with JSON atlases, four sounds, three arena definitions — each marked required or optional.

- `fetchOk` is `fetch` plus the checks every caller needs: `res.ok` (fetch fulfils on a 404) and,
  optionally, the content-type (see the SPA row of the gallery). `fetchJson` reads the body as a second
  step and turns a parse failure into a `SyntaxError` that names the file.
- `loadImage` (fetch → blob → `createImageBitmap`), `loadAudio` (fetch → `arrayBuffer` →
  `decodeAudioData`), `loadJson` — each takes an `AbortSignal`.
- `withRetry(fn, { attempts, baseMs, maxMs, timeoutMs, signal })`: each attempt gets its own
  `AbortSignal.timeout`, combined with the caller's signal via `AbortSignal.any`. Retried: network
  errors, timeouts, 5xx, 408, 429. Not retried: other 4xx, bad JSON, undecodable data, a wrong
  content-type, the caller's abort. Waits use full jitter: `random() · min(maxMs, baseMs · 2^(n-1))`.
- `loadAll(manifest, { onProgress, signal, sequential })`: `Promise.all` over the items, each wrapped so
  it reports progress when it settles. A failed **required** item rejects with a `LoadError` and aborts
  the remaining downloads (Promise.all cancels nothing by itself); a failed **optional** item is recorded
  and its value is `null` — the game degrades instead of not starting.

**Loading screen**: drawn on the canvas — a real bar (files settled / total), every file with its status,
time and attempts, retry messages as they happen; on failure a **Retry** button; Esc cancels. The match
only starts after `await loadGameAssets(...)`.

**Sprites and sound.** `tools/make_assets.py` draws the sheets (ships, bullets, pickups / 24 asteroid
frames / particles) at 2× for retina and synthesises the sounds; the renderer uses `drawImage` with source
rectangles from the atlases and falls back to the Lab 2 vector drawing for any sheet that failed. Sound is
Web Audio: the `AudioContext` exists from the start (decoding works while it is suspended), buffers are
decoded during loading, and the first click or key press — the lobby's **Join** at the latest — resumes it.
Each effect is an `AudioBufferSourceNode` → gain → stereo panner (panned by the event's x).

**Event bus.** `World extends EventTarget` and dispatches `CustomEvent`s: `fired`, `hit`, `exploded`,
`kill`, `score`, `pickup`. `audio/sound.js` and `ui/hud.js` subscribe; nothing in `src/sim/` imports them
(a test scans every import in `sim/`). The listeners of a match are registered with one `AbortSignal`,
so leaving the match removes all of them with a single `abort()`.

**Lobby.** `GET /api/rooms` is served by `server/rooms.js`, mounted as Vite middleware (Lab 4 moves it
into a Node server); player counts drift every 5 s. `class Lobby extends EventTarget` (no DOM) refreshes
every 3 s while visible, gives every request a 2.5 s `AbortSignal.timeout`, aborts the previous request
when a newer one starts, aborts everything in `stop()` — called on Join, and when the tab is hidden — and
emits `loading`, `rooms`, `error`, `join`. `lobby-view.js` only renders those events and calls
`lobby.join(roomId, name)`. Joining starts a local match in the room's arena (`classic`, `belt` or
`open`, from the loaded arena files).

![Loading screen mid-load (latency 400 ms per file)](docs/lab-03/loading.png)
![Lobby](docs/lab-03/lobby.png)

### Sequential vs concurrent loading

`node tools/measure-loading.js` (Chromium 153 against `vite preview`, 3 runs each, median):

| Per-file latency        | Concurrent (`Promise.all`) | Sequential (`await` in a loop) |
| ----------------------- | -------------------------: | -----------------------------: |
| none (localhost)        |                      36 ms |                          58 ms |
| 200 ms (`?latency=200`) |                 **614 ms** |                   **2,679 ms** |

Sequential is 13 × ~205 ms. Concurrent is not ~205 ms but three times that: the dev/preview server
speaks HTTP/1.1, where Chromium opens at most 6 connections per host, so 13 files go in three waves
(the loading screen shows them finishing in groups of six). Over HTTP/2 they would all share one
connection. On localhost the difference is small because there is almost nothing to wait for.

### Five ordering puzzles

Each was run 10 times in Chromium (`node tools/run-puzzles.js`, results in `docs/lab-03/puzzles.json`);
every run gave the same order.

1. **`await` vs a `.then` chain**

   ```js
   async function load() { log("A"); await null; log("B"); await null; log("C"); }
   Promise.resolve().then(() => log("D")).then(() => log("E"));
   load();
   log("F");
   ```

   **`A F D B E C`** — D is queued first; `await null` queues B behind it; each continuation queues the
   next only when it runs, so the two chains alternate.
2. **`setTimeout` inside `.then`**

   ```js
   setTimeout(() => log("T1"), 0);
   Promise.resolve().then(() => { log("P1"); setTimeout(() => log("T2"), 0); queueMicrotask(() => log("M1")); });
   log("S");
   ```

   **`S P1 M1 T1 T2`** — M1 joins the microtask queue that is still draining; T2 is a task scheduled after
   T1 was.
3. **`requestAnimationFrame`, timers and microtasks**

   ```js
   requestAnimationFrame(() => {
     log("R1");
     Promise.resolve().then(() => log("R1-micro"));
     setTimeout(() => log("R1-timer"), 0);
   });
   requestAnimationFrame(() => log("R2"));
   setTimeout(() => log("T"), 0);
   Promise.resolve().then(() => log("M"));
   log("S");
   ```

   **`S M T R1 R1-micro R2 R1-timer`** — the timer task runs before the next rendering step; microtasks run
   after _each_ rAF callback (R1-micro before R2); a timer set inside rAF waits until after the frame.
4. **An async function that returns a promise**

   ```js
   async function f() { return 1; }
   async function g() { return Promise.resolve(2); }
   f().then((v) => log("f" + v));
   g().then((v) => log("g" + v));
   Promise.resolve().then(() => log("p1")).then(() => log("p2")).then(() => log("p3"));
   ```

   **`f1 p1 p2 g2 p3`** — returning a promise from an `async` function costs two extra microtask hops
   (resolve-thenable job, then the inner `.then`), so g2 lands two ticks after f1.
5. **`Promise.race`: the loser keeps running**

   ```js
   const wait = (ms, v) => new Promise((r) => setTimeout(() => { log("timer " + v); r(v); }, ms));
   (async () => { const winner = await Promise.race([wait(30, "slow"), wait(10, "fast")]); log("race " + winner); })();
   log("sync");
   ```

   **`sync, timer fast, race fast, timer slow`** — race settles with the first, but nothing is cancelled:
   the slow timer still fires. That's why the loader uses `AbortSignal`, not `race`, for timeouts.

### Failure gallery

Every case runs against the real preview server with fault routes from `server/dev-faults.js`
(`?fault=…`); screenshots in `docs/lab-03/`. In no case does the page throw.

| Fault                                                | What happens                                                                                                                                   | Outcome                                                                                                                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `404` — `fx.png` answers 404                         | `HttpError 404`, not retried (1 attempt); fx is optional                                                                                       | game starts with vector particles; notice "Missing optional files … HTTP 404" ([shot](docs/lab-03/fault-404.png))                                               |
| `spa` — `fx.png` points to a file that doesn't exist | the server's SPA fallback answers **200 + index.html**; `res.ok` passes, the content-type check catches it (`expected image/*, got text/html`) | same graceful start ([shot](docs/lab-03/fault-spa.png)) — found while building the 404 case: without the check the error was a confusing "could not be decoded" |
| `timeout` — `belt.json` answers after 10 s           | each attempt times out at 2.5 s, 3 attempts with backoff, then `LoadError`                                                                     | "Network timeout: arenas/belt.json did not answer in time (3 attempts)" after 8.3 s + **Retry** ([shot](docs/lab-03/fault-timeout.png))                         |
| `abort` — cancelled 400 ms in (or Esc)               | every in-flight download aborted, items marked ⊘                                                                                               | "Loading cancelled" + **Retry**; Retry loads everything and opens the lobby ([shot](docs/lab-03/fault-abort.png))                                               |
| `badjson` — `belt.json` truncated                    | `SyntaxError`, not retried; required → the other downloads are aborted                                                                         | "Corrupt file: … Unterminated string in JSON at position 86" + **Retry** ([shot](docs/lab-03/fault-badjson.png))                                                |
| `flaky` — `ships.png` answers 503 twice              | retried with backoff, succeeds on attempt 3                                                                                                    | the player sees "retry #2 in 210 ms", then the lobby ([shot](docs/lab-03/fault-flaky.png))                                                                      |
| `lobbyFault=slow` — `/api/rooms` answers after 8 s   | 2.5 s `AbortSignal.timeout` on the request                                                                                                     | lobby shows "⚠ no answer in 2500 ms" and keeps polling ([shot](docs/lab-03/fault-lobby-timeout.png))                                                            |

![Timeout: three attempts, then Retry](docs/lab-03/fault-timeout.png)

### Tests

74 tests (`npm test`). New for this lab: `fetch` fulfils on 404 and `fetchOk` rejects; bad JSON is a
`SyntaxError`; the retry table; 503→503→200 succeeds with waits of 250 and 400 ms (jitter pinned);
a 404 is tried once; per-attempt timeouts are retried and then given up; abort during backoff stops at
once; `loadAll` concurrent ≈ slowest item and sequential ≈ sum; optional failures degrade, a required one
aborts its siblings; the lobby's timeout, abort-on-stop, interval, supersede and join validation; world
events; the "sim imports nothing outside sim/" scan. One Node detail found on the way: the timer behind
`AbortSignal.timeout` doesn't keep Node's event loop alive, so a test whose only pending work is a hung
request finishes before the timeout fires — the fake request has to hold a timer of its own.

### What I learned

- `fetch` has two steps and two kinds of failure: the promise rejects only when there was no response
  (network, abort); every status, including 404 and 500, is a fulfilled response that has to be checked.
  And even a 200 can be the wrong file.
- Promises can't be cancelled; the work can. One `AbortSignal` threads through fetch, my own
  functions, timers and even `addEventListener`, and `AbortSignal.timeout` / `AbortSignal.any` compose.
- `Promise.all` is for "all or nothing" and says nothing until the end; progress needs per-item
  wrapping, partial failure needs a decision per item, and fail-fast needs an explicit abort.
- An event bus keeps the simulation pure: it announces what happened; sound and HUD decide what to do
  with it — and they can be detached in one call.
