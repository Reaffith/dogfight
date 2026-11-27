import { z } from "zod";

/**
 * Lab 8: runs before every other module of the page (main.ts imports it first). The page's
 * Content-Security-Policy has no 'unsafe-eval', and zod checks whether it may compile fast parsers
 * with `new Function` the moment the first object schema is built — at import time of shared/'s
 * protocol. It would fall back to the plain parser anyway, but only after a CSP violation in the
 * console; jitless skips the attempt.
 */
z.config({ jitless: true });
