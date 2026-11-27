// 5b. The replacement: a const object and a union of its values — erasable, runs on plain Node.
const Kind = { ship: "ship", bullet: "bullet" } as const;
type Kind = (typeof Kind)[keyof typeof Kind];
const k: Kind = Kind.ship;
console.log(k);
