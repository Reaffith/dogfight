/**
 * Lab 8: which build this is — the git tag and commit, stamped in by Vite at build time (see
 * vite.config.ts). The HUD shows it next to the server's (/health), so "what is running?" has an
 * answer on screen.
 */
declare const __BUILD__: { readonly version: string; readonly commit: string } | undefined;

export const BUILD: { readonly version: string; readonly commit: string } =
  typeof __BUILD__ === "undefined" ? { version: "dev", commit: "dev" } : __BUILD__;
