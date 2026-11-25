/**
 * `npm run dev`: the Node server (node --watch) and the Vite dev server side by side, output
 * prefixed, both stopped by one Ctrl+C. No extra dependency for something this small.
 */
import { spawn } from "node:child_process";

const procs = [
  ["server", ["run", "dev", "-w", "server"]],
  ["client", ["run", "dev", "-w", "client"]],
].map(([name, args]) => {
  const child = spawn(process.platform === "win32" ? "npm.cmd" : "npm", args, {
    shell: process.platform === "win32",
  });
  const prefix = (chunk) =>
    chunk
      .toString()
      .split("\n")
      .filter(Boolean)
      .map((line) => `[${name}] ${line}`)
      .join("\n");
  child.stdout.on("data", (c) => console.log(prefix(c)));
  child.stderr.on("data", (c) => console.error(prefix(c)));
  child.on("exit", (code) => console.log(`[${name}] exited with ${code}`));
  return child;
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const p of procs) p.kill(signal);
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
