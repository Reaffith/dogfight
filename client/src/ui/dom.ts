/**
 * `querySelector` returns `Element | null`; `querySelector<HTMLInputElement>(…)` would just assert the
 * type. This checks it: the element must exist and be an instance of `type` — then TypeScript knows
 * it is one (instanceof narrows), with no cast.
 */
export function el<T extends Element>(
  root: ParentNode,
  selector: string,
  type: { new (): T; prototype: T },
): T {
  const found = root.querySelector(selector);
  if (!(found instanceof type)) throw new Error(`UI: no ${type.name} matches "${selector}"`);
  return found;
}

/** The element an event happened on, if it is an Element (event.target is just an EventTarget). */
export function targetElement(e: Event): Element | null {
  return e.target instanceof Element ? e.target : null;
}
