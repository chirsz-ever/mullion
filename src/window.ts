/**
 * Platform independent window API.
 *
 * Combines the builder / `events()` style of deno_sdl2 with the property
 * based window object and DOM-style events of dwm.
 */
import type {
  Backend,
  CursorIcon,
  NativeWindow,
  WindowConfig,
} from "./backend.ts";
import { Canvas } from "./canvas.ts";
import {
  type EventOf,
  EventType,
  type RawEvent,
  WindowDomEvent,
  type WindowEvent,
} from "./events.ts";
import { getBackend, releaseBackend } from "./platform.ts";

let nextId = 1;
const openWindows = new Set<Window>();

/** Options for {@link createWindow}. */
export interface WindowOptions {
  title?: string;
  width?: number;
  height?: number;
  resizable?: boolean;
  /** Draw window decorations (title bar, borders). Default true. */
  decorated?: boolean;
  visible?: boolean;
  maximized?: boolean;
  fullscreen?: boolean;
  /** Keep the window above others (X11 only). */
  floating?: boolean;
  /** Wayland app_id / X11 WM_CLASS. */
  appId?: string;
  minSize?: [number, number];
  maxSize?: [number, number];
  /**
   * Render the framebuffer at the content scale (HiDPI, e.g. 2x on Wayland
   * outputs at 200%). When false the framebuffer stays at logical size and
   * the compositor stretches it. Default: true.
   */
  scaleFramebuffer?: boolean;
}

type Listener<T extends EventType> = (event: EventOf<T>) => void;

export class Window extends EventTarget {
  /** Unique id of this window, carried by every event as `windowId`. */
  readonly id: number = nextId++;
  #native: NativeWindow;
  #backend: Backend;
  #queue: WindowEvent[] = [];
  #title: string;
  #canvas: Canvas | null = null;
  #closed = false;
  #shouldClose = false;
  /** GPU surface handed out by {@link windowSurface}, if any. */
  #gpuSurface: Deno.UnsafeWindowSurface | null = null;
  #gpuResizePending = false;
  readonly #scaleFramebuffer: boolean;

  /** @internal Use {@link WindowBuilder} or {@link createWindow}. */
  constructor(config: WindowConfig) {
    super();
    this.#backend = getBackend();
    this.#title = config.title;
    this.#scaleFramebuffer = config.scaleFramebuffer;
    this.#native = this.#backend.createWindow(
      { ...config, id: BigInt(this.id) },
      (e) => this.#push(e),
    );
    openWindows.add(this);
  }

  #push(raw: RawEvent) {
    const event = { ...raw, windowId: this.id } as WindowEvent;
    if (event.type === EventType.Close) this.#shouldClose = true;
    this.#queue.push(event);
    const dom = new WindowDomEvent(event);
    this.dispatchEvent(dom);
    // Like dwm: the close event can be prevented, and also reaches globalThis
    globalThis.dispatchEvent(new WindowDomEvent(event));
    if (dom.defaultPrevented) this.#shouldClose = false;
    if (
      this.#gpuSurface && event.type === EventType.Resize &&
      event.width > 0 && event.height > 0
    ) this.#gpuResizePending = true;
  }

  /** Name of the active backend: "x11" or "wayland". */
  get backend(): "x11" | "wayland" {
    return this.#backend.name;
  }

  get title(): string {
    return this.#title;
  }
  set title(title: string) {
    this.#title = title;
    this.#native.setTitle(title);
  }

  /** Content area size in logical units. */
  get size(): { width: number; height: number } {
    return this.#native.size;
  }
  set size({ width, height }: { width: number; height: number }) {
    this.#native.setSize(width, height);
  }

  get width(): number {
    return this.#native.size.width;
  }
  get height(): number {
    return this.#native.size.height;
  }

  /** Drawable size in pixels (logical size × scale). */
  get framebufferSize(): { width: number; height: number } {
    return this.#native.framebufferSize;
  }

  /** Content scale (HiDPI factor). */
  get scale(): number {
    return this.#native.scale;
  }

  /** Whether {@link framebufferSize} follows {@link scale} (HiDPI). */
  get scaleFramebuffer(): boolean {
    return this.#scaleFramebuffer;
  }

  /** Position on screen; `null` on Wayland which doesn't expose it. */
  get position(): { x: number; y: number } | null {
    return this.#native.position;
  }
  set position(pos: { x: number; y: number }) {
    this.#native.setPosition(pos.x, pos.y);
  }

  get cursorPosition(): { x: number; y: number } {
    return this.#native.cursorPos;
  }

  get focused(): boolean {
    return this.#native.focused;
  }

  get maximized(): boolean {
    return this.#native.maximized;
  }
  set maximized(v: boolean) {
    this.#native.setMaximized(v);
  }

  get minimized(): boolean {
    return this.#native.minimized;
  }

  get fullscreen(): boolean {
    return this.#native.fullscreen;
  }
  set fullscreen(v: boolean) {
    this.#native.setFullscreen(v);
  }

  get visible(): boolean {
    return this.#native.visible;
  }

  /** True once the user requested closing (and the event wasn't prevented). */
  get shouldClose(): boolean {
    return this.#shouldClose;
  }

  get closed(): boolean {
    return this.#closed;
  }

  setSizeLimits(min?: [number, number], max?: [number, number]) {
    this.#native.setSizeLimits(min, max);
  }

  setResizable(resizable: boolean) {
    this.#native.setResizable(resizable);
  }

  minimize() {
    this.#native.setMinimized();
  }

  maximize() {
    this.#native.setMaximized(true);
  }

  restore() {
    if (this.#native.fullscreen) this.#native.setFullscreen(false);
    else this.#native.setMaximized(false);
  }

  show() {
    this.#native.show();
  }

  hide() {
    this.#native.hide();
  }

  /** Raises and focuses the window (X11 only). */
  raise() {
    this.#native.focus();
  }

  setCursor(icon: CursorIcon = "arrow") {
    this.#native.setCursor(icon);
  }

  /** Software rendering context (like deno_sdl2's `window.canvas()`). */
  canvas(): Canvas {
    this.#canvas ??= new Canvas(this.#native);
    return this.#canvas;
  }

  /**
   * Presents raw `0xAARRGGBB` pixels of size `framebufferSize`.
   * Use this to plug in any software renderer.
   */
  present(
    pixels: Uint32Array,
    width = this.framebufferSize.width,
    height = this.framebufferSize.height,
  ) {
    this.#native.present(pixels, width, height);
  }

  /** Native handles: X11 Window + Display*, or wl_surface* + wl_display*. */
  rawHandles(): {
    system: "x11" | "wayland";
    windowHandle: Deno.PointerValue;
    displayHandle: Deno.PointerValue;
  } {
    return this.#native.rawHandles();
  }

  /**
   * Returns a `Deno.UnsafeWindowSurface` for WebGPU (requires
   * `--unstable-webgpu`). It is created with the framebuffer size (physical
   * pixels, already multiplied by {@link scale}) and is resized whenever
   * the window is resized or moves to an output with another scale, so
   * configuring a `GPUCanvasContext` with `surface.width`/`surface.height`
   * always fills the window. Don't mix with {@link canvas} on the same
   * window.
   */
  windowSurface(
    width = this.framebufferSize.width,
    height = this.framebufferSize.height,
  ): Deno.UnsafeWindowSurface {
    // deno-lint-ignore no-explicit-any
    const Surface = (Deno as any).UnsafeWindowSurface;
    if (!Surface) {
      throw new Error(
        "Deno.UnsafeWindowSurface is unavailable; run with --unstable-webgpu",
      );
    }
    // The GPU driver keeps using the native display until process exit.
    this.#native.retainDisplay();
    const surface: Deno.UnsafeWindowSurface = new Surface({
      ...this.rawHandles(),
      width,
      height,
    });
    this.#gpuSurface = surface;
    this.#gpuResizePending = true;
    this.#applyGpuResize();
    return surface;
  }

  /**
   * Applies a coalesced GPU surface resize. Deno reconfigures the wgpu
   * swapchain on every width/height setter call, which is expensive during
   * interactive resizing, so consecutive Resize events are merged and only
   * applied once per frame.
   */
  #applyGpuResize() {
    if (!this.#gpuResizePending || !this.#gpuSurface) return;
    this.#gpuResizePending = false;
    const fb = this.framebufferSize;
    const surface = this.#gpuSurface;
    if (fb.width > 0 && fb.height > 0) {
      if (surface.width !== fb.width) surface.width = fb.width;
      if (surface.height !== fb.height) surface.height = fb.height;
    }
  }

  /** Typed `addEventListener` (also available on `globalThis`). */
  on<T extends EventType>(type: T, listener: Listener<T>): () => void {
    const wrapped = (e: Event) =>
      listener((e as WindowDomEvent).detail as EventOf<T>);
    this.addEventListener(type, wrapped);
    return () => this.removeEventListener(type, wrapped);
  }

  /** @internal Drains queued events. */
  takeEvents(): WindowEvent[] {
    this.#applyGpuResize();
    const q = this.#queue;
    this.#queue = [];
    return q;
  }

  /**
   * Async iterator over window events (deno_sdl2 style).
   *
   * - `wait = false` (default): yields a `Draw` event whenever the queue is
   *   empty, paced to the display's refresh rate on Wayland and ~60 Hz on X11.
   * - `wait = true`: blocks until real events arrive (no `Draw` events
   *   except for `Refresh`), suitable for UI applications.
   *
   * The loop ends after the window is closed via {@link close}.
   */
  async *events(wait = false): AsyncGenerator<WindowEvent> {
    let lastDraw = 0;
    while (!this.#closed) {
      const pending = this.takeEvents();
      if (pending.length) {
        for (const e of pending) yield e;
        continue;
      }
      if (wait) {
        await this.#backend.waitEvents(-1);
        continue;
      }
      const delay = this.#frameDelay(lastDraw);
      if (delay > 0) {
        await this.#backend.waitEvents(delay);
        if (this.#queue.length || this.#frameDelay(lastDraw) > 0) continue;
      } else {
        this.#backend.pollEvents();
        if (this.#queue.length) continue;
      }
      lastDraw = performance.now();
      this.#applyGpuResize();
      this.#native.beginFrame?.();
      yield { type: EventType.Draw, windowId: this.id };
    }
  }

  #frameDelay(lastDraw: number): number {
    // deno-lint-ignore no-explicit-any
    const native = this.#native as any;
    if (typeof native.frameDelay === "function") return native.frameDelay();
    return Math.max(0, lastDraw + 1000 / 60 - performance.now());
  }

  /** Destroys the window. */
  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#native.destroy();
    openWindows.delete(this);
    if (openWindows.size === 0) releaseBackend();
  }

  [Symbol.dispose]() {
    this.close();
  }
}

/** Chainable window builder modeled after deno_sdl2's `WindowBuilder`. */
export class WindowBuilder {
  #config: WindowConfig;

  constructor(title: string, width: number, height: number) {
    this.#config = {
      title,
      width,
      height,
      resizable: false,
      decorated: true,
      visible: true,
      maximized: false,
      fullscreen: false,
      floating: false,
      appId: "mullion",
      scaleFramebuffer: true,
      id: 0n,
    };
  }

  resizable(): this {
    this.#config.resizable = true;
    return this;
  }
  borderless(): this {
    this.#config.decorated = false;
    return this;
  }
  hidden(): this {
    this.#config.visible = false;
    return this;
  }
  maximized(): this {
    this.#config.maximized = true;
    return this;
  }
  fullscreen(): this {
    this.#config.fullscreen = true;
    return this;
  }
  alwaysOnTop(): this {
    this.#config.floating = true;
    return this;
  }
  appId(id: string): this {
    this.#config.appId = id;
    return this;
  }
  minSize(width: number, height: number): this {
    this.#config.minSize = [width, height];
    return this;
  }
  maxSize(width: number, height: number): this {
    this.#config.maxSize = [width, height];
    return this;
  }
  /** Keep the framebuffer at logical size instead of the content scale. */
  unscaledFramebuffer(): this {
    this.#config.scaleFramebuffer = false;
    return this;
  }

  build(): Window {
    return new Window({ ...this.#config });
  }
}

/** Creates a window from an options object (dwm style). */
export function createWindow(options: WindowOptions = {}): Window {
  return new Window({
    title: options.title ?? "mullion",
    width: options.width ?? 800,
    height: options.height ?? 600,
    resizable: options.resizable ?? true,
    decorated: options.decorated ?? true,
    visible: options.visible ?? true,
    maximized: options.maximized ?? false,
    fullscreen: options.fullscreen ?? false,
    floating: options.floating ?? false,
    appId: options.appId ?? "mullion",
    minSize: options.minSize,
    maxSize: options.maxSize,
    scaleFramebuffer: options.scaleFramebuffer ?? true,
    id: 0n,
  });
}

/** Dispatches all pending events of all windows without waiting. */
export function pollEvents() {
  if (openWindows.size) getBackend().pollEvents();
}

/** Waits up to `timeoutMs` (default: forever) for events, then dispatches them. */
export async function waitEvents(timeoutMs = -1) {
  if (openWindows.size) await getBackend().waitEvents(timeoutMs);
}

/**
 * Runs an event loop for all windows (dwm style): dispatches events to
 * listeners and calls `frame` about once per display refresh until every
 * window is closed. Windows whose close request isn't prevented are closed
 * automatically.
 */
export async function mainloop(
  frame?: (time: number) => unknown,
  { wait = false }: { wait?: boolean } = {},
): Promise<void> {
  let last = 0;
  while (openWindows.size) {
    const backend = getBackend();
    if (wait) await backend.waitEvents(-1);
    else {
      const delay = Math.max(0, last + 1000 / 60 - performance.now());
      await backend.waitEvents(delay);
    }
    for (const w of [...openWindows]) {
      w.takeEvents();
      if (w.shouldClose) w.close();
    }
    if (!openWindows.size) break;
    if (!wait || performance.now() - last >= 1000 / 60) {
      last = performance.now();
      await frame?.(last);
    }
  }
}
