/**
 * Lab 6, "prove it to yourself": each file in tools/lab6/ is compiled on its own with tsc --strict
 * (and the last two are run with plain `node`), and what the compiler/runtime said is written to
 * docs/lab-06/experiments.json.
 *
 *   node shared/tools/lab6-experiments.ts
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("./lab6/", import.meta.url));
const OUT = fileURLToPath(new URL("../../docs/lab-06/", import.meta.url));
const TSC = fileURLToPath(new URL("../../node_modules/.bin/tsc", import.meta.url));

function tsc(file: string): string[] {
  const r = spawnSync(
    TSC,
    [
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--types",
      "node",
      "--target",
      "es2023",
      "--module",
      "nodenext",
      "--skipLibCheck",
      file,
    ],
    { cwd: DIR, encoding: "utf8" },
  );
  return r.stdout
    .split("\n")
    .filter((l) => l.includes("error TS"))
    .map((l) => l.replace(/^.*?\((\d+),\d+\): /, "line $1: "));
}

function node(file: string): { code: number | null; out: string } {
  const r = spawnSync(process.execPath, [file], { cwd: DIR, encoding: "utf8" });
  const err = r.stderr.split("\n").find((l) => l.includes("ERR_") || l.includes("SyntaxError"));
  return { code: r.status, out: (r.stdout.trim() || err || r.stderr.trim()).slice(0, 200) };
}

const results = {
  "1-excess": tsc("1-excess.ts"),
  "2-mapget": tsc("2-mapget.ts"),
  "3-never": tsc("3-never.ts"),
  "4-unknown": tsc("4-unknown.ts"),
  "5-enum": { tsc: tsc("5-enum.ts"), node: node("5-enum.ts") },
  "5-union": { tsc: tsc("5-union.ts"), node: node("5-union.ts") },
  node: process.version,
};
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}experiments.json`, `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
