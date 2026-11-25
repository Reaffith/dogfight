/**
 * Lab 3, M4: five ordering puzzles (microtasks, tasks, await, rAF). Each one is a function that
 * logs into `log`; tools/run-puzzles.js runs them in Chromium and records the actual order.
 * Paste any of them into the browser console to try it by hand (replace log with console.log).
 */
export const PUZZLES = [
  {
    name: "await vs a .then chain",
    code: `
async function load() { log("A"); await null; log("B"); await null; log("C"); }
Promise.resolve().then(() => log("D")).then(() => log("E"));
load();
log("F");`,
  },
  {
    name: "setTimeout inside .then",
    code: `
setTimeout(() => log("T1"), 0);
Promise.resolve().then(() => {
  log("P1");
  setTimeout(() => log("T2"), 0);
  queueMicrotask(() => log("M1"));
});
log("S");`,
  },
  {
    name: "requestAnimationFrame, timers and microtasks",
    code: `
requestAnimationFrame(() => {
  log("R1");
  Promise.resolve().then(() => log("R1-micro"));
  setTimeout(() => log("R1-timer"), 0);
});
requestAnimationFrame(() => log("R2"));
setTimeout(() => log("T"), 0);
Promise.resolve().then(() => log("M"));
log("S");`,
  },
  {
    name: "an async function that returns a promise",
    code: `
async function f() { return 1; }
async function g() { return Promise.resolve(2); }
f().then((v) => log("f" + v));
g().then((v) => log("g" + v));
Promise.resolve().then(() => log("p1")).then(() => log("p2")).then(() => log("p3"));`,
  },
  {
    name: "Promise.race: the loser keeps running",
    code: `
const wait = (ms, v) => new Promise((r) => setTimeout(() => { log("timer " + v); r(v); }, ms));
(async () => {
  const winner = await Promise.race([wait(30, "slow"), wait(10, "fast")]);
  log("race " + winner);
})();
log("sync");`,
  },
];
