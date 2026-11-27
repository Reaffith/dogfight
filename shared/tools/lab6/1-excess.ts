// 1. Structural typing: a variable with an extra property fits; a fresh literal with one does not.
const p = { x: 1, y: 2 };
export const q: { x: number } = p; // ok: y is extra, allowed through a variable
export const r: { x: number; z: number } = p; // error: z is missing
export const s: { x: number } = { x: 1, y: 2 }; // error: excess property check on a fresh literal
