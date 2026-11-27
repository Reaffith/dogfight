// Lab 8: a dashboard over the server's own /metrics (Prometheus text), polled every 2 s. No library,
// no build step: a page anyone with the URL can open next to the game. Counters become rates here.
const POLL_MS = 2000;
const KEEP = 90; // points: 3 minutes

/** "name{a="b"} 1.5" lines → Map(series → value). */
function parse(text) {
  const out = new Map();
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const i = line.lastIndexOf(" ");
    out.set(line.slice(0, i), Number(line.slice(i + 1)));
  }
  return out;
}

const sum = (m, prefix) => {
  let s = 0;
  for (const [k, v] of m) if (k === prefix || k.startsWith(`${prefix}{`)) s += v;
  return s;
};

const CARDS = [
  { id: "players", title: "players / bots", series: ["players", "bots"], unit: "" },
  { id: "msgs", title: "messages / s (in, out)", series: ["msgIn", "msgOut"], unit: "/s" },
  { id: "bytes", title: "KB / s (in, out)", series: ["kbIn", "kbOut"], unit: " KB/s" },
  { id: "tick", title: "tick p99 (worst match)", series: ["tickP99"], unit: " ms", limit: 33.3 },
  { id: "elu", title: "event-loop utilization", series: ["elu"], unit: " %" },
  { id: "delay", title: "event-loop delay, max", series: ["delayMax"], unit: " ms" },
  { id: "rss", title: "memory (RSS)", series: ["rss"], unit: " MB" },
  { id: "rejected", title: "rejected / s", series: ["rejected"], unit: "/s" },
];
const COLORS = ["#7fb3ff", "#eb6834"];
const history = Object.fromEntries(CARDS.flatMap((c) => c.series).map((s) => [s, []]));
let previous = null;

const grid = document.getElementById("grid");
for (const card of CARDS) {
  const el = document.createElement("section");
  el.className = "card";
  el.innerHTML = `<h2></h2><div class="now"></div><canvas width="660" height="140"></canvas>`;
  el.querySelector("h2").textContent = card.title;
  el.id = card.id;
  grid.append(el);
}
const reasons = document.createElement("section");
reasons.className = "card";
reasons.innerHTML = "<h2>rejected, total by reason</h2><table></table>";
grid.append(reasons);

function draw(card) {
  const el = document.getElementById(card.id);
  const canvas = el.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  const all = card.series.flatMap((s) => history[s]);
  const max = Math.max(card.limit ?? 0, ...all, 1e-9) * 1.15;
  if (card.limit) {
    ctx.strokeStyle = "rgba(255, 209, 102, 0.6)";
    ctx.setLineDash([6, 6]);
    const y = h - (card.limit / max) * h;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  card.series.forEach((s, i) => {
    const pts = history[s];
    ctx.strokeStyle = COLORS[i];
    ctx.lineWidth = 3;
    ctx.beginPath();
    const span = Math.max(1, Math.min(KEEP, pts.length) - 1); // fill the width while history is short
    pts.forEach((v, j) => {
      const x = (j / span) * w;
      const y = h - (v / max) * (h - 6) - 3;
      if (j) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.stroke();
  });
  const fmt = (v) =>
    Number.isInteger(v) || v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
  el.querySelector(".now").textContent = card.series
    .map((s) => `${fmt(history[s].at(-1) ?? 0)}${card.unit}`)
    .join("  ·  ");
}

async function poll() {
  try {
    const m = parse(await (await fetch("/metrics", { cache: "no-store" })).text());
    const now = performance.now();
    const point = {
      players: m.get("dogfight_players") ?? 0,
      bots: m.get("dogfight_bots") ?? 0,
      tickP99: (m.get("dogfight_tick_p99_seconds") ?? 0) * 1000,
      elu: (m.get("dogfight_event_loop_utilization") ?? 0) * 100,
      delayMax: (m.get("dogfight_event_loop_delay_max_seconds") ?? 0) * 1000,
      rss: (m.get('dogfight_memory_bytes{kind="rss"}') ?? 0) / 1048576,
    };
    const totals = {
      msgIn: sum(m, "dogfight_messages_received_total"),
      msgOut: sum(m, "dogfight_messages_sent_total"),
      kbIn: sum(m, "dogfight_received_bytes_total") / 1024,
      kbOut: sum(m, "dogfight_sent_bytes_total") / 1024,
      rejected: sum(m, "dogfight_rejected_total"),
    };
    if (previous) {
      const dt = (now - previous.at) / 1000;
      for (const k of Object.keys(totals))
        point[k] = Math.max(0, (totals[k] - previous.totals[k]) / dt);
      for (const [k, v] of Object.entries(point)) {
        history[k].push(v);
        if (history[k].length > KEEP) history[k].shift();
      }
      for (const card of CARDS) draw(card);
    }
    previous = { at: now, totals };
    const info = [...m.keys()].find((k) => k.startsWith("dogfight_build_info"));
    const version = info?.match(/version="([^"]*)",commit="([^"]*)"/);
    document.getElementById("meta").textContent =
      `${location.host} · build ${version ? `${version[1]} (${version[2]})` : "?"} · connections ${m.get("dogfight_connections") ?? 0} · matches ${m.get("dogfight_matches") ?? 0} · rooms ${m.get("dogfight_rooms") ?? 0} · updated ${new Date().toLocaleTimeString()}`;
    const rows = [...m.entries()]
      .filter(([k, v]) => k.startsWith("dogfight_rejected_total{") && v > 0)
      .map(([k, v]) => `<tr><td>${k.match(/reason="([a-z_]+)"/)?.[1]}</td><td>${v}</td></tr>`);
    reasons.querySelector("table").innerHTML = rows.join("") || "<tr><td>none</td><td>0</td></tr>";
  } catch {
    document.getElementById("meta").textContent = "⚠ /metrics did not answer";
  }
}
void poll(); // poll() catches its own errors
setInterval(() => void poll(), POLL_MS);
