/** What the heartbeat needs from a socket (ws's WebSocket, or a test double). */
export interface Pingable {
  ping(): void;
  terminate(): void;
}

export interface Heartbeat<S extends Pingable> {
  /** The socket answered: it is alive. */
  pong(socket: S): void;
  stop(): void;
}

/**
 * Heartbeat (Lab 4, a unit since Lab 7 so fake timers can test it): a ping every `intervalMs`; a
 * socket that missed `maxMissed` pongs in a row is dead (a laptop lid closed, a NAT that forgot the
 * mapping) and is terminated, so its player leaves the room.
 */
export function startHeartbeat<S extends Pingable>(
  sockets: () => Iterable<S>,
  {
    intervalMs,
    maxMissed = 2,
    onDead,
  }: { intervalMs: number; maxMissed?: number; onDead?: (socket: S) => void },
): Heartbeat<S> {
  const missed = new WeakMap<S, number>();
  const timer = setInterval(() => {
    for (const socket of sockets()) {
      const n = missed.get(socket) ?? 0;
      if (n >= maxMissed) {
        onDead?.(socket);
        socket.terminate();
        continue;
      }
      missed.set(socket, n + 1);
      socket.ping();
    }
  }, intervalMs);
  timer.unref?.();
  return {
    pong(socket) {
      missed.set(socket, 0);
    },
    stop() {
      clearInterval(timer);
    },
  };
}
