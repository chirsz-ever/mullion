/**
 * X11 backend (Xlib via Deno FFI). Ported from glfw/src/x11_init.c and
 * glfw/src/x11_window.c, reduced to what this library exposes.
 */
import type {
  Backend,
  CursorIcon,
  EventSink,
  NativeWindow,
  WindowConfig,
} from "../backend.ts";
import { EventType, keyName, Mod, MouseButton } from "../events.ts";
import { EVDEV_TO_KEY, Key } from "../keys_generated.ts";
import { keysymToCodepoint, textFor } from "../xkb.ts";
import {
  cstr,
  isReadable,
  NativeBuffer,
  ptrFrom,
  readCString,
  waitReadable,
  Waker,
} from "../ffi/native.ts";

const P = "pointer" as const;
const U64 = "u64" as const;
const I32 = "i32" as const;
const U32 = "u32" as const;

const xlibSymbols = {
  XOpenDisplay: { parameters: ["buffer"], result: P },
  XCloseDisplay: { parameters: [P], result: I32 },
  XDefaultScreen: { parameters: [P], result: I32 },
  XRootWindow: { parameters: [P, I32], result: U64 },
  XDefaultVisual: { parameters: [P, I32], result: P },
  XDefaultDepth: { parameters: [P, I32], result: I32 },
  XDefaultGC: { parameters: [P, I32], result: P },
  XConnectionNumber: { parameters: [P], result: I32 },
  XCreateColormap: { parameters: [P, U64, P, I32], result: U64 },
  XFreeColormap: { parameters: [P, U64], result: I32 },
  XCreateWindow: {
    parameters: [P, U64, I32, I32, U32, U32, U32, I32, U32, P, U64, P],
    result: U64,
  },
  XDestroyWindow: { parameters: [P, U64], result: I32 },
  XMapWindow: { parameters: [P, U64], result: I32 },
  XMapRaised: { parameters: [P, U64], result: I32 },
  XUnmapWindow: { parameters: [P, U64], result: I32 },
  XRaiseWindow: { parameters: [P, U64], result: I32 },
  XIconifyWindow: { parameters: [P, U64, I32], result: I32 },
  XMoveWindow: { parameters: [P, U64, I32, I32], result: I32 },
  XResizeWindow: { parameters: [P, U64, U32, U32], result: I32 },
  XSetInputFocus: { parameters: [P, U64, I32, U64], result: I32 },
  XInternAtom: { parameters: [P, "buffer", I32], result: U64 },
  XSetWMProtocols: { parameters: [P, U64, "buffer", I32], result: I32 },
  XChangeProperty: {
    parameters: [P, U64, U64, U64, I32, I32, "buffer", I32],
    result: I32,
  },
  XGetWindowProperty: {
    parameters: [
      P,
      U64,
      U64,
      "i64",
      "i64",
      I32,
      U64,
      "buffer",
      "buffer",
      "buffer",
      "buffer",
      "buffer",
    ],
    result: I32,
  },
  XFree: { parameters: [P], result: I32 },
  XSetWMNormalHints: { parameters: [P, U64, P], result: "void" },
  XSetWMHints: { parameters: [P, U64, P], result: I32 },
  XSetClassHint: { parameters: [P, U64, P], result: I32 },
  XSendEvent: { parameters: [P, U64, I32, "i64", "buffer"], result: I32 },
  XPending: { parameters: [P], result: I32 },
  XNextEvent: { parameters: [P, "buffer"], result: I32 },
  XFlush: { parameters: [P], result: I32 },
  XSync: { parameters: [P, I32], result: I32 },
  XFilterEvent: { parameters: ["buffer", U64], result: I32 },
  XLookupString: {
    parameters: ["buffer", "buffer", I32, "buffer", P],
    result: I32,
  },
  XTranslateCoordinates: {
    parameters: [P, U64, U64, I32, I32, "buffer", "buffer", "buffer"],
    result: I32,
  },
  XCreateImage: {
    parameters: [P, P, U32, I32, I32, P, U32, U32, I32, I32],
    result: P,
  },
  XDestroyImage: { parameters: [P], result: I32 },
  XPutImage: {
    parameters: [P, U64, P, P, I32, I32, I32, I32, U32, U32],
    result: I32,
  },
  XCreateFontCursor: { parameters: [P, U32], result: U64 },
  XCreateBitmapFromData: {
    parameters: [P, U64, "buffer", U32, U32],
    result: U64,
  },
  XCreatePixmapCursor: {
    parameters: [P, U64, U64, "buffer", "buffer", U32, U32],
    result: U64,
  },
  XFreePixmap: { parameters: [P, U64], result: I32 },
  XFreeCursor: { parameters: [P, U64], result: I32 },
  XDefineCursor: { parameters: [P, U64, U64], result: I32 },
  XkbSetDetectableAutoRepeat: { parameters: [P, I32, "buffer"], result: I32 },
  XResourceManagerString: { parameters: [P], result: P },
  XSetLocaleModifiers: { parameters: ["buffer"], result: P },
  XSupportsLocale: { parameters: [], result: I32 },
  XOpenIM: { parameters: [P, P, P, P], result: P },
  XCloseIM: { parameters: [P], result: I32 },
  // Variadic: XCreateIC(im, XNInputStyle, style, XNClientWindow, w, XNFocusWindow, w, NULL)
  XCreateIC: {
    parameters: [P, "buffer", "i64", "buffer", U64, "buffer", U64, P],
    result: P,
  },
  XDestroyIC: { parameters: [P], result: "void" },
  XSetICFocus: { parameters: [P], result: "void" },
  XUnsetICFocus: { parameters: [P], result: "void" },
  Xutf8LookupString: {
    parameters: [P, "buffer", "buffer", I32, "buffer", "buffer"],
    result: I32,
  },
} as const;

type Xlib = Deno.DynamicLibrary<typeof xlibSymbols>["symbols"];

// --- Protocol constants (X.h / Xutil.h) -------------------------------------
const KeyPress = 2, KeyRelease = 3, ButtonPress = 4, ButtonRelease = 5;
const MotionNotify = 6, EnterNotify = 7, LeaveNotify = 8, FocusIn = 9;
const FocusOut = 10, Expose = 12, UnmapNotify = 18, MapNotify = 19;
const ConfigureNotify = 22, PropertyNotify = 28, ClientMessage = 33;
const NotifyGrab = 1, NotifyUngrab = 2;

const KeyPressMask = 1 << 0, KeyReleaseMask = 1 << 1;
const ButtonPressMask = 1 << 2, ButtonReleaseMask = 1 << 3;
const EnterWindowMask = 1 << 4, LeaveWindowMask = 1 << 5;
const PointerMotionMask = 1 << 6, ExposureMask = 1 << 15;
const VisibilityChangeMask = 1 << 16, StructureNotifyMask = 1 << 17;
const SubstructureNotifyMask = 1 << 19, SubstructureRedirectMask = 1 << 20;
const FocusChangeMask = 1 << 21, PropertyChangeMask = 1 << 22;

const CWBorderPixel = 1 << 3, CWEventMask = 1 << 11, CWColormap = 1 << 13;
const InputOutput = 1, AllocNone = 0, ZPixmap = 2;
const PropModeReplace = 0;
const XA_ATOM = 4n, XA_CARDINAL = 6n, XA_STRING = 31n;
const PMinSize = 1 << 4, PMaxSize = 1 << 5, PWinGravity = 1 << 9;
const StaticGravity = 10;
const StateHint = 1 << 1, NormalState = 1, IconicState = 3;
const RevertToParent = 2;
const XIMPreeditNothing = 0x0008n, XIMStatusNothing = 0x0400n;
const XBufferOverflow = -1, XLookupChars = 2, XLookupBoth = 4;

const _NET_WM_STATE_REMOVE = 0n, _NET_WM_STATE_ADD = 1n;

const SIZEOF_XEVENT = 192;

// X11 cursor font glyphs (cursorfont.h)
const CURSOR_SHAPES: Record<Exclude<CursorIcon, "hidden">, number> = {
  arrow: 68, // XC_left_ptr
  ibeam: 152, // XC_xterm
  crosshair: 34, // XC_crosshair
  hand: 60, // XC_hand2
  hresize: 108, // XC_sb_h_double_arrow
  vresize: 116, // XC_sb_v_double_arrow
};

function translateState(state: number): number {
  let mods = 0;
  if (state & 1) mods |= Mod.Shift; // ShiftMask
  if (state & 4) mods |= Mod.Control; // ControlMask
  if (state & 8) mods |= Mod.Alt; // Mod1Mask
  if (state & 64) mods |= Mod.Super; // Mod4Mask
  if (state & 2) mods |= Mod.CapsLock; // LockMask
  if (state & 16) mods |= Mod.NumLock; // Mod2Mask
  return mods;
}

class X11Window implements NativeWindow {
  readonly handle: bigint;
  #b: X11Backend;
  #sink: EventSink;
  #colormap: bigint;
  #ic: Deno.PointerValue = null;
  #width: number;
  #height: number;
  #x = 0;
  #y = 0;
  #focused = false;
  #maximized = false;
  #minimized = false;
  #fullscreen = false;
  #visible = false;
  /** Set on the first MapNotify; state changes before that are not reported. */
  #mapped = false;
  #resizable: boolean;
  #minSize?: [number, number];
  #maxSize?: [number, number];
  #cursorX = 0;
  #cursorY = 0;
  #keysDown = new Set<number>();
  #image: Deno.PointerValue = null;
  #imageData: NativeBuffer | null = null;
  #imageW = 0;
  #imageH = 0;

  constructor(b: X11Backend, config: WindowConfig, sink: EventSink) {
    this.#b = b;
    this.#sink = sink;
    this.#width = config.width;
    this.#height = config.height;
    this.#resizable = config.resizable;
    this.#minSize = config.minSize;
    this.#maxSize = config.maxSize;
    const x = b.x;
    const d = b.display;

    this.#colormap = x.XCreateColormap(d, b.root, b.visual, AllocNone);

    const wa = new NativeBuffer(112); // XSetWindowAttributes
    wa.view.setBigUint64(24, 0n, true); // border_pixel
    wa.view.setBigInt64(
      72,
      BigInt(
        StructureNotifyMask | KeyPressMask | KeyReleaseMask |
          PointerMotionMask | ButtonPressMask | ButtonReleaseMask |
          ExposureMask | FocusChangeMask | VisibilityChangeMask |
          EnterWindowMask | LeaveWindowMask | PropertyChangeMask,
      ),
      true,
    );
    wa.view.setBigUint64(96, this.#colormap, true);

    this.handle = x.XCreateWindow(
      d,
      b.root,
      0,
      0,
      config.width,
      config.height,
      0,
      b.depth,
      InputOutput,
      b.visual,
      BigInt(CWBorderPixel | CWColormap | CWEventMask),
      wa.ptr,
    );
    wa.free();
    if (!this.handle) throw new Error("X11: Failed to create window");

    // Declare the WM protocols supported by GLFW
    const protocols = new BigUint64Array([
      b.atom("WM_DELETE_WINDOW"),
      b.atom("_NET_WM_PING"),
    ]);
    x.XSetWMProtocols(d, this.handle, new Uint8Array(protocols.buffer), 2);

    // Declare our PID
    const pid = new BigInt64Array([BigInt(Deno.pid)]);
    x.XChangeProperty(
      d,
      this.handle,
      b.atom("_NET_WM_PID"),
      XA_CARDINAL,
      32,
      PropModeReplace,
      new Uint8Array(pid.buffer),
      1,
    );

    // Set ICCCM WM_HINTS property
    const hints = new NativeBuffer(56);
    hints.view.setBigInt64(0, BigInt(StateHint), true);
    hints.view.setInt32(12, NormalState, true);
    x.XSetWMHints(d, this.handle, hints.ptr);
    hints.free();

    // Set ICCCM WM_CLASS property
    const cls = new NativeBuffer(16);
    const name = new NativeBuffer(config.appId.length * 3 + 1);
    name.bytes.set(cstr(config.appId));
    cls.setPtr(0, name.ptr);
    cls.setPtr(8, name.ptr);
    x.XSetClassHint(d, this.handle, cls.ptr);
    cls.free();
    name.free();

    this.#updateNormalHints(this.#width, this.#height);
    if (!config.decorated) this.#setDecorated(false);
    if (config.floating) this.#setNetWmState("_NET_WM_STATE_ABOVE", true, true);
    if (config.maximized) {
      this.#setNetWmState(
        "_NET_WM_STATE_MAXIMIZED_VERT",
        true,
        true,
        "_NET_WM_STATE_MAXIMIZED_HORZ",
      );
    }
    if (config.fullscreen) {
      this.#setNetWmState("_NET_WM_STATE_FULLSCREEN", true, true);
    }

    this.setTitle(config.title);
    this.#createInputContext();

    if (config.visible) this.show();
    x.XFlush(d);
  }

  // --- helpers ---------------------------------------------------------------

  #createInputContext() {
    const b = this.#b;
    if (!b.im) return;
    const n1 = cstr("inputStyle"),
      n2 = cstr("clientWindow"),
      n3 = cstr("focusWindow");
    this.#ic = b.x.XCreateIC(
      b.im,
      n1,
      XIMPreeditNothing | XIMStatusNothing,
      n2,
      this.handle,
      n3,
      this.handle,
      null,
    );
  }

  #updateNormalHints(width: number, height: number) {
    const h = new NativeBuffer(80); // XSizeHints
    let flags = 0;
    if (!this.#fullscreen) {
      if (this.#resizable) {
        if (this.#minSize) {
          flags |= PMinSize;
          h.view.setInt32(24, this.#minSize[0], true);
          h.view.setInt32(28, this.#minSize[1], true);
        }
        if (this.#maxSize) {
          flags |= PMaxSize;
          h.view.setInt32(32, this.#maxSize[0], true);
          h.view.setInt32(36, this.#maxSize[1], true);
        }
      } else {
        flags |= PMinSize | PMaxSize;
        h.view.setInt32(24, width, true);
        h.view.setInt32(28, height, true);
        h.view.setInt32(32, width, true);
        h.view.setInt32(36, height, true);
      }
    }
    flags |= PWinGravity;
    h.view.setInt32(72, StaticGravity, true);
    h.view.setBigInt64(0, BigInt(flags), true);
    this.#b.x.XSetWMNormalHints(this.#b.display, this.handle, h.ptr);
    h.free();
  }

  #setDecorated(decorated: boolean) {
    // _MOTIF_WM_HINTS: flags, functions, decorations, input_mode, status
    const hints = new BigInt64Array([
      2n, /* MWM_HINTS_DECORATIONS */
      0n,
      decorated ? 1n : 0n,
      0n,
      0n,
    ]);
    const atom = this.#b.atom("_MOTIF_WM_HINTS");
    this.#b.x.XChangeProperty(
      this.#b.display,
      this.handle,
      atom,
      atom,
      32,
      PropModeReplace,
      new Uint8Array(hints.buffer),
      5,
    );
  }

  /** Changes _NET_WM_STATE either directly (unmapped) or via the WM. */
  #setNetWmState(
    state: string,
    enable: boolean,
    beforeMap = false,
    state2?: string,
  ) {
    const b = this.#b;
    const s1 = b.atom(state);
    const s2 = state2 ? b.atom(state2) : 0n;
    if (beforeMap) {
      const atoms = this.#getAtomList(b.atom("_NET_WM_STATE")).filter((a) =>
        a !== s1 && a !== s2
      );
      if (enable) {
        atoms.push(s1);
        if (s2) atoms.push(s2);
      }
      const arr = new BigUint64Array(atoms);
      b.x.XChangeProperty(
        b.display,
        this.handle,
        b.atom("_NET_WM_STATE"),
        XA_ATOM,
        32,
        PropModeReplace,
        new Uint8Array(arr.buffer),
        arr.length,
      );
    } else {
      b.sendEventToWM(this.handle, b.atom("_NET_WM_STATE"), [
        enable ? _NET_WM_STATE_ADD : _NET_WM_STATE_REMOVE,
        s1,
        s2,
        1n,
        0n,
      ]);
    }
  }

  #getAtomList(property: bigint): bigint[] {
    const r = this.#b.getProperty(this.handle, property, XA_ATOM);
    return r ? Array.from(new BigUint64Array(r.buffer, 0, r.count)) : [];
  }

  #queryState() {
    const b = this.#b;
    const states = this.#getAtomList(b.atom("_NET_WM_STATE"));
    const maximized = states.includes(b.atom("_NET_WM_STATE_MAXIMIZED_VERT")) &&
      states.includes(b.atom("_NET_WM_STATE_MAXIMIZED_HORZ"));
    this.#fullscreen = states.includes(b.atom("_NET_WM_STATE_FULLSCREEN"));
    if (maximized !== this.#maximized) {
      this.#maximized = maximized;
      if (this.#mapped) this.#sink({ type: EventType.Maximize, maximized });
    }
    const wmState = b.getProperty(
      this.handle,
      b.atom("WM_STATE"),
      b.atom("WM_STATE"),
    );
    if (wmState && wmState.count >= 1) {
      const minimized =
        Number(new BigInt64Array(wmState.buffer, 0, 1)[0]) === IconicState;
      if (minimized !== this.#minimized) {
        this.#minimized = minimized;
        if (this.#mapped) this.#sink({ type: EventType.Minimize, minimized });
      }
    }
  }

  // --- event handling (port of glfw processEvent) ----------------------------

  handleEvent(ev: DataView, raw: Uint8Array<ArrayBuffer>) {
    const b = this.#b;
    const type = ev.getInt32(0, true);
    switch (type) {
      case KeyPress:
      case KeyRelease: {
        const keycode = ev.getUint32(84, true);
        const scancode = keycode - 8;
        const key = EVDEV_TO_KEY[scancode] ?? Key.Unknown;
        const mods = translateState(ev.getUint32(80, true));
        if (type === KeyPress) {
          const repeat = this.#keysDown.has(keycode);
          this.#keysDown.add(keycode);
          this.#sink({
            type: EventType.KeyDown,
            key,
            code: keyName(key),
            scancode,
            mods,
            repeat,
          });
          const text = this.#lookupText(raw, mods);
          if (text) this.#sink({ type: EventType.TextInput, text });
        } else {
          this.#keysDown.delete(keycode);
          this.#sink({
            type: EventType.KeyUp,
            key,
            code: keyName(key),
            scancode,
            mods,
            repeat: false,
          });
        }
        break;
      }
      case ButtonPress:
      case ButtonRelease: {
        const button = ev.getUint32(84, true);
        const mods = translateState(ev.getUint32(80, true));
        const x = ev.getInt32(64, true), y = ev.getInt32(68, true);
        if (type === ButtonPress && button >= 4 && button <= 7) {
          // Modern X provides scroll events as mouse button presses
          const dx = button === 6 ? 1 : button === 7 ? -1 : 0;
          const dy = button === 4 ? 1 : button === 5 ? -1 : 0;
          this.#sink({ type: EventType.Wheel, deltaX: dx, deltaY: dy });
          break;
        }
        if (button >= 4 && button <= 7) break;
        let mb: MouseButton;
        if (button === 1) mb = MouseButton.Left;
        else if (button === 2) mb = MouseButton.Middle;
        else if (button === 3) mb = MouseButton.Right;
        else mb = (button - 8 + MouseButton.Back) as MouseButton; // 8 = back, 9 = forward
        this.#sink({
          type: type === ButtonPress ? EventType.MouseDown : EventType.MouseUp,
          button: mb,
          x,
          y,
          mods,
        });
        break;
      }
      case MotionNotify: {
        const x = ev.getInt32(64, true), y = ev.getInt32(68, true);
        if (x !== this.#cursorX || y !== this.#cursorY) {
          this.#cursorX = x;
          this.#cursorY = y;
          this.#sink({ type: EventType.MouseMove, x, y });
        }
        break;
      }
      case EnterNotify:
        this.#cursorX = ev.getInt32(64, true);
        this.#cursorY = ev.getInt32(68, true);
        this.#sink({ type: EventType.MouseEnter });
        break;
      case LeaveNotify:
        this.#sink({ type: EventType.MouseLeave });
        break;
      case FocusIn:
      case FocusOut: {
        const mode = ev.getInt32(40, true);
        // Ignore focus events from popup indicator windows, window menu key
        // chords and window dragging
        if (mode === NotifyGrab || mode === NotifyUngrab) break;
        const focused = type === FocusIn;
        if (this.#ic) {
          (focused ? b.x.XSetICFocus : b.x.XUnsetICFocus)(this.#ic);
        }
        if (focused !== this.#focused) {
          this.#focused = focused;
          if (!focused) this.#keysDown.clear();
          this.#sink({ type: focused ? EventType.Focus : EventType.Blur });
        }
        break;
      }
      case Expose:
        if (ev.getInt32(56, true) === 0) {
          this.#sink({ type: EventType.Refresh });
        }
        break;
      case MapNotify:
        this.#visible = true;
        this.#mapped = true;
        break;
      case UnmapNotify:
        this.#visible = false;
        break;
      case ConfigureNotify: {
        const width = ev.getInt32(56, true), height = ev.getInt32(60, true);
        if (width !== this.#width || height !== this.#height) {
          this.#width = width;
          this.#height = height;
          this.#sink({
            type: EventType.Resize,
            width,
            height,
            framebufferWidth: width,
            framebufferHeight: height,
          });
        }
        let xpos = ev.getInt32(48, true), ypos = ev.getInt32(52, true);
        // NOTE: ConfigureNotify events from the server are in local
        //       coordinates, so if we are reparented we need to translate
        //       the position into root (screen) coordinates
        if (!ev.getInt32(16, true)) {
          const out = b.translateToRoot(this.handle);
          xpos = out.x;
          ypos = out.y;
        }
        if (xpos !== this.#x || ypos !== this.#y) {
          this.#x = xpos;
          this.#y = ypos;
          this.#sink({ type: EventType.Move, x: xpos, y: ypos });
        }
        break;
      }
      case ClientMessage: {
        const msgType = ev.getBigUint64(40, true);
        if (msgType !== b.atom("WM_PROTOCOLS")) break;
        const protocol = ev.getBigUint64(56, true);
        if (protocol === b.atom("WM_DELETE_WINDOW")) {
          // The window manager was asked to close the window, for
          // example by the user pressing a 'close' window decoration
          // button
          this.#sink({ type: EventType.Close });
        } else if (protocol === b.atom("_NET_WM_PING")) {
          // The window manager is pinging the application to ensure
          // it's still responding to events
          ev.setBigUint64(32, b.root, true);
          b.x.XSendEvent(
            b.display,
            b.root,
            0,
            BigInt(SubstructureNotifyMask | SubstructureRedirectMask),
            raw,
          );
        }
        break;
      }
      case PropertyNotify: {
        // PropertyNewValue only
        if (ev.getInt32(56, true) !== 0) break;
        const atom = ev.getBigUint64(40, true);
        if (atom === b.atom("WM_STATE") || atom === b.atom("_NET_WM_STATE")) {
          this.#queryState();
        }
        break;
      }
    }
  }

  #lookupText(raw: Uint8Array<ArrayBuffer>, mods: number): string | null {
    const x = this.#b.x;
    if (this.#ic) {
      const buf = new Uint8Array(100);
      const status = new Int32Array(1);
      const keysym = new BigUint64Array(1);
      let count = x.Xutf8LookupString(
        this.#ic,
        raw,
        buf,
        buf.length - 1,
        new Uint8Array(keysym.buffer),
        new Uint8Array(status.buffer),
      );
      let bytes = buf;
      if (status[0] === XBufferOverflow) {
        bytes = new Uint8Array(count + 1);
        count = x.Xutf8LookupString(
          this.#ic,
          raw,
          bytes,
          count,
          new Uint8Array(keysym.buffer),
          new Uint8Array(status.buffer),
        );
      }
      if (status[0] === XLookupChars || status[0] === XLookupBoth) {
        const text = new TextDecoder().decode(bytes.subarray(0, count));
        let out = "";
        for (const ch of text) {
          const t = textFor(ch.codePointAt(0)!, mods);
          if (t) out += t;
        }
        return out || null;
      }
      return null;
    }
    const keysym = new BigUint64Array(1);
    x.XLookupString(
      raw,
      new Uint8Array(4),
      4,
      new Uint8Array(keysym.buffer),
      null,
    );
    return textFor(keysymToCodepoint(Number(keysym[0])), mods);
  }

  // --- NativeWindow ----------------------------------------------------------

  get size() {
    return { width: this.#width, height: this.#height };
  }
  get framebufferSize() {
    return this.size;
  }
  get scale() {
    return 1;
  }
  get focused() {
    return this.#focused;
  }
  get maximized() {
    return this.#maximized;
  }
  get minimized() {
    return this.#minimized;
  }
  get fullscreen() {
    return this.#fullscreen;
  }
  get visible() {
    return this.#visible;
  }
  get position() {
    return { x: this.#x, y: this.#y };
  }
  get cursorPos() {
    return { x: this.#cursorX, y: this.#cursorY };
  }

  setTitle(title: string) {
    const b = this.#b;
    const bytes = cstr(title);
    const utf8 = b.atom("UTF8_STRING");
    for (const prop of ["_NET_WM_NAME", "_NET_WM_ICON_NAME"]) {
      b.x.XChangeProperty(
        b.display,
        this.handle,
        b.atom(prop),
        utf8,
        8,
        PropModeReplace,
        bytes,
        bytes.length - 1,
      );
    }
    b.x.XChangeProperty(
      b.display,
      this.handle,
      b.atom("WM_NAME"),
      XA_STRING,
      8,
      PropModeReplace,
      bytes,
      bytes.length - 1,
    );
    b.x.XFlush(b.display);
  }

  setSize(width: number, height: number) {
    if (!this.#resizable) this.#updateNormalHints(width, height);
    this.#b.x.XResizeWindow(this.#b.display, this.handle, width, height);
    this.#b.x.XFlush(this.#b.display);
  }

  setPosition(x: number, y: number) {
    this.#b.x.XMoveWindow(this.#b.display, this.handle, x, y);
    this.#b.x.XFlush(this.#b.display);
  }

  setSizeLimits(min?: [number, number], max?: [number, number]) {
    this.#minSize = min;
    this.#maxSize = max;
    this.#updateNormalHints(this.#width, this.#height);
    this.#b.x.XFlush(this.#b.display);
  }

  setResizable(resizable: boolean) {
    this.#resizable = resizable;
    this.#updateNormalHints(this.#width, this.#height);
    this.#b.x.XFlush(this.#b.display);
  }

  setMaximized(maximized: boolean) {
    if (this.#minimized && maximized) this.show();
    this.#setNetWmState(
      "_NET_WM_STATE_MAXIMIZED_VERT",
      maximized,
      !this.#visible,
      "_NET_WM_STATE_MAXIMIZED_HORZ",
    );
    this.#b.x.XFlush(this.#b.display);
  }

  setMinimized() {
    this.#b.x.XIconifyWindow(this.#b.display, this.handle, this.#b.screen);
    this.#b.x.XFlush(this.#b.display);
  }

  setFullscreen(fullscreen: boolean) {
    this.#fullscreen = fullscreen;
    this.#updateNormalHints(this.#width, this.#height);
    this.#setNetWmState("_NET_WM_STATE_FULLSCREEN", fullscreen, !this.#visible);
    this.#b.x.XFlush(this.#b.display);
  }

  show() {
    this.#b.x.XMapWindow(this.#b.display, this.handle);
    this.#b.x.XFlush(this.#b.display);
  }

  hide() {
    this.#b.x.XUnmapWindow(this.#b.display, this.handle);
    this.#b.x.XFlush(this.#b.display);
  }

  focus() {
    const b = this.#b;
    b.sendEventToWM(this.handle, b.atom("_NET_ACTIVE_WINDOW"), [
      1n,
      0n,
      0n,
      0n,
      0n,
    ]);
    b.x.XRaiseWindow(b.display, this.handle);
    if (this.#visible) {
      b.x.XSetInputFocus(b.display, this.handle, RevertToParent, 0n);
    }
    b.x.XFlush(b.display);
  }

  setCursor(icon: CursorIcon) {
    const b = this.#b;
    const c = b.cursor(icon);
    b.x.XDefineCursor(b.display, this.handle, c);
    b.x.XFlush(b.display);
  }

  present(pixels: Uint32Array, width: number, height: number) {
    const b = this.#b;
    if (width <= 0 || height <= 0) return;
    if (!this.#image || this.#imageW !== width || this.#imageH !== height) {
      this.#destroyImage();
      this.#imageData = new NativeBuffer(width * height * 4);
      this.#image = b.x.XCreateImage(
        b.display,
        b.visual,
        b.depth,
        ZPixmap,
        0,
        this.#imageData.ptr,
        width,
        height,
        32,
        0,
      );
      this.#imageW = width;
      this.#imageH = height;
    }
    new Uint32Array(this.#imageData!.bytes.buffer, 0, width * height).set(
      pixels.subarray(0, width * height),
    );
    b.x.XPutImage(
      b.display,
      this.handle,
      b.gc,
      this.#image,
      0,
      0,
      0,
      0,
      width,
      height,
    );
    b.x.XFlush(b.display);
  }

  #destroyImage() {
    if (this.#image) {
      // Detach our buffer (XImage.data) so XDestroyImage does not free() it
      const view = new DataView(
        Deno.UnsafePointerView.getArrayBuffer(this.#image, 24),
      );
      view.setBigUint64(16, 0n, true);
      this.#b.x.XDestroyImage(this.#image);
      this.#image = null;
    }
    this.#imageData?.free();
    this.#imageData = null;
  }

  rawHandles() {
    return {
      system: "x11" as const,
      windowHandle: ptrFrom(this.handle),
      displayHandle: this.#b.display,
    };
  }

  retainDisplay() {
    this.#b.retainDisplay();
  }

  destroy() {
    const b = this.#b;
    this.#destroyImage();
    if (this.#ic) b.x.XDestroyIC(this.#ic);
    this.#ic = null;
    b.x.XUnmapWindow(b.display, this.handle);
    b.x.XDestroyWindow(b.display, this.handle);
    b.x.XFreeColormap(b.display, this.#colormap);
    b.x.XFlush(b.display);
    b.windows.delete(this.handle);
  }
}

export class X11Backend implements Backend {
  readonly name = "x11" as const;
  readonly x: Xlib;
  readonly display: Deno.PointerObject;
  readonly screen: number;
  readonly root: bigint;
  readonly visual: Deno.PointerValue;
  readonly depth: number;
  readonly gc: Deno.PointerValue;
  readonly im: Deno.PointerValue = null;
  readonly windows = new Map<bigint, X11Window>();
  #lib: Deno.DynamicLibrary<typeof xlibSymbols>;
  #atoms = new Map<string, bigint>();
  #cursors = new Map<CursorIcon, bigint>();
  #event = new Uint8Array(SIZEOF_XEVENT);
  #eventView = new DataView(this.#event.buffer);
  #fd: number;
  #waker = new Waker();
  #displayRetained = false;

  constructor() {
    this.#lib = Deno.dlopen("libX11.so.6", xlibSymbols);
    this.x = this.#lib.symbols;
    const display = this.x.XOpenDisplay(cstr(Deno.env.get("DISPLAY") ?? ""));
    if (!display) {
      this.#lib.close();
      throw new Error("X11: Failed to open display");
    }
    this.display = display;
    this.screen = this.x.XDefaultScreen(display);
    this.root = this.x.XRootWindow(display, this.screen);
    this.visual = this.x.XDefaultVisual(display, this.screen);
    this.depth = this.x.XDefaultDepth(display, this.screen);
    this.gc = this.x.XDefaultGC(display, this.screen);
    this.#fd = this.x.XConnectionNumber(display);

    // Enable detectable autorepeat so we get KeyPress repeats without
    // synthetic KeyRelease events in between (see x11_init.c)
    this.x.XkbSetDetectableAutoRepeat(display, 1, new Uint8Array(4));

    // Input method for text input. Only used if the locale is supported.
    if (this.x.XSupportsLocale()) {
      this.x.XSetLocaleModifiers(cstr(""));
      this.im = this.x.XOpenIM(display, null, null, null);
    }
  }

  atom(name: string): bigint {
    let a = this.#atoms.get(name);
    if (a === undefined) {
      a = this.x.XInternAtom(this.display, cstr(name), 0);
      this.#atoms.set(name, a);
    }
    return a;
  }

  cursor(icon: CursorIcon): bigint {
    let c = this.#cursors.get(icon);
    if (c !== undefined) return c;
    if (icon === "hidden") {
      const data = new Uint8Array(8);
      const pix = this.x.XCreateBitmapFromData(
        this.display,
        this.root,
        data,
        1,
        1,
      );
      const color = new Uint8Array(16);
      c = this.x.XCreatePixmapCursor(
        this.display,
        pix,
        pix,
        color,
        color,
        0,
        0,
      );
      this.x.XFreePixmap(this.display, pix);
    } else {
      c = this.x.XCreateFontCursor(this.display, CURSOR_SHAPES[icon]);
    }
    this.#cursors.set(icon, c);
    return c;
  }

  getProperty(
    window: bigint,
    property: bigint,
    type: bigint,
  ): { buffer: ArrayBuffer; count: number } | null {
    const actualType = new BigUint64Array(1);
    const actualFormat = new Int32Array(1);
    const nitems = new BigUint64Array(1);
    const after = new BigUint64Array(1);
    const value = new BigUint64Array(1);
    this.x.XGetWindowProperty(
      this.display,
      window,
      property,
      0n,
      0x7fffffffn,
      0,
      type,
      new Uint8Array(actualType.buffer),
      new Uint8Array(actualFormat.buffer),
      new Uint8Array(nitems.buffer),
      new Uint8Array(after.buffer),
      new Uint8Array(value.buffer),
    );
    const p = ptrFrom(value[0]);
    if (!p) return null;
    const count = Number(nitems[0]);
    // Format 32 data is returned as an array of longs
    const size = actualFormat[0] === 32
      ? count * 8
      : actualFormat[0] === 16
      ? count * 2
      : count;
    const buffer = Deno.UnsafePointerView.getArrayBuffer(p, Math.max(size, 1))
      .slice(0);
    this.x.XFree(p);
    return { buffer, count };
  }

  sendEventToWM(window: bigint, type: bigint, data: bigint[]) {
    const ev = new Uint8Array(SIZEOF_XEVENT);
    const v = new DataView(ev.buffer);
    v.setInt32(0, ClientMessage, true);
    v.setInt32(16, 1, true); // send_event
    v.setBigUint64(32, window, true);
    v.setBigUint64(40, type, true);
    v.setInt32(48, 32, true);
    data.forEach((d, i) => v.setBigInt64(56 + i * 8, d, true));
    this.x.XSendEvent(
      this.display,
      this.root,
      0,
      BigInt(SubstructureNotifyMask | SubstructureRedirectMask),
      ev,
    );
  }

  translateToRoot(window: bigint): { x: number; y: number } {
    const x = new Int32Array(1), y = new Int32Array(1);
    const child = new BigUint64Array(1);
    this.x.XTranslateCoordinates(
      this.display,
      window,
      this.root,
      0,
      0,
      new Uint8Array(x.buffer),
      new Uint8Array(y.buffer),
      new Uint8Array(child.buffer),
    );
    return { x: x[0], y: y[0] };
  }

  /** Content scale derived from Xft.dpi, like glfw's _glfwGetSystemContentScaleX11. */
  contentScale(): number {
    const rms = readCString(this.x.XResourceManagerString(this.display));
    const m = rms?.match(/^Xft\.dpi:\s*([\d.]+)/m);
    return m ? parseFloat(m[1]) / 96 : 1;
  }

  createWindow(config: WindowConfig, sink: EventSink): NativeWindow {
    const w = new X11Window(this, config, sink);
    this.windows.set(w.handle, w);
    return w;
  }

  pollEvents() {
    const x = this.x;
    while (x.XPending(this.display) > 0) {
      x.XNextEvent(this.display, this.#event);
      // Let the input method see the event first
      if (x.XFilterEvent(this.#event, 0n)) continue;
      const window = this.#eventView.getBigUint64(32, true);
      const type = this.#eventView.getInt32(0, true);
      const target = this.windows.get(
        type === ConfigureNotify
          ? this.#eventView.getBigUint64(40, true)
          : window,
      );
      target?.handleEvent(this.#eventView, this.#event);
    }
    x.XFlush(this.display);
  }

  async waitEvents(timeoutMs: number) {
    this.pollEvents();
    if (!isReadable(this.#fd)) {
      const [, woke] = await waitReadable(
        [this.#fd, this.#waker.fd],
        timeoutMs,
      );
      if (woke) this.#waker.drain();
    }
    this.pollEvents();
  }

  postEmptyEvent() {
    this.#waker.wake();
  }

  terminate() {
    for (const w of [...this.windows.values()]) w.destroy();
    for (const c of this.#cursors.values()) this.x.XFreeCursor(this.display, c);
    if (this.im) this.x.XCloseIM(this.im);
    // The Vulkan driver still references the X display when the process
    // exits, so it must not be closed if a GPU surface was handed out.
    if (!this.#displayRetained) this.x.XCloseDisplay(this.display);
    this.#waker.close();
    if (!this.#displayRetained) this.#lib.close();
  }

  /** Keeps the X display alive after terminate(), for GPU surfaces. */
  retainDisplay() {
    this.#displayRetained = true;
  }
}
