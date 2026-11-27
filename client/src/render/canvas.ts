/**
 * DPR-aware canvas. The backing store gets cssSize × devicePixelRatio real pixels, and the context is
 * scaled so the rest of the code draws in CSS pixels. Without this the canvas is stretched and
 * blurry on a retina / 150%-scaled display.
 */
export interface View {
  width: number;
  height: number;
  dpr: number;
}

export function setupCanvas(canvas: HTMLCanvasElement): {
  ctx: CanvasRenderingContext2D;
  view: Readonly<View>;
} {
  const context = canvas.getContext("2d");
  // TypeScript: getContext can return null (a context of another type already exists)
  if (!context) throw new Error("2D canvas is not available");
  const ctx: CanvasRenderingContext2D = context;
  const view: View = { width: 0, height: 0, dpr: 1 };

  function resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); // resizing resets the context, so set it every time
    view.width = width;
    view.height = height;
    view.dpr = dpr;
  }

  // Size of the element changed (window resize, devtools opened, orientation change).
  new ResizeObserver(resize).observe(canvas);

  // DPR changed without a resize (window dragged to another monitor, browser zoom).
  function watchDpr(): void {
    const mq = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener(
      "change",
      () => {
        resize();
        watchDpr();
      },
      { once: true },
    );
  }

  resize();
  watchDpr();
  return { ctx, view };
}

/** Fits the fixed-size arena into the canvas (letterboxed, centred). */
export function fitArena(
  view: Readonly<View>,
  arena: { readonly width: number; readonly height: number },
): { scale: number; offsetX: number; offsetY: number } {
  const scale = Math.min(view.width / arena.width, view.height / arena.height);
  return {
    scale,
    offsetX: (view.width - arena.width * scale) / 2,
    offsetY: (view.height - arena.height * scale) / 2,
  };
}
