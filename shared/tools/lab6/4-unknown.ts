// 4. JSON.parse returns any; held as unknown it can't be read until it is narrowed — then zod.
import { z } from "zod";

const raw: unknown = JSON.parse('{"type":"join"}');
export const t = raw.type; // error: 'raw' is of type 'unknown'

const schema = z.object({ type: z.literal("join") });
const parsed = schema.safeParse(raw);
if (parsed.success) {
  const type: "join" = parsed.data.type; // ok: narrowed by the schema
  const wrong: "leave" = parsed.data.type; // error: shows the inferred type
  console.log(type, wrong);
}
