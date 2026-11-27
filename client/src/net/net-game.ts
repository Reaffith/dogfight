import { Bus } from "@dogfight/shared/bus.ts";
import { type Codec, codecFor } from "@dogfight/shared/codec/index.ts";
import { asSeq, assertNever, type EntityId, type Seq, type Slot } from "@dogfight/shared/ids.ts";
import {
  type Bracket,
  lerpAngle,
  lerpWrapped,
  SnapshotBuffer,
} from "@dogfight/shared/net/interpolate.ts";
import {
  type PendingInput,
  type PredictedShip,
  predictStep,
  reconcile,
  shipState,
} from "@dogfight/shared/net/prediction.ts";
import {
  type CodecName,
  type EntityState,
  MAX_INPUTS_PER_MESSAGE,
  type ProtocolEvent,
  type ServerMessageOf,
  type SlotRef,
  type Snapshot,
  TICK_DT,
  TICK_MS,
} from "@dogfight/shared/protocol/protocol.ts";
import { type ArenaSize, torusDelta, wrapCoord, wrapPosition } from "@dogfight/shared/sim/arena.ts";
import { ASTEROID } from "@dogfight/shared/sim/asteroid.ts";
import type { Controls } from "@dogfight/shared/sim/controls.ts";
import type { GameEvent, GameEventInput, GameEvents } from "@dogfight/shared/sim/events.ts";
import { Explosion } from "@dogfight/shared/sim/explosion.ts";
import { EFFECT_NAMES, type EffectName, PICKUP } from "@dogfight/shared/sim/pickup.ts";
import { mulberry32 } from "@dogfight/shared/sim/random.ts";
import { type Integrator, integrate, SHIP } from "@dogfight/shared/sim/ship.ts";
import { Vector2 } from "@dogfight/shared/sim/vector.ts";
import { span } from "../dev/marks.ts";
import type {
  PlayerView,
  RenderAsteroid,
  RenderBullet,
  RenderEntity,
  RenderPickup,
  RenderShip,
  WorldView,
} from "../view.ts";
import type { Connection } from "./connection.ts";

const ME = "p1"; // the renderer's colour and sprite keys: you are blue, everyone else orange
const THEM = "bot";
const SNAP_PX = 120; // a correction bigger than this (a respawn, a teleport) is not smoothed
const SMOOTH_S = 0.05; // the visual correction decays by e every 50 ms: ~gone after 100–150 ms
const HISTORY = 150; // netgraph samples (5 s at 30 Hz)

/** The renderer gets read-only views; NetGame keeps its own objects and updates them in place. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
interface Point {
  x: number;
  y: number;
}
type MutRender =
  | (Mutable<RenderShip> & { pos: Point; effects: Map<EffectName, number> })
  | (Mutable<RenderBullet> & { pos: Point })
  | (Mutable<RenderAsteroid> & { pos: Point })
  | (Mutable<RenderPickup> & { pos: Point });

function renderBase(id: EntityId) {
  const pos: Point = { x: 0, y: 0 };
  return { id, alive: true, pos, prevPos: pos, angle: 0, prevAngle: 0 };
}

/** The snapshot's entities by id, built once per snapshot instead of once per frame. */
const byIdCache = new WeakMap<Snapshot, ReadonlyMap<EntityId, EntityState>>();
function entitiesById(s: Snapshot): ReadonlyMap<EntityId, EntityState> {
  let m = byIdCache.get(s);
  if (!m) {
    const map = new Map<EntityId, EntityState>();
    for (const e of s.entities) map.set(e.id, e);
    byIdCache.set(s, map);
    m = map;
  }
  return m;
}

export interface NetSettings {
  predict: boolean;
  reconcile: boolean;
  interpolate: boolean;
  interpDelayTicks: number;
  readonly nondeterministic: boolean;
}

export interface NetStats {
  rtt: number;
  snapshotAgeMs: number;
  renderDelayMs: number;
  bytesInPerSec: number;
  bytesOutPerSec: number;
  snapshots: number;
  correction: number;
  correctionMax: number;
  starvedFrames: number;
  lastSnapshotAt: number;
  readonly history: { readonly rtt: number[]; readonly correction: number[] };
}

export interface NetsimView {
  readonly lag: number;
  readonly jitter: number;
  readonly drop: number;
}

/** A player as the client knows them; keyed by slot. */
interface NetPlayer extends PlayerView {
  score: number;
  kills: number;
  deaths: number;
  shipId: EntityId | null;
}

interface PredictedBullet {
  readonly seq: Seq;
  readonly pos: Vector2;
  readonly vel: Vector2;
  readonly homing: boolean;
}

export interface NetGameOptions {
  arena: ArenaSize;
  /** Lab 7 experiment: decode binary snapshots in a Web Worker (?worker=decode). */
  decodeInWorker?: boolean;
  codec?: CodecName;
  interpDelayTicks?: number;
  predict?: boolean;
  reconcile?: boolean;
  interpolate?: boolean;
  nondeterministic?: boolean;
  now?: () => number;
}

/**
 * The networked match on the client (Lab 5). The server is the authority; this object
 *  - sends one input per 1/30 s step (with every unacknowledged input, so a lost frame costs nothing),
 *  - predicts the local ship with the shared integrate() and reconciles it with every snapshot
 *    (reset to the server's state, replay the inputs it hasn't applied yet), smoothing the correction,
 *  - predicts its own bullets and swaps them for the server's when they arrive,
 *  - draws everything else in the past, interpolated between the two snapshots around
 *    now − interpolation delay,
 *  - and looks like a World to the renderer, the HUD and the sound system: it implements the
 *    structural WorldView<Slot> (view.ts) — its events name players by slot.
 *
 * Toggles (live, keys in main.ts): prediction, reconciliation, interpolation, the delay.
 * `nondeterministic` puts Math.random() into the client's integrate — the Lab 5 experiment.
 */
export class NetGame extends Bus<GameEvents<Slot>> implements WorldView<Slot> {
  #list: RenderEntity[] = [];
  #clock: Array<readonly [receivedAt: number, offset: number]> = [];
  #events: ProtocolEvent[] = [];
  #lastEventTick = 0;
  #explosions: Explosion[] = [];
  #rng = mulberry32(7);
  #acc = 0;
  #lastFrameAt = 0;
  #lastBytesAt = 0;
  #lastBytes = { in: 0, out: 0 };
  #pingTimer: ReturnType<typeof setInterval> | undefined;
  /** Render objects by entity id, reused frame after frame (Lab 7: no allocation per frame). */
  #renders = new Map<EntityId, { r: MutRender; frame: number }>();
  #predicted: Array<Extract<MutRender, { kind: "bullet" }>> = [];
  #frameNo = 0;

  readonly connection: Connection;
  readonly codec: Codec;
  readonly arena: ArenaSize;
  readonly width: number;
  readonly height: number;
  readonly now: () => number;
  readonly startedAt: number;
  time = 0;
  readonly settings: NetSettings;
  players = new Map<Slot, NetPlayer>();
  /**
   * 24 snapshots = 0.8 s: enough for the largest interpolation delay ([ ] go up to 15 ticks) plus
   * jitter. It was 60 (2 s): every decoded snapshot lived long enough to be promoted to the old
   * generation — the one allocation in the room session that fed the major GCs (Lab 7).
   */
  readonly buffer = new SnapshotBuffer<Snapshot>(24);
  mySlot: Slot | null = null;
  myShipId: EntityId | null = null;
  // Lab 6: these four were added to the object later, wherever they were first assigned;
  // TypeScript wants every field declared — and V8 prefers it too (one shape from the start)
  myHoming = false;
  lastThrust: boolean | null = null;
  tickRate = 0;
  seed = 0;
  renderTick = 0;
  seq: Seq = asSeq(0);
  /** Sent, not yet applied by the server. */
  pending: PendingInput[] = [];
  /** Predicted state of the local ship (present time) … */
  pred: PredictedShip | null = null;
  /** … and one step earlier (the renderer interpolates between the two). */
  prevPred: PredictedShip | null = null;
  lastStepAt = 0;
  /** Visual correction still being smoothed away. */
  offset = new Vector2(0, 0);
  predictedBullets: PredictedBullet[] = [];
  netsim: NetsimView = { lag: 0, jitter: 0, drop: 0 };
  readonly net: NetStats = {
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
  readonly stats = { pairs: 0 }; // the offline HUD shows collision pairs; there are none here
  readonly stepFn: Integrator;
  readonly decodeInWorker: boolean;

  constructor(
    connection: Connection,
    {
      arena,
      codec = "bin",
      interpDelayTicks = 3,
      predict = true,
      reconcile: reconcileOn = true,
      interpolate = true,
      nondeterministic = false,
      now = () => performance.now(),
      decodeInWorker = false,
    }: NetGameOptions,
  ) {
    super();
    this.connection = connection;
    this.codec = codecFor(codec);
    this.arena = arena;
    this.width = arena.width;
    this.height = arena.height;
    this.now = now;
    this.startedAt = now();
    this.settings = {
      predict,
      reconcile: reconcileOn,
      interpolate,
      interpDelayTicks,
      nondeterministic,
    };
    this.decodeInWorker = decodeInWorker;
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
  get size(): number {
    return this.#list.length;
  }

  [Symbol.iterator](): ArrayIterator<RenderEntity> {
    return this.#list.values();
  }

  forEachEntity(fn: (e: RenderEntity) => void): void {
    this.#list.forEach((e) => {
      fn(e);
    });
  }

  /** An entity drawn this frame, by id (the render cache doubles as the index: no Map rebuilt per frame). */
  get(id: EntityId | null | undefined): RenderEntity | undefined {
    if (id == null) return undefined;
    const entry = this.#renders.get(id);
    return entry && entry.frame === this.#frameNo ? entry.r : undefined;
  }

  get joined(): boolean {
    return this.mySlot != null;
  }

  /** For the HUD and the sound system: is the player an event names the local player? */
  isMe = (slot: Slot | null): boolean => slot != null && slot === this.mySlot;

  // ----------------------------------------------------------------- wiring
  /** Subscribes to the connection; everything is removed when `signal` aborts. */
  attach(signal: AbortSignal): this {
    const opts = { signal };
    const c = this.connection;
    c.on("match", (m) => this.#onMatch(m), opts);
    c.on("players", (m) => this.#setRoster(m.players), opts);
    if (this.decodeInWorker) {
      const worker = new Worker(new URL("./decode-worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (e: MessageEvent<unknown>) => {
        // reading e.data is where the structured clone is deserialised — on this thread
        const msg = span("decode-receive", () => e.data);
        if (isDecoded(msg)) this.#onSnapshot(msg.snapshot);
      };
      c.on("binary", (data) => span("decode-post", () => worker.postMessage(data, [data])), opts);
      signal.addEventListener("abort", () => worker.terminate());
    } else {
      c.on(
        "binary",
        (data) => this.#onSnapshot(span("decode", () => this.codec.decodeSnapshot(data))),
        opts,
      );
    }
    // ?codec=json: the connection has already parsed the snapshot against the schema
    c.on("snapshot", (msg) => this.#onSnapshot(msg), opts);
    c.on("pong", (m) => this.#onPong(m), opts);
    c.on(
      "netsim",
      (m) => {
        this.netsim = { lag: m.lag, jitter: m.jitter, drop: m.drop };
      },
      opts,
    );
    c.on(
      "close",
      () => {
        this.mySlot = null; // a reconnect gets a new "match" message
        this.pred = null;
        this.pending = [];
        this.buffer.clear();
      },
      opts,
    );
    this.#pingTimer = setInterval(() => {
      if (this.connection.status === "open")
        this.connection.send({ type: "ping", t: Math.round(this.now() * 1000) / 1000 });
    }, 1000);
    signal.addEventListener("abort", () => clearInterval(this.#pingTimer));
    return this;
  }

  /** Asks the server's latency injector for this connection's lag/jitter/drop. */
  setNetsim(settings: NetsimView): void {
    this.connection.send({ type: "netsim", ...settings });
  }

  #onMatch(m: ServerMessageOf<"match">): void {
    this.mySlot = m.you;
    this.seq = asSeq(0);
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

  #setRoster(list: readonly SlotRef[]): void {
    const next = new Map<Slot, NetPlayer>();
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

  #onPong(m: ServerMessageOf<"pong">): void {
    this.net.rtt = this.now() - m.t;
    pushHistory(this.net.history.rtt, this.net.rtt);
  }

  // ----------------------------------------------------------------- 30 Hz: inputs and prediction
  /** Called by the main loop with its fixed step; runs one network step every 1/30 s. */
  update(dt: number, controls: Controls): void {
    this.#acc += dt;
    while (this.#acc >= TICK_DT - 1e-9) {
      this.#acc -= TICK_DT;
      this.#netStep(controls);
    }
  }

  #netStep(controls: Controls): void {
    if (!this.joined || this.connection.status !== "open") return;
    this.seq = asSeq(this.seq + 1);
    const input: Controls = {
      turn: controls.turn,
      thrust: controls.thrust,
      brake: controls.brake,
      fire: controls.fire,
    };
    this.pending.push({ seq: this.seq, input });
    this.lastThrust = input.thrust;
    if (this.pending.length > 120) this.pending.shift(); // nothing acknowledged for 4 s: keep it bounded
    const unacked = this.pending.slice(-MAX_INPUTS_PER_MESSAGE);
    const first = unacked[0];
    if (first)
      this.connection.sendRaw(
        this.codec.encodeInput({ seq: first.seq, inputs: unacked.map((p) => p.input) }),
      );
    if (this.settings.predict && this.pred) {
      this.prevPred = this.pred;
      const { state, shot } = predictStep(this.pred, input, TICK_DT, this.arena, this.stepFn);
      this.pred = state;
      if (shot) {
        this.predictedBullets.push({ seq: this.seq, ...shot, homing: this.myHoming });
        this.#record({
          type: "fired",
          playerId: this.mySlot,
          x: shot.pos.x,
          y: shot.pos.y,
          homing: this.myHoming,
        });
      }
    }
    this.lastStepAt = this.now();
  }

  // ----------------------------------------------------------------- snapshots
  #onSnapshot(msg: Snapshot): void {
    const receivedAt = this.now();
    if (!this.joined || !this.buffer.push(msg)) return; // late or duplicate: a newer one is in
    const net = this.net;
    net.snapshots += 1;
    net.lastSnapshotAt = receivedAt;
    // clock: the least-delayed snapshot of the last 2 s says how far ahead the server is
    this.#clock.push([receivedAt, msg.tick * TICK_MS - receivedAt]);
    while ((this.#clock[0]?.[0] ?? receivedAt) < receivedAt - 2000) this.#clock.shift();

    for (const p of msg.players) {
      const player = this.players.get(p.slot);
      if (player) {
        player.score = p.score;
        player.kills = p.kills;
        player.deaths = p.deaths;
        player.shipId = p.shipId;
      }
    }

    const mine = this.#myShip(msg);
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
      let next: PredictedShip;
      if (this.settings.reconcile) {
        const pending = this.pending;
        const r = span("reconcile", () =>
          reconcile(mine, pending, msg.ack, TICK_DT, this.arena, this.stepFn),
        );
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
    const confirmed = new Set<number>();
    for (const e of msg.entities)
      if (e.kind === "bullet" && e.owner === this.mySlot) confirmed.add(e.seq16);
    this.predictedBullets = this.predictedBullets.filter(
      (b) => !confirmed.has(b.seq & 0xffff) && b.seq > msg.ack,
    );

    for (const ev of msg.events) if (ev.tick > this.#lastEventTick) this.#events.push(ev);
    for (const ev of msg.events) this.#lastEventTick = Math.max(this.#lastEventTick, ev.tick);
  }

  #myShip(msg: Snapshot) {
    for (const e of msg.entities) if (e.kind === "ship" && e.slot === this.mySlot) return e;
    return undefined;
  }

  /** The server's current tick as this client estimates it (fractional). */
  serverTick(now: number = this.now()): number {
    if (!this.#clock.length) return this.buffer.latest?.tick ?? 0;
    let offset = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < this.#clock.length; i++)
      offset = Math.max(offset, this.#clock[i]?.[1] ?? offset);
    return (now + offset) / TICK_MS;
  }

  // ----------------------------------------------------------------- every frame: what to draw
  frame(now: number = this.now()): void {
    const dt = this.#lastFrameAt ? Math.min(0.1, (now - this.#lastFrameAt) / 1000) : 0;
    this.#lastFrameAt = now;
    this.time = (now - this.startedAt) / 1000;
    this.offset = this.offset.scale(Math.exp(-dt / SMOOTH_S));
    this.#sampleBytes(now);
    this.#frameNo += 1;

    // the list and the id map are reused: emptied, then filled with the same objects as last frame
    const list = this.#list;
    list.length = 0;
    const latest = this.buffer.latest;
    if (latest) {
      const net = this.net;
      const serverNow = this.serverTick(now);
      const renderTick = this.settings.interpolate
        ? serverNow - this.settings.interpDelayTicks
        : latest.tick;
      const br: Bracket<Snapshot> = (this.settings.interpolate
        ? this.buffer.bracket(renderTick)
        : null) ?? { a: latest, b: latest, t: 0, starved: false };
      if (br.starved) net.starvedFrames += 1;
      net.snapshotAgeMs = now - net.lastSnapshotAt;
      net.renderDelayMs = (serverNow - renderTick) * TICK_MS;
      this.renderTick = renderTick;

      const predicting = this.settings.predict;
      const inB = entitiesById(br.b);
      const W = this.width;
      const H = this.height;
      for (const ea of br.a.entities) {
        if (predicting && ea.kind === "ship" && ea.slot === this.mySlot) continue;
        if (predicting && ea.kind === "bullet" && ea.owner === this.mySlot) continue;
        // an entity only in `a` (it died in between) stays where it was; one only in `b` isn't drawn
        const eb = inB.get(ea.id);
        const x = eb ? lerpWrapped(ea.x, eb.x, br.t, W) : ea.x;
        const y = eb ? lerpWrapped(ea.y, eb.y, br.t, H) : ea.y;
        const angle = eb ? lerpAngle(ea.angle, eb.angle, br.t) : ea.angle;
        this.#add(this.#render(ea, x, y, angle, null));
      }
      const frac = Math.min(1, Math.max(0, (now - this.lastStepAt) / TICK_MS));
      if (predicting) {
        // own bullets, present time: the server's, moved forward by the inputs it hasn't seen yet
        const ahead = (this.seq - latest.ack + frac) * TICK_DT;
        for (const e of latest.entities) {
          if (e.kind !== "bullet" || e.owner !== this.mySlot) continue;
          const x = wrapCoord(e.x + e.vx * ahead, W);
          const y = wrapCoord(e.y + e.vy * ahead, H);
          this.#add(this.#render(e, x, y, e.angle, null));
        }
        let n = 0;
        for (const b of this.predictedBullets) {
          const ticks = this.seq - b.seq + frac;
          const x = wrapCoord(b.pos.x + b.vel.x * ticks * TICK_DT, W);
          const y = wrapCoord(b.pos.y + b.vel.y * ticks * TICK_DT, H);
          this.#add(this.#predictedBullet(n, x, y, b.vel.angle(), b.homing));
          n += 1;
        }
        const mine = this.#myShip(latest);
        if (this.pred && mine) {
          const prev = this.prevPred ?? this.pred;
          const x = lerpWrapped(prev.pos.x, this.pred.pos.x, frac, W) + this.offset.x;
          const y = lerpWrapped(prev.pos.y, this.pred.pos.y, frac, H) + this.offset.y;
          const angle = lerpAngle(prev.angle, this.pred.angle, frac);
          const thrust = this.lastThrust ?? mine.thrust;
          this.#add(this.#render(mine, wrapCoord(x, W), wrapCoord(y, H), angle, thrust));
        }
      }
      this.#fireEvents(renderTick);
    }
    let alive = 0;
    for (const x of this.#explosions) {
      x.update(dt);
      if (x.alive) this.#explosions[alive++] = x;
    }
    this.#explosions.length = alive;
    for (const x of this.#explosions) list.push(x);
    // forget the render objects of entities that are gone (forEach: no [id, entry] arrays)
    this.#renders.forEach((entry, id, renders) => {
      if (entry.frame !== this.#frameNo) renders.delete(id);
    });
    const history = this.net.history.correction;
    let max = 0;
    for (let i = Math.max(0, history.length - 30); i < history.length; i++)
      max = Math.max(max, history[i] ?? 0);
    this.net.correctionMax = max;
  }

  #add(e: RenderEntity): void {
    this.#list.push(e);
  }

  /**
   * The render object of a snapshot entity at (x, y, angle): last frame's, updated in place, or a
   * new one the first time the id is seen (or if the id now names an entity of another kind).
   */
  #render(
    e: EntityState,
    x: number,
    y: number,
    angle: number,
    thrust: boolean | null,
  ): RenderEntity {
    const entry = this.#renders.get(e.id);
    const old = entry?.r;
    let r: MutRender;
    switch (e.kind) {
      case "ship": {
        const ship: Extract<MutRender, { kind: "ship" }> =
          old?.kind === "ship"
            ? old
            : {
                ...renderBase(e.id),
                kind: "ship",
                radius: SHIP.radius,
                playerId: null,
                thrust: false,
                invulnerable: 0,
                hp: 0,
                effects: new Map<EffectName, number>(),
              };
        ship.playerId = e.slot === this.mySlot ? ME : THEM;
        ship.thrust = thrust ?? e.thrust;
        ship.invulnerable = e.invulnerable ? 1 : 0;
        ship.hp = e.hp;
        ship.effects.clear();
        for (const name of EFFECT_NAMES) if (e[name] > 0) ship.effects.set(name, e[name]);
        r = ship;
        break;
      }
      case "bullet": {
        const bullet: Extract<MutRender, { kind: "bullet" }> =
          old?.kind === "bullet"
            ? old
            : { ...renderBase(e.id), kind: "bullet", radius: 3, homing: false, ownerId: null };
        bullet.homing = e.homing;
        bullet.ownerId = e.owner === this.mySlot ? ME : THEM;
        r = bullet;
        break;
      }
      case "asteroid": {
        const rock: Extract<MutRender, { kind: "asteroid" }> =
          old?.kind === "asteroid"
            ? old
            : {
                ...renderBase(e.id),
                kind: "asteroid",
                radius: 0,
                size: e.size,
                shape: e.shape,
                homing: false,
              };
        rock.radius = ASTEROID[e.size].radius;
        rock.size = e.size;
        rock.shape = e.shape;
        rock.homing = e.hunter;
        r = rock;
        break;
      }
      case "pickup": {
        const item: Extract<MutRender, { kind: "pickup" }> =
          old?.kind === "pickup"
            ? old
            : {
                ...renderBase(e.id),
                kind: "pickup",
                radius: PICKUP.radius,
                pickup: { effect: e.effect },
                ttl: 0,
              };
        if (item.pickup.effect !== e.effect) item.pickup = { effect: e.effect };
        item.ttl = e.ttl;
        r = item;
        break;
      }
      default:
        return assertNever(e, "entity kind");
    }
    r.pos.x = x;
    r.pos.y = y;
    r.angle = angle;
    r.prevAngle = angle;
    if (entry && entry.r === r) entry.frame = this.#frameNo;
    else this.#renders.set(e.id, { r, frame: this.#frameNo });
    return r;
  }

  /** A bullet the client predicted and the server hasn't confirmed yet: no id, a pooled object. */
  #predictedBullet(i: number, x: number, y: number, angle: number, homing: boolean): RenderBullet {
    let r = this.#predicted[i];
    if (!r) {
      const pos = { x, y };
      r = {
        kind: "bullet",
        alive: true,
        pos,
        prevPos: pos,
        angle,
        prevAngle: angle,
        radius: 3,
        homing,
        ownerId: ME,
      };
      this.#predicted[i] = r;
    }
    r.pos.x = x;
    r.pos.y = y;
    r.angle = angle;
    r.prevAngle = angle;
    r.homing = homing;
    return r;
  }

  /**
   * Events from snapshots. Things that happened to someone else are shown when the interpolated
   * picture reaches their tick (the explosion appears where the ship is drawn); things that happened
   * to me — I died, I scored, I picked something up — are shown at once.
   */
  #fireEvents(renderTick: number): void {
    if (!this.#events.length) return;
    const due: ProtocolEvent[] = [];
    const later: ProtocolEvent[] = [];
    for (const ev of this.#events) {
      const mine = involves(ev, this.mySlot);
      if (mine || ev.tick <= renderTick || !this.settings.interpolate) due.push(ev);
      else later.push(ev);
    }
    this.#events = later;
    for (const ev of due) this.#dispatch(ev);
  }

  #dispatch(ev: ProtocolEvent): void {
    const { x, y } = ev;
    switch (ev.type) {
      case "fired":
        if (ev.slot === this.mySlot && this.settings.predict) return; // played when predicted
        this.#record({ type: "fired", playerId: ev.slot, x, y, homing: ev.homing });
        return;
      case "hit":
        this.#record({ type: "hit", target: ev.target, x, y });
        return;
      case "exploded": {
        const ship = ev.what === "ship";
        this.#explosions.push(
          new Explosion({
            x,
            y,
            count: ev.what === "ship" ? 48 : Math.round(ASTEROID[ev.size].radius / 2),
            speed: ship ? 260 : 160,
            duration: ship ? 1 : 0.7,
            random: this.#rng,
            tint: ship ? "ship" : "rock",
          }),
        );
        this.#record(
          ev.what === "ship"
            ? { type: "exploded", kind: "ship", playerId: ev.slot, x, y }
            : { type: "exploded", kind: "asteroid", size: ev.size, x, y },
        );
        return;
      }
      case "kill":
        this.#record({ type: "kill", victim: ev.victim, killer: ev.killer, x, y });
        return;
      case "score":
        this.#record({ type: "score", player: ev.slot, delta: ev.delta, x, y });
        return;
      case "pickup":
        this.#record({ type: "pickup", player: ev.slot, effect: ev.effect, x, y });
        return;
      default:
        assertNever(ev, "protocol event");
    }
  }

  #record(input: GameEventInput<Slot>): void {
    const event: GameEvent<Slot> = { ...input, time: this.time };
    this.emit(event.type, event);
  }

  #sampleBytes(now: number): void {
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

/** Does the event happen to `slot` (as the actor, the victim or the killer)? */
function involves(ev: ProtocolEvent, slot: Slot | null): boolean {
  switch (ev.type) {
    case "kill":
      return ev.victim === slot || ev.killer === slot;
    case "hit":
      return false;
    case "exploded":
      return ev.what === "ship" && ev.slot === slot;
    case "fired":
    case "score":
    case "pickup":
      return ev.slot === slot;
    default:
      return assertNever(ev, "protocol event");
  }
}

/** What the decode worker posts back: a snapshot it decoded (trusted: our own code, same build). */
function isDecoded(msg: unknown): msg is { ok: true; snapshot: Snapshot } {
  return typeof msg === "object" && msg !== null && "ok" in msg && msg.ok === true;
}

function pushHistory(list: number[], value: number): void {
  list.push(value);
  if (list.length > HISTORY) list.shift();
}
