/**
 * A typed event bus (Lab 6). `E` maps each event name to its payload type:
 *
 *   type GameEvents = { fired: { shooter: PlayerId }; hit: { target: EntityId; damage: number } };
 *   const bus = new Bus<GameEvents>();
 *   bus.on("hit", (p) => p.damage);           // p is { target; damage }
 *   bus.emit("hit", { target, damage: 10 });  // the payload is checked against the event name
 *   bus.emit("hit", { shooter });             // compile error
 *
 * `K extends keyof E` ties the name to `E[K]`, the payload of exactly that event. This replaces
 * `extends EventTarget` + `new CustomEvent(type, { detail })`, whose `detail` is `any` to TypeScript.
 *
 * Semantics kept from EventTarget: listeners run synchronously, in the order they were added; an
 * exception in one listener does not stop the others or the emitter (it is re-thrown on a
 * microtask, so it still shows up as an uncaught error); `{ signal }` removes the listener.
 */
export type Listener<T> = (payload: T) => void;

/** What `on()` needs from an AbortSignal. Structural: the DOM's and Node's AbortSignal both fit. */
export interface SignalLike {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
}

export interface ListenOptions {
  readonly signal?: SignalLike | undefined;
  readonly once?: boolean | undefined;
}

// shared/ is compiled without DOM or Node typings (so it can't use either by accident);
// queueMicrotask exists in both runtimes.
declare function queueMicrotask(callback: () => void): void;

export class Bus<E extends Record<string, unknown>> {
  #listeners: { [K in keyof E]?: Set<Listener<E[K]>> } = {};

  /** Adds a listener; returns the function that removes it. */
  on<K extends keyof E>(name: K, fn: Listener<E[K]>, options: ListenOptions = {}): () => void {
    const { signal, once = false } = options;
    if (signal?.aborted) return () => {};
    const set: Set<Listener<E[K]>> = this.#listeners[name] ?? new Set();
    this.#listeners[name] = set;
    const off = () => {
      set.delete(listener);
    };
    const listener: Listener<E[K]> = once
      ? (payload) => {
          off();
          fn(payload);
        }
      : fn;
    set.add(listener);
    signal?.addEventListener("abort", off, { once: true });
    return off;
  }

  emit<K extends keyof E>(name: K, payload: E[K]): void {
    const set = this.#listeners[name];
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch (err) {
        queueMicrotask(() => {
          throw err;
        });
      }
    }
  }

  listenerCount(name: keyof E): number {
    return this.#listeners[name]?.size ?? 0;
  }
}
