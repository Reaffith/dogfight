/** Keys the game owns: the browser must not scroll the page when they are pressed. */
const GAME_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "Space",
]);

/**
 * Keyboard state as a closure: `down` and `pressed` are private, the returned object is the API.
 *
 * - isDown(code)      — level-triggered: is the key held right now?
 * - justPressed(code) — edge-triggered: was the key pressed since the last simulation step?
 * - endStep()         — the simulation calls it after every step to consume the edges.
 *
 * Edges are cleared per simulation step, not per frame: at 144 Hz most frames run no step and the
 * press would be lost; in a catch-up frame with three steps it would fire three times. A tap that
 * starts and ends between two steps is still seen once, because keyup does not remove the edge.
 */
export function createInput(target = globalThis) {
  const down = new Set();
  const pressed = new Set();

  const onKeyDown = (e) => {
    if (!e.repeat && !down.has(e.code)) pressed.add(e.code);
    down.add(e.code);
    if (GAME_KEYS.has(e.code)) e.preventDefault();
  };
  const onKeyUp = (e) => {
    down.delete(e.code);
  };
  // Alt+Tab while holding a key: keyup goes to another window and the key would stay "down".
  const onBlur = () => {
    down.clear();
  };

  target.addEventListener("keydown", onKeyDown);
  target.addEventListener("keyup", onKeyUp);
  target.addEventListener("blur", onBlur);

  return {
    isDown: (code) => down.has(code),
    justPressed: (code) => pressed.has(code),
    endStep() {
      pressed.clear();
    },
    dispose() {
      target.removeEventListener("keydown", onKeyDown);
      target.removeEventListener("keyup", onKeyUp);
      target.removeEventListener("blur", onBlur);
    },
  };
}

/** Maps raw keys to the plain controls object the simulation understands (no DOM inside sim/). */
export function readControls(input) {
  const left = input.isDown("ArrowLeft") || input.isDown("KeyA");
  const right = input.isDown("ArrowRight") || input.isDown("KeyD");
  return {
    turn: (right ? 1 : 0) - (left ? 1 : 0),
    thrust: input.isDown("ArrowUp") || input.isDown("KeyW"),
    brake: input.isDown("ArrowDown") || input.isDown("KeyS"),
    fire: input.isDown("Space"),
  };
}
