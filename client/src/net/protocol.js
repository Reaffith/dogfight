/**
 * The client's view of protocol v0 (server/src/protocol.js is the source of truth; Lab 5 moves
 * both into a shared/ package so they can't drift apart).
 */
export const PROTOCOL_VERSION = 0;

/** Close codes after which reconnecting is pointless: the server rejected what we sent. */
export const FATAL_CLOSE_CODES = new Set([1009, 4000, 4001, 4002, 4003, 4004, 4005, 4029]);
