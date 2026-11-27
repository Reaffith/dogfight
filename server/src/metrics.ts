import { createHistogram, type EventLoopUtilization, performance } from "node:perf_hooks";
import { Counter, Gauge, Histogram, Registry } from "prom-client";
import type { Match } from "./match.ts";

/**
 * Lab 8: what the server exposes on /metrics (Prometheus text format, prom-client). Each server
 * instance has its own registry, so the tests can run several servers in one process; main.ts adds
 * the process-wide defaults (CPU, file descriptors, GC) to it.
 *
 * Counters only go up — a dashboard turns them into rates (messages/s, bytes/s); gauges are read
 * from the live state when /metrics is scraped, so nothing is kept up to date on the hot path except
 * the counters and the tick histogram.
 */

/** Why a connection was refused or cut off — the label values of dogfight_rejected_total. */
export const REJECT_REASONS = [
  "origin",
  "ip_limit",
  "handshake_rate",
  "bad_path",
  "shutting_down",
  "rate_limited",
  "bad_message",
  "not_joined",
  "room_unavailable",
  "join_timeout",
  "too_big",
  "slow_client",
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export interface MetricsSource {
  readonly version: string;
  readonly commit: string;
  rooms(): number;
  players(): number;
  connections(): number;
  matches(): readonly Match[];
}

export type Metrics = ReturnType<typeof createMetrics>;

export function createMetrics(source: MetricsSource) {
  const register = new Registry();
  // Event-loop delay: how late a 10 ms timer fires. Measured by hand rather than with
  // monitorEventLoopDelay, whose first sample after reset() only sets a baseline — a freeze that
  // starts right after a scrape would be lost (Lab 7 met that as a flaky test; Lab 8 as a missed
  // SIGSTOP). Recorded in microseconds.
  const loopDelay = createHistogram();
  let expected = performance.now() + 10;
  const lagTimer = setInterval(() => {
    const now = performance.now();
    loopDelay.record(Math.max(1, Math.round((now - expected) * 1000)));
    expected = now + 10;
  }, 10);
  lagTimer.unref();
  let lastElu: EventLoopUtilization = performance.eventLoopUtilization();

  new Gauge({
    name: "dogfight_build_info",
    help: "The running build: version (git tag) and commit",
    labelNames: ["version", "commit"],
    registers: [register],
    collect() {
      this.set({ version: source.version, commit: source.commit }, 1);
    },
  });
  new Gauge({
    name: "dogfight_players",
    help: "People in rooms (bots not included)",
    registers: [register],
    collect() {
      this.set(source.players());
    },
  });
  new Gauge({
    name: "dogfight_bots",
    help: "Server-side bots in running matches",
    registers: [register],
    collect() {
      this.set(source.matches().reduce((n, m) => n + m.bots, 0));
    },
  });
  new Gauge({
    name: "dogfight_rooms",
    help: "Rooms that exist (listed in the lobby)",
    registers: [register],
    collect() {
      this.set(source.rooms());
    },
  });
  new Gauge({
    name: "dogfight_matches",
    help: "Rooms with a running match",
    registers: [register],
    collect() {
      this.set(source.matches().length);
    },
  });
  new Gauge({
    name: "dogfight_connections",
    help: "Open WebSocket connections",
    registers: [register],
    collect() {
      this.set(source.connections());
    },
  });
  const messagesIn = new Counter({
    name: "dogfight_messages_received_total",
    help: "WebSocket messages received, by type",
    labelNames: ["type"],
    registers: [register],
  });
  const messagesOut = new Counter({
    name: "dogfight_messages_sent_total",
    help: "WebSocket messages sent: binary snapshots and JSON control messages",
    labelNames: ["format"],
    registers: [register],
  });
  const bytesIn = new Counter({
    name: "dogfight_received_bytes_total",
    help: "WebSocket payload bytes received",
    registers: [register],
  });
  const bytesOut = new Counter({
    name: "dogfight_sent_bytes_total",
    help: "WebSocket payload bytes sent",
    registers: [register],
  });
  const dropped = new Counter({
    name: "dogfight_dropped_messages_total",
    help: "Messages not sent to a client that is too slow to take them",
    registers: [register],
  });
  const rejected = new Counter({
    name: "dogfight_rejected_total",
    help: "Connections refused at the handshake or closed by the server, by reason",
    labelNames: ["reason"],
    registers: [register],
  });
  for (const reason of REJECT_REASONS) rejected.inc({ reason }, 0); // every series exists from the start
  const tick = new Histogram({
    name: "dogfight_tick_seconds",
    help: "Duration of one match tick (inputs, step, snapshots), all matches",
    buckets: [0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.0333, 0.05, 0.1],
    registers: [register],
  });
  new Gauge({
    name: "dogfight_tick_p99_seconds",
    help: "The worst match's tick-time p99 over its last samples",
    registers: [register],
    collect() {
      let worst = 0;
      for (const m of source.matches()) worst = Math.max(worst, m.stats().tickMs.p99);
      this.set(worst / 1000);
    },
  });
  new Gauge({
    name: "dogfight_event_loop_utilization",
    help: "Share of time the event loop was busy since the previous scrape (0..1)",
    registers: [register],
    collect() {
      const elu = performance.eventLoopUtilization(lastElu);
      lastElu = performance.eventLoopUtilization();
      this.set(elu.utilization);
    },
  });
  new Gauge({
    name: "dogfight_event_loop_delay_max_seconds",
    help: "The longest event-loop delay since the previous scrape: a frozen process shows up here, not in utilization",
    registers: [register],
    collect() {
      this.set(loopDelay.count ? loopDelay.max / 1e6 : 0);
    },
  });
  new Gauge({
    name: "dogfight_event_loop_delay_p99_seconds",
    help: "Event-loop delay p99 since the previous scrape",
    registers: [register],
    collect() {
      this.set(loopDelay.count ? loopDelay.percentile(99) / 1e6 : 0);
      loopDelay.reset(); // registered after the max gauge: both read the same window
    },
  });
  new Gauge({
    name: "dogfight_memory_bytes",
    help: "process.memoryUsage(): rss, heapUsed, external",
    labelNames: ["kind"],
    registers: [register],
    collect() {
      const m = process.memoryUsage();
      this.set({ kind: "rss" }, m.rss);
      this.set({ kind: "heapUsed" }, m.heapUsed);
      this.set({ kind: "external" }, m.external);
    },
  });

  return {
    register,
    received(type: string, bytes: number): void {
      messagesIn.inc({ type });
      bytesIn.inc(bytes);
    },
    sent(data: string | Uint8Array): void {
      if (typeof data === "string") {
        messagesOut.inc({ format: "json" });
        bytesOut.inc(Buffer.byteLength(data));
      } else {
        messagesOut.inc({ format: "binary" });
        bytesOut.inc(data.byteLength);
      }
    },
    dropped(): void {
      dropped.inc();
    },
    rejected(reason: RejectReason): void {
      rejected.inc({ reason });
    },
    tick(ms: number): void {
      tick.observe(ms / 1000);
    },
    async text(): Promise<string> {
      return register.metrics();
    },
    close(): void {
      clearInterval(lagTimer);
    },
  };
}
