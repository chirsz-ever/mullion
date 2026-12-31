import { Key } from "./keys_generated.ts";

/** Event kinds. String values double as DOM-style listener names. */
export enum EventType {
  /** The user asked to close the window (close button, Alt+F4, …). */
  Close = "close",
  /** Alias of {@link EventType.Close}, matching deno_sdl2. */
  Quit = "close",
  /** Emitted by `events()` whenever no other event is pending: render now. */
  Draw = "draw",
  /** The window contents were damaged and must be redrawn. */
  Refresh = "refresh",
  Resize = "resize",
  Move = "move",
  Focus = "focus",
  Blur = "blur",
  Minimize = "minimize",
  Maximize = "maximize",
  KeyDown = "keydown",
  KeyUp = "keyup",
  TextInput = "textinput",
  MouseMove = "mousemove",
  MouseDown = "mousedown",
  MouseUp = "mouseup",
  MouseEnter = "mouseenter",
  MouseLeave = "mouseleave",
  Wheel = "wheel",
}

/** Modifier key bit flags (same values as GLFW_MOD_*). */
export enum Mod {
  Shift = 0x0001,
  Control = 0x0002,
  Alt = 0x0004,
  Super = 0x0008,
  CapsLock = 0x0010,
  NumLock = 0x0020,
}

/** Mouse buttons (same values as GLFW_MOUSE_BUTTON_*). */
export enum MouseButton {
  Left = 0,
  Right = 1,
  Middle = 2,
  Back = 3,
  Forward = 4,
}

interface Base<T extends EventType> {
  type: T;
  /** Id of the window that produced the event. */
  windowId: number;
}

export interface CloseEvent extends Base<EventType.Close> {}
export interface DrawEvent extends Base<EventType.Draw> {}
export interface RefreshEvent extends Base<EventType.Refresh> {}
export interface ResizeEvent extends Base<EventType.Resize> {
  /** New size in logical (screen) units. */
  width: number;
  height: number;
  /** New framebuffer size in pixels. */
  framebufferWidth: number;
  framebufferHeight: number;
}
export interface MoveEvent extends Base<EventType.Move> {
  x: number;
  y: number;
}
export interface FocusEvent extends Base<EventType.Focus> {}
export interface BlurEvent extends Base<EventType.Blur> {}
export interface MinimizeEvent extends Base<EventType.Minimize> {
  minimized: boolean;
}
export interface MaximizeEvent extends Base<EventType.Maximize> {
  maximized: boolean;
}
export interface KeyEvent extends Base<EventType.KeyDown | EventType.KeyUp> {
  /** Layout independent key (physical position, US layout naming). */
  key: Key;
  /** Name of `key`, e.g. "A", "Escape", "LeftShift". */
  code: string;
  /** Platform scancode (Linux evdev code). */
  scancode: number;
  /** Active {@link Mod} flags. */
  mods: number;
  /** True for auto-repeated key presses. */
  repeat: boolean;
}
export interface TextInputEvent extends Base<EventType.TextInput> {
  text: string;
}
export interface MouseMoveEvent extends Base<EventType.MouseMove> {
  x: number;
  y: number;
}
export interface MouseButtonEvent
  extends Base<EventType.MouseDown | EventType.MouseUp> {
  button: MouseButton;
  x: number;
  y: number;
  mods: number;
}
export interface MouseCrossEvent
  extends Base<EventType.MouseEnter | EventType.MouseLeave> {}
export interface WheelEvent extends Base<EventType.Wheel> {
  /** Scroll offsets; one notch of a regular mouse wheel is 1.0. */
  deltaX: number;
  deltaY: number;
}

export type WindowEvent =
  | CloseEvent
  | DrawEvent
  | RefreshEvent
  | ResizeEvent
  | MoveEvent
  | FocusEvent
  | BlurEvent
  | MinimizeEvent
  | MaximizeEvent
  | KeyEvent
  | TextInputEvent
  | MouseMoveEvent
  | MouseButtonEvent
  | MouseCrossEvent
  | WheelEvent;

/** Maps an event type to its event object type. */
export type EventOf<T extends EventType> = WindowEvent extends infer E
  ? E extends WindowEvent ? T extends E["type"] ? E & { type: T } : never
  : never
  : never;

/** Event payload as produced by backends (window id is filled in later). */
export type RawEvent = WindowEvent extends infer E
  ? E extends WindowEvent ? Omit<E, "windowId"> : never
  : never;

/** DOM Event wrapper used for `addEventListener` style consumption. */
export class WindowDomEvent<E extends WindowEvent = WindowEvent> extends Event {
  constructor(readonly detail: E) {
    super(detail.type, { cancelable: detail.type === EventType.Close });
  }
}

export function keyName(key: Key): string {
  return Key[key] ?? "Unknown";
}
