/**
 * 2D vector as an immutable value: every method returns a new Vector2 and never changes `this` or
 * its argument, so `a.add(b)` leaves both `a` and `b` as they were.
 *
 * Immutability is also what makes the renderer's "previous state" free: an entity keeps a reference
 * to its old position (`prevPos = pos`) and nobody can change that object afterwards.
 * In-place variants are not added on purpose — Lab 7 measures whether the allocations matter.
 */
export class Vector2 {
  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }

  static ZERO = Object.freeze(new Vector2(0, 0));

  /** Unit vector (times `length`) pointing at `angle` radians; angle 0 = +x, y axis points down. */
  static fromAngle(angle, length = 1) {
    return new Vector2(Math.cos(angle) * length, Math.sin(angle) * length);
  }

  add(v) {
    return new Vector2(this.x + v.x, this.y + v.y);
  }

  sub(v) {
    return new Vector2(this.x - v.x, this.y - v.y);
  }

  scale(k) {
    return new Vector2(this.x * k, this.y * k);
  }

  dot(v) {
    return this.x * v.x + this.y * v.y;
  }

  length() {
    return Math.hypot(this.x, this.y);
  }

  lengthSq() {
    return this.x * this.x + this.y * this.y;
  }

  /** Unit vector in the same direction; the zero vector stays zero (no NaN). */
  normalize() {
    const len = this.length();
    return len === 0 ? new Vector2(0, 0) : new Vector2(this.x / len, this.y / len);
  }

  /** Rotated by `angle` radians (positive = clockwise on screen, because y points down). */
  rotate(angle) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return new Vector2(this.x * c - this.y * s, this.x * s + this.y * c);
  }

  /** Same direction, length at most `max`. */
  clampLength(max) {
    const len = this.length();
    return len > max ? this.scale(max / len) : this;
  }

  angle() {
    return Math.atan2(this.y, this.x);
  }

  equals(v) {
    return this.x === v.x && this.y === v.y;
  }

  toString() {
    return `(${this.x}, ${this.y})`;
  }
}
