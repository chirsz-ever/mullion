/**
 * mullion: a cross-platform windowing library for Deno, written in pure TypeScript on top of Deno FFI (no native addon to build).
 *
 * Backends: Linux X11 (Xlib) and Wayland (libwayland-client).
 *
 * @example
 * ```ts
 * import { EventType, WindowBuilder } from "./mod.ts";
 *
 * const window = new WindowBuilder("Hello, Deno!", 640, 480).resizable().build();
 * const canvas = window.canvas();
 *
 * for await (const event of window.events()) {
 *   if (event.type === EventType.Close) break;
 *   if (event.type === EventType.Draw) {
 *     canvas.setDrawColor(30, 120, 200);
 *     canvas.clear();
 *     canvas.present();
 *   }
 * }
 * window.close();
 * ```
 * @module
 */
export {
  createWindow,
  mainloop,
  pollEvents,
  waitEvents,
  Window,
  WindowBuilder,
  type WindowOptions,
} from "./src/window.ts";
export { Canvas, type Point, type RectTuple } from "./src/canvas.ts";
export * from "./src/events.ts";
export { Key } from "./src/keys_generated.ts";
export type { CursorIcon } from "./src/backend.ts";
export { type BackendName, currentBackend } from "./src/platform.ts";
