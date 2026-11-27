import assert from "node:assert/strict";
import { test } from "node:test";
import { createInput, readControls } from "../src/input.ts";

function key(type, code, extra = {}) {
  return Object.assign(new Event(type, { cancelable: true }), { code, repeat: false, ...extra });
}

test("isDown follows keydown / keyup", () => {
  const t = new EventTarget();
  const input = createInput(t);
  t.dispatchEvent(key("keydown", "ArrowUp"));
  assert.equal(input.isDown("ArrowUp"), true);
  t.dispatchEvent(key("keyup", "ArrowUp"));
  assert.equal(input.isDown("ArrowUp"), false);
});

test("justPressed is true until the next simulation step consumes it", () => {
  const t = new EventTarget();
  const input = createInput(t);
  t.dispatchEvent(key("keydown", "KeyP"));
  assert.equal(input.justPressed("KeyP"), true);
  assert.equal(input.justPressed("KeyP"), true); // several reads within one step
  input.endStep();
  assert.equal(input.justPressed("KeyP"), false); // held, but no new edge
  assert.equal(input.isDown("KeyP"), true);
});

test("auto-repeat does not create new edges", () => {
  const t = new EventTarget();
  const input = createInput(t);
  t.dispatchEvent(key("keydown", "KeyP"));
  input.endStep();
  t.dispatchEvent(key("keydown", "KeyP", { repeat: true }));
  assert.equal(input.justPressed("KeyP"), false);
});

test("a tap shorter than one step is not lost", () => {
  const t = new EventTarget();
  const input = createInput(t);
  t.dispatchEvent(key("keydown", "KeyH"));
  t.dispatchEvent(key("keyup", "KeyH"));
  assert.equal(input.isDown("KeyH"), false);
  assert.equal(input.justPressed("KeyH"), true);
});

test("blur releases all keys; arrows do not scroll the page", () => {
  const t = new EventTarget();
  const input = createInput(t);
  const e = key("keydown", "ArrowDown");
  t.dispatchEvent(e);
  assert.equal(e.defaultPrevented, true);
  t.dispatchEvent(new Event("blur"));
  assert.equal(input.isDown("ArrowDown"), false);
});

test("readControls maps keys to a plain object", () => {
  const t = new EventTarget();
  const input = createInput(t);
  t.dispatchEvent(key("keydown", "KeyW"));
  t.dispatchEvent(key("keydown", "ArrowLeft"));
  assert.deepEqual(readControls(input), { turn: -1, thrust: true, brake: false, fire: false });
});
