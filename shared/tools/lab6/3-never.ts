// 3. Exhaustiveness: add a member to the union and the never default stops compiling.
type Msg =
  | { type: "join"; name: string }
  | { type: "input"; thrust: boolean }
  | { type: "ping" }
  | { type: "chat"; text: string }; // the new member: no case below handles it

export function handle(m: Msg): string | boolean | number {
  switch (m.type) {
    case "join":
      return m.name;
    case "input":
      return m.thrust;
    case "ping":
      return 0;
    default: {
      const exhaustive: never = m; // error: Type '{ type: "chat"; text: string; }' is not assignable to type 'never'
      return exhaustive;
    }
  }
}
