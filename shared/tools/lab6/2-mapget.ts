// 2. Map.get under strict: string | undefined.
const m = new Map<number, string>();
export const s: string = m.get(1); // error
// three fixes:
export const a: string = m.get(1)!; // non-null assertion: lies to the compiler
export const b: string = m.get(1) ?? ""; // a default
const got = m.get(1);
export const c: string = got !== undefined ? got : "none"; // narrowing: the honest one
