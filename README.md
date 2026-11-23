# dogfight

A real-time multiplayer arena for the browser, built lab by lab in the
[JavaScript course](https://github.com/rmalkevy/Programming-Practice-Projects/blob/main/courses/javascript/README.md).
Theme: spaceships in a wrap-around arena. After Lab 1 it is a single ship on a canvas, flown with the
keyboard, driven by a fixed-timestep simulation.

![The ship, the HUD (steps/s, frames/s, frame time) and the frame-time strip](docs/lab-01/game.png)

## Run it

```bash
nvm use            # Node 22 (see .nvmrc)
npm install
npm run dev        # http://localhost:5173
```

| Key       | Action                        |
| --------- | ----------------------------- |
| ← → / A D | turn                          |
| ↑ / W     | thrust                        |
| ↓ / S     | brake (gentle reverse thrust) |
| P         | pause the simulation          |
| H         | hide / show the HUD           |

| Script                              | What it does                                                      |
| ----------------------------------- | ----------------------------------------------------------------- |
| `npm run check`                     | Biome: lint + format check (`npm run format` fixes formatting)    |
| `npm test`                          | `node --test`: loop, physics, input (21 tests, no browser needed) |
| `npm run build` / `npm run preview` | production build / serve it on :4173                              |

## Layout

```
index.html               <canvas> + <script type="module" src="/src/main.js">
src/
  main.js                wires everything, starts the loop
  loop.js                createLoop({ step, simulate, render }) — rAF + clamped accumulator
  input.js               createInput(target) — closure over key state; readControls()
  sim/ship.js            ship state + integrate(ship, controls, dt) — pure, no DOM
  sim/arena.js           fixed 1600×900 world, wrap-around
  render/canvas.js       DPR-aware, resizable canvas; fits the arena into the window
  render/interpolate.js  lerp, shortest-arc angle lerp, lerp across the wrap seam
  render/draw.js         arena, ship, HUD, frame-time strip
  dev/experiments.js     URL flags for the Lab 1 experiments + measurement probe
test/                    node:test suites
tools/                   fake-display driver, frame-rate table, browser measurements
docs/lab-01/             measured results (results.json) and charts
```

---

## Lab 1 — The Event Loop Is the Game Loop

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
