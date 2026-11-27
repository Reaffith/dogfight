/**
 * Protocol v1, shared by the client and the server — the single source of truth (Lab 6).
 *
 * Every JSON message is a zod schema; its TypeScript type is inferred from the schema
 * (`type JoinMessage = z.infer<typeof JoinMessage>`), so the shape that is checked at runtime and the
 * shape the compiler knows can't drift apart. Types are erased at runtime — a client can send
 * anything — so data from the network is `unknown` until a schema has parsed it:
 *
 *   parseClientMessage(data: unknown) → { ok: true, msg: ClientMessage } | { ok: false, code, reason }
 *   parseServerMessage(data: unknown) → { ok: true, msg: ServerMessage } | { ok: false, reason }
 *
 * Neither throws on bad input. The binary frames (INPUT, SNAPSHOT) are parsed by codec/binary.ts,
 * which validates lengths, ranges and the version byte itself; a JSON snapshot (?codec=json) is
 * parsed by the Snapshot schema below.
 *
 * Lab 4 had JSON text messages only (v0); Lab 5 added the game: inputs go up and snapshots come
 * down, binary by default or JSON for comparison. Control messages stay JSON.
 */
import { z } from "zod";
import { decodeInput } from "../codec/binary.ts";
import { CodecError } from "../codec/errors.ts";
import {
  type EntityId,
  isEntityId,
  isPlayerId,
  isSeq,
  isSlot,
  isTick,
  MAX_SLOTS,
  type PlayerId,
  type Seq,
  type Slot,
  type Tick,
} from "../ids.ts";
import { ARENA_IDS } from "../sim/arenas.ts";
import type { Controls } from "../sim/controls.ts";
import {
  CLOSE,
  type CloseCode,
  CODEC_NAMES,
  EFFECTS,
  LIMITS,
  MAX_INPUTS_PER_MESSAGE,
  PROTOCOL_VERSION,
  SIZES,
} from "./constants.ts";

export * from "./constants.ts";

/** Deeply readonly: what a received message is — data to read, never to patch. Brands stay intact. */
export type Immutable<T> = T extends number | string | boolean | bigint | symbol | null | undefined
  ? T
  : T extends readonly (infer U)[]
    ? readonly Immutable<U>[]
    : { readonly [K in keyof T]: Immutable<T[K]> };

// ------------------------------------------------------------------ schema building blocks

/** Branded values: the schema checks the range with the same guard the brand constructor uses. */
const entityIdSchema = z.custom<EntityId>((v) => typeof v === "number" && isEntityId(v), {
  message: "an entity id 1..65535",
});
const tickSchema = z.custom<Tick>((v) => typeof v === "number" && isTick(v), {
  message: "a tick (u32)",
});
const seqSchema = z.custom<Seq>((v) => typeof v === "number" && isSeq(v), {
  message: "an input seq (u32)",
});
const slotSchema = z.custom<Slot>((v) => typeof v === "number" && isSlot(v), {
  message: `a slot 0..${MAX_SLOTS - 1}`,
});
const playerIdSchema = z.custom<PlayerId>((v) => typeof v === "string" && isPlayerId(v), {
  message: "a player id",
});
const optSlot = slotSchema.nullable();
const u8 = z.number().int().min(0).max(0xff);
const u16 = z.number().int().min(0).max(0xffff);
const u32 = z.number().int().min(0).max(0xffff_ffff);
const seconds = z.number().min(0);

// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
/** Text from a player: no control characters, then trimmed, then 1..max characters. */
const text = (max: number) =>
  z
    .string()
    .regex(NO_CONTROL, "control characters are not allowed")
    .trim()
    .min(1, `length must be 1..${max}`)
    .max(max, `length must be 1..${max}`);

export const ControlsSchema = z.strictObject({
  turn: z.union([z.literal(-1), z.literal(0), z.literal(1)]),
  thrust: z.boolean(),
  brake: z.boolean(),
  fire: z.boolean(),
});

// ------------------------------------------------------------------ client → server

export const JoinMessage = z.strictObject({
  type: z.literal("join"),
  room: text(LIMITS.room),
  name: text(LIMITS.name),
});
export const ChatMessage = z.strictObject({
  type: z.literal("chat"),
  text: text(LIMITS.text),
});
export const LeaveMessage = z.strictObject({ type: z.literal("leave") });
export const PingMessage = z.strictObject({
  type: z.literal("ping"),
  t: z.number().min(0).max(Number.MAX_SAFE_INTEGER),
});
export const NetsimMessage = z.strictObject({
  type: z.literal("netsim"),
  lag: z.number().min(0).max(10_000),
  jitter: z.number().min(0).max(10_000),
  drop: z.number().min(0).max(100),
});
/** Inputs as JSON (?codec=json): `inputs[i]` has seq `seq + i`, oldest first. */
export const InputMessage = z
  .strictObject({
    type: z.literal("input"),
    seq: seqSchema,
    inputs: z.array(ControlsSchema).min(1).max(MAX_INPUTS_PER_MESSAGE),
  })
  .refine((m) => m.seq + m.inputs.length - 1 <= 0xffff_ffff, {
    message: "input seq past 2^32 - 1",
    path: ["seq"],
  });

export const ClientJsonMessage = z.discriminatedUnion("type", [
  JoinMessage,
  ChatMessage,
  LeaveMessage,
  PingMessage,
  NetsimMessage,
  InputMessage,
]);
export type JoinMessage = z.infer<typeof JoinMessage>;
export type ChatMessage = z.infer<typeof ChatMessage>;
export type NetsimMessage = z.infer<typeof NetsimMessage>;

/** One frame of inputs, whichever codec carried it (the binary INPUT frame decodes to this). */
export interface InputFrame {
  readonly type: "input";
  readonly seq: Seq;
  readonly inputs: readonly Controls[];
}

export type ClientMessage =
  | Exclude<z.infer<typeof ClientJsonMessage>, { type: "input" }>
  | InputFrame;
export type ClientMessageType = ClientMessage["type"];
/** What a client sends as JSON (the connection adds the version). */
export type OutgoingClientMessage = Immutable<z.input<typeof ClientJsonMessage>>;

// ------------------------------------------------------------------ snapshots (server → client)

const entityBase = { id: entityIdSchema, x: z.number(), y: z.number(), angle: z.number() };

export const ShipState = z.strictObject({
  ...entityBase,
  kind: z.literal("ship"),
  vx: z.number(),
  vy: z.number(),
  slot: optSlot,
  hp: u8,
  thrust: z.boolean(),
  invulnerable: z.boolean(),
  /** Seconds until the weapon can fire again. */
  cooldown: seconds,
  /** Seconds left of each pickup effect; 0 = inactive. */
  shield: seconds,
  rapid: seconds,
  homing: seconds,
});
export const BulletState = z.strictObject({
  ...entityBase,
  kind: z.literal("bullet"),
  vx: z.number(),
  vy: z.number(),
  owner: optSlot,
  homing: z.boolean(),
  /** The low 16 bits of the firing input's seq (not a full Seq: the wire has 2 bytes for it). */
  seq16: u16,
});
export const AsteroidState = z.strictObject({
  ...entityBase,
  kind: z.literal("asteroid"),
  size: z.enum(SIZES),
  shape: u32,
  hunter: z.boolean(),
});
export const PickupState = z.strictObject({
  ...entityBase,
  kind: z.literal("pickup"),
  effect: z.enum(EFFECTS),
  ttl: seconds,
});
export const EntityState = z.discriminatedUnion("kind", [
  ShipState,
  BulletState,
  AsteroidState,
  PickupState,
]);
export type ShipState = Immutable<z.infer<typeof ShipState>>;
export type BulletState = Immutable<z.infer<typeof BulletState>>;
export type AsteroidState = Immutable<z.infer<typeof AsteroidState>>;
export type PickupState = Immutable<z.infer<typeof PickupState>>;
export type EntityState = Immutable<z.infer<typeof EntityState>>;

const eventBase = { tick: tickSchema, x: z.number(), y: z.number() };
export const ProtocolEvent = z.discriminatedUnion("type", [
  z.strictObject({ ...eventBase, type: z.literal("fired"), slot: optSlot, homing: z.boolean() }),
  z.strictObject({ ...eventBase, type: z.literal("hit"), target: z.enum(["ship", "asteroid"]) }),
  // two shapes share type "exploded": a nested union on `what`
  z.discriminatedUnion("what", [
    z.strictObject({
      ...eventBase,
      type: z.literal("exploded"),
      what: z.literal("ship"),
      slot: optSlot,
    }),
    z.strictObject({
      ...eventBase,
      type: z.literal("exploded"),
      what: z.literal("asteroid"),
      size: z.enum(SIZES),
    }),
  ]),
  z.strictObject({ ...eventBase, type: z.literal("kill"), victim: optSlot, killer: optSlot }),
  z.strictObject({ ...eventBase, type: z.literal("score"), slot: optSlot, delta: u16 }),
  z.strictObject({
    ...eventBase,
    type: z.literal("pickup"),
    slot: optSlot,
    effect: z.enum(EFFECTS),
  }),
]);
export type ProtocolEvent = Immutable<z.infer<typeof ProtocolEvent>>;

export const PlayerState = z.strictObject({
  slot: slotSchema,
  shipId: entityIdSchema.nullable(),
  score: u32,
  kills: u16,
  deaths: u16,
});
export type PlayerState = Immutable<z.infer<typeof PlayerState>>;

export const Snapshot = z.strictObject({
  type: z.literal("snapshot"),
  tick: tickSchema,
  /** The last input seq the server applied for the receiving client. */
  ack: seqSchema,
  players: z.array(PlayerState),
  entities: z.array(EntityState),
  events: z.array(ProtocolEvent),
});
export type Snapshot = Immutable<z.infer<typeof Snapshot>>;

// ------------------------------------------------------------------ other server → client messages

export const PlayerRef = z.strictObject({ id: playerIdSchema, name: z.string() });
export const SlotRef = z.strictObject({ slot: slotSchema, id: playerIdSchema, name: z.string() });
export const RoomInfo = z.strictObject({
  id: z.string(),
  name: z.string(),
  arena: z.enum(ARENA_IDS),
  players: z.number().int().min(0),
  maxPlayers: z.number().int().min(1),
});
export type PlayerRef = z.infer<typeof PlayerRef>;
export type SlotRef = z.infer<typeof SlotRef>;
export type RoomInfo = z.infer<typeof RoomInfo>;

export const ServerMessage = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("welcome"),
    id: playerIdSchema,
    room: RoomInfo,
    players: z.array(PlayerRef),
  }),
  z.strictObject({
    type: z.literal("roster"),
    players: z.array(PlayerRef),
    change: z.strictObject({
      kind: z.enum(["join", "leave"]),
      player: PlayerRef,
      reason: z.string().optional(),
    }),
  }),
  z.strictObject({
    type: z.literal("chat"),
    from: PlayerRef,
    text: z.string(),
    t: z.number(),
  }),
  z.strictObject({
    type: z.literal("match"),
    seed: u32,
    tick: tickSchema,
    tickRate: z.number().int().min(1),
    arena: z.enum(ARENA_IDS),
    you: slotSchema,
    players: z.array(SlotRef),
    codec: z.enum(CODEC_NAMES),
  }),
  z.strictObject({ type: z.literal("players"), players: z.array(SlotRef) }),
  z.strictObject({ type: z.literal("pong"), t: z.number(), tick: tickSchema }),
  /**
   * Lab 8: the server is going away (a deploy, a restart): sent to every socket right before the
   * close frame with code 1001. The client goes back to the lobby instead of reconnecting into a
   * room that will not exist in a moment; `retryInMs` is a hint for when to look again.
   */
  z.strictObject({
    type: z.literal("shutdown"),
    reason: z.string().max(200),
    retryInMs: z.number().int().min(0).max(600_000),
  }),
  z.strictObject({
    type: z.literal("netsim"),
    lag: z.number().min(0),
    jitter: z.number().min(0),
    drop: z.number().min(0),
  }),
  Snapshot,
]);
export type ServerMessage = Immutable<z.infer<typeof ServerMessage>>;
export type ServerMessageType = ServerMessage["type"];
/** The message with that type: `ServerMessageOf<"match">`. */
export type ServerMessageOf<T extends ServerMessageType> = Extract<ServerMessage, { type: T }>;
/** What the server builds (encodeMessage adds the version). */
export type OutgoingServerMessage = Immutable<z.input<typeof ServerMessage>>;

/** Encodes a JSON control message, adding the protocol version. */
export function encodeMessage(msg: OutgoingServerMessage | OutgoingClientMessage): string {
  return JSON.stringify({ v: PROTOCOL_VERSION, ...msg });
}

// ------------------------------------------------------------------ parsing at the boundary

/** Why a message was rejected, and the close code that says so. */
export interface ParseFailure {
  readonly ok: false;
  readonly code: CloseCode;
  readonly reason: string;
}
/** A Result: the parsed message, or a failure — never an exception for bad input. */
export type ParseResult<T> = { readonly ok: true; readonly msg: T } | ParseFailure;

const fail = (code: CloseCode, reason: string): ParseFailure => ({ ok: false, code, reason });

/**
 * The envelope every JSON message has: { v, type, ...body }. The version is checked here, once, and
 * removed; the schemas above describe the body. A loose object, so the close code can say whether
 * the version, the type or the body was wrong.
 */
const Envelope = z.looseObject({ v: z.unknown().optional(), type: z.unknown().optional() });
const CLIENT_TYPES: ReadonlySet<unknown> = new Set(
  ClientJsonMessage.options.map((o) => o.shape.type.value),
);

/** A zod error as one short line: the first issue, with its path. */
export function describeIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "invalid";
  if (issue.code === "unrecognized_keys") return `unexpected field "${issue.keys[0] ?? "?"}"`;
  const path = issue.path.join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

/** JSON text → the message body without `v`, or why not. */
function openEnvelope(
  text: string,
): { ok: true; type: unknown; body: Record<string, unknown> } | ParseFailure {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail(CLOSE.BAD_JSON, "not JSON");
  }
  const envelope = Envelope.safeParse(raw);
  if (!envelope.success) return fail(CLOSE.BAD_SHAPE, "not an object");
  const { v, ...body } = envelope.data;
  if (v !== PROTOCOL_VERSION) return fail(CLOSE.BAD_VERSION, `expected v=${PROTOCOL_VERSION}`);
  return { ok: true, type: body.type, body };
}

/**
 * Parses and validates one incoming frame from a client. A string is a JSON message; bytes
 * (Uint8Array, a Node Buffer, an ArrayBuffer) are a binary INPUT frame. Never throws on bad input:
 * the caller closes the socket with `code`.
 */
export function parseClientMessage(data: unknown): ParseResult<ClientMessage> {
  if (typeof data !== "string") {
    try {
      return { ok: true, msg: decodeInput(data) };
    } catch (err) {
      if (err instanceof CodecError) return fail(CLOSE.BAD_SHAPE, `binary input: ${err.message}`);
      throw err;
    }
  }
  const opened = openEnvelope(data);
  if (!opened.ok) return opened;
  if (!CLIENT_TYPES.has(opened.type))
    return fail(
      CLOSE.UNKNOWN_TYPE,
      `unknown type ${JSON.stringify(String(opened.type).slice(0, 20))}`,
    );
  const parsed = ClientJsonMessage.safeParse(opened.body);
  if (!parsed.success) return fail(CLOSE.BAD_SHAPE, describeIssue(parsed.error));
  const msg = parsed.data;
  if (msg.type === "input")
    return { ok: true, msg: { type: "input", seq: msg.seq, inputs: msg.inputs } };
  return { ok: true, msg };
}

/** The client's side of the boundary: a JSON message from the server, or why it was rejected. */
export function parseServerMessage(data: string): ParseResult<ServerMessage> {
  const opened = openEnvelope(data);
  if (!opened.ok) return opened;
  const parsed = ServerMessage.safeParse(opened.body);
  return parsed.success
    ? { ok: true, msg: parsed.data }
    : fail(CLOSE.BAD_SHAPE, describeIssue(parsed.error));
}

/** A JSON snapshot (?codec=json): the same envelope, then the Snapshot schema. */
export function parseSnapshotJson(data: string): ParseResult<Snapshot> {
  const opened = openEnvelope(data);
  if (!opened.ok) return opened;
  const parsed = Snapshot.safeParse(opened.body);
  return parsed.success
    ? { ok: true, msg: parsed.data }
    : fail(CLOSE.BAD_SHAPE, describeIssue(parsed.error));
}
