/**
 * Software 2D canvas with an API modeled after deno_sdl2's `Canvas`.
 *
 * Drawing happens into a CPU side `0xAARRGGBB` pixel buffer which is
 * uploaded to the window by {@link Canvas.present}. Coordinates are in
 * logical units; the canvas is scaled by the window's content scale so
 * output stays sharp on HiDPI outputs.
 */
import type { NativeWindow } from "./backend.ts";

export type Point = [number, number];
export type RectTuple = [number, number, number, number];

export class Canvas {
  #native: NativeWindow;
  #width = 0;
  #height = 0;
  #scale = 1;
  /** Backing store, grown on demand and reused across resizes. */
  #backing: Uint32Array<ArrayBufferLike> = new Uint32Array(0);
  /** View of #backing for the current framebuffer size. */
  #pixels: Uint32Array<ArrayBufferLike> = new Uint32Array(0);
  #color = 0xff000000;
  #r = 0;
  #g = 0;
  #b = 0;
  #a = 255;

  /** @internal */
  constructor(native: NativeWindow) {
    this.#native = native;
    this.#sync();
  }

  #sync() {
    const fb = this.#native.framebufferSize;
    const scale = this.#native.scale;
    if (
      fb.width === this.#width && fb.height === this.#height &&
      scale === this.#scale
    ) return;

    const ow = this.#width, oh = this.#height;
    const nw = fb.width, nh = fb.height;
    const old = this.#pixels;
    const need = nw * nh;
    const rows = Math.min(oh, nh), cols = Math.min(ow, nw);

    let view: Uint32Array<ArrayBufferLike>;
    if (this.#backing.length < need) {
      // Grow geometrically so continuous resizing rarely reallocates
      const grown = new Uint32Array(
        Math.max(need, this.#backing.length * 2, 65536),
      );
      this.#backing = grown;
      view = grown.subarray(0, need);
      // Keep previous contents where possible
      for (let y = 0; y < rows; y++) {
        view.set(old.subarray(y * ow, y * ow + cols), y * nw);
      }
    } else {
      view = this.#backing.subarray(0, need);
      // Rows move within the same backing store; TypedArray.set handles
      // overlapping regions as if the source were copied first.
      for (let y = 0; y < rows; y++) {
        view.set(old.subarray(y * ow, y * ow + cols), y * nw);
      }
    }
    this.#pixels = view;
    this.#width = nw;
    this.#height = nh;
    this.#scale = scale;
  }

  /** Width of the drawable area in logical units. */
  get width(): number {
    return this.#width / this.#scale;
  }

  /** Height of the drawable area in logical units. */
  get height(): number {
    return this.#height / this.#scale;
  }

  /** Raw framebuffer pixels (`0xAARRGGBB`), `pixelWidth * pixelHeight` long. */
  get pixels(): Uint32Array {
    this.#sync();
    return this.#pixels;
  }

  get pixelWidth(): number {
    return this.#width;
  }

  get pixelHeight(): number {
    return this.#height;
  }

  /** Set the color used for drawing operations (Rect, Line and Clear). */
  setDrawColor(r: number, g: number, b: number, a = 255) {
    this.#r = r & 255;
    this.#g = g & 255;
    this.#b = b & 255;
    this.#a = a & 255;
    this.#color =
      ((this.#a << 24) | (this.#r << 16) | (this.#g << 8) | this.#b) >>> 0;
  }

  /** Clear the whole canvas with the drawing color. */
  clear() {
    this.#sync();
    this.#pixels.fill(this.#color);
  }

  /** Upload the canvas to the window. */
  present() {
    this.#sync();
    this.#native.present(this.#pixels, this.#width, this.#height);
  }

  /** Fill a pixel-space rectangle with blending. */
  #fillPx(x0: number, y0: number, x1: number, y1: number) {
    const w = this.#width, h = this.#height;
    x0 = Math.max(0, Math.floor(x0));
    y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(w, Math.floor(x1));
    y1 = Math.min(h, Math.floor(y1));
    if (x0 >= x1 || y0 >= y1) return;
    const px = this.#pixels;
    if (this.#a === 255) {
      for (let y = y0; y < y1; y++) {
        px.fill(this.#color, y * w + x0, y * w + x1);
      }
      return;
    }
    const a = this.#a / 255, ia = 1 - a;
    const r = this.#r * a, g = this.#g * a, b = this.#b * a;
    for (let y = y0; y < y1; y++) {
      for (let i = y * w + x0, e = y * w + x1; i < e; i++) {
        const d = px[i];
        px[i] = (0xff000000 |
          ((r + ((d >> 16) & 255) * ia) << 16) |
          ((g + ((d >> 8) & 255) * ia) << 8) |
          (b + (d & 255) * ia)) >>> 0;
      }
    }
  }

  /** Draw a point (a `scale × scale` block of pixels). */
  drawPoint(x: number, y: number) {
    this.#sync();
    const s = this.#scale;
    this.#fillPx(
      Math.floor(x) * s,
      Math.floor(y) * s,
      Math.floor(x) * s + s,
      Math.floor(y) * s + s,
    );
  }

  drawPoints(points: Point[]) {
    for (const [x, y] of points) this.drawPoint(x, y);
  }

  /** Draw a line (Bresenham, in logical units). */
  drawLine(x1: number, y1: number, x2: number, y2: number) {
    x1 = Math.floor(x1);
    y1 = Math.floor(y1);
    x2 = Math.floor(x2);
    y2 = Math.floor(y2);
    const dx = Math.abs(x2 - x1), dy = -Math.abs(y2 - y1);
    const sx = x1 < x2 ? 1 : -1, sy = y1 < y2 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.drawPoint(x1, y1);
      if (x1 === x2 && y1 === y2) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x1 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y1 += sy;
      }
    }
  }

  drawLines(points: Point[]) {
    for (let i = 1; i < points.length; i++) {
      this.drawLine(...points[i - 1], ...points[i]);
    }
  }

  /** Draw a rectangle outline. */
  drawRect(x: number, y: number, w: number, h: number) {
    if (w <= 0 || h <= 0) return;
    this.fillRect(x, y, w, 1);
    this.fillRect(x, y + h - 1, w, 1);
    this.fillRect(x, y + 1, 1, h - 2);
    this.fillRect(x + w - 1, y + 1, 1, h - 2);
  }

  drawRects(rects: RectTuple[]) {
    for (const r of rects) this.drawRect(...r);
  }

  /** Fill a rectangle with the drawing color. */
  fillRect(x: number, y: number, w: number, h: number) {
    this.#sync();
    const s = this.#scale;
    this.#fillPx(x * s, y * s, (x + w) * s, (y + h) * s);
  }

  fillRects(rects: RectTuple[]) {
    for (const r of rects) this.fillRect(...r);
  }

  /** Fill a circle. */
  fillCircle(cx: number, cy: number, radius: number) {
    this.#sync();
    const s = this.#scale;
    const r = radius * s, x = cx * s, y = cy * s;
    for (let py = Math.floor(y - r); py <= Math.ceil(y + r); py++) {
      const dy = py + 0.5 - y;
      if (Math.abs(dy) > r) continue;
      const half = Math.sqrt(r * r - dy * dy);
      this.#fillPx(Math.round(x - half), py, Math.round(x + half), py + 1);
    }
  }

  /**
   * Copy RGBA8 image data (e.g. from an ImageData or decoded PNG) to the
   * canvas at logical position (x, y), scaled to the content scale.
   */
  putImageData(
    data: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
    x = 0,
    y = 0,
  ) {
    this.#sync();
    const s = this.#scale, W = this.#width, H = this.#height, px = this.#pixels;
    for (let sy = 0; sy < height * s; sy++) {
      const ty = Math.floor(y * s) + sy;
      if (ty < 0 || ty >= H) continue;
      const srow = Math.floor(sy / s) * width;
      for (let sx = 0; sx < width * s; sx++) {
        const tx = Math.floor(x * s) + sx;
        if (tx < 0 || tx >= W) continue;
        const i = (srow + Math.floor(sx / s)) * 4;
        const a = data[i + 3];
        if (a === 0) continue;
        const o = ty * W + tx;
        if (a === 255) {
          px[o] = (0xff000000 | (data[i] << 16) | (data[i + 1] << 8) |
            data[i + 2]) >>> 0;
        } else {
          const d = px[o], f = a / 255, g = 1 - f;
          px[o] = (0xff000000 |
            ((data[i] * f + ((d >> 16) & 255) * g) << 16) |
            ((data[i + 1] * f + ((d >> 8) & 255) * g) << 8) |
            (data[i + 2] * f + (d & 255) * g)) >>> 0;
        }
      }
    }
  }
}
