import { CODECS } from "@dogfight/shared/codec/index.js";
import {
  lerpAngle,
  lerpEntity,
  lerpWrapped,
  SnapshotBuffer,
} from "@dogfight/shared/net/interpolate.js";
import { predictStep, reconcile, shipState } from "@dogfight/shared/net/prediction.js";
import { MAX_INPUTS_PER_MESSAGE, TICK_DT, TICK_MS } from "@dogfight/shared/protocol/protocol.js";
import { torusDelta, wrapPosition } from "@dogfight/shared/sim/arena.js";
import { ASTEROID } from "@dogfight/shared/sim/asteroid.js";
import { Explosion } from "@dogfight/shared/sim/explosion.js";
import { PICKUP } from "@dogfight/shared/sim/pickup.js";
import { mulberry32 } from "@dogfight/shared/sim/random.js";
import { integrate, SHIP } from "@dogfight/shared/sim/ship.js";
import { Vector2 } from "@dogfight/shared/sim/vector.js";

const ME = "p1"; // the renderer's colour and sprite keys: you are blue, everyone else orange
const THEM = "bot";
const SNAP_PX = 120; // a correction bigger than this (a respawn, a teleport) is not smoothed
const SMOOTH_S = 0.05; // the visual correction decays by e every 50 ms: ~gone after 100–150 ms
const HISTORY = 150; // netgraph samples (5 s at 30 Hz)

/**
 * The networked match on the client (Lab 5). The server is the authority; this object
 *  - sends one input per 1/30 s step (with every unacknowledged input, so a lost frame costs nothing),
 *  - predicts the local ship with the shared integrate() and reconciles it with every snapshot
 *    (reset to the server's state, replay the inputs it hasn't applied yet), smoothing the correction,
 *  - predicts its own bullets and swaps them for the server's when they arrive,
 *  - draws everything else in the past, interpolated between the two snapshots around
 *    now − interpolation delay,
 *  - and looks like a World to the renderer, the HUD and the sound system: it is iterable, has
 *    width/height/players/get()/time, and dispatches the same events ("fired", "kill", …).
 *
 * Toggles (live, keys in main.js): prediction, reconciliation, interpolation, the delay.
 * `nondeterministic` puts Math.random() into the client's integrate — the Lab 5 experiment.
 */
export class NetGame extends EventTarget {
  #list = [];
  #byId = new Map();
  #clock = []; // [receivedAt, tick·TICK_MS − receivedAt]
  #events = [];
  #lastEventTick = 0;
  #explosions = [];
  #rng = mulberry32(7);
  #acc = 0;
  #lastFrameAt = 0;
  #lastBytesAt = 0;
  #lastBytes = { in: 0, out: 0 };
  #pingTimer = null;

  constructor(
    connection,
    {
      arena,
      codec = "bin",
      interpDelayTicks = 3,
      predict = true,
      reconcile: reconcileOn = true,
      interpolate = true,
      nondeterministic = false,
      now = () => performance.now(),
    },
  ) {
    super();
    this.connection = connection;
    this.codec = CODECS[codec] ?? CODECS.bin;
    this.arena = arena;
    this.width = arena.width;
    this.height = arena.height;
    this.now = now;
    this.startedAt = now();
    this.time = 0;
    this.settings = {
      predict,
      reconcile: reconcileOn,
      interpolate,
      interpDelayTicks,
      nondeterministic,
    };
    this.stats = { pairs: 0 }; // the offline HUD shows collision pairs; there are none here
    this.players = new Map(); // slot -> { id (colour key), name, score, kills, deaths, shipId }
    this.buffer = new SnapshotBuffer(60);
    this.mySlot = null;
    this.myShipId = null;
    this.seq = 0;
    this.pending = []; // [{ seq, input }] sent, not yet applied by the server
    this.pred = null; // predicted state of the local ship (present time)
    this.prevPred = null; // ... one step earlier (the renderer interpolates between the two)
    this.lastStepAt = 0;
    this.offset = new Vector2(0, 0); // visual correction still being smoothed away
    this.predictedBullets = [];
    this.netsim = { lag: 0, jitter: 0, drop: 0 };
    this.net = {
      rtt: 0,
      snapshotAgeMs: 0,
      renderDelayMs: 0,
      bytesInPerSec: 0,
      bytesOutPerSec: 0,
      snapshots: 0,
      correction: 0,
      correctionMax: 0,
      starvedFrames: 0,
      lastSnapshotAt: 0,
      history: { rtt: [], correction: [] },
    };
    this.stepFn = nondeterministic
      ? // the experiment: a random factor inside the integration, as if integrate called Math.random()
        (body, controls, dt) =>
          integrate(body, controls, dt, {
            ...SHIP,
            thrust: SHIP.thrust * (0.9 + Math.random() * 0.2),
            drag: SHIP.drag * (0.9 + Math.random() * 0.2),
          })
      : integrate;
  }

  // ----------------------------------------------------------------- World-like interface
  get size() {
    return this.#list.length;
  }

  *[Symbol.iterator]() {
    yield* this.#list;
  }

  get(id) {
    return this.#byId.get(id);
  }

  get joined() {
    return this.mySlot != null;
  }

  // ----------------------------------------------------------------- wiring
  /** Subscribes to the connection; everything is removed when `signal` aborts. */
  attach(signal) {
    const on = (type, fn) =>
      this.connection.addEventListener(type, (e) => fn(e.detail), { signal });
    on("match", (m) => this.#onMatch(m));
    on("players", (m) => this.#setRoster(m.players));
    on("binary", (data) => this.#onSnapshot(this.codec.decodeSnapshot(data)));
    on("snapshot", (msg) => this.#onSnapshot(msg)); // ?codec=json: the connection already parsed it
    on("pong", (m) => this.#onPong(m));
    on("netsim", (m) => {
      this.netsim = { lag: m.lag, jitter: m.jitter, drop: m.drop };
    });
    on("close", () => {
      this.mySlot = null; // a reconnect gets a new "match" message
      this.pred = null;
      this.pending = [];
      this.buffer.clear();
    });
    this.#pingTimer = setInterval(() => {
      if (this.connection.status === "open")
        this.connection.send({ type: "ping", t: Math.round(this.now() * 1000) / 1000 });
    }, 1000);
    signal.addEventListener("abort", () => clearInterval(this.#pingTimer));
    return this;
  }

  /** Asks the server's latency injector for this connection's lag/jitter/drop. */
  setNetsim(settings) {
    this.connection.send({ type: "netsim", ...settings });
  }

  #onMatch(m) {
    this.mySlot = m.you;
    this.seq = 0;
    this.pending = [];
    this.pred = null;
    this.prevPred = null;
    this.predictedBullets = [];
    this.buffer.clear();
    this.#clock = [];
    this.#lastEventTick = m.tick;
    this.tickRate = m.tickRate;
    this.seed = m.seed;
    this.#setRoster(m.players);
  }

  #setRoster(list) {
    const next = new Map();
    for (const p of list) {
      const old = this.players.get(p.slot);
      next.set(p.slot, {
        id: p.slot === this.mySlot ? ME : THEM,
        name: p.name,
        score: old?.score ?? 0,
        kills: old?.kills ?? 0,
        deaths: old?.deaths ?? 0,
        shipId: old?.shipId ?? null,
      });
    }
    this.players = next;
  }

  #onPong(m) {
    this.net.rtt = this.now() - m.t;
    pushHistory(this.net.history.rtt, this.net.rtt);
  }

  // ----------------------------------------------------------------- 30 Hz: inputs and prediction
  /** Called by the main loop with its fixed step; runs one network step every 1/30 s. */
  update(dt, controls) {
    this.#acc += dt;
    while (this.#acc >= TICK_DT - 1e-9) {
      this.#acc -= TICK_DT;
      this.#netStep(controls);
    }
  }

  #netStep(controls) {
    if (!this.joined || this.connection.status !== "open") return;
    this.seq += 1;
    const input = {
      turn: controls.turn,
      thrust: controls.thrust,
      brake: controls.brake,
      fire: controls.fire,
    };
    this.pending.push({ seq: this.seq, input });
    this.lastThrust = input.thrust;
    if (this.pending.length > 120) this.pending.shift(); // nothing acknowledged for 4 s: keep it bounded
    const unacked = this.pending.slice(-MAX_INPUTS_PER_MESSAGE);
    this.connection.sendRaw(
      this.codec.encodeInput({ seq: unacked[0].seq, inputs: unacked.map((p) => p.input) }),
    );
    if (this.settings.predict && this.pred) {
      this.prevPred = this.pred;
      const { state, shot } = predictStep(this.pred, input, TICK_DT, this.arena, this.stepFn);
      this.pred = state;
      if (shot) {
        this.predictedBullets.push({ seq: this.seq, ...shot, homing: this.myHoming });
        this.#emit("fired", { playerId: ME, x: shot.pos.x, y: shot.pos.y, homing: this.myHoming });
      }
    }
    this.lastStepAt = this.now();
  }

  // ----------------------------------------------------------------- snapshots
  #onSnapshot(msg) {
    const receivedAt = this.now();
    if (!this.joined || !this.buffer.push(msg)) return; // late or duplicate: a newer one is in
    const net = this.net;
    net.snapshots += 1;
    net.lastSnapshotAt = receivedAt;
    // clock: the least-delayed snapshot of the last 2 s says how far ahead the server is
    this.#clock.push([receivedAt, msg.tick * TICK_MS - receivedAt]);
    while (this.#clock[0][0] < receivedAt - 2000) this.#clock.shift();

    for (const p of msg.players) {
      const player = this.players.get(p.slot);
      if (player)
        Object.assign(player, {
          score: p.score,
          kills: p.kills,
          deaths: p.deaths,
          shipId: p.shipId || null,
        });
    }

    const mine = msg.entities.find((e) => e.kind === "ship" && e.slot === this.mySlot);
    this.myShipId = mine?.id ?? null;
    this.myHoming = (mine?.homing ?? 0) > 0;
    let correction = 0;
    if (!mine) {
      this.pred = null; // dead: nothing to predict until the respawn shows up in a snapshot
      this.prevPred = null;
      this.pending = this.pending.filter((p) => p.seq > msg.ack);
    } else if (!this.settings.predict) {
      this.pred = null;
      this.pending = this.pending.filter((p) => p.seq > msg.ack);
    } else {
      const before = this.pred;
      let next;
      if (this.settings.reconcile) {
        const r = reconcile(mine, this.pending, msg.ack, TICK_DT, this.arena, this.stepFn);
        next = r.state;
        this.pending = r.pending;
      } else {
        // prediction without reconciliation: snap to the (old) server state, keep predicting from
        // there — the ship jumps back by one round trip with every snapshot ("rubber-banding")
        next = shipState(mine);
        this.pending = this.pending.filter((p) => p.seq > msg.ack);
      }
      if (before) {
        const delta = torusDelta(next.pos, before.pos, this.arena); // new → old
        correction = delta.length();
        if (correction > SNAP_PX) {
          this.offset = new Vector2(0, 0);
          this.prevPred = next;
        } else {
          this.offset = this.offset.add(delta);
          const prev = this.prevPred ?? before;
          this.prevPred = { ...prev, pos: wrapPosition(prev.pos.sub(delta), this.arena) };
        }
      } else {
        this.prevPred = next;
      }
      this.pred = next;
    }
    net.correction = correction;
    pushHistory(net.history.correction, correction);

    // own bullets: the server's bullet replaces the predicted one; a predicted bullet whose input
    // the server has applied but which is not in the snapshot was never fired (or already hit)
    const confirmed = new Set();
    for (const e of msg.entities)
      if (e.kind === "bullet" && e.owner === this.mySlot) confirmed.add(e.seq);
    this.predictedBullets = this.predictedBullets.filter(
      (b) => !confirmed.has(b.seq & 0xffff) && b.seq > msg.ack,
    );

    for (const ev of msg.events) if (ev.tick > this.#lastEventTick) this.#events.push(ev);
    for (const ev of msg.events) this.#lastEventTick = Math.max(this.#lastEventTick, ev.tick);
  }

  /** The server's current tick as this client estimates it (fractional). */
  serverTick(now = this.now()) {
    if (!this.#clock.length) return this.buffer.latest?.tick ?? 0;
    let offset = Number.NEGATIVE_INFINITY;
    for (const [, sample] of this.#clock) offset = Math.max(offset, sample);
    return (now + offset) / TICK_MS;
  }

  // ----------------------------------------------------------------- every frame: what to draw
  frame(now = this.now()) {
    const dt = this.#lastFrameAt ? Math.min(0.1, (now - this.#lastFrameAt) / 1000) : 0;
    this.#lastFrameAt = now;
    this.time = (now - this.startedAt) / 1000;
    this.offset = this.offset.scale(Math.exp(-dt / SMOOTH_S));
    this.#sampleBytes(now);

    const list = [];
    this.#byId.clear();
    const add = (e) => {
      list.push(e);
      if (e.id != null) this.#byId.set(e.id, e);
    };
    const latest = this.buffer.latest;
    if (latest) {
      const net = this.net;
      const serverNow = this.serverTick(now);
      const renderTick = this.settings.interpolate
        ? serverNow - this.settings.interpDelayTicks
        : latest.tick;
      const br = this.settings.interpolate
        ? this.buffer.bracket(renderTick)
        : { a: latest, b: latest, t: 0, starved: false };
      if (br.starved) net.starvedFrames += 1;
      net.snapshotAgeMs = now - net.lastSnapshotAt;
      net.renderDelayMs = (serverNow - renderTick) * TICK_MS;
      this.renderTick = renderTick;

      const predicting = this.settings.predict;
      const inB = new Map(br.b.entities.map((e) => [e.id, e]));
      for (const ea of br.a.entities) {
        if (predicting && ea.kind === "ship" && ea.slot === this.mySlot) continue;
        if (predicting && ea.kind === "bullet" && ea.owner === this.mySlot) continue;
        add(this.#toRender(lerpEntity(ea, inB.get(ea.id), br.t, this.arena)));
      }
      const frac = Math.min(1, Math.max(0, (now - this.lastStepAt) / TICK_MS));
      if (predicting) {
        // own bullets, present time: the server's, moved forward by the inputs it hasn't seen yet
        const ahead = this.seq - latest.ack + frac;
        for (const e of latest.entities) {
          if (e.kind === "bullet" && e.owner === this.mySlot)
            add(this.#toRender(this.#forward(e, ahead)));
        }
        for (const b of this.predictedBullets) {
          const ticks = this.seq - b.seq + frac;
          const pos = wrapPosition(b.pos.add(b.vel.scale(ticks * TICK_DT)), this.arena);
          add(
            this.#toRender({
              kind: "bullet",
              x: pos.x,
              y: pos.y,
              angle: b.vel.angle(),
              owner: this.mySlot,
              homing: b.homing,
            }),
          );
        }
        const mine = latest.entities.find((e) => e.kind === "ship" && e.slot === this.mySlot);
        if (this.pred && mine) {
          const prev = this.prevPred ?? this.pred;
          const x = lerpWrapped(prev.pos.x, this.pred.pos.x, frac, this.width) + this.offset.x;
          const y = lerpWrapped(prev.pos.y, this.pred.pos.y, frac, this.height) + this.offset.y;
          const angle = lerpAngle(prev.angle, this.pred.angle, frac);
          const p = wrapPosition(new Vector2(x, y), this.arena);
          add(
            this.#toRender({
              ...mine,
              x: p.x,
              y: p.y,
              angle,
              thrust: this.lastThrust ?? mine.thrust,
            }),
          );
        }
      }
      this.#fireEvents(renderTick);
    }
    for (const x of this.#explosions) x.update(dt);
    this.#explosions = this.#explosions.filter((x) => x.alive);
    for (const x of this.#explosions) list.push(x);
    this.#list = list;
    this.net.correctionMax = Math.max(0, ...this.net.history.correction.slice(-30));
  }

  /** Moves a snapshot entity `ticks` steps ahead along its velocity (bullets fly straight). */
  #forward(e, ticks) {
    const pos = wrapPosition(
      new Vector2(e.x + e.vx * ticks * TICK_DT, e.y + e.vy * ticks * TICK_DT),
      this.arena,
    );
    return { ...e, x: pos.x, y: pos.y };
  }

  #toRender(e) {
    const pos = new Vector2(e.x, e.y);
    const base = {
      id: e.id,
      kind: e.kind,
      alive: true,
      pos,
      prevPos: pos,
      angle: e.angle,
      prevAngle: e.angle,
    };
    switch (e.kind) {
      case "ship": {
        const effects = new Map();
        for (const name of ["shield", "rapid", "homing"])
          if (e[name] > 0) effects.set(name, e[name]);
        return {
          ...base,
          radius: SHIP.radius,
          playerId: e.slot === this.mySlot ? ME : THEM,
          thrust: e.thrust,
          invulnerable: e.invulnerable ? 1 : 0,
          hp: e.hp,
          effects,
        };
      }
      case "bullet":
        return {
          ...base,
          radius: 3,
          homing: e.homing || null,
          ownerId: e.owner === this.mySlot ? ME : THEM,
        };
      case "asteroid":
        return {
          ...base,
          radius: ASTEROID[e.size].radius,
          size: e.size,
          shape: e.shape,
          homing: e.hunter || null,
        };
      default:
        return { ...base, radius: PICKUP.radius, pickup: { effect: e.effect }, ttl: e.ttl };
    }
  }

  /**
   * Events from snapshots. Things that happened to someone else are shown when the interpolated
   * picture reaches their tick (the explosion appears where the ship is drawn); things that happened
   * to me — I died, I scored, I picked something up — are shown at once.
   */
  #fireEvents(renderTick) {
    const due = [];
    const later = [];
    for (const ev of this.#events) {
      const mine =
        ev.slot === this.mySlot || ev.victim === this.mySlot || ev.killer === this.mySlot;
      if (mine || ev.tick <= renderTick || !this.settings.interpolate) due.push(ev);
      else later.push(ev);
    }
    this.#events = later;
    for (const ev of due) this.#dispatch(ev);
  }

  #dispatch(ev) {
    const { x, y } = ev;
    switch (ev.type) {
      case "fired":
        if (ev.slot === this.mySlot && this.settings.predict) return; // played when predicted
        return this.#emit("fired", {
          playerId: ev.slot === this.mySlot ? ME : THEM,
          x,
          y,
          homing: ev.homing,
        });
      case "hit":
        return this.#emit("hit", { target: ev.target, x, y });
      case "exploded": {
        const ship = ev.what === "ship";
        this.#explosions.push(
          new Explosion({
            x,
            y,
            count: ship ? 48 : Math.round(ASTEROID[ev.size].radius / 2),
            speed: ship ? 260 : 160,
            duration: ship ? 1 : 0.7,
            random: this.#rng,
            tint: ship ? "ship" : "rock",
          }),
        );
        return this.#emit("exploded", { kind: ev.what, size: ev.size, x, y, playerId: ev.slot });
      }
      case "kill":
        return this.#emit("kill", { victim: ev.victim, killer: ev.killer, x, y });
      case "score":
        return this.#emit("score", { player: ev.slot, delta: ev.delta, x, y });
      case "pickup":
        return this.#emit("pickup", { player: ev.slot, effect: ev.effect, x, y });
    }
  }

  #emit(type, data) {
    this.dispatchEvent(new CustomEvent(type, { detail: { type, time: this.time, ...data } }));
  }

  #sampleBytes(now) {
    if (now - this.#lastBytesAt < 1000) return;
    const seconds = (now - this.#lastBytesAt) / 1000;
    if (this.#lastBytesAt) {
      this.net.bytesInPerSec = (this.connection.bytesIn - this.#lastBytes.in) / seconds;
      this.net.bytesOutPerSec = (this.connection.bytesOut - this.#lastBytes.out) / seconds;
    }
    this.#lastBytesAt = now;
    this.#lastBytes = { in: this.connection.bytesIn, out: this.connection.bytesOut };
  }
}

function pushHistory(list, value) {
  list.push(value);
  if (list.length > HISTORY) list.shift();
}
