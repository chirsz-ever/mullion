/**
 * Internal contract between the platform independent `Window` class and the
 * platform backends (X11, Wayland). Modeled after GLFW's `_GLFWplatform`.
 */
import type { RawEvent } from "./events.ts";

export type CursorIcon =
  | "arrow"
  | "ibeam"
  | "crosshair"
  | "hand"
  | "hresize"
  | "vresize"
  | "hidden";

export interface WindowConfig {
  title: string;
  width: number;
  height: number;
  resizable: boolean;
  decorated: boolean;
  visible: boolean;
  maximized: boolean;
  fullscreen: boolean;
  floating: boolean;
  appId: string;
  minSize?: [number, number];
  maxSize?: [number, number];
  /**
   * Whether the framebuffer (and `framebufferSize`) scales with the content
   * scale on platforms where logical units and pixels differ (Wayland).
   * When false the framebuffer stays at logical size (blurry on HiDPI),
   * like GLFW_SCALE_FRAMEBUFFER = GLFW_FALSE. Default: true.
   */
  scaleFramebuffer: boolean;
  /** Caller supplied id passed back to the backend for native callbacks. */
  id: bigint;
}

export type EventSink = (event: RawEvent) => void;

export interface NativeWindow {
  /** Logical size (screen coordinates). */
  readonly size: { width: number; height: number };
  /** Size in pixels of the drawable area. */
  readonly framebufferSize: { width: number; height: number };
  /** Ratio between framebuffer pixels and logical units. */
  readonly scale: number;
  readonly focused: boolean;
  readonly maximized: boolean;
  readonly minimized: boolean;
  readonly fullscreen: boolean;
  readonly visible: boolean;
  /** Position on screen, `null` when the platform cannot report it. */
  readonly position: { x: number; y: number } | null;
  /** Last cursor position relative to the content area. */
  readonly cursorPos: { x: number; y: number };

  setTitle(title: string): void;
  setSize(width: number, height: number): void;
  setPosition(x: number, y: number): void;
  setSizeLimits(min?: [number, number], max?: [number, number]): void;
  setResizable(resizable: boolean): void;
  setMaximized(maximized: boolean): void;
  setMinimized(): void;
  setFullscreen(fullscreen: boolean): void;
  show(): void;
  hide(): void;
  focus(): void;
  setCursor(icon: CursorIcon): void;

  /**
   * Presents a frame of 32-bit `0xAARRGGBB` pixels (native endian), sized
   * `framebufferSize`. The data is copied before returning.
   */
  present(pixels: Uint32Array, width: number, height: number): void;

  /**
   * Called right before a `Draw` event is delivered. Lets the backend
   * register vsync pacing (e.g. a wl_surface frame callback) before the
   * application commits its frame, whether it presents through this
   * library or through an external GPU surface.
   */
  beginFrame?(): void;

  /** Raw handles for `Deno.UnsafeWindowSurface` (WebGPU). */
  rawHandles(): {
    system: "x11" | "wayland";
    windowHandle: Deno.PointerValue;
    displayHandle: Deno.PointerValue;
  };

  /**
   * Called when the window hands out native handles to WebGPU. The backend
   * must then keep the display connection alive past terminate(), because
   * the GPU driver (Vulkan/EGL) still references it at process exit.
   */
  retainDisplay(): void;

  destroy(): void;
}

export interface Backend {
  readonly name: "x11" | "wayland";
  createWindow(config: WindowConfig, sink: EventSink): NativeWindow;
  /** Reads and dispatches every event that is already available. */
  pollEvents(): void;
  /**
   * Waits (without blocking the JS thread) until events arrive or `timeoutMs`
   * elapses (`-1` = forever), then dispatches them.
   */
  waitEvents(timeoutMs: number): Promise<void>;
  /** Wakes up a pending `waitEvents`. */
  postEmptyEvent(): void;
  terminate(): void;
}
