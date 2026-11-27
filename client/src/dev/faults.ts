/**
 * Lab 3 failure gallery: rewrites asset URLs so the dev/preview server (server/dev-faults.js)
 * misbehaves in a chosen way. Production builds served by anything else just get 404s for /__dev/.
 *
 *   ?fault=404      an optional sprite sheet (fx.png) answers 404 → the game starts, vector fallback
 *   ?fault=spa      fx.png points to a file that doesn't exist; an SPA host answers 200 + index.html
 *                   → ContentTypeError (the `ok` check alone would let it through to the decoder)
 *   ?fault=timeout  a required arena answers after 10 s → per-attempt timeout, retries, Retry screen
 *   ?fault=badjson  a required arena is truncated → SyntaxError, no retry (it would fail the same way)
 *   ?fault=flaky    ships.png answers 503 twice, then succeeds → backoff retries recover on their own
 *   ?fault=abort    the load is cancelled 400 ms in (main.js) → "Loading cancelled", Retry works
 *   ?latency=MS     every asset is delayed by MS → visible progress; sequential vs concurrent timing
 */
export function makeUrlTransform(
  { fault = null, latency = 0 }: { fault?: string | null; latency?: number } = {},
  nonce: number = Date.now(),
): (url: string) => string {
  return (url) => {
    const path = url.replace(/^\//, "");
    let out = url;
    if (fault === "404" && url.endsWith("sprites/fx.png")) out = `/__dev/status/404/${path}`;
    else if (fault === "spa" && url.endsWith("sprites/fx.png"))
      out = "/assets/sprites/fx-missing.png";
    else if (fault === "timeout" && url.endsWith("arenas/belt.json"))
      out = `/__dev/delay/10000/${path}`;
    else if (fault === "badjson" && url.endsWith("arenas/belt.json"))
      out = `/__dev/corrupt/${path}`;
    else if (fault === "flaky" && url.endsWith("sprites/ships.png"))
      out = `/__dev/flaky/2/${path}?n=${nonce}`;
    if (latency > 0 && !out.startsWith("/__dev/"))
      out = `/__dev/delay/${latency}/${out.replace(/^\//, "")}`;
    return out;
  };
}
