/*
 * Lab 8: the service worker that makes the game installable — and nothing more ambitious. The game
 * needs the server (rooms, the match, the WebSocket), so there is no offline mode to fake. What it
 * does: Vite's built files have a content hash in their name and never change, so they come from the
 * cache after the first visit (cache first); everything else — the page, sprites, sounds — is fetched
 * from the network every time (a new deploy shows up on the next load) and comes from the cache only
 * when the network fails. /api, /health, /ready, /metrics and /ws are never touched.
 */
const CACHE = "dogfight-v1";
const SHELL = ["/", "/manifest.webmanifest", "/icons/icon-192.png", "/favicon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Stores a good response for later and passes it on. */
function keep(req, res) {
  if (res.ok) {
    const copy = res.clone();
    void caches.open(CACHE).then((cache) => cache.put(req, copy));
  }
  return res;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (/^\/(api|ws|health|ready|metrics)\b/.test(url.pathname)) return;

  // Vite's build output: the content hash is in the name, so the file never changes — cache first
  if (/^\/assets\/[^/]+-[\w-]{8}\.(js|css)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => keep(req, res))),
    );
    return;
  }
  // everything else (the page, the asset manifest, sprites, sounds, arenas): network first, so a
  // deploy is visible at once; the cached copy only when the network fails
  event.respondWith(
    fetch(req)
      .then((res) => keep(req, res))
      .catch(() =>
        caches
          .match(req)
          .then((hit) => hit || (req.mode === "navigate" ? caches.match("/") : Response.error())),
      ),
  );
});
