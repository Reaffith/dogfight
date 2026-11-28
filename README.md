# dogfight

[![CI](https://github.com/Reaffith/dogfight/actions/workflows/ci.yml/badge.svg)](https://github.com/Reaffith/dogfight/actions/workflows/ci.yml)

A real-time multiplayer arena for the browser: spaceships in a wrap-around world, up to eight
players in a room, and a Node server that runs the one true simulation at 30 Hz. Your own ship is
predicted and reconciled, everyone else is interpolated 100 ms in the past, so it feels instant at
100 ms of round trip. Built lab by lab in the
[JavaScript course](https://github.com/rmalkevy/Programming-Practice-Projects/blob/main/courses/javascript/README.md),
from a `requestAnimationFrame` loop (Lab 1) to a container with metrics and a tag-triggered deploy (Lab 8).

**▶ Play: <https://dogfight-reaffith.fly.dev>** · install it from the browser's menu (it is a PWA) ·
live server dashboard: [`/dashboard.html`](https://dogfight-reaffith.fly.dev/dashboard.html) ·
what is running: [`/health`](https://dogfight-reaffith.fly.dev/health) (deployed from the tag `v1.0.0`
by the release workflow — see [Deploy](#deploy)).

![Two windows in one room at 100 ± 30 ms round trip and 2 % packet loss, netgraph on (Lab 5)](docs/lab-05/dogfight.gif)

## How to play

Pick a pilot name and a room in the lobby, press **Join**; anyone who joins the same room is in the
same match (8 seats; the server can fill empty seats with bots). Shoot ships and asteroids, collect
pickups, don't get hit. **Local** in the lobby is the offline match against a bot (no server needed).
The game needs a keyboard — see the keys under [Run it](#run-it).

## Run it locally in three commands

```bash
npm install                 # Node 22.18+ (.nvmrc); all three workspaces
npm run build               # the client, into client/dist
npm start                   # http://localhost:8080 — the Node server serves the game and the API
```

Or the production image: `docker compose up --build` (same port).

## Architecture

```mermaid
flowchart LR
  subgraph B["Browser — client/"]
    K["keyboard → Controls"] --> P["NetGame: prediction + reconciliation"]
    I["interpolation, 100 ms behind"] --> R["canvas renderer · HUD · sound"]
    P --> R
  end
  subgraph S["shared/ — runs on both sides"]
    W["World.step: deterministic simulation, fixed 1/30 s"]
    C["protocol: zod schemas · binary codec (DataView)"]
  end
  subgraph N["Node server — server/"]
    U["upgrade: Origin check · per-IP limits"] --> WS["ws: rate limits · heartbeat · slow clients"]
    WS --> RM["RoomManager → Room"] --> M["Match: inputs → step → snapshot, 30 Hz"]
    H["HTTP: client files · /api · /health · /ready · /metrics"]
  end
  K -- "INPUT, binary, 30/s" --> U
  M -- "snapshot, binary, 30/s · JSON control messages" --> P
  M --> I
```

One process holds every room in memory (a room can't be split across processes — see
[Limitations](#known-limitations)). `shared/` is imported by both sides: the client predicts with
exactly the code the server runs, which is why a prediction is off by float32 rounding and not by
pixels.

## The numbers

| What                                                  | Measured                                                                             | Where                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Snapshot, JSON → binary                               | 3 870 → **551 bytes**, 138 → **16 KB/s** per client                                  | [Lab 5](#binary-protocol)                                                    |
| Input → screen at 100 ms RTT, prediction off → on     | 229 → **31 ms**                                                                      | [Lab 5](#measurements)                                                       |
| Allocated in 30 s of play (8 ships), before → after   | 157 → **51 MB** (−68 %); minor GCs 28–30 → 12–14                                     | [Lab 7](#before--after-30-s-8-ships)                                         |
| Frame work p99 (simulate + render), 8 ships           | 4.8–5.4 → **3.7–4.4 ms** (budget 16.7)                                               | [Lab 7](#before--after-30-s-8-ships)                                         |
| Capacity of one process (2 vCPU)                      | **≈ 550 players** (70 rooms); bottleneck: the event loop's CPU, mostly socket writes | [Lab 7](#load-test-how-many-players-one-process-holds)                       |
| Image                                                 | **143 MB** uncompressed, 51 MB compressed; `docker stop` → exit 0 in **0.2 s**       | [Lab 8](#lab-8--ship-it-production-node-docker-metrics-and-a-public-address) |
| A client flooding garbage, the other rooms' tick p99  | ≤ 2.8 ms calm, ≤ 2.3 ms under attack (within the noise)                              | [Lab 8](#chaos)                                                              |
| Round trip, my home connection in Ukraine → Frankfurt | **34 ms** p50, 37 ms p95 (90 pings), no snapshot lost                                | [Lab 8](#two-strangers)                                                      |

## Known limitations

- **One instance.** A room lives in one process's memory, and every player of a room must reach that
  process; two instances behind a round-robin balancer would split rooms. Capacity is therefore one
  process: ≈ 550 players on the 2-vCPU machine of the load test, fewer on a shared-cpu-1x VM (fly.toml
  caps it at 300 connections). Scaling out needs sticky routing by room id or a shared bus (below).
- **One region.** The server is in Frankfurt; a player in Asia has 250+ ms of round trip, and while
  their own ship stays responsive (prediction), everyone else is shown 100 ms + half that late.
- **No lag compensation.** The server decides hits on its present; remote ships are drawn 100 ms in
  the past. At high round trips a shot that looked like a hit can miss.
- **Tunnelling at 30 Hz.** A bullet and a ship flying head-on close 34.7 px per server tick, more than
  the 34-px window in which they overlap; rarely, a bullet passes through (Lab 7 test).
- **Phones install it, but don't play it.** The PWA installs and opens full-screen, but the controls
  are a keyboard's — there are no touch controls yet.
- **Nothing persists.** No accounts; match logs (replays) live in the container's `/tmp` and go away
  with every deploy.

## What I'd do next

- **Sticky sessions** (route by room id — Fly's `fly-replay` header, or nginx `hash $room`) to run
  several instances; then **Redis pub/sub** between them so one room could span instances, and measure
  the added latency.
- **Lag compensation**: keep 200 ms of past world states on the server and test a shot against the
  world the shooter saw.
- **Touch controls** for phones, and matchmaking ("play now" instead of picking a room).
- Decode snapshots into preallocated buffers (structure of arrays) — the last allocation that reaches
  the old generation (Lab 7).
- Error tracking (Sentry) next to the logs, and an accounts + leaderboard service.

## Tags

| Tag                | What it added                                                                        |
| ------------------ | ------------------------------------------------------------------------------------ |
| `lab-01`           | the event loop is the game loop: rAF, fixed-step accumulator, measurements           |
| `lab-02`           | the entity model: prototypes, `this`, composition, determinism                       |
| `lab-03`           | async loading: promises, `async`/`await`, the loading screen and its failures        |
| `lab-04`           | Node: HTTP API, rooms, WebSocket server, streams, backpressure                       |
| `lab-05`           | the server runs the game: prediction, reconciliation, interpolation, binary protocol |
| `lab-06`           | TypeScript under `strict`, zod at every boundary                                     |
| `lab-07`           | Vitest, fast-check, Playwright, CI; profiling, pooling, bots, load test              |
| `lab-08`, `v1.0.0` | production: graceful shutdown, health, pino, metrics, hardening, Docker, deploy, PWA |

## Run it

Development:

```bash
nvm use            # Node 22.18+ (see .nvmrc): runs .ts files natively (type stripping)
npm install        # all three workspaces (shared/, client/, server/)
npm run dev        # Node server on :8080 (node --watch) + Vite on http://localhost:5173
                   # (Vite proxies /api, /health and /ws to the server)
npm run typecheck  # tsc --noEmit in every workspace (Vite and Node strip types, they don't check them)

npm run build && npm start   # production: http://localhost:8080, Node serves client/dist
```

| Key       | Action                                                               |
| --------- | -------------------------------------------------------------------- |
| ← → / A D | turn                                                                 |
| ↑ / W     | thrust                                                               |
| ↓ / S     | brake (gentle reverse thrust)                                        |
| Space     | fire                                                                 |
| P         | pause the simulation                                                 |
| M         | mute / unmute                                                        |
| H         | hide / show the HUD                                                  |
| Esc       | cancel loading / back to lobby                                       |
| Enter     | chat (in a server room)                                              |
| 1 / 2 / 3 | prediction / reconciliation / interpolation on–off (server room)     |
| [ / ]     | interpolation delay −/+ one tick                                     |
| L         | latency injector: off → 100 ms → 100 ± 30 ms, 2 % → 250 ± 50 ms, 5 % |
| N         | netgraph on/off                                                      |

Pickups: **S** shield (no damage for 6 s), **R** rapid fire (6 s), **H** homing bullets (8 s).
Asteroids with a red outline hunt ships.

| Script                        | What it does                                                             |
| ----------------------------- | ------------------------------------------------------------------------ |
| `npm run typecheck`           | `tsc --noEmit` at the root and in every workspace (also in CI)           |
| `npm run check`               | Biome: lint + format check (`npm run format` fixes formatting)           |
| `npm test`                    | Vitest in all workspaces: 54 shared + 84 client + 94 server              |
| `npm run coverage`            | the same with V8 coverage; fails if shared/ drops below 85 %             |
| `npm run e2e`                 | Playwright: two browsers, one room (builds and starts the server itself) |
| `npm run build` / `npm start` | build the client / start the server (serves the build on :8080)          |
| `npm run dev -w server`       | the server alone, restarted on change, reads `server/.env`               |
| `docker compose up --build`   | the production image on :8080 (`docker compose stop`: graceful SIGTERM)  |
| `scripts/docker-check.sh IMG` | size < 200 MB, non-root, healthy, `docker stop` → exit 0 (also in CI)    |

The server is configured only through the environment (`server/.env.example` lists every variable with
its default; `server/src/config.ts` parses them all with a zod schema and refuses to start on a bad value):
`PORT`, `HOST`, `LOG_DIR`, `STATIC_DIR`, `LOG_LEVEL`, `MAX_ROOMS`, `MAX_PLAYERS_PER_ROOM`, `MAX_PAYLOAD`,
`MSG_RATE`, `MSG_BURST`, `INPUT_RATE`, `INPUT_BURST`, `JOIN_TIMEOUT_MS`, `HEARTBEAT_MS`, `SLOW_CLIENT_BYTES`,
since Lab 8 `ALLOWED_ORIGINS`, `MAX_CONNECTIONS_PER_IP`, `HANDSHAKES_PER_IP_PER_S`, `HANDSHAKE_BURST`,
`TRUST_PROXY`, `SHUTDOWN_GRACE_MS`, `APP_VERSION`, `GIT_SHA`, and two switches for
demonstrations — `DEMO_ENDPOINTS=1` (`/api/slow`, replay modes without backpressure) and `DEV_FAULTS=1`
(the Lab 3 `/__dev/` fault routes).

URL flags: `?seed=N` (world seed), `?autostart` (skip the lobby), `?sandbox` (Lab 1: one ship, empty
arena), `?thisbug` (Lab 2 demo), `?fault=404|spa|timeout|abort|badjson|flaky`, `?latency=MS`,
`?sequential`, `?lobbyFault=slow|500` (Lab 3 failure gallery: dev/preview server, or the Node server
with `DEV_FAULTS=1`), `?jank=100`,
`?scheduler=interval`, `?timestep=variable`, `?probe` (Lab 1 experiments). Lab 5, server rooms:
`?codec=json`, `?lag=100&jitter=30&drop=2` (the latency injector), `?predict=0`, `?reconcile=0`,
`?interp=0`, `?delay=N` (interpolation delay in ticks), `?nondet` (Math.random() in the client's
integrate). Lab 7: `?bots=N` (bots in the offline match), `?marks` (User Timing spans),
`?worker` (decode snapshots in a Web Worker). Server: `POST /api/rooms/:id/bots {"count": N}`.
Lab 8 endpoints: `/health` (liveness + version), `/ready` (readiness), `/metrics` (Prometheus),
`/dashboard.html` (a page over `/metrics`).

## Layout

```
package.json               npm workspaces: shared, client, server; `typecheck`
tsconfig.base.json         strict, noUncheckedIndexedAccess, verbatimModuleSyntax, erasableSyntaxOnly
                           (each workspace has a tsconfig.json that extends it; Lab 6)
.github/workflows/ci.yml   typecheck → Biome → tests + coverage → build → Playwright; the Docker image
                           (size, user, health, docker stop) — on every push and PR
.github/workflows/release.yml   tag v* → image → GHCR → Fly.io deploy → /health has the tag's commit
Dockerfile .dockerignore   two stages: build (npm ci, Vite) → runtime (Alpine + node, prod deps only)
compose.yaml fly.toml      local production-like run; the Fly.io app
scripts/docker-*.sh        the image checks and the docker stop experiment (Lab 8)
vitest.config.ts           one Vitest project per workspace, coverage thresholds (Lab 7)
playwright.config.ts e2e/  the two-browser end-to-end scenario (Lab 7)
shared/                    code both runtimes run — no DOM, no node: built-ins (Lab 5); compiled
                           without DOM or Node typings, so using either is a type error
  src/ids.ts               branded EntityId / Tick / Seq / Slot / PlayerId and their guards
  src/bus.ts               Bus<E>: the typed event bus (World, NetGame, Lobby, Connection)
  src/sim/                 the deterministic simulation (moved from client/), arenas.ts, events.ts
  src/protocol/            constants.ts (version, close codes, enums, packed buttons) and
                           protocol.ts — zod schemas for every message, parseClientMessage/ServerMessage
  src/codec/               binary.ts (the DataView format and its spec), json.ts, index.ts (Codec)
  src/net/                 snapshot.ts, prediction.ts, interpolate.ts, hash.ts, scripted.ts
  test/  tools/            unit, property (fast-check) and determinism tests; Lab 5–7 experiments
scripts/dev.ts             npm run dev: server + Vite side by side, one Ctrl+C stops both
client/                    the browser game (paths in the Lab 1–3 sections below are relative to client/;
                           since Lab 6 every src file is .ts — the names are the same)
  index.html               <canvas> + lobby/chat overlays + <script type="module" src="/src/main.ts">
  vite.config.ts           proxy /api, /health, /ws → :8080; Lab 3 fault routes in dev/preview
  src/
    main.ts                wires everything, starts the loop
    view.ts                WorldView<P> / RenderEntity: what renderer, HUD and sound need (structural)
    loop.ts                createLoop({ step, simulate, render }) — rAF + clamped accumulator
    input.ts               createInput(target) — closure over key state; readControls()
    assets/                loader.ts (fetchOk, postJson, withRetry, loadAll), assets.ts (+ schemas)
    audio/ ui/ render/     Web Audio, HUD + chat view, canvas drawing
    lobby/                 lobby.ts (class Lobby extends Bus<LobbyEvents>: list, create, join), lobby-view.ts
    net/                   connection.ts (reconnecting WebSocket), net-game.ts (prediction,
                           reconciliation, interpolation; a WorldView<Slot> to the renderer)
    render/netgraph.ts     the Lab 5 instrument
    dev/                   URL flags, measurement probe, User Timing marks, fault injection
    net/decode-worker.ts   the Lab 7 worker experiment (off by default)
  public/assets/           manifest, sprite sheets + atlases, sounds, arenas
  public/                  manifest.webmanifest, sw.js, icons/ (PWA); dashboard.html + .js (Lab 8)
  test/ tools/             Vitest suites; browser measurements (tools/profile.ts: Lab 7), asset generator
server/                    (Lab 6: `node src/main.ts` — Node 22.18+ strips the types, no build step)
  .env.example             every setting with its default
  src/
    main.ts                process entry: config, SIGINT/SIGTERM → graceful close, exit codes
    index.ts               startServer(): node:http + WebSocketServer on /ws; close()
    config.ts              environment → zod schema → frozen ServerConfig (its type is inferred)
    http.ts                /health, /api/rooms, /api/replays, demo endpoints, then static files
    static.ts              client/dist: MIME types, cache headers, path-traversal guard
    rooms.ts               class Room<P> extends EventEmitter<RoomEvents<P>>; class RoomManager
    ws.ts                  connection lifecycle: join timeout, parseClientMessage, rate limit,
                           heartbeat, roster/chat broadcast, slow-client policy, the room's match
    match.ts               the authoritative game of one room: 30 Hz, inputs → step → snapshots
    netsim.ts              latency injector: lag, jitter and loss per connection
    metrics.ts             /metrics: prom-client registry per server (Lab 8)
    bots.ts heartbeat.ts   server-side bots (the human input path), the ping/pong heartbeat
    ratelimit.ts logger.ts dev-faults.ts
    log/matchlog.ts        object-mode Transform → NDJSON, pipeline() to disk
    log/replay.ts          async generator over a match log; replay list
  test/                    Vitest: units, rooms + streams, HTTP, WebSocket, the real process, bots
  tools/                   big-log generator, the Lab 4 measurements, loadtest.ts (Lab 7),
                           chaos.ts and lab8-experiments.ts (Lab 8)
docs/                      measured results and screenshots per lab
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

---

## Lab 4 — Node.js: EventEmitter, Streams, and the WebSocket Server

### What I built

**Workspaces.** The repo is now two npm workspaces: `client/` (the Vite app from Labs 1–3, moved with
`git mv`) and `server/` (`"type": "module"`, one dependency: `ws`). Every built-in is imported with the
`node:` prefix. `npm run dev` starts both; in production `npm start` serves the built client from Node.

**M1 — HTTP without a framework** (`server/src/http.js`, `static.js`, `config.js`, `main.js`).

| Route                  | What it does                                                                                                                                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`          | status, uptime, rooms, players, connections, dropped messages, rss/heap/external, event-loop delay p50/p99/max (`monitorEventLoopDelay`)                                                                  |
| `GET /api/rooms`       | the room list (the lobby polls it)                                                                                                                                                                        |
| `POST /api/rooms`      | create a room: JSON only (415), body capped at 1 KB (413, the read stops at the cap), validated (400), room limit (409), 201 + `Location`                                                                 |
| `GET /api/replays`     | the match logs, newest first                                                                                                                                                                              |
| `GET /api/replays/:id` | one log streamed as `application/x-ndjson` with `pipeline(createReadStream(file), res)`                                                                                                                   |
| everything else        | `client/dist`: MIME table, `nosniff`, hashed `/assets/index-*.js` cached for a year, `index.html` never; a missing file with an extension is a real 404, an extensionless path falls back to `index.html` |

The traversal guard decodes the path and checks the _resolved_ file is inside the root —
`new URL()` already collapses `/../` and `%2e%2e`, but `..%2f` only becomes a separator after decoding.
The tests send nine traversal variants with a raw `http.request` (fetch would normalise them) and check
that `secret.txt` next to the root is never served. Configuration comes only from the environment,
validated in one place: a bad value stops the process with exit code 2 and a list of every problem.
`SIGINT`/`SIGTERM` → stop accepting, close idle HTTP connections, send `1001` to every WebSocket (2 s
grace, then terminate), flush every open match log, exit 0; a second signal exits at once.

**M2 — rooms and the WebSocket lifecycle** (`rooms.js`, `protocol.js`, `ws.js`).
`class Room extends EventEmitter` holds a `Map` of players and emits `join`, `leave`, `chat`, `empty`
and `event` (every change, for the match log); listeners run synchronously in registration order (a
test proves it). `RoomManager` seeds four permanent rooms, creates rooms from the API (capped by
`MAX_ROOMS`, players capped by `MAX_PLAYERS`) and deletes a created room on its `"empty"` event — or
after 60 s if nobody ever joins it. Every room gets an `"error"` listener.

Protocol v0 is JSON text frames with a version: `{ v: 0, type, ...fields }`.

| Direction       | Messages                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------- |
| client → server | `join { room, name }` · `chat { text }` · `leave {}`                                      |
| server → client | `welcome { id, room, players }` · `roster { players, change }` · `chat { from, text, t }` |

`parseClientMessage` checks everything before the server touches a message: binary frames, JSON,
object shape, version, known type (`Object.hasOwn`, so `"toString"` is not a type), no extra fields,
string types, trimmed lengths (name 1–16, room 1–64, text 1–200), no control characters. Any violation
closes the socket with a code and a reason:

| Code | Meaning                                 | Code | Meaning                               |
| ---- | --------------------------------------- | ---- | ------------------------------------- |
| 1001 | server shutting down (reconnect later)  | 4003 | message before `join`                 |
| 1009 | over `maxPayload` (ws closes it itself) | 4004 | no such room / room full              |
| 4000 | not JSON                                | 4005 | wrong protocol version                |
| 4001 | unknown type                            | 4008 | no `join` within 5 s                  |
| 4002 | wrong shape, extra field, binary frame  | 4029 | rate limit · 4030 too slow to keep up |

Per socket (`ws.js`): a 5 s join timer, an `"error"` listener, a token bucket, a missed-pong counter.
The newcomer gets `welcome` (with the roster); everyone else in the room gets `roster` with the change.
A ping goes out every 15 s; a socket that missed two pongs is terminated, so its player leaves the room.

On the client, `net/connection.js` is `class Connection extends EventTarget`: messages are dispatched as
events named after their type; `send()` while connecting queues (bounded, oldest dropped); `"open"`
fires before the queue is flushed, so `join` always goes first; an unexpected close reconnects after
`cap/2 + random·cap/2` with `cap = min(8 s, 0.5 s · 2^(n−1))` (equal jitter: never zero, never a
thundering herd); the codes that mean "your message was rejected" do not reconnect. The lobby now lists
**and creates** rooms through the real API; joining a room opens the socket and a chat panel (Enter to
type). The match itself is still the local one against the bot — the server runs the game in Lab 5.

![Lobby with a room created through POST /api/rooms](docs/lab-04/lobby.png)

Two windows in one room (`node client/tools/two-windows.js` against `npm start`):

| Window A (Taras)                      | Window B (Olena)                      |
| ------------------------------------- | ------------------------------------- |
| ![Window A](docs/lab-04/window-a.png) | ![Window B](docs/lab-04/window-b.png) |

When B closes the tab, A sees "Olena left".

**M3 — match logs as streams** (`log/matchlog.js`, `log/replay.js`). The first event in a room opens
`LOG_DIR/<room>-<timestamp>.ndjson`: `PassThrough` (object mode) → `NdjsonEncoder` (a `Transform` with
`writableObjectMode`: object in, one JSON line out) → `fs.createWriteStream`, joined by `pipeline()`.
The log is closed when the last player leaves (the match is over) and on shutdown; `close()` ends the
source and awaits the pipeline, so every event already written reaches the disk (a test writes 5,000
and reads 5,000 back). I fed it from a `PassThrough` rather than `Readable.from(events.on(room,
"event"))` because ending a `PassThrough` drains its queue, while aborting an `events.on` iterator
drops whatever it had buffered. `readEvents(file)` is an async generator over `createReadStream` +
`readline` that yields parsed events; replay ids are checked against a strict pattern so they cannot
leave the log directory.

**M4 — abuse limits.**

| Limit                   | Where                                         | What happens                                                                                                                                                                             |
| ----------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| message rate            | token bucket per socket: 10/s, burst 20       | close 4029                                                                                                                                                                               |
| message size            | `new WebSocketServer({ maxPayload: 4096 })`   | ws closes with 1009 before the frame is buffered                                                                                                                                         |
| HTTP body               | 1 KB, checked while reading                   | 413 + `connection: close`                                                                                                                                                                |
| rooms / players         | `MAX_ROOMS=20`, `MAX_PLAYERS=8`, per-room max | 409 on create; close 4004 on join                                                                                                                                                        |
| idle / dead connections | join timeout 5 s; ping 15 s, 2 missed pongs   | close 4008 / `terminate()`                                                                                                                                                               |
| slow client             | `socket.bufferedAmount` > 64 KB               | non-critical messages (chat now, snapshots in Lab 5) are dropped and counted in `/health`; critical ones (`welcome`, `roster`) still go; beyond 8 × 64 KB the socket is closed with 4030 |

### Backpressure: server memory while a 200 MB log downloads slowly

`node server/tools/make-big-log.js 200 /tmp/biglogs` writes a synthetic 200 MB match log (through the
same encoder and `pipeline`, peak rss 78 MB). `node server/tools/rss-download.js /tmp/biglogs 10` starts
a fresh server for each run, downloads the log at 10 MB/s, and samples `rss` from `/health` every
200 ms. The client is either `curl --limit-rate` or Chromium with DevTools network throttling
(`Network.emulateNetworkConditions` over CDP — the same thing as the DevTools "Throttling" menu).
`?mode=` exists only with `DEMO_ENDPOINTS=1`.

![rss over time: pipeline stays flat at ~98 MB, readFile and ignoring write() jump by 200 MB](docs/lab-04/rss.png)

| Endpoint code                           | Client   | Download | rss before → peak |  Growth | `external` peak |
| --------------------------------------- | -------- | -------: | ----------------: | ------: | --------------: |
| `pipeline(createReadStream(file), res)` | curl     |   19.3 s |        64 → 99 MB |  +35 MB |           33 MB |
| `pipeline(createReadStream(file), res)` | DevTools |   23.7 s |        64 → 99 MB |  +34 MB |           35 MB |
| `res.end(await readFile(file))`         | curl     |   19.1 s |       65 → 267 MB | +202 MB |          204 MB |
| `stream.on("data", c => res.write(c))`  | curl     |   19.3 s |       65 → 262 MB | +198 MB |          198 MB |

With `pipeline` the server reads the file only as fast as the client takes it: rss climbs by ~35 MB in
the first seconds (64 KB chunks churned until the garbage collector settles into a steady state) and
then stays flat while the other ~150 MB pass through. The two wrong versions hold the whole file in
memory for the entire 19 s — `readFile` because it was asked to, the `"data"` loop because it reads at
disk speed and pushes everything into the response's buffer, ignoring `res.write()`'s `false`. With 50
such downloads at once that is 10 GB.

### The event loop, and a handler that blocks for 300 ms

Node runs JavaScript on one thread. libuv's loop goes round its phases — **timers** (`setTimeout`,
`setInterval`) → pending callbacks → idle/prepare → **poll** (I/O: new connections, incoming data, file
reads finishing; the loop waits here when there is nothing else to do) → **check** (`setImmediate`) →
**close** callbacks — and after every single callback it drains `process.nextTick` callbacks and then
promise reactions. Every WebSocket message, HTTP request and timer of every player is a callback in
this loop, so while one callback runs, nothing else does.

`node server/tools/blocking-demo.js`: Ann and Bo in one room, Ann sends a chat message every 25 ms for
5 s and measures each round trip (send → her own copy of the broadcast). At 1.0, 2.5 and 4.0 s another
client calls `GET /api/slow?ms=300`, a `while` loop on the server's thread.

![Chat round trip: under 3 ms, then a 300 ms sawtooth at each /api/slow call](docs/lab-04/blocking.png)

Outside the blocks: p50 0.6 ms, max 2.7 ms. During a block the message sent right after it started
waited 304 ms, the next one 25 ms less, and so on — a sawtooth: the kernel accepted the bytes, but no
JavaScript ran to read them until the loop got back to the poll phase. Then the queued messages were
processed all at once and Bo received a burst of twelve. `/health` reported an event-loop delay max of
302 ms. In a game that sends 30 snapshots a second this is nine lost frames for _every_ player in
_every_ room, plus the heartbeat stalls. The rules that follow: no synchronous file or crypto calls in
handlers, nothing O(n) on unbounded input, and CPU-heavy work goes to a worker thread or another process.

### Backpressure — what it is and where it showed up

A stream's `write()` returns `false` when its buffer is above `highWaterMark` (64 KB for files and
sockets). That is the consumer saying "slow down"; the producer should stop and wait for `"drain"`.
`pipeline()` (and `.pipe()`) do exactly that between every pair of streams, and also destroy every stage
if one fails. In M3 it showed up three times: the 200 MB replay above (the network is the slow
consumer); the match log, where the disk is the consumer (`make-big-log.js` pulls the generator only as
fast as the file accepts, peak rss 78 MB for 200 MB written); and `bufferedAmount` on a WebSocket, which
is the same buffer seen from `ws` — a client on a slow link makes it grow, and the slow-client policy
is our answer when we cannot simply wait (the game cannot pause for one player).

### Why one unhandled `"error"` takes the whole server down

`EventEmitter.emit("error", err)` with no `"error"` listener **throws** `err`. Inside a socket callback
nobody can catch it, so it becomes an uncaught exception and Node exits — with every room and every
other player. Since Node 15 an unhandled promise rejection does the same. `node
server/tools/crash-demo.js` shows both against a deliberately minimal server (`tools/crash-server.js`):
Ann is connected and chatting, then one client sends an unmasked frame (RFC 6455 requires clients to
mask), or someone requests `/boom`, whose async handler awaits a file that doesn't exist with no
`try/catch`:

```
{"msg":"listening","port":42659,"fixed":false}
node:events:497
      throw er; // Unhandled 'error' event
      ^

RangeError: Invalid WebSocket frame: MASK must be set
    at Receiver.getInfo (node_modules/ws/lib/receiver.js:351:28)
    at Receiver.startLoop (node_modules/ws/lib/receiver.js:178:16)
    …
→ server exit code 1; Ann's connection: 1006 (abnormal closure)

Error: ENOENT: no such file or directory, open '/no/such/replay.ndjson'
    at async readFile (node:internal/fs/promises:1252:14)
    at async Server.<anonymous> (server/tools/crash-server.js:20:18)
→ server exit code 1; the requester: connection reset; Ann: 1006
```

The fix is an `"error"` listener on every socket (and on every room) and a `try/catch` around every
async handler (`http.js` turns errors into JSON 4xx/500). The same unmasked frame against the game
server:

```
{"level":"info","msg":"socket open","id":"03a07847","ip":"127.0.0.1"}
{"level":"warn","msg":"socket error","id":"03a07847","err":{"name":"RangeError","message":"Invalid WebSocket frame: MASK must be set"}}
{"level":"info","msg":"socket closed","id":"03a07847","code":1006,"dropped":0}
```

The attacker gets close code 1002 (protocol error), Ann's next chat message still comes back, the
server keeps running. `main.js` also has `uncaughtException`/`unhandledRejection` handlers, but only as
a last line of defence: they log, close what can be closed and exit 1 so that a supervisor (Docker in
Lab 8) restarts the process — after an unknown error the process state can't be trusted.

### Console experiments ("prove it to yourself")

`node server/tools/node-experiments.js` (Node 22, results in `docs/lab-04/experiments.json`):

- `setTimeout(0)` / `setImmediate` / `nextTick` / promise from the main module: `n p t i` in 20 of 20
  runs here. `nextTick` before promises before the loop is guaranteed; timeout-before-immediate is not —
  a 0 ms timeout is 1 ms, and whether 1 ms has passed when the loop first reaches the timers phase
  depends on how fast the process started. Inside an I/O callback it is always `n p i t`: after poll
  comes check, then the next iteration's timers.
- `new EventEmitter().emit("error", new Error("boom"))`: the error is thrown, `"still alive"` is never
  printed, exit code 1. With a listener: `handled: boom`, `still alive`, exit code 0.
- An endless `Readable` of 64 KB buffers into a `Writable` that takes 100 ms per chunk: with `pipeline`,
  3 s → 1.9 MB written, rss flat at 63–64 MB. With a loop that ignores `write()`'s return value, rss
  reached 1.5 GB in 1.2 s (1,472 MB queued in the writable) — and the 100 ms timers never fired, because
  `for await` over a synchronous generator only ever waits on microtasks: the loop starved the event
  loop as well as the memory.
- `"привіт".length` is 6 (UTF-16 code units), `Buffer.from("привіт").length` is 12 (UTF-8: two bytes per
  Cyrillic letter, `d0 bf d1 80 d0 b8` for "при"). `Buffer.from([0xff, 0x00]).readUInt16BE(0)` is
  65280 (`0xff00`); little-endian it would be 255.
- `maxPayload: 1024` and a 2 KB message: the server socket emits `"error"` (`RangeError`,
  `WS_ERR_UNSUPPORTED_MESSAGE_LENGTH`, "Max payload size exceeded") and closes; the client gets
  `"close"` with 1009. The message handler never runs. Without the server's `"error"` listener this
  would be the crash above.

### Tests

`npm test` runs 138 tests in both workspaces. New on the server (59): config defaults/overrides/every
error at once; 14 protocol rejections with their codes; the token bucket on a fake clock; `safeJoin`;
`Room` event order; `RoomManager` slugs, limits, deletion on `"empty"`, one log per match; the encoder,
a circular object failing the pipeline, `close()` flushing 5,000 events, `readEvents` with CRLF and
abort; static files (MIME, cache headers, 404 vs SPA fallback, nine traversal attempts, HEAD, 405); the
API (415, 400 ×5, 413, 201, 409, 405, 404); `/health`; replays; two WebSocket clients joining and
chatting; every close code from the table; `maxPayload`; the rate limit; heartbeat termination of a
client created with `autoPong: false`; the slow-client policy on a fake socket; `close()` sending 1001;
and three tests of the real process: `SIGTERM` → 1001 to both clients, the match log complete, exit 0;
a bad config → exit 2; a 300 ms busy handler delaying a chat round trip by more than 200 ms. On the
client: `Connection` against a fake WebSocket — queue order, queue bound, dispatch, the backoff
sequence 15/30/60/60 ms with jitter pinned, reset after a successful open, no reconnect on fatal codes
or after `close()`.

### What I learned

- Node is single-threaded for JavaScript, not for I/O: files, DNS and some crypto go to libuv's thread
  pool, sockets to the OS. The one thread is the shared resource; a handler that holds it for 300 ms
  makes every player wait 300 ms.
- Streams are the answer to "what if the other side is slower than me": `pipeline()` passes that
  information backwards, buffering by hand throws it away. The proof is a flat line on a graph.
- Events are cheap to emit and expensive to forget: an `"error"` without a listener is a `throw`, and
  in a server a `throw` in a callback is the end of the process.
- The server can't trust the client, even our own: a version number, a schema, a size cap, a rate and
  a close code for each violation make it obvious what went wrong on which side.

---

## Lab 5 — The Server Runs the Game: Prediction, Reconciliation, and a Binary Protocol

### What I built

**shared/ — one simulation for two runtimes.** A third workspace, `@dogfight/shared`, holds everything
both sides run: the simulation (moved from `client/src/sim` with `git mv`), the arena definitions,
protocol v1 constants, both codecs, and the pure netcode functions (snapshot builder, prediction,
reconciliation, interpolation). A test reads every file in it and fails on an import that is not a
relative path, on any DOM or Node global, and on `Math.random`, `Date.now` or `performance.now` in
`sim/`. Entity ids now come from each world's own counter (they were a process-wide static counter):
they depend only on what happened in that world, and they fit the snapshot's u16 (wrapping, skipping
ids still alive).

**The server runs the match** (`server/src/match.js`). Each room gets a `Match` while anyone is in it:
30 ticks/s, each tick = one input per player → `world.step(1/30)` → one snapshot per player with
`ack`, the last input seq applied for that player. The tick is scheduled against an absolute target
(`next += 1000/30; setTimeout(tick, next − now)`), not `setInterval`; tick duration and timer jitter
are in `GET /api/stats`. Clients send **inputs, never positions**: `{ seq, turn, thrust, brake, fire }`,
validated (turn ∈ {−1, 0, 1}, booleans, nothing else), one input = one step, a queue of at most 16
(a client cannot bank inputs and play two per tick), its own token bucket (45/s).

Two decisions make the server apply every input **exactly once, in order**, whatever the network
does — which is what the client predicts:

- a tick with no input from a player does not step that ship at all (`controls.HOLD`) instead of
  repeating the last input (repeating would apply an input twice, and the client would be corrected
  by a whole step every time jitter delayed a packet);
- when jitter delivers inputs in a clump, the ones beyond two are applied to that ship at once
  (motion and weapon, no collisions), so the backlog — added latency — stays at one or two ticks.

A server test feeds 40 inputs with gaps and clumps and checks that the ship ends **bit for bit**
where the client's prediction put it.

**The latency injector** (`server/src/netsim.js`) sits on each connection's receive and send paths:
`lag` (added round trip, half each way), `jitter` (± on the round trip), `drop` (% of inputs and
snapshots thrown away — control messages are reliable, as on TCP). One queue per direction keeps
order, as a WebSocket would. Set from the URL (`?lag=100&jitter=30&drop=2`) or live with key L. Each
input message carries every unacknowledged input, so a lost one costs nothing; each snapshot repeats
the events of the last 3 ticks, so a lost snapshot loses no explosion.

**The client** (`client/src/net/net-game.js`):

- _Prediction:_ the local ship moves at once, with the shared `integrate()` — the same function the
  server's `Ship.update` calls (a test steps a real `World` and `predictStep` side by side for 400
  steps: identical to the last bit, shots included).
- _Reconciliation:_ on every snapshot, reset the ship to the server's state, drop inputs ≤ `ack`,
  replay the rest; the difference to the old prediction is the _correction_. Under 120 px it is
  smoothed away (exponential, τ = 50 ms, gone in ~100 ms); more than that (a respawn) is a snap.
- _Interpolation:_ everything else is drawn 100 ms in the past, between the two snapshots around
  `serverTick − delay`. The server's tick is estimated from the least-delayed snapshot of the last 2 s.
  An entity that exists only in the newer snapshot is not drawn yet; one that exists only in the
  older one stays where it was.
- _Bullets:_ my shot appears at once (same muzzle position and velocity as `Ship.fire`); the server's
  bullet replaces it when a snapshot carries it (matched by the firing input's seq). My bullets are
  drawn in my present (moved forward by the inputs the server hasn't seen yet), everyone else's in
  the past. Events of other players (explosions, sounds) fire when the interpolated picture reaches
  their tick, so the explosion appears where the ship is drawn.
- `NetGame` looks like a `World` to the renderer, the HUD and the sound system — they did not change.

The **netgraph** (top right, key N) shows RTT (ping/pong every second), snapshot age, render delay,
bytes in/out per second, pending inputs, the last and max correction, the interpolation delay and how
often it ran out of snapshots, the injected lag/jitter/loss, the three switches, and 5-s sparklines of
RTT and corrections.

| Netgraph, prediction off, 100 ms                         | Netgraph, prediction on, 100 ms                    |
| -------------------------------------------------------- | -------------------------------------------------- |
| ![no prediction](docs/lab-05/netgraph-no-prediction.png) | ![prediction](docs/lab-05/netgraph-prediction.png) |

### Binary protocol

The format is specified in a comment at the top of `shared/src/codec/binary.js`, before the code:
**little-endian everywhere**, byte 0 = frame type, byte 1 = format version (anything but 1 is
rejected); INPUT = u32 first seq + u8 count + one byte per input (3 buttons + 2 bits of turn); SNAPSHOT =
u32 tick, u32 ack, counts, 11 bytes per player, 13 bytes common to every entity (u16 id, u8 kind,
f32 x, f32 y, **i16 angle in 1/10 000 rad**) + 15/8/5/2 bytes for ship/bullet/asteroid/pickup, 13–16
bytes per event. Times (cooldown, effects, pickup lifetime) are rounded _up_, so a running cooldown
never decodes as zero. The decoder checks every length, enum and the version, and requires the frame
to end exactly where the spec says: random bytes, every truncation of a valid frame, a wrong version
and trailing bytes are all a `CodecError`, never a crash (and on the server, a close with 4002). The
binary snapshot is encoded once per tick and only the 4-byte ack is patched per client. JSON stays
behind `?codec=json`.

`node server/tools/codec-bench.js` — 4 players in one room, 30 Hz, 12 s per codec, plus both codecs on
the same 300 recorded snapshots (23 entities on average):

| Codec             | Bytes/snapshot | KB/s per client (down) | KB/s per client (up) | Encode + decode, µs |
| ----------------- | -------------: | ---------------------: | -------------------: | ------------------: |
| JSON              |          3 870 |                  138.1 |                 5.89 |  20.3 + 10.9 = 31.2 |
| Binary (DataView) |            551 |                   16.0 |                 0.30 |     2.2 + 1.9 = 4.1 |

Bytes and µs are from the same 300 messages; KB/s are measured on the live connections (the JSON run
had a few more entities). Binary is 7× smaller downstream, 20× upstream (an input message with three unacknowledged inputs is
10 bytes instead of ≈ 200 characters), and 7.6× cheaper to encode and decode. Round-trip tests: 300 random snapshots
through the binary codec, every field within its quantization (angle ±0.00005 rad, cooldown +4 ms,
effects +0.1 s, bullet velocity ±0.5 px/s), and the encoded length equal to the spec's formula.

### Measurements

**Input → screen** (`node client/tools/net-demo.js … latency`, 10 key presses, 100 ms injected):

|                                                         | median |    min–max |
| ------------------------------------------------------- | -----: | ---------: |
| prediction off (the ship moves when a snapshot says so) | 229 ms | 227–231 ms |
| prediction on                                           |  31 ms |   30–45 ms |

Without prediction the turn shows up after the round trip (101 ms) plus waiting for the next client
step, the next server tick and one or two inputs already queued on the server; with prediction it
shows up at the next 1/30 s step.

**Corrections** (`… corrections`, 15 s of flying with an autopilot at 100 ± 30 ms, 2 % loss):

![Corrections per snapshot on a log scale: ~0.0001 px with the shared integrate, 0.01–0.4 px with Math.random(), 1–10 px without reconciliation](docs/lab-05/corrections.png)

|                                                    |       p50 |       p99 |                     max |
| -------------------------------------------------- | --------: | --------: | ----------------------: |
| shared `integrate()`                               | 0.0000 px | 0.0003 px | 15.8 px (one collision) |
| `Math.random()` in `integrate()` (`?nondet`)       |  0.037 px |   0.44 px |                 16.7 px |
| prediction without reconciliation (`?reconcile=0`) |  0.094 px |   11.1 px |                 20.5 px |

In open space the corrections are float32 rounding (positions travel as f32); they spike only when the
server knows something the client didn't predict — a bounce off an asteroid. With a random factor in
thrust and drag the predicted ship drifts away from the server's a little every step, and every
snapshot pulls it back: corrections two to three orders of magnitude larger, a constant shimmer. Without reconciliation
the ship jumps back by a round trip on every snapshot (rubber-banding). Screenshots:
`docs/lab-05/netgraph-mathRandom.png`, `netgraph-noReconciliation.png`.

**Interpolation delay** (`… delay`, Asteroid Belt, 100 ± 30 ms, 2 % loss, 8 s per setting):

![Share of frames with no newer snapshot: 100 % at 0 ticks, 59 % at 1, 11 % at 2, 0.4 % at 3, 0 at 4 and 5](docs/lab-05/interp-delay.png)

### Determinism — what I found

- **Same engine:** the scripted match (two players, 1000 ticks, shooting, collisions) gives the same
  hash every run (`22f7cef2`); one `Math.random()` per step and two runs disagree (`b668f1bd` vs
  `60833771`).
- **Node 22 vs Chromium 157** (`node client/tools/determinism-browser.js`): the hashes are **not**
  identical. They agree for 35 ticks; at tick 36 a bullet's heading differs in the last bit — it comes
  from `Math.atan2`. On 20 000 arguments each, `Math.sin` differs in 658 results, `Math.cos` in 665,
  `atan2` in 3 508, `exp` 2 016, `pow` 1 919; `sqrt` and `hypot` never. The two engines are different
  V8 versions and their transcendental functions are not bit-identical. For the ship physics alone the
  effect after 1000 steps is 2.3·10⁻¹³ px.
- **Why the game doesn't care:** the server is the only authority. The client predicts just its own
  ship for a few steps and is corrected 30 times a second; a 10⁻¹³ px disagreement disappears under
  the f32 quantization of the snapshot. A deterministic-lockstep game (Age of Empires) could not
  live with it — it would need fixed-point math or its own sin/cos.
- **The id bug:** with the Lab 2 process-wide id counter, a match's entity ids depended on how many
  entities the process had created before — fine for one local game, wrong for a server running
  many matches (and the ids outgrew the u16 of the snapshot). Ids are now per world.

### Netcode write-up

**Three problems.** _Latency:_ the truth is a round trip away. The design hides it twice — my own ship
is predicted (the turn shows in 31 ms instead of 229 ms at 100 ms RTT) and reconciled (corrections
~0 in open space), and other ships are interpolated, so they move smoothly 100 ms in the past instead
of jumping 30 times a second. _Consistency:_ every client sees the server's world; the simulation is
shared and deterministic, the server applies each input exactly once and in order (HOLD and catch-up
above), so prediction and server agree to the last bit until something the client can't know about
happens. _Cheating:_ the client sends only buttons; positions, hits, cooldowns and scores are computed on
the server. A modified client can't teleport (there is no position to send), can't fire faster (the
cooldown is server-side), can't move faster (one input = one step, extra inputs are dropped), and a
malformed frame closes its connection.

**What the netgraph showed.** Without prediction, at 100 ms the ship reacts after ~230 ms and moves in
30 Hz steps; it feels like steering through mud. With prediction it reacts at once; the correction
line sits at zero and twitches only on collisions. With `?nondet` the correction line never goes quiet.

**The interpolation delay: 3 ticks (100 ms).** At 100 ± 30 ms with 2 % loss, 2 ticks still left 11 % of
frames with no newer snapshot (the picture stalls), 3 ticks left 0.4 %, 4 ticks none. 3 ticks is the
smallest delay that is smooth for the conditions I aim at; the cost is that everyone else is seen
100 ms late, which makes hitting a moving ship harder — lag compensation (Stretch) would fix the
hits. The delay is adjustable live with `[` and `]`.

### Console experiments

`node shared/tools/lab5-experiments.js` (results in `docs/lab-05/experiments.json`):

- `setFloat32(0, 1.5, true)` → bytes `00 00 C0 3F`; with `false` → `3F C0 00 00`: the same number, the
  bytes reversed.
- `new Uint16Array(new Uint8Array([1, 0, 0, 1]).buffer)` → `[1, 256]` on this little-endian CPU
  (`01 00` = 1, `00 01` = 256); a big-endian CPU would give `[256, 1]`. Typed arrays use the platform's
  order — fine in memory, wrong for a wire format, hence DataView with an explicit `littleEndian`.
- 8 ships: JSON 345 bytes, the DataView layout 112 bytes.
- `setInterval(tick, 1000/30)` for 5 s: mean interval 33.15 ms instead of 33.33 — the schedule ran
  28 ms ahead after 150 ticks (≈ 20 s an hour). The absolute-target `setTimeout`: mean 33.333 ms,
  drift 0.0 ms, with or without 12 ms of work per tick. The server's own ticks: p50 0.09 ms late,
  p99 1.1 ms; a tick takes 0.3 ms (p99 1.2 ms) with 4 players.

### Tests

`npm test`: 172 tests. New in `shared/` (21): the purity scan, determinism (same hash twice, different
with `Math.random`, per-world u16 ids), `predictStep` = `Ship.update` bit for bit, reconcile, HOLD,
the codec properties (300 random snapshots, every button combination, 2 000 random garbage buffers,
every truncation, version, trailing bytes, `byteOffset`), JSON input validation, snapshot building.
Server (+11): slots and per-client ack, inputs with gaps and clumps ending exactly at the predicted
position, the input cap, events repeated for 3 ticks, JSON and binary clients in one match, the 30 Hz
timer, the latency injector (order kept under jitter, loss rate), and over a real WebSocket: binary
input → snapshot ack, ping/pong, netsim, `?codec=json`, a garbled frame → 4002. Client (+3): `NetGame`
against a miniature server with 3 ticks of delay each way — corrections < 0.01 px with the shared
integrate, > 0.1 px with `Math.random()` in it — and interpolation in the past.

### What I learned

- The authoritative server turns cheating and disagreement into non-problems and leaves exactly one
  hard problem, latency — and prediction, reconciliation and interpolation each hide a different
  part of it.
- Prediction works only as far as the simulation is deterministic, and "deterministic" has levels:
  same engine is exact, two engines differ in the last bit of `sin`; the server-authoritative design
  is what makes that harmless.
- The server has to apply inputs the way the client predicts them, not just "roughly in time":
  holding a ship on a missing input instead of repeating the last one is the difference between
  corrections of 0 and corrections of a whole step.
- Binary encoding is less about clever tricks than about writing the spec first: once the layout,
  byte order, quantization and version are written down, the encoder and the decoder are boring —
  and the decoder can reject everything else.

---

## Lab 6 — TypeScript: Types for the Protocol, the Simulation, and Both Sides of the Wire

### What I built

**Toolchain.** TypeScript 7.0 (the native compiler) with one `tsconfig.base.json` — `strict`,
`noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `noImplicitOverride`, `erasableSyntaxOnly`,
`allowImportingTsExtensions`, `noEmit` — and a `tsconfig.json` per workspace that extends it. There is
no build step for TypeScript anywhere: Node 22.18+ strips the types and runs `server/src/main.ts`
directly, Vite strips them for the browser, and **neither checks them** — `npm run typecheck`
(`tsc --noEmit` at the root and in each workspace, ≈ 2.2 s for all four with the native compiler)
does, locally and in CI (`.github/workflows/ci.yml`: typecheck → Biome → tests → build on every push
and PR). `erasableSyntaxOnly` makes the compiler refuse what Node can't strip (`enum`, parameter
properties, namespaces). `shared/` is compiled with `lib: ["es2024"]` and no `types` at all, so
touching `document`, `window`, `process` or `Buffer` there is now a type error, not just a failed test.

**First pass, then the real work.** I renamed every `.js` file to `.ts` and changed nothing else, to
see where the codebase stood: **1 540 errors** (shared 494, server 337, client 709). Most are not bugs
— a field assigned in a constructor is not a declaration in TypeScript (TS2339), an untyped parameter
is an implicit `any` (TS7006) — but the 40-odd "possibly null / undefined / unknown" and "not
assignable" ones are where the findings below came from (`docs/lab-06/tsc-first-pass.json`). Then
`shared/` first, the server second, the client last.

![tsc errors after renaming .js → .ts, by kind and package](docs/lab-06/tsc-first-pass.png)

**shared/ — M1.** `Vector2` has `readonly x, y` (the "pure methods, no mutation" convention of Lab 2 is
now checked: `v.x = 1` doesn't compile) and implements a structural `Vec2`. `Entity` is abstract with
`abstract readonly kind`; each class sets its literal (`readonly kind = "ship"`), so
`AnyEntity = Ship | Bullet | Asteroid | Pickup | Explosion` is a discriminated union and
`if (e.kind === "ship")` narrows `e` to `Ship`. Ids, ticks, input sequence numbers, slots and player
ids are **branded** (`shared/src/ids.ts`). `World extends Bus<GameEvents>` (it was `EventTarget` +
`CustomEvent`, whose `detail` is `any`). The collision rules are built from two type guards each —
`rule("bullet hit", isBullet, isTarget, bulletHit)` — so `bulletHit` receives `(Bullet, Ship | Asteroid)`.
`World.step(dt: number, inputs: ReadonlyMap<PlayerId, StepInput>)`, `mulberry32(seed): Random`.

**The runtime did not change.** The scripted match from Lab 5 hashes to `22f7cef2` (seed 7:
`ae73299d`) exactly as before the migration; a new test pins both hashes, so any change to the
simulation's arithmetic — reordered additions, a different default — would fail it.

**protocol.ts — M2: one schema, one type, both directions.** `shared/src/protocol/protocol.ts` has a
zod schema for every JSON message (client → server: join, chat, leave, ping, netsim, input; server →
client: welcome, roster, chat, match, players, pong, netsim, snapshot) and the TypeScript types are
inferred from them (`type Snapshot = Immutable<z.infer<typeof Snapshot>>` — deeply readonly).
`parseClientMessage(data: unknown)` returns `{ ok: true, msg } | { ok: false, code, reason }`, never
throws on bad input: a string is a JSON message (envelope → version → type → body, each with its own
close code: 4000 not JSON, 4005 version, 4001 type, 4002 shape), bytes are a binary INPUT frame. The
client's `Connection` parses every server message with `parseServerMessage`; one that fails the schema
is dropped and counted (`invalidMessages`) instead of reaching the game. The hand-written validators
of Lab 4 (`server/src/protocol.js`) and Lab 5 (`validateInput` in `codec/json.js`) are deleted.
The binary decoder is the validator of binary frames and got stricter: a slot must be 0–7 or 255, an
entity id can't be 0, a bullet's `seq16` can't be confused with a full `Seq`, and an INPUT frame whose
last seq would pass 2³² − 1 is rejected. `Codec = BinaryCodec | JsonCodec`, a union discriminated by
`name`: inside `if (codec.name === "bin")`, `encodeSnapshot` returns bytes and the server patches the
ack into them; the JSON codec's decoder _is_ the `Snapshot` schema. Every `switch` on a message type,
an entity kind or an event type ends in `default: assertNever(x)` — 11 of them.

**Server and client — M3.** `class Room<P extends RoomPlayer> extends EventEmitter<RoomEvents<P>>`
(Node's generic EventEmitter: `room.emit("leave", player)` without a reason doesn't compile) and
`RoomManager<P>`; the WebSocket layer's players carry their socket, the room never needs to know. The
configuration is a zod schema over `process.env` and `ServerConfig` is inferred from it. Every
`catch (err)` treats `err` as `unknown` (`errorCode(err)`, `messageOf(err)`). On the client, the
renderer, the HUD and the sound system take a structural `WorldView<P>` (`client/src/view.ts`) that the
offline `World` and the networked `NetGame` both satisfy without declaring it — the HUD and the sound
are generic over `P`, how the events name a player (PlayerId offline, Slot in a server room). The room
list (`GET`/`POST /api/rooms`) and the asset files (manifest, sprite atlases, arenas) are parsed with
zod too: they come from the network like everything else. DOM lookups are checked with
`el(root, ".join", HTMLButtonElement)` — `instanceof` narrows, nothing is asserted.

**Casts:** 0 `as` casts in `src/` (the lab allows < 5) and 0 `any`; 10 `as const` (they make a literal
its own exact type and can't lie), 0 non-null assertions. The places that would have needed a cast got
a type guard instead — `isEntityId(n): n is EntityId`, `isHold(input): input is Hold`, `el(…, Type)`.

### What TypeScript found

| #   | Where                            | What it was                                                                                                                                                                                                                            | Fix                                                                        |
| --- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1   | `render/draw` + `ui/hud`         | **A real bug.** Score pop-ups were coloured with `p.player === "bot"`. In a server room `player` is a slot number, never `"bot"` — every player's "+50" was drawn in my colour.                                                        | The HUD is generic over `P` and asks `isMe(player)`; the pop-up has `mine` |
| 2   | `server/match` `receiveInputs`   | `seq + i` for a frame that starts at 2³² − 1 is past the u32 the wire has; the ack then wrapped (`setUint32` is modulo 2³²) and that client's reconciliation kept replaying inputs the server had long applied. `asSeq()` made me ask. | Both decoders reject such a frame; `isSeq` guards the sum                  |
| 3   | `Match.welcome`                  | `you: this.#slots.get(id)` is `Slot \| undefined`; for a player not in the match the message went out without `you`.                                                                                                                   | Throws instead                                                             |
| 4   | `sim/players` `findSafeSpot`     | Returned `null` when `tries` was 0; all three callers dereferenced the result (6 × "possibly null").                                                                                                                                   | Starts from the arena centre                                               |
| 5   | `sim/ship` `fire`                | `this.world.spawn(...)` with `world: World \| null`: a ship that fired before it was spawned threw a TypeError.                                                                                                                        | Checked                                                                    |
| 6   | `sim/players` `spawnShipFor`     | `world.players.get(id)` unchecked: spawning for an unknown player failed three lines later with "cannot set properties of undefined".                                                                                                  | A clear error                                                              |
| 7   | `sim/players` `removePlayer`     | `player.left = true` added a property the object never had (and changed its shape — a Lab 7 topic).                                                                                                                                    | Declared in `PlayerRecord`, set to `false` on creation                     |
| 8   | `client/net-game`, `sim/game`    | Five fields of `NetGame` (`myHoming`, `lastThrust`, `tickRate`, `seed`, `renderTick`) and `World.arena` appeared wherever they were first assigned.                                                                                    | Declared and initialised                                                   |
| 9   | `server/ws`                      | `s.room` and `s.player` were two nullables that are always set together; TypeScript can't know that ("`s.player` is possibly null" × 5).                                                                                               | One `seat: { room, player } \| null`                                       |
| 10  | snapshot `bullet.seq`            | Named like the u32 input `Seq` but only its low 16 bits travel; the client had to remember to mask.                                                                                                                                    | Renamed `seq16`, a plain `number` that can't be passed as a `Seq`          |
| 11  | `http`, `static`, `ws`           | `new URL(req.url, …)` with `req.url: string \| undefined`; `err.code` on an `unknown` from `catch`.                                                                                                                                    | `req.url ?? "/"`, `errorCode(err)`                                         |
| 12  | `net/snapshot` `toProtocolEvent` | Had a `default: return null` and callers that skipped `null`: the `never` default showed every event type is handled — the `null` branch was dead code.                                                                                | Exhaustive switch                                                          |

Most of these are not "type errors" in the naive sense: they are a `Map.get` or a nullable field that
was never checked, an assumption that two fields change together, a number that means two things —
exactly the things that travel three modules before they explode. The one bug of the course types did
_not_ catch is the Lab 2 `this` bug (`?thisbug`): a method passed as a value is still a function to
the compiler.

### Three types, explained

**1. A branded id** (`shared/src/ids.ts`).

```ts
declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };
type EntityId = Brand<number, "EntityId">;
type Tick = Brand<number, "Tick">;
function isEntityId(n: number): n is EntityId {
  return Number.isInteger(n) && n >= 1 && n <= 0xffff;
}
```

To JavaScript an `EntityId` is just a number. To the compiler it is "a number that also has a property
nobody can create": a plain number, or a `Tick`, doesn't have it, so `world.get(tick)` doesn't compile.
The only way to get one is through `isEntityId` — a _type predicate_: after `if (isEntityId(n))` the
compiler knows `n` is an `EntityId`. No cast, no runtime cost beyond the range check.

**2. The event table** (`shared/src/sim/events.ts`, `shared/src/bus.ts`).

```ts
type GameEventData<P = PlayerId> = { fired: At & { playerId: P | null; homing: boolean }; kill: …; … };
type GameEvents<P> = { [K in keyof GameEventData<P>]: GameEventData<P>[K] & { type: K; time: number } };
class Bus<E extends Record<string, unknown>> {
  on<K extends keyof E>(name: K, fn: (payload: E[K]) => void): () => void;
  emit<K extends keyof E>(name: K, payload: E[K]): void;
}
```

One table lists each event's payload. A mapped type walks its keys and adds `type` and `time` to each
payload. The bus is generic in that table: `K extends keyof E` makes the event name one of the table's
keys, and `E[K]` is the payload _of that name_ — `world.on("kill", (e) => e.victim)` knows `e` has a
victim; `world.on("kill", (e) => e.homing)` doesn't compile. `P` is how a player is named: the HUD is
written once for `WorldView<P>` and works with player ids offline and slots online.

**3. Events from the messages** (`client/src/net/connection.ts`).

```ts
type ServerMessage = z.infer<typeof ServerMessage>;      // a union: { type: "welcome"; … } | { type: "match"; … } | …
type ConnectionEvents = { [M in ServerMessage as M["type"]]: M } & { open: undefined; close: CloseInfo; … };
```

The schema in `protocol.ts` produces the union of all server messages. The mapped type turns that union
into a table keyed by each message's `type` (`as M["type"]` renames the key), so the connection can
emit every message under its own name and `connection.on("match", (m) => m.seed)` is typed — from the
same zod schema that validated the message at runtime. Adding a message to the schema adds an event,
with the right payload, with no other edit.

### Framework: not this time

The lobby and the chat panel are about 250 lines of DOM code, and since this lab they are fed by typed
buses (`Lobby extends Bus<LobbyEvents>`, `Connection extends Bus<ConnectionEvents>`) — the typing a
framework would have given the UI is already there. What a framework would add: components and
re-rendering for two small panels that change a few times a minute, a JSX or `.svelte` build step and
its tooling, and runtime weight — and the bundle has already grown from 70 KB to 171 KB (26 → 55 KB
gzip) this lab, all of it zod (`docs/lab-06/bundle.json`). If that becomes a problem, the next step is
`zod/mini` (tree-shakeable), not a UI framework. The canvas, the loop and the netgraph stay vanilla in
any case.

### Console experiments

`node shared/tools/lab6-experiments.ts` compiles each file in `shared/tools/lab6/` with
`tsc --strict` and runs the last two with plain `node` (results in `docs/lab-06/experiments.json`):

- **Structural typing:** `const q: { x: number } = p` (p has x and y) compiles; `{ x; z }` doesn't
  ("Property 'z' is missing"); `const s: { x: number } = { x: 1, y: 2 }` doesn't either — "Object literal
  may only specify known properties": the excess-property check applies only to a _fresh_ literal,
  where an extra field is almost certainly a typo.
- **`Map.get` under strict:** `string | undefined` is not a `string`. Fixes ranked: an `if` (honest),
  `?? ""` (a default — fine when a default makes sense), `!` (tells the compiler something it can't check).
- **Exhaustiveness:** adding `{ type: "chat"; text: string }` to the union →
  `Type '{ type: "chat"; text: string; }' is not assignable to type 'never'` at the `default`.
- **`unknown`:** `raw.type` on `JSON.parse(...)` kept as `unknown` → "'raw' is of type 'unknown'";
  after `schema.safeParse`, `parsed.data.type` is the literal `"join"`.
- **`enum` on Node 22:** `node 5-enum.ts` → `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX: TypeScript enum is not
  supported in strip-only mode` (tsc itself is fine with it). The `as const` object + union version
  runs and prints `ship`.

### Tests

`npm test`: 173 tests (22 shared + 81 client + 70 server), still `node --test` and still JavaScript
(Lab 7 moves them to Vitest and TypeScript); they import the `.ts` modules through Node's type
stripping. New or changed: the Lab 5 hash pinned (`22f7cef2`), JSON inputs through the zod schema,
including the seq overflow; the nested `exploded` union round-trips; the connection drops messages that
fail the schema and counts them; the HUD colours pop-ups by `isMe`; the test entities that used
`new Entity({ kind })` are a small subclass now that `Entity` is abstract.

### What I learned

- Types are a design tool before they are a checker: the hardest types to write (`s.room` + `s.player`,
  a world that names players two ways) pointed at code whose shape was wrong.
- `unknown` at the boundary and a schema to leave it is a discipline TypeScript can enforce but not
  supply — it erases every type before the code runs; zod is what still exists at runtime.
- The most useful errors were the dull ones — `possibly undefined` — and the most useful types the
  small ones: a brand that stops a tick from being used as an id, and a `never` that turns "add a message
  type" into a compile error at every switch that has to handle it.
- With the native compiler and Node's type stripping, TypeScript costs ~2 s of checking and no build
  step; the real cost was the 100 KB of zod in the bundle.

## Lab 7 — Engines, Memory, and Tests: How V8 Runs the Game, and How I Prove It Works

### What I built

**Tests — M1.** All three packages moved from `node:test` to **Vitest 5** (one `vitest.config.ts` at
the root with a project per workspace; `npm test` runs them all, `npm run coverage` adds V8 coverage
with thresholds). **215 tests** (54 shared + 84 client + 77 server). The 17 suites that existed switched
from `node:test` to Vitest's `describe`/`test` with their assertions unchanged (still JavaScript
importing the `.ts` modules); the new ones are TypeScript —
`shared/test/units.test.ts`,
`shared/test/properties.test.ts`, `client/test/timers.test.ts` and
`server/test/heartbeat-and-bots.test.ts`:

- **Units with known inputs:** `Vector2` (pure, frozen `ZERO`), wrapping on the torus, `integrate` —
  one step of thrust from rest is exactly `v = thrust·dt·(1 − drag·dt)`, thrust forever converges to
  the speed cap, brake and drag; collisions — touching is not overlapping, through the seam, the broad
  phase finds every pair once, and **tunnelling**: collisions are checked at the end of a step, not
  along the path; a bullet and a ship overlap in a 34-px window, and head-on they close at
  560 + 480 = 1 040 px/s — 34.7 px per step at the server's 30 Hz, so a bullet _can_ jump the ship,
  at 60 Hz (17.3 px) it can't (documented, not fixed);
  `World` determinism (two worlds, 1 000 steps, equal to the last bit; the Lab 5 hash `22f7cef2`
  pinned); reconciliation as a pure function (server state + replay of unacknowledged inputs);
  branded-id guards; the `Bus`; the token bucket; the object pools.
- **Fake timers** (`vi.useFakeTimers()`): the fixed-step loop — 16 ms frames still give exactly 60
  steps per simulated second, a 1-s hitch is clamped to 0.25 s (15 catch-up steps, not 60); the
  reconnect back-off fires exactly when `0.75 × min(max, base·2ⁿ⁻¹)` says; the server heartbeat —
  a socket that misses two pongs in a row is terminated, one that answers stays; the token bucket
  refills at `rate` per second of fake time.
- **13 fast-check properties** (`shared/test/properties.test.ts`, generators in `arbitraries.ts`):

  | Property                                                                                                    | Runs             |
  | ----------------------------------------------------------------------------------------------------------- | ---------------- |
  | binary round trip: `decode(encode(s)) ≈ s`, every field within its quantization (angle ±5·10⁻⁵)             | 300              |
  | the JSON codec's round trip is exact and passes the zod schema — except for −0 (below)                      | 150              |
  | length: the encoded frame is exactly as long as the spec says                                               | 100              |
  | garbage: any bytes decode to a snapshot or throw `CodecError` — nothing else                                | 3 000            |
  | every truncation of a valid frame is a `CodecError`                                                         | 200              |
  | every `Controls` survives the packed buttons byte                                                           | 100              |
  | a single entity and a single event round-trip on their own                                                  | 100              |
  | `parseClientMessage` accepts every generated valid message                                                  | 500              |
  | … and rejects every mutation of one (missing field, extra field, unknown type, bad value) with a close code | 500              |
  | `encodeMessage → parseClientMessage` is the identity on valid messages                                      | 100              |
  | ships stay in the arena over 1 000 random input steps and never exceed max speed                            | 10 × 1 000 steps |
  | `integrate`: speed is bounded, drag never speeds a coasting ship up                                         | 100              |
  | determinism: the same seed and inputs give the same world, tick by tick                                     | 15               |

  ```ts
  test("round trip: decode(encode(s)) ≈ s, every field within its quantization", () => {
    fc.assert(
      fc.property(snapshot, (s) => {
        expectSnapshotClose(bin.decodeSnapshot(bin.encodeSnapshot(s)), s);
      }),
      { numRuns: 300 },
    );
  });
  ```

**Coverage** (`npm run coverage`, V8): **shared/ 96.5 % statements, 89.3 % branches, 98.7 % functions,
98.7 % lines**; the thresholds in `vitest.config.ts` fail the run below 85 %.

**End-to-end and CI — M2.** `e2e/two-players.spec.ts` (Playwright; `playwright.config.ts` starts the
built server through `webServer`): two browser contexts join one room, each sees both names in the
roster; A holds ↑ and → and B must see A's ship move within 500 ms (it does, 243–390 ms after the key
press, read through the `?probe` hook `window.__dogfight`); A sends a chat line and B receives it.
`.github/workflows/ci.yml` on every push and PR: `npm ci` → typecheck → Biome (lint + format) →
`npm run coverage` → build → `playwright install --with-deps chromium` → e2e; the Playwright report is
uploaded as an artifact when it fails; npm's download cache is keyed by the lockfile
(`setup-node` with `cache: npm`). Badge at the top of this file. **Biome** with `noFloatingPromises` and `noMisusedPromises` (its type-aware nursery
rules) as errors. Run on the Lab 5 code they find 4 floating promises: `lobby.refresh()` from a
`setInterval` and once at start, `boot()` twice in `client/src/main.js`, and
`app.close().finally(() => process.exit(1))` in the server's crash handler — if `close()` rejects,
`.finally` passes the rejection on and nobody handles it. All four were already marked `void` during the
Lab 6 rewrite (each of those functions reports its own errors), so the rule found nothing new in the
TypeScript code; in CI it keeps it that way.

**Bots — M4.** `server/src/bots.ts`: a `Bot` is a seat in the match whose input comes from
`botControls(world, playerId)` (the offline game's opponent: hunts the nearest enemy, keeps its
distance, fires when aligned) and goes through `Match.receiveInputs` — the same function, the same
`Controls` and the same sequence numbers a WebSocket player's binary INPUT frame produces; the match
cannot tell. `POST /api/rooms/:id/bots {"count": 7}` adds them (`DELETE` removes them), the roster
and `/api/stats` show them. In the browser, `?bots=8` fills the offline match with bots.

**Instrumentation.** `client/src/dev/marks.ts`: with `?marks`, `simulate`, `render`, `decode` and
`reconcile` are wrapped in `performance.mark`/`measure` (the User Timing track in DevTools); without
the flag the spans are a no-op. The frame-time samples of Lab 1 (`?probe`) live in a preallocated
`Float64Array` now, so measuring does not allocate either.

### Profiling method

`client/tools/profile.ts` drives a real Chromium 153 (headful, under Xvfb — `requestAnimationFrame`
timing in a headless browser is not real) through the DevTools protocol for 30 s of play with 8 ships:
**room** = me + 7 server bots in a server room (heavy shooting: I fire the whole time), **offline** =
`?bots=8`, the whole simulation in the page. Two modes, because the profilers disturb what they
measure — the sampling heap profiler and the CPU profiler allocate, and "sampling profiler" even
shows up as a GC reason:

- **clean** — only a trace (GC events with their reason and pause, frames) and the page's own
  frame samples. This run counts GC pauses and frame times. Two runs per row.
- **profile** — CPU profile (self time), sampling heap profile with
  `includeObjectsCollectedByMinorGC/MajorGC` (without them the sampler only reports what is still alive
  at the end, i.e. not garbage), and the User Timing spans. This run says _who_ does the work.

Environment: a 2-vCPU Linux container, Chromium 153 with software rendering under Xvfb, Node 22.23.
"Frame interval" is rAF to rAF (vsync is 16.7 ms); "frame work" is the time spent inside the rAF
callback (simulate + render). Raw data: `docs/lab-07/{clean,profile}-{room,offline}-{before,after}*`
(the `.cpuprofile` files open in DevTools → Performance).

### Before → after (30 s, 8 ships)

| 30 s, 8 ships                           | room, before                    | room, after                 | offline, before          | offline, after                  |
| --------------------------------------- | ------------------------------- | --------------------------- | ------------------------ | ------------------------------- |
| frame interval p50 / p95 / p99, ms      | 16.7 / 16.8 / 16.8              | 16.7 / 16.8 / 16.8          | 16.7 / 16.8 / 16.8–33.3  | 16.7 / 16.8 / 16.8–33.3         |
| **frame work p50 / p95 / p99, ms**      | 1.1–1.2 / 3.0–3.7 / **4.8–5.4** | 0.7 / 2.4–2.8 / **3.7–4.4** | 1.0–1.1 / 3.4 / **5.0**  | 0.7–0.8 / 2.9–3.3 / **4.5–4.8** |
| frame work max, ms                      | 31–55                           | 15–34                       | 27–35                    | 26–31                           |
| frames with interval > 25 ms            | 9–11                            | 8–18                        | 6–21                     | 19–24                           |
| **minor GCs** (count, total, max pause) | 28–30, 55–68 ms, 4.5 ms         | **12–14**, 19–48 ms, 19 ms¹ | 61–62, 67–89 ms, 10 ms   | **21–23**, 34–39 ms, 5.4 ms     |
| **major GCs** (count, total, max pause) | 12–16, 64–96 ms, 12.5 ms        | **9–11**, 46–53 ms, 10.4 ms | 18–22, 75–93 ms, 11.0 ms | **12–13**, 82–83 ms, 13.2 ms    |
| JS heap (min–max), MB                   | 5.0–11.6                        | 4.7–9.3                     | 3.4–6.8                  | 3.4–6.2                         |
| **allocated in 30 s** (sampled)         | 157 MB                          | **51 MB** (−68 %)           | 121 MB                   | **48 MB** (−60 %)               |
| spans p50 / p99, ms: simulate           | 0.08 / 2.51                     | 0.09 / 1.61                 | 0.17 / 2.34              | 0.19 / 2.64                     |
| render                                  | 1.12 / 4.67                     | 0.72 / 3.27                 | 0.85 / 4.05              | 0.50 / 3.19                     |
| decode / reconcile                      | 0.06 / 1.63, 0.02 / 0.91        | 0.07 / 0.53, 0.02 / 0.11    | —                        | —                               |

Ranges are the two clean runs; allocations and spans come from the profiled run. ¹ One scavenge of
19 ms in one run (the other: 4 ms max) — a stall of the machine rather than of the heap, which was
the same size as in every other scavenge.

**Top allocators before** (sampled, room): `drawArena` **33 %** (offline: **42 %**) — 260
`rgba(220, 230, 255, ${alpha})` template strings, one per star, every frame; `NetGame.#toRender`
8.7 % — a new array of new render objects (with new `{x, y}` positions) per frame; `drawWrapped` 4.5 % —
two small arrays per entity per frame. **Top self time** (excluding idle and the profiler's own
`performance.mark`): `drawArena` 441 ms, the garbage collector 354 ms, `measureText` 206 ms.

![CPU flame chart before: 120 ms around the busiest GC](docs/lab-07/flame-before.png)

What I changed, in the order of the measured share:

| Change                                                                                                                                                                                                                                                                  | Measured on                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| The arena backdrop (fill, grid, 260 stars) is painted once into an off-screen canvas at the screen's resolution and copied with one `drawImage`; star colours are built once                                                                                            | `drawArena`: 33–42 % → gone                       |
| `NetGame` keeps a render cache: one reused render object per entity id, positions written in place, dropped when the entity leaves; the cache doubles as the id index                                                                                                   | `#toRender` 8.7 % → gone                          |
| `drawWrapped` computes two offsets instead of two arrays; particle colours come from two 17-entry shade tables                                                                                                                                                          | 4.5 % + 3.4 % → gone                              |
| The scoreboard and the netgraph's text are cached as off-screen panels and redrawn only when a value changes; the HUD's extra lines are built lazily                                                                                                                    | `drawScoreboard`, `sparkline`, `measureText`      |
| Simulation hot loops allocation-free: `World` iterates `Map.values()` with `forEach` (no iterator result objects, no `[key, value]` pairs), `botControls` and homing measure distances with `wrapDelta`/`Math.hypot` instead of a `Vector2` per entity per bot per step | `next` 9.5 % → 7.9 %, `botControls` 3.8 % → < 1 % |
| **Particles pooled** (`shared/src/sim/explosion.ts`): a dead explosion returns its particles, the next takes them                                                                                                                                                       | particles live up to 1 s → promoted               |
| **Bullets pooled** (`Bullet.take`/`Bullet.release`, the world's sweep releases)                                                                                                                                                                                         | below                                             |
| Server: `Match` keeps its tick-time samples in a ring buffer (`Float64Array`), not a growing array that was `shift()`ed                                                                                                                                                 | `push` 1.7 % of the server's busy time            |

**Bullet pool, measured on its own** (`node shared/tools/lab7-bullet-pool.ts`: 8 bots, 7 200 steps,
`--trace-gc-nvp`, median of 3): **1 266 KB promoted by 83 scavenges without the pool, **981 KB with it (−22 %)**, the same 2 264 shots; no mark-compact in either run (Node's heap is roomier than a tab's)**. Bullets live 1.1 s — long enough to survive two scavenges, so
an unpooled bullet is copied twice and then dies in the old generation, where only a major GC can
reclaim it. The pool cut the bytes promoted to the old generation by a fifth in a simulation-only run
(in the browser, where rendering fills the young generation faster, more of them would be promoted).
Step time did not change.

**After** — top allocators (room): iterator `next` 18 % (`for…of` loops outside the simulation),
`drawEntity` 11 %, `frame` 10 %, `readEntity` 4 % — the decoder
builds a fresh object graph per snapshot (≈ 1 KB, 30 Hz) and the interpolation buffer keeps 24 of them
(0.8 s): **these are the objects that still reach the old generation**. Self time: no function of
mine above 0.3 % of the session; `fillText`, `drawImage` and the garbage collector (162 ms in 30 s,
was 354) lead.

![CPU flame chart after](docs/lab-07/flame-after.png)

![Allocated in 30 s, before and after](docs/lab-07/allocations.png)

**The target — no major GC during play, p99 frame < 16.7 ms.** The p99 of the frame _work_ is
3.7–4.8 ms, a quarter of the budget, and the rAF interval's p99 is the vsync itself (16.8 ms). Major
GCs went from 12–22 to 9–13 per 30 s, but not to zero. Every one of them is the same kind — "finalize
incremental marking via task": V8 marks the old generation concurrently and incrementally and then
stops the main thread for the final step, 8–13 ms at most. With a 5–9 MB heap the old generation's
limit is small, so what still gets promoted (decoded snapshots kept 0.8 s for interpolation, render
objects of entities that live for minutes, cached text) starts a cycle every 2–3 s. A pause of
≤ 13 ms next to ~1 ms of frame work fits inside a frame; of the frames longer than 25 ms (8–24 per
30 s, 0.4–1.2 %) only 0–3 contained a major GC — the trace of the others shows `Paint`: software
rasterization under Xvfb on a 2-vCPU container, not my code. To reach zero I would have to stop
allocating per snapshot — decode into preallocated, reused snapshot slots (a structure-of-arrays
buffer of `Float32Array`s) — which is the lab's stretch goal, not done.

**Server — `--cpu-prof` under load** (`SERVER_PROF=1` on the load test below, the whole ramp from 8 to
512 players; self time as a share of the 5.1 s the process was busy): `writev` 14.9 % (socket writes), the garbage collector 7.2 %,
`(program)` 7.0 %, `World.step` 6.4 %, **`findCollisionsNaive` 3.9 %**, `Match.step` 3.6 %,
`buildSnapshot` 2.2 %. The all-pairs collision check is _not_ the hot spot — with ≤ 30 entities per
room it is 435 pair checks per tick — so it stays; a spatial hash would pay off only with hundreds of
entities in one room. Tick time per room (p99 over the run, the same 512 players): **3.09 → 1.76 and 2.31
ms** after the simulation changes; event-loop busy per 33 ms tick: 19.0 → 17.0 and 19.7 (two runs: within the run-to-run noise of this machine) ms.

### Web Worker: decoding snapshots off the main thread — no-go

`?worker` moves `decodeSnapshot` into `client/src/net/decode-worker.ts`: the socket's `ArrayBuffer`
is **transferred** to the worker (zero-copy), the worker decodes it and posts the snapshot object
back (structured clone). Same room session, two runs each, User Timing spans on the main thread:

| Per snapshot, main thread               | inline              | worker                                                          |
| --------------------------------------- | ------------------- | --------------------------------------------------------------- |
| decode (p50 / p99)                      | 0.05 / 0.57–0.96 ms | —                                                               |
| `postMessage` with transfer (p50 / p99) | —                   | 0.07–0.08 / 1.5–1.8 ms                                          |
| receiving the clone (p50 / p99)         | —                   | 0.09 / 0.53–0.66 ms                                             |
| total                                   | **0.05 ms**         | **0.16 ms** (3× more), and the snapshot arrives a message later |
| frame work p99                          | 4.2–5.0 ms          | 4.4–4.6 ms                                                      |

The decode of a ≈ 1 KB snapshot is cheaper than the two messages it would replace: posting costs
about as much as decoding, and receiving the structured clone of the decoded object graph is exactly
the allocation work the decode did. Worth it only for work that is large compared with its input and
output (a replay of minutes, path-finding for 100 bots) — not for 30 small messages a second. The
code stays behind the flag, off by default.

### Load test: how many players one process holds

`node server/tools/loadtest.ts 8,32,64,128,256,384,512,768` starts the server, opens N headless
WebSocket clients (8 per room) that send one binary INPUT per tick along a scripted path — turning,
thrusting, firing — and count the snapshot bytes they receive; after a warm-up it samples `/health`
and `/api/stats` for 12 s per step. The generator shares the 2 vCPUs with the server.

| players (rooms) | tick p50 / p99, ms | event loop busy (ELU) | busy per 33 ms tick | tick lateness p99 | RSS    | sent to clients |
| --------------- | ------------------ | --------------------- | ------------------- | ----------------- | ------ | --------------- |
| 8 (1)           | 0.45 / 3.26        | 0.04                  | 1.3 ms              | 1.53 ms           | 117 MB | 0.2 MB/s        |
| 32 (4)          | 0.24 / 2.04        | 0.06                  | 2.1 ms              | 1.6 ms            | 119 MB | 0.8 MB/s        |
| 64 (8)          | 0.22 / 2.27        | 0.11                  | 3.6 ms              | 1.99 ms           | 121 MB | 1.7 MB/s        |
| 128 (16)        | 0.21 / 2.15        | 0.19                  | 6.3 ms              | 3.3 ms            | 136 MB | 3.3 MB/s        |
| 256 (32)        | 0.19 / 2.46        | 0.32                  | 10.7 ms             | 8.48 ms           | 144 MB | 6.6 MB/s        |
| 384 (48)        | 0.18 / 2.3         | 0.45                  | 14.9 ms             | 15.44 ms          | 151 MB | 10.0 MB/s       |
| 512 (64)        | 0.17 / 2.31        | 0.59                  | 19.7 ms             | 26.91 ms          | 157 MB | 13.3 MB/s       |
| 768 (96)        | 0.18 / 3.06        | 0.86                  | 28.7 ms             | **59.34 ms**      | 169 MB | 20.4 MB/s       |

The table is the final code (`docs/lab-07/loadtest-after-2.json`); the chart adds the run before the
Lab 7 changes and an earlier run of the final code (`loadtest-before.json`, `loadtest-after-1.json`) —
their spread is the noise of a shared 2-vCPU machine: at 512 players the event loop was busy
0.51–0.59 of the time in runs of the same code.

![Event loop busy per 33 ms tick and tick lateness, by players](docs/lab-07/loadtest.png)

A room's tick never comes close to 33 ms (p50 0.15–0.4 ms, p99 ≤ 3.6 ms). What runs out is the event
loop: all rooms' ticks, every socket's writes and reads share one thread, and its busy time grows
linearly at ≈ 35 µs per player per tick. At 768 players it is busy 78–86 % of the time and ticks start
35–59 ms late — more than a whole tick. Lateness crosses 33 ms at ≈ 560 players in the worse run and
≈ 750 in the better one: **capacity ≈ 550 players (≈ 70 rooms of 8) per process on this machine**, the
worse run's number; above that the world runs late. The bottleneck is CPU on the event loop, spent mostly
_around_ the simulation — socket writes 15 %, GC 7 % — not in it, which I know from the flat per-room
tick time and the profile. In production the first limit will be bandwidth: 27 KB/s per player is
≈ 20 MB/s at 768 players, more than a 100 Mbit/s VPS uplink (Lab 8 will measure it).

### Console experiments

- **Deopt** (`node --allow-natives-syntax`, the lab's snippet): `%GetOptimizationStatus(add)` after
  `%OptimizeFunctionOnNextCall` = `0b1010001` (81: is-function, optimized, TurboFanned); after
  `add('a', 'b')` = `0b1` — deoptimized: the code assumed small integers and a string arrived.
- **Shapes vs typed arrays** (sum of `.x` over 10⁶ points, median of 50 after 20 warm-up runs):
  one shape **2.25–2.46 ms**; every 10th object with an extra `.z` (two shapes, a polymorphic
  load) **2.60–2.80 ms**; a `Float32Array` **0.87–1.04 ms** — and no objects for the GC at all.
- **Worker: clone vs transfer** of a 50 MB `ArrayBuffer` (Chromium): clone **64–101 ms**, the sender
  keeps its 52 428 800 bytes; transfer **2–5 ms**, the sender's `byteLength` is 0 afterwards.
- **`fc.float()` vs `fc.double()`** with `Math.fround(x) === x`: `float` passes (every 32-bit float is
  its own `fround`); `double` fails at once and shrinks to **`-5e-324`** — the smallest subnormal, whose
  nearest float32 is `-0`.

### What the tests found

| #   | Found by                 | What                                                                                                                                         | Done                                                                    |
| --- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | JSON round-trip property | The first run shrank to one ship with `angle: -0`: `JSON.stringify(-0)` is `"0"`, so the JSON codec is not exact                             | harmless for an angle; the property says so                             |
| 2   | in-arena property        | "Every entity stays in the arena" failed: a bullet fired near the edge spawns at `pos + muzzle` without wrapping and is outside for one step | the property is about ships; the renderer already draws the seam copies |
| 3   | tunnelling unit test     | At 30 Hz a head-on bullet can skip a ship                                                                                                    | documented (above)                                                      |
| 4   | Vitest's parallel runs   | The event-loop-delay test of Lab 4 read the histogram right after resetting it — a flake                                                     | waits 50 ms after the reset                                             |
| 5   | `noFloatingPromises`     | 4 floating promises in the Lab 5 code                                                                                                        | fixed in Lab 6                                                          |
| 6   | fast-check shrinking     | Shrinking 1 000-step input arrays took minutes                                                                                               | `endOnFailure` + fewer runs for the expensive properties                |

### Tests

`npm test`: 215 Vitest tests (54 shared + 84 client + 77 server) in ~11 s; `npm run coverage` the
same with V8 coverage (shared/ ≥ 85 % or the run fails); `npm run e2e` the Playwright scenario
against a production build.

### Reflection

- **V8's pipeline.** Source → parser (lazily: inner functions are only pre-parsed until called) →
  bytecode for Ignition, which runs at once and records type feedback per operation → Sparkplug
  (baseline machine code) → Maglev → TurboFan, each tier chosen when a function has used up its
  "interrupt budget" (enough calls and loop iterations) and its feedback is stable. A deopt happens
  when an optimized assumption fails at run time — a map check, a small-integer check, an
  out-of-bounds read. Mine: `add('a', 'b')` above. In the game the same would happen if `integrate`
  ever received a string from an unparsed message — one more reason the protocol is parsed at the
  boundary and the simulation only ever sees numbers.
- **Hidden classes.** Objects built the same way share a shape (a map: which properties at which
  offsets). `obj.x` at a call site that has seen one shape is a check and a load; 2–4 shapes is a
  short linear search; beyond that the site goes megamorphic — a hash lookup every time. Constructors
  set every field, in the same order, always; never add a field later or `delete` one. That is why
  `Entity.reinit` sets the fields in the constructor's order, and a test checks that a pooled bullet
  has the same keys in the same order as a new one.
- **Generational GC.** The young generation is small and collected by copying the survivors
  (scavenge): the cost is proportional to what survives, and almost nothing does, so it is cheap. The
  old generation is large and collected by marking everything reachable — concurrently and
  incrementally, but with a final pause. A short-lived particle dies in the nursery for free; one that
  lives 1 s is copied twice, promoted, and becomes old-generation garbage that only the expensive
  collection can reclaim.
- **Top allocator and pooling.** `drawArena`'s per-frame colour strings (33–42 % of all bytes); fixed
  by painting the backdrop once. Pooling's downsides: a stale reference to a recycled object silently
  sees someone else's state (the world must be the only owner of a bullet); every field must be reset
  (a forgotten `homing` would make a recycled bullet home); the pool keeps memory forever, so it is
  capped; and a pooled object is old, so storing a new young object in it (a bullet's new `pos`
  every step) goes through the write barrier.
- **Typed arrays** are dense, homogeneous and unboxed: no object per element, no pointer for the GC
  to trace, sequential in memory (2.5× faster in the experiment). Lost: objects with methods and names
  (`e.pos.x` becomes `x[i]`), a dynamic size (fixed length, free lists by hand), mixed types and
  references, and — for `Float32Array` — precision, which also matters for determinism.
- **Workers**: structured clone (copies, O(size); 50 MB ≈ 70–100 ms), transfer (moves an
  `ArrayBuffer`, O(1), the sender loses it), `SharedArrayBuffer` + `Atomics` (no copy at all, needs
  cross-origin isolation and your own synchronization). Mine lost because the work per message was
  smaller than the two messages.
- **Property vs example tests.** Examples pin a known case and document it (tunnelling at 30 Hz, the
  exact `integrate` step); properties cover a space no one would enumerate (every snapshot, every
  mutation of a message). On a failure fast-check shrinks: it retries smaller variants of the failing
  input until none fails, so I got "one ship, `angle: -0`" instead of a 40-entity snapshot.
- **`no-floating-promises` in a server**: an un-awaited promise that rejects is an unhandled
  rejection — in Node ≥ 15 that terminates the process, for every player in every room — and if it
  doesn't reject, the code after it runs before the work is done (closing a log before it is flushed).
- **The bottleneck** at ≈ 550 players is the CPU of the one event loop — writes to 700 sockets 30
  times a second, GC, then the simulation; I know because the per-room tick stays flat while the
  event loop's utilization and the timer lateness grow linearly with players, and the profile has the
  simulation at ~15 % of the busy time and collisions at 4 %.

### What I learned

- Measure before touching anything: the top allocator was a line I would never have suspected — the
  stars — and the "obvious" one, collisions, was 4 % of the server.
- A profiler changes what it measures: the allocation sampler triggers GCs, `performance.mark` was
  the top self-time function in the profiled runs. One run to count, another to explain.
- Allocation is only half of the GC story; lifetime is the other. Short-lived garbage is nearly free,
  objects that live a second are what fill the old generation.
- The tests made the optimizations possible: the Lab 5 hash still pins every bit of the simulation, so
  rewriting its loops, pooling its bullets and particles changed nothing a test could see.

## Lab 8 — Ship It: Production Node, Docker, Metrics, and a Public Address

### What I built

**A production process — M1.** On SIGTERM (`server/src/main.ts`, `index.ts`, `ws.ts`) the server

1. turns `/ready` to 503 and refuses new WebSocket handshakes (`shutting_down`);
2. `server.close()` — no new connections;
3. sends every client a `shutdown` message (a new server message in the zod protocol:
   `{ type: "shutdown", reason, retryInMs }`) and a close frame with **1001 going away**;
4. waits up to `SHUTDOWN_GRACE_MS` (3 s) for the close frames, then terminates stragglers;
5. flushes and closes every match log, then its own log stream, and exits **0**.
   A second signal, or 9 s without finishing, exits 1 — before Docker's or Fly's 10 s SIGKILL.
   Measured with two players in a room (`server/tools/lab8-experiments.ts`): **exit 0 after 29–33 ms**;
   both clients got `shutdown` 3–6 ms and 1001 4–10 ms after the signal; the log ends
   `server.shutdown → matchlog.closed → server.closed → server.bye`.

`/health` is liveness — `status`, `version`, `commit`, `ready`, uptime, rooms, players, memory,
event-loop delay and utilization — and answers as long as the event loop does. `/ready` is
readiness — 200 only while the server listens, has the client build in `STATIC_DIR` and is not
shutting down. `uncaughtException` and `unhandledRejection` are logged at `fatal` with the stack, the
clients get their close frames if that still works, and the process exits 1 for the supervisor to
restart — there is no empty handler "to stay up".

**Logs** are pino: one JSON line per event on stdout, ISO time, the level as a word, an event name
instead of prose, and the room and player on everything that has them:

```json
{"level":"info","time":"2026-11-27T22:08:12.529Z","roomId":"classic-1-1","playerId":"6b139088","msg":"player.joined"}
{"level":"warn","time":"2026-11-27T22:13:16.477Z","reason":"origin","status":403,"ip":"127.0.0.1","origin":"http://localhost:8104","msg":"ws.rejected"}
```

`LOG_LEVEL` sets the level; `password`, `token`, `secret`, `apiKey`, `authorization` and `cookie` are
redacted at any depth; chat text and messages are never logged. Match logs (replays) are data, not
logs, and stay files (`LOG_DIR`, `/tmp/replays` in the container).

**`/metrics`** (prom-client, one registry per server; `server/src/metrics.ts`):

| Metric                                                                             | What                                                                                               |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `dogfight_players`, `_bots`, `_rooms`, `_matches`, `_connections`                  | gauges, read from the live state at scrape time                                                    |
| `dogfight_messages_received_total{type}`, `_sent_total{format}`                    | counters → messages/s                                                                              |
| `dogfight_received_bytes_total`, `_sent_bytes_total`                               | counters → bytes/s                                                                                 |
| `dogfight_tick_seconds` (histogram), `dogfight_tick_p99_seconds`                   | every tick of every match; the worst match's p99                                                   |
| `dogfight_event_loop_utilization`, `_event_loop_delay_p99_seconds`, `_max_seconds` | since the previous scrape                                                                          |
| `dogfight_memory_bytes{kind=rss,heapUsed,external}`, `dogfight_process_*`          | memory; Node's defaults (CPU, GC, handles)                                                         |
| `dogfight_rejected_total{reason}`                                                  | origin, ip_limit, handshake_rate, rate_limited, bad_message, join_timeout, too_big, slow_client, … |
| `dogfight_dropped_messages_total`, `dogfight_build_info{version,commit}`           | slow-client drops; the build                                                                       |

`/dashboard.html` is a page over it (no library, polls every 2 s, counters become rates):

![The dashboard during the chaos run: 3 people and 20 bots in three rooms; the rejected/s bump is the garbage flood](docs/lab-08/dashboard.png)

**The version stamp.** The image is built with `GIT_SHA` and `APP_VERSION` (the tag) as build
arguments; the server shows them in `/health` and `dogfight_build_info`, Vite stamps them into the
client (`client/src/build.ts`), and the HUD has a line `build v1.0.0 · 1a2b3c4 (server v1.0.0 · 1a2b3c4)`
— the client's build and the server's, from `/health`. The lobby shows the client's in its corner.

![The game served by the container (a build made just before tagging): the HUD's last line is the version stamp, the same for the client and the server](docs/lab-08/game-in-container.png)

**Configuration**, still one zod schema (`server/src/config.ts`), new in Lab 8: `ALLOWED_ORIGINS`
(validated as origins — `https://x.com/play` is refused at start-up), `MAX_CONNECTIONS_PER_IP`,
`HANDSHAKES_PER_IP_PER_S` + `HANDSHAKE_BURST`, `TRUST_PROXY`, `SHUTDOWN_GRACE_MS`,
`MAX_PLAYERS_PER_ROOM` (was `MAX_PLAYERS`), `APP_VERSION`, `GIT_SHA`. `server/.env.example` lists them
all; `.env` is in `.gitignore`; the only secret, `FLY_API_TOKEN`, lives in GitHub's secret store.

**Hardening — M2.** The WebSocket server now runs with `noServer`: the HTTP server's `upgrade` event
decides before `ws` allocates anything — wrong path 404, shutting down 503, **Origin not allowed 403**,
**too many handshakes from one IP 429** (token bucket, 5/s, burst 20), **too many open connections from
one IP 429** (20). The Origin rule (`originAllowed` in `ws.ts`): the page's own origin (the Origin's host
equals the `Host` the request came to) is always allowed, `ALLOWED_ORIGINS` adds others, and a request
with no Origin is let through — browsers always send one on a WebSocket handshake, so it is a script,
which could forge any Origin anyway and is held by the per-IP limits instead. Behind Fly's proxy every
connection comes from the proxy, so with `TRUST_PROXY=1` the client's address is `Fly-Client-IP`, else
the **last** `X-Forwarded-For` hop (the one the proxy appended; the earlier ones are whatever the client
claimed). The Lab 4 limits are unchanged — 4 KB payload (1009), message and input token buckets (4029),
5 s join timeout (4008), the slow-client policy (4030) — and every close is now counted by reason.
The page itself gets a Content-Security-Policy: `connect-src 'self'`, no inline scripts, no
`unsafe-eval`, `frame-ancestors 'none'` (zod runs `jitless` so it doesn't even try `new Function`).

**The client after a restart.** `shutdown` or a 1001 → the player is back in the lobby with "The
server is restarting. The rooms will be back in a few seconds." — the lobby keeps polling and the
rooms reappear when the new process is up. A server that dies without a goodbye (1006) gets three
quick reconnects (a network blip should not end a match), then the lobby: "Lost the connection to the
server". Both are Playwright tests (`e2e/server-restart.spec.ts`): SIGTERM → lobby with the notice →
a new server → 4 rooms listed; SIGKILL → lobby after ≈ 2.9 s.

<a id="chaos"></a>

### Chaos

`PHASE_S=20 node server/tools/chaos.ts` (→ `docs/lab-08/chaos.json`): three rooms in play, each one real client
sending inputs + 7 bots (6 in room A, which has a second person). 20 s calm; then the second person in
room A **vanishes** (TCP gone, no close frame); then 20 s of an **attacker** in room A sending ~1 000
broken frames a second — JSON and binary garbage alternately — and reconnecting every time it is thrown
out; then 20 s calm again. `/api/stats` and `/metrics` every second:

| Phase               | tick p99, room A | room B (open-space-3) | room C (duel-4) | event loop busy |
| ------------------- | ---------------: | --------------------: | --------------: | --------------: |
| calm                |           3.2 ms |                1.4 ms |          2.8 ms |           5.0 % |
| a player vanishes   |           1.8 ms |                0.5 ms |          0.6 ms |           4.4 % |
| garbage flood, 20 s |           1.9 ms |                2.3 ms |          1.0 ms |          10.1 % |
| calm again          |           1.1 ms |                1.0 ms |          1.0 ms |           3.6 % |

The worst p99 of each phase; a match's p99 is over its last 300 ticks (10 s), which is why the lines
in the chart move in steps.

![Tick p99 of the three rooms and the event loop's utilization, second by second, through the four phases](docs/lab-08/chaos.png)

The vanished player: the server saw the TCP connection end, removed them (`leave`, "disconnected"),
and room A's match went on — 30 ticks a second, 7 seats. The attacker: of ~3 170 handshakes in 20 s,
**3 048 were refused with 429** (`handshake_rate`) before the upgrade; the 119 that got through (= the
burst of 20 + 5/s) were each closed at their **first** frame with 4000 (`bad_message`: 119) — the
frames already in flight behind it are not parsed (that was a fix: the first run counted 690
"rejections" for 69 connections). Cost: the event loop went from 5 % to 10 % busy, mostly refusing
handshakes; **the other rooms' tick p99 stayed within what the calm phase had** (≤ 2.3 ms during the
flood, ≤ 2.8 ms calm) — at 1–3 ms, the difference between phases is noise, and the flood's price is in
the event loop's utilization, not in the ticks. The kill-the-server cases are the e2e tests above.

### Container and pipeline — M3

`Dockerfile`, two stages:

- **build** (`node:22-alpine3.22`): `package*.json` of all workspaces first, `npm ci`, then the sources,
  `npm run build -w client` with `GIT_SHA`/`APP_VERSION`, then a clean
  `npm ci --omit=dev --workspace=server --workspace=shared`: no Vite, TypeScript, Vitest, Playwright,
  Biome or `@types`;
- **runtime** (`alpine:3.22` + `libstdc++` + the `node` binary copied from the build stage — no npm,
  npx, yarn or corepack, which `node:22-alpine` carries and an image can't lose by deleting them in a
  later layer): `node_modules`, `shared/src`, `server/src`, `client/dist`, owned by root and read-only
  for the `node` user (uid 1000) the process runs as; it writes only `/tmp`
  (`compose.yaml` runs it `read_only` with a tmpfs). `NODE_ENV=production`, `EXPOSE 8080`,
  `HEALTHCHECK` with `node -e fetch(…/health)` (there's no curl in the image),
  **`CMD ["node", "server/src/main.ts"]`** — Node strips the types, so there is no compile step and
  nothing but the server's own files to run.

| Image (`scripts/docker-check.sh`)                        |                           |
| -------------------------------------------------------- | ------------------------- |
| filesystem, uncompressed                                 | **143 MB** (limit 200)    |
| compressed (what is pulled)                              | 51 MB                     |
| of which ours: `node_modules` / client / server + shared | 16.4 MB / 0.6 MB / 0.4 MB |
| user                                                     | `node`                    |
| `docker stop` with a match running                       | **exit 0 in 164–211 ms**  |

I measured it on a stand-in base with the same layout (BusyBox + a glibc build of Node 22.23.5, since
Docker Hub was not reachable from the machine I built on); CI builds the real Alpine images on every
push and runs the same `scripts/docker-check.sh`, which fails above 200 MB, as root, unhealthy, or on
a non-zero exit after `docker stop`.

**Who gets SIGTERM** (`scripts/docker-signals.sh`, the same server in the build-stage image, which has
npm):

| `CMD`                                        | `docker stop` | exit code | the clients got           |
| -------------------------------------------- | ------------: | --------: | ------------------------- |
| `["node", "server/src/main.ts"]` (exec form) |        172 ms |         0 | `shutdown` + 1001         |
| `["npm", "start", "-w", "server"]`           |        176 ms |         0 | `shutdown` + 1001         |
| `sh -c "node server/src/main.ts; echo done"` | **10 173 ms** |   **137** | 1006 after 10 s (SIGKILL) |

The textbook failure is the shell: PID 1 is `sh`, which neither handles SIGTERM nor passes it on, so
Docker waits its 10 s and kills everything — every player drops mid-match, no logs flushed. npm 10
does forward the signal (older npm didn't), but it is one more process in the way, and it isn't in the
runtime image at all.

**Layer order** (`docs/lab-08/docker-layer-cache.txt`): after a one-line change in `shared/`, a rebuild
takes **2.7 s** with `package*.json` copied before the sources (`npm ci` comes from the cache) and
**8.2 s** with `COPY . .` first (`npm ci` runs again on every change).

**CI** (`.github/workflows/ci.yml`) gained a `docker` job — build with the GitHub Actions cache, then
`scripts/docker-check.sh`. **Release** (`.github/workflows/release.yml`), on a tag `v*`: build →
push `ghcr.io/reaffith/dogfight:<tag>` and `:latest` with OCI labels → `flyctl deploy --image …` →
poll `https://dogfight-reaffith.fly.dev/health` until `commit` equals the tag's commit, else fail.

<a id="deploy"></a>

### Deploy

`fly.toml`: one machine in Frankfurt (`fra`), `auto_stop_machines = "off"` (a WebSocket server must not
be stopped for being "idle"), `min_machines_running = 1`, `kill_signal = "SIGTERM"`,
`kill_timeout = "10s"`, a check on `/ready`, `TRUST_PROXY=1`, a connection limit of 300. Fly terminates
TLS at its edge and forwards plain HTTP and the WebSocket upgrade to port 8080 inside its network; the
page is `https://`, so the client opens `wss://` (`socketUrl()` follows `location.protocol`). Fly's proxy
closes connections idle for 60 s; the server pings every 15 s (Lab 4) and sends 30 snapshots a second
in a match, so a connection is never idle.

One-time setup (needs the account, so it's mine to do, not the pipeline's):

```bash
fly auth login
fly apps create dogfight-reaffith                      # the URL: https://dogfight-reaffith.fly.dev
fly tokens create deploy -a dogfight-reaffith          # → GitHub: Settings → Secrets → FLY_API_TOKEN
git push origin main lab-08 v1.0.0                     # the tag runs release.yml
# GitHub → Packages → dogfight → visibility: public (so Fly can pull the image without credentials)
curl -s https://dogfight-reaffith.fly.dev/health       # "commit" = git rev-parse --short v1.0.0
```

Then an uptime monitor (UptimeRobot or Better Stack, free) on `https://dogfight-reaffith.fly.dev/health`
every minute, alerting by e-mail.

### Launch — M4

**PWA.** `client/public/manifest.webmanifest` (name, `display: fullscreen`, landscape, theme colours,
192/512 icons and a maskable one), `apple-touch-icon`, and `sw.js` — a service worker that keeps Vite's
content-hashed files cache-first and everything else network-first (a deploy shows up on the next
load), and never touches `/api`, `/ws`, `/health`, `/ready` or `/metrics`. There is no offline mode to
fake: the game needs the server. Chromium registers it and reports no installability errors, and it
installs on an iPhone from Safari ("Add to Home Screen") with its own icon:

![The installed app's icon on an iPhone home screen](docs/lab-08/pwa-iphone.png)

**Live.** The `v1.0.0` tag went through the release workflow: the image is in GHCR, the app runs on
Fly.io, and the live `/health` reports the tag and its commit:

![The live /health: version v1.0.0, commit 8680dbe, ready](docs/lab-08/live-health.png)

<a id="two-strangers"></a>

**Round trip from a real network.** Measured in a browser on my home connection in Ukraine, playing in
`classic-1-1` on the live server (Frankfurt) with 5 bots: the client pings once a second and the
netgraph's RTT is the time to the `pong` (90 samples over 90 s).

| Player | Where (network)                  | RTT p50 | RTT p95 | max         | Snapshots      | Down      |
| ------ | -------------------------------- | ------: | ------: | ----------- | -------------- | --------- |
| me     | home ISP, Ukraine → Fly.io `fra` | 34.4 ms | 37.4 ms | 232 ms (×1) | 30.0/s, 0 lost | 20.8 KB/s |

34 ms is about a third of what the client already hides: prediction makes my own ship instant and the
other ships are drawn 100 ms in the past anyway. The one 232 ms sample is a single slow `pong` (Wi-Fi
or the ISP), not a lost snapshot. The match with two people from other networks at the same time is
not done yet (below); anyone can repeat the measurement with **N** in the game.

### Console experiments

`node server/tools/lab8-experiments.ts` (→ `docs/lab-08/experiments.json`):

- **`kill -TERM`** with two players: exit 0 after 29 ms; both got `shutdown` and 1001.
- **`kill -STOP` for 3 s, then `-CONT`**, a bot match running: during the stop `/health` did not answer
  (1 s timeout) — which is exactly what a liveness check is for. After `-CONT`:
  `dogfight_event_loop_delay_max_seconds` = **2.99 s**, the match counted 1 overrun — but
  `dogfight_event_loop_utilization` read **0.002**: a stopped process isn't busy, it isn't running at
  all, so ELU can't see a freeze; the delay can. (The first version of the delay gauge used
  `monitorEventLoopDelay` and missed this freeze too: after `reset()` its first sample only sets a
  baseline — the Lab 7 flaky test again. It is measured with a plain 10 ms timer now.)
- **Origin**: a page on `http://localhost:8104` opening `ws://127.0.0.1:8105/ws` — with the check:
  **refused** (403 at the handshake, the browser reports close 1006, the server logs `ws.rejected
  {reason: "origin"}`); with `ALLOWED_ORIGINS=*`: **open**.
- **Mixed content**: an `https://` page (self-signed certificate) doing `new WebSocket("ws://192.0.2.2:8107/ws")`
  → `SecurityError: Failed to construct 'WebSocket': An insecure WebSocket connection may not be
  initiated from a page loaded over HTTPS.` and in the console "Mixed Content: … This request has been
  blocked; this endpoint must be available over WSS." (To `127.0.0.1` the same code connects: loopback
  is "potentially trustworthy" and exempt — the first run of the experiment fooled me that way.)

### Tests

`npm test`: 232 Vitest tests (54 shared + 84 client + 94 server). New (`server/test/production.test.ts`,
17): the Lab 8 config variables and their validation; `originAllowed` on six cases; `/health` with the
version and `/ready` turning 503 while closing or without a client build; `/metrics` counting players,
messages, bytes, ticks and a garbage frame; the handshake refusals (Origin 403, per-IP cap 429 until a
socket closes, handshake rate 429, `X-Forwarded-For` with `TRUST_PROXY`); a client vanishing mid-match;
pino lines with redaction and stacks. `process.test.js` checks that SIGTERM gives `shutdown` + 1001 and
exit 0 in under 10 s with the pino lines in order. `npm run e2e`: 4 Playwright tests (the two Lab 8
ones above).

### Still to do by hand

Done since the release: the Fly app, the `FLY_API_TOKEN` secret, the public GHCR package, `v1.0.0`
deployed, the PWA installed on a phone, a round trip measured from a real network. Not done: an uptime
monitor on `/health`, a match with two people from other networks at the same time, and the demo video
(left out).

### Reflection

- **SIGTERM → exit.** Not ready; stop accepting; `shutdown` + 1001 to every client; up to 3 s for their
  close frames; flush match logs and stdout; exit 0 — 30 ms with two players. `CMD npm start` puts npm
  (or, in shell form, `sh`) at PID 1; a shell does not pass the signal on, so the server never hears it,
  Docker SIGKILLs after 10 s and every player drops without a goodbye (exit 137 in the table). A server
  that ignores SIGTERM does the same on every deploy.
- **Scaling.** A REST API keeps no state between requests, so any instance can serve any request. A
  WebSocket server keeps the room — the match, the world, the sockets — in one process's memory, so
  everyone in a room must reach the same process for the whole match. Sticky sessions route by room id
  (a hash in nginx, `fly-replay` on Fly) — rooms spread over instances, each room on one. Redis
  pub/sub relays room events between instances so one room could span them, at the price of a hop of
  latency on every message. I shipped one instance: ≈ 550 players is more than this game will see, and
  it is the only one of the three that is simple and correct.
- **wss://.** Browsers refuse `ws://` from an `https://` page (the SecurityError above), and a game
  page has to be https. TLS ends at Fly's edge; inside, the proxy speaks plain HTTP to port 8080 — so
  the proxy must pass the Upgrade, and its idle timeout (60 s) has to be beaten by traffic: the 15 s ping.
- **Origin.** CORS governs what a page may _read_ from a `fetch`; a WebSocket isn't covered, and the
  browser sends the visitor's cookies with it. So the server checks the `Origin` header itself, in the
  `upgrade` handler, before the handshake completes.
- **Liveness vs readiness.** Liveness: is the process alive and responsive? If not, the platform
  restarts it. Readiness: can it take traffic now? If not, it stays up but gets no new players — while
  starting, and during the seconds of a graceful shutdown.
- **JSON logs to stdout.** The platform collects stdout and keeps, rotates and searches it; files inside
  a container vanish with it. JSON lines are filterable by field (`roomId == "classic-1-1"`) instead of
  by regex. pino keeps formatting cheap and can move it to a worker thread (a transport) — Lab 4's
  lesson: whatever runs on the main thread delays every socket and every tick.
- **Multi-stage.** Stage 1 has the compilers and test tools — Vite, TypeScript, Vitest, Playwright,
  npm — and the source; stage 2 has the built client, the server's sources and production
  dependencies. Less to download, less to attack. `package*.json` first, then `npm ci`, then the source:
  the dependency layer is reused until a dependency changes (2.7 s vs 8.2 s).
- **Capacity × RTT.** ≈ 550 players per process on 2 vCPUs, ~half on a shared-cpu-1x. From Frankfurt a
  player in Europe has 20–60 ms of RTT (I measured 34 ms p50 from Ukraine), well inside what
  prediction and 100 ms of interpolation hide.
  So one instance serves a few hundred concurrent players in Europe well; the first thing to change
  would be the bandwidth bill and the CPU spent on socket writes — 27 KB/s per player — by sending
  only what changed (delta snapshots), before adding instances.
- **3 a.m.** The uptime monitor e-mails when `/health` fails; Fly restarts the machine after failed
  checks. First look: the logs (`fly logs`, the `process.crash` line with its stack, or the last
  `server.*` lines), then `/metrics` — connections, event-loop delay and utilization, RSS, rejections
  — and `/health`'s `commit` to know which build it was.

### What I learned

- Production is mostly about the edges of a process's life — how it starts (ready or not), how it
  stops (SIGTERM, 1001, flush), how it dies (crash, restart) — and the game code didn't change for it.
- Measure the thing you will be paged for: event-loop utilization looked like the obvious health
  metric and is blind to a frozen process; the delay is not.
- Defences are cheapest at the door: refusing a handshake costs less than parsing the frame after it,
  and the per-IP limits turned 1 000 garbage frames a second into 6 parsed ones.
- A tag that deploys, and a `/health` that says which commit is running, make "what is live?" a
  question with an answer.
