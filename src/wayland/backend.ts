/**
 * Wayland backend. Ported from glfw/src/wl_init.c and glfw/src/wl_window.c.
 *
 * - Window management through xdg-shell.
 * - Decorations: server side via xdg-decoration when the compositor supports
 *   it; otherwise libdecor (with its GTK plugin) when available, like GLFW;
 *   otherwise client side "fallback" decorations drawn from subsurfaces.
 * - Software presentation through wl_shm buffers, paced by frame callbacks.
 * - Keyboard via libxkbcommon, cursors via libwayland-cursor.
 */
import type {
  Backend,
  CursorIcon,
  EventSink,
  NativeWindow,
  WindowConfig,
} from "../backend.ts";
import { EventType, keyName, MouseButton } from "../events.ts";
import { EVDEV_TO_KEY, Key } from "../keys_generated.ts";
import { textFor, XkbKeymap } from "../xkb.ts";
import {
  cstr,
  isReadable,
  libc,
  MAP_PRIVATE,
  MAP_SHARED,
  MFD_CLOEXEC,
  PROT_READ,
  PROT_WRITE,
  waitReadable,
  Waker,
} from "../ffi/native.ts";
import { type Arg, Connection, iface, type Proxy } from "./client.ts";
import {
  Libdecor,
  LIBDECOR_ACTION_RESIZE,
  LIBDECOR_WINDOW_STATE_ACTIVE,
  LIBDECOR_WINDOW_STATE_FULLSCREEN,
  LIBDECOR_WINDOW_STATE_MAXIMIZED,
  libdecorAvailable,
} from "./libdecor.ts";

// Fallback decoration metrics (logical units), cf. GLFW_BORDER_SIZE /
// GLFW_CAPTION_HEIGHT in wl_window.c (caption made taller for buttons).
const BORDER = 4;
const CAPTION = 30;
const BUTTON_W = 34;

const WL_SHM_FORMAT_XRGB8888 = 1;
const WL_SHM_FORMAT_ARGB8888 = 0;
const WL_SEAT_CAPABILITY_POINTER = 1;
const WL_SEAT_CAPABILITY_KEYBOARD = 2;
const WL_KEYBOARD_KEYMAP_FORMAT_XKB_V1 = 1;
const WL_POINTER_AXIS_VERTICAL_SCROLL = 0;
const XDG_TOPLEVEL_STATE_MAXIMIZED = 1;
const XDG_TOPLEVEL_STATE_FULLSCREEN = 2;
const XDG_TOPLEVEL_STATE_ACTIVATED = 4;
const ZXDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE = 1;
const ZXDG_TOPLEVEL_DECORATION_V1_MODE_SERVER_SIDE = 2;
const BTN_LEFT = 0x110;
const BTN_RIGHT = 0x111;
const BTN_MIDDLE = 0x112;

const enum Edge {
  None = 0,
  Top = 1,
  Bottom = 2,
  Left = 4,
  TopLeft = 5,
  BottomLeft = 6,
  Right = 8,
  TopRight = 9,
  BottomRight = 10,
}

// --- libwayland-cursor -------------------------------------------------------

const cursorLib = (() => {
  try {
    return Deno.dlopen(
      "libwayland-cursor.so.0",
      {
        wl_cursor_theme_load: {
          parameters: ["buffer", "i32", "pointer"],
          result: "pointer",
        },
        wl_cursor_theme_destroy: { parameters: ["pointer"], result: "void" },
        wl_cursor_theme_get_cursor: {
          parameters: ["pointer", "buffer"],
          result: "pointer",
        },
        wl_cursor_image_get_buffer: {
          parameters: ["pointer"],
          result: "pointer",
        },
      } as const,
    ).symbols;
  } catch {
    return null;
  }
})();

const CURSOR_NAMES: Record<string, string[]> = {
  arrow: ["default", "left_ptr"],
  ibeam: ["text", "xterm"],
  crosshair: ["crosshair", "cross"],
  hand: ["pointer", "hand2"],
  hresize: ["ew-resize", "sb_h_double_arrow"],
  vresize: ["ns-resize", "sb_v_double_arrow"],
  [Edge.Top]: ["n-resize", "top_side"],
  [Edge.Bottom]: ["s-resize", "bottom_side"],
  [Edge.Left]: ["w-resize", "left_side"],
  [Edge.Right]: ["e-resize", "right_side"],
  [Edge.TopLeft]: ["nw-resize", "top_left_corner"],
  [Edge.TopRight]: ["ne-resize", "top_right_corner"],
  [Edge.BottomLeft]: ["sw-resize", "bottom_left_corner"],
  [Edge.BottomRight]: ["se-resize", "bottom_right_corner"],
};

// --- Shared memory buffers -----------------------------------------------------

/**
 * One memfd + mmap shared with the compositor through a single wl_shm_pool.
 * Buffers are carved out of it by offset; the space of a released buffer is
 * recycled. This avoids a memfd/ftruncate/mmap/munmap cycle for every new
 * window size while resizing.
 */
const MAX_SHM_POOL_SIZE = 0x7ffffff0;

class ShmPool {
  readonly shm: Proxy;
  readonly fd: number;
  #ptr: Deno.PointerObject | null = null;
  #pixels = new Uint32Array(0);
  #mappings: { ptr: Deno.PointerObject; size: number }[] = [];
  #pool: Proxy | null = null;
  #capacity = 0;
  #used = 0;
  #free: { offset: number; size: number }[] = [];

  constructor(shm: Proxy) {
    this.shm = shm;
    this.fd = libc.symbols.memfd_create(cstr("mullion-shm"), MFD_CLOEXEC);
    if (this.fd < 0) throw new Error("Wayland: memfd_create failed");
    this.#grow(1 << 20);
    this.#pool = shm.request("create_pool", [this.fd, this.#capacity])!;
  }

  #grow(minCapacity: number) {
    let cap = Math.max(this.#capacity, 1 << 16);
    if (minCapacity > MAX_SHM_POOL_SIZE) {
      throw new RangeError(
        "Wayland: shared memory pool exceeds protocol size limit",
      );
    }
    while (cap < minCapacity) cap = Math.min(cap * 2, MAX_SHM_POOL_SIZE);
    if (libc.symbols.ftruncate(this.fd, BigInt(cap)) < 0) {
      throw new Error("Wayland: ftruncate failed");
    }
    const ptr = libc.symbols.mmap(
      null,
      BigInt(cap),
      PROT_READ | PROT_WRITE,
      MAP_SHARED,
      this.fd,
      0n,
    );
    if (!ptr || Deno.UnsafePointer.value(ptr) === -1n) {
      throw new Error("Wayland: mmap failed");
    }
    // Keep previous mappings alive: existing Uint32Array views point into them.
    this.#mappings.push({ ptr: ptr as Deno.PointerObject, size: cap });
    this.#ptr = ptr as Deno.PointerObject;
    this.#pixels = new Uint32Array(
      Deno.UnsafePointerView.getArrayBuffer(this.#ptr, cap),
    );
    this.#capacity = cap;
    this.#pool?.request("resize", [cap]);
  }

  get pixels(): Uint32Array {
    return this.#pixels;
  }

  createBuffer(
    offset: number,
    width: number,
    height: number,
    stride: number,
    format: number,
  ): Proxy {
    return this.#pool!.request("create_buffer", [
      offset,
      width,
      height,
      stride,
      format,
    ])!;
  }

  /** Reserves `size` bytes (16-byte aligned), growing the pool if needed. */
  alloc(size: number): number {
    size = Math.ceil(size / 16) * 16;
    for (let i = 0; i < this.#free.length; i++) {
      const f = this.#free[i];
      if (f.size >= size) {
        const offset = f.offset;
        if (f.size - size >= 16) {
          f.offset += size;
          f.size -= size;
        } else {
          this.#free.splice(i, 1);
        }
        return offset;
      }
    }
    if (this.#used + size > this.#capacity) {
      this.#grow(this.#used + size);
    }
    const offset = this.#used;
    this.#used += size;
    return offset;
  }

  free(offset: number, size: number) {
    size = Math.ceil(size / 16) * 16;
    this.#free.push({ offset, size });
    this.#free.sort((a, b) => a.offset - b.offset);
    const merged: { offset: number; size: number }[] = [];
    for (const f of this.#free) {
      const last = merged[merged.length - 1];
      if (last && last.offset + last.size === f.offset) last.size += f.size;
      else merged.push({ ...f });
    }
    const tail = merged.at(-1);
    if (tail && tail.offset + tail.size === this.#used) {
      this.#used = tail.offset;
      merged.pop();
    }
    this.#free = merged;
  }

  destroy() {
    this.#pool?.request("destroy");
    libc.symbols.close(this.fd);
    for (const m of this.#mappings) {
      libc.symbols.munmap(m.ptr, BigInt(m.size));
    }
    this.#mappings = [];
    this.#ptr = null;
  }
}

class ShmBuffer {
  readonly buffer: Proxy;
  readonly pixels: Uint32Array;
  readonly width: number;
  readonly height: number;
  busy = false;
  /** Destroy the buffer as soon as the compositor releases it. */
  retire = false;
  #shmPool: ShmPool;
  #offset: number;
  #size: number;

  constructor(pool: ShmPool, width: number, height: number, format: number) {
    this.#shmPool = pool;
    this.width = width;
    this.height = height;
    const stride = width * 4;
    this.#size = stride * height;
    this.#offset = pool.alloc(this.#size);
    // pool.pixels covers the whole mapping; slice by offset
    this.pixels = pool.pixels.subarray(
      this.#offset >>> 2,
      (this.#offset + width * height * 4) >>> 2,
    );
    this.buffer = pool.createBuffer(
      this.#offset,
      width,
      height,
      stride,
      format,
    );
    this.buffer.on({
      release: () => {
        this.busy = false;
        if (this.retire) this.destroy();
      },
    });
  }

  destroy() {
    if (this.buffer.destroyed) return;
    this.buffer.request("destroy");
    this.#shmPool.free(this.#offset, this.#size);
  }
}

/**
 * Buffers of a surface, carved from one shared ShmPool.
 *
 * Buffers are reused when their size comes back (resizing tends to
 * oscillate while dragging a window edge). Busy buffers of a stale size are
 * retired as soon as the compositor releases them; idle stale buffers are
 * kept up to {@link BufferPool.MAX_RETAINED} so they can be reused later.
 */
class BufferPool {
  #buffers: ShmBuffer[] = [];
  static MAX_RETAINED = 8;

  constructor(private shmPool: ShmPool, private format: number) {}

  acquire(width: number, height: number): ShmBuffer {
    this.#buffers = this.#buffers.filter((b) => !b.buffer.destroyed || b.busy);
    let buf = this.#buffers.find((b) =>
      !b.busy && !b.retire && b.width === width && b.height === height
    );
    if (!buf) {
      // Outdated buffers: retire busy ones, drop idle ones beyond the cap.
      let idleStale = 0;
      for (const b of this.#buffers) {
        if (b.width === width && b.height === height) continue;
        if (b.busy) {
          b.retire = true;
        } else {
          idleStale++;
        }
      }
      for (const b of this.#buffers) {
        if (idleStale <= BufferPool.MAX_RETAINED) break;
        if (!b.busy && (b.width !== width || b.height !== height)) {
          b.destroy();
          idleStale--;
        }
      }
      buf = new ShmBuffer(this.shmPool, width, height, this.format);
      this.#buffers.push(buf);
    }
    buf.retire = false;
    buf.busy = true;
    return buf;
  }

  destroy() {
    for (const b of this.#buffers) b.destroy();
    this.#buffers = [];
  }
}

// --- Fallback decorations ----------------------------------------------------

interface DecorationPart {
  surface: Proxy;
  subsurface: Proxy;
  pool: BufferPool;
}

type Hover = "close" | "maximize" | "minimize" | null;

function fill(
  px: Uint32Array,
  stride: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  color: number,
) {
  const height = px.length / stride;
  for (let y = Math.max(0, y0); y < Math.min(height, y0 + h); y++) {
    const row = y * stride;
    px.fill(color, row + Math.max(0, x0), row + Math.min(stride, x0 + w));
  }
}

// --- Window ------------------------------------------------------------------

class WaylandWindow implements NativeWindow {
  readonly surface: Proxy;
  #b: WaylandBackend;
  #sink: EventSink;
  #xdgSurface: Proxy | null = null;
  #toplevel: Proxy | null = null;
  #decoration: Proxy | null = null;
  #decorationMode = 0;
  #fallback:
    | Record<"top" | "left" | "right" | "bottom", DecorationPart>
    | null = null;
  #wantDecorations: boolean;
  /** libdecor frame when libdecor draws the decorations, else null. */
  #libdecorFrame: Deno.PointerObject | null = null;
  /** libdecor's xdg_surface, used to ack configures on the fast resize path. */
  #decoXdgSurface: Proxy | null = null;
  /** Content size the libdecor decorations still have to be redrawn for. */
  #decoPending: [number, number] | null = null;
  /** Top border (title bar) height in logical units, used for window geometry. */
  #decoTop = 0;
  /** Timestamp of the last libdecor decoration redraw (throttled to ~60Hz). */
  #decoLastFlush = 0;
  #scaleFramebuffer: boolean;
  #pendingDeco = {
    width: 0,
    height: 0,
    maximized: false,
    fullscreen: false,
    activated: false,
  };
  #pool: BufferPool;
  #width: number;
  #height: number;
  #scale = 1;
  #outputs = new Set<Proxy>();
  #pending = {
    width: 0,
    height: 0,
    maximized: false,
    fullscreen: false,
    activated: false,
  };
  #maximized = false;
  #fullscreen = false;
  #activated = false;
  #visible = false;
  #configured = false;
  #attached = false;
  #resizable: boolean;
  #minSize?: [number, number];
  #maxSize?: [number, number];
  #title: string;
  #hover: Hover = null;
  #pressed: Hover = null;
  #frameCallback: Proxy | null = null;
  #frameRequestedAt = 0;
  /**
   * Set when the compositor changes the window size/scale or asks for a
   * redraw (configure, damage). The next frame is then drawn at once instead
   * of waiting for the previous frame callback, so that a resize is
   * answered with a new buffer as soon as possible.
   */
  #redrawPending = false;
  focused = false;
  cursorX = 0;
  cursorY = 0;
  cursorIcon: CursorIcon = "arrow";

  constructor(b: WaylandBackend, config: WindowConfig, sink: EventSink) {
    this.#b = b;
    this.#sink = sink;
    this.#width = config.width;
    this.#height = config.height;
    this.#resizable = config.resizable;
    this.#minSize = config.minSize;
    this.#maxSize = config.maxSize;
    this.#title = config.title;
    this.#wantDecorations = config.decorated && !config.fullscreen;
    this.#scaleFramebuffer = config.scaleFramebuffer;
    this.#pool = new BufferPool(b.shmPool!, WL_SHM_FORMAT_XRGB8888);

    this.surface = b.compositor.request("create_surface")!;
    this.surface.data = this;
    this.surface.on({
      enter: (output) => {
        this.#outputs.add(output as Proxy);
        this.#updateScaleFromOutputs();
      },
      leave: (output) => {
        this.#outputs.delete(output as Proxy);
        this.#updateScaleFromOutputs();
      },
      preferred_buffer_scale: (scale) => this.#setScale(scale as number),
    });

    this.#createShellObjects(config);

    this.#updateSizeLimits();
    b.conn.flush();
    b.conn.roundtrip();
  }

  // --- shell objects (port of createShellObjects / createLibdecorFrame / createXdgShellObjects) ---

  #createShellObjects(config: WindowConfig) {
    const b = this.#b;
    if (b.libdecor) {
      const frame = b.libdecor.createFrame(this.surface, {
        configure: (_frame, configPtr) => this.#libdecorConfigure(configPtr),
        close: () => this.#sink({ type: EventType.Close }),
        commit: () => {
          this.surface.request("commit");
          this.#b.conn.flush();
        },
      });
      if (frame) {
        this.#libdecorFrame = frame;
        const d = b.libdecor.sym;
        if (config.appId) {
          d.libdecor_frame_set_app_id(frame, cstr(config.appId));
        }
        d.libdecor_frame_set_title(frame, cstr(config.title));
        if (config.resizable) {
          if (this.#minSize) {
            d.libdecor_frame_set_min_content_size(
              frame,
              this.#minSize[0],
              this.#minSize[1],
            );
          }
          if (this.#maxSize) {
            d.libdecor_frame_set_max_content_size(
              frame,
              this.#maxSize[0],
              this.#maxSize[1],
            );
          }
        } else {
          d.libdecor_frame_unset_capabilities(frame, LIBDECOR_ACTION_RESIZE);
          d.libdecor_frame_set_min_content_size(
            frame,
            config.width,
            config.height,
          );
          d.libdecor_frame_set_max_content_size(
            frame,
            config.width,
            config.height,
          );
        }
        if (config.fullscreen) {
          d.libdecor_frame_set_fullscreen(frame, null);
        } else if (config.maximized) {
          d.libdecor_frame_set_maximized(frame);
        }
        d.libdecor_frame_map(frame);
        // Roundtrip creates the xdg-shell objects and delivers the first configure
        b.conn.roundtrip();
        const xdg = d.libdecor_frame_get_xdg_surface(frame);
        if (xdg) this.#decoXdgSurface = b.conn.wrap(xdg, iface("xdg_surface"));
        return;
      }
    }
    this.#createXdgShellObjects(config);
  }

  #createXdgShellObjects(config: WindowConfig) {
    const b = this.#b;
    this.#xdgSurface = b.wmBase.request("get_xdg_surface", [this.surface])!;
    this.#xdgSurface!.on({
      configure: (serial) => this.#handleConfigure(serial as number),
    });
    this.#toplevel = this.#xdgSurface!.request("get_toplevel")!;
    this.#toplevel!.on({
      configure: (w, h, states) => {
        const s = new Uint32Array((states as Uint8Array).slice().buffer);
        this.#pending.maximized = s.includes(XDG_TOPLEVEL_STATE_MAXIMIZED);
        this.#pending.fullscreen = s.includes(XDG_TOPLEVEL_STATE_FULLSCREEN);
        this.#pending.activated = s.includes(XDG_TOPLEVEL_STATE_ACTIVATED);
        let width = w as number, height = h as number;
        if (width && height) {
          if (this.#fallback) {
            width = Math.max(0, width - BORDER * 2);
            height = Math.max(0, height - BORDER - CAPTION);
          }
        } else {
          width = this.#width;
          height = this.#height;
        }
        this.#pending.width = width;
        this.#pending.height = height;
      },
      close: () => this.#sink({ type: EventType.Close }),
    });
    this.#toplevel!.request("set_app_id", [config.appId]);
    this.#toplevel!.request("set_title", [config.title]);
    if (config.fullscreen) this.#toplevel!.request("set_fullscreen", [null]);
    else if (config.maximized) this.#toplevel!.request("set_maximized");

    if (b.decorationManager) {
      this.#decoration = b.decorationManager.request(
        "get_toplevel_decoration",
        [this.#toplevel],
      )!;
      this.#decoration.on({
        configure: (mode) => {
          this.#decorationMode = mode as number;
          if (mode === ZXDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE) {
            if (this.#wantDecorations) this.#createFallbackDecorations();
          } else this.#destroyFallbackDecorations();
        },
      });
      this.#decoration.request("set_mode", [
        config.decorated
          ? ZXDG_TOPLEVEL_DECORATION_V1_MODE_SERVER_SIDE
          : ZXDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE,
      ]);
    } else if (this.#wantDecorations) {
      this.#createFallbackDecorations();
    }

    this.#updateSizeLimits();
    this.surface.request("commit");
  }

  /** Port of libdecorFrameHandleConfigure. */
  #libdecorConfigure(config: Deno.PointerValue) {
    const frame = this.#libdecorFrame!;
    const d = this.#b.libdecor!.sym;
    const stateOut = new Int32Array(1);
    const hasState = d.libdecor_configuration_get_window_state(
      config,
      Deno.UnsafePointer.of(stateOut)!,
    ) === 1;
    if (hasState) {
      const st = stateOut[0];
      this.#pendingDeco.fullscreen =
        (st & LIBDECOR_WINDOW_STATE_FULLSCREEN) !== 0;
      this.#pendingDeco.activated = (st & LIBDECOR_WINDOW_STATE_ACTIVE) !== 0;
      this.#pendingDeco.maximized =
        (st & LIBDECOR_WINDOW_STATE_MAXIMIZED) !== 0;
    } else {
      this.#pendingDeco.fullscreen = this.#fullscreen;
      this.#pendingDeco.activated = this.#activated;
      this.#pendingDeco.maximized = this.#maximized;
    }

    const width = new Int32Array(1), height = new Int32Array(1);
    const hasSize = config !== null &&
      d.libdecor_configuration_get_content_size(
          config,
          frame,
          Deno.UnsafePointer.of(width)!,
          Deno.UnsafePointer.of(height)!,
        ) === 1;
    let w = hasSize ? width[0] : this.#width;
    let h = hasSize ? height[0] : this.#height;
    if (!w || !h || w <= 0 || h <= 0) {
      w = this.#width;
      h = this.#height;
    }

    // Fast path for an interactive resize: libdecor's plugins redraw the
    // whole decoration (title bar + shadow, several ms at scale 2) on every
    // libdecor_frame_commit. Instead of doing that synchronously for each
    // configure event, ack the configure right away and coalesce the
    // decoration redraw into the next presented frame.
    const stateChanged = this.#fullscreen !== this.#pendingDeco.fullscreen ||
      this.#maximized !== this.#pendingDeco.maximized ||
      this.#activated !== this.#pendingDeco.activated;
    const decoVisible = d.libdecor_frame_is_visible(frame) === 1;
    if (
      config !== null && this.#configured && this.#visible && !stateChanged &&
      this.#wantDecorations === decoVisible && this.#decoXdgSurface !== null
    ) {
      const serial = new Deno.UnsafePointerView(config).getUint32(0);
      this.#decoXdgSurface.request("ack_configure", [serial]);
      w = Math.max(w, 1);
      h = Math.max(h, 1);
      // Keep the compositor's window geometry in sync right away so the
      // window resizes smoothly; the decoration redraw (the expensive part)
      // is coalesced and done once per presented frame in #flushDeco().
      this.#decoXdgSurface.request("set_window_geometry", [
        0,
        -this.#decoTop,
        w,
        h + this.#decoTop,
      ]);
      this.#decoPending = [w, h];
      if (w !== this.#width || h !== this.#height) {
        this.#width = w;
        this.#height = h;
        this.#emitResize();
        this.#redrawPending = true;
        this.#sink({ type: EventType.Refresh });
      }
      return;
    }

    const state = d.libdecor_state_new(w, h);
    d.libdecor_frame_commit(frame, state, config);
    d.libdecor_state_free(state);
    this.#decoPending = null;
    this.#measureDecoToplevel();

    // NOTE: Frame visibility must only be set after a frame state has been committed
    const visible = d.libdecor_frame_is_visible(frame) === 1;
    if (this.#wantDecorations !== visible) {
      d.libdecor_frame_set_visibility(frame, this.#wantDecorations ? 1 : 0);
    }

    const activated = this.#pendingDeco.activated;
    if (this.#activated !== activated) {
      this.#activated = activated;
    }
    if (this.#maximized !== this.#pendingDeco.maximized) {
      this.#maximized = this.#pendingDeco.maximized;
      this.#sink({ type: EventType.Maximize, maximized: this.#maximized });
    }
    this.#fullscreen = this.#pendingDeco.fullscreen;

    w = Math.max(w, 1);
    h = Math.max(h, 1);
    let damaged = false;
    if (w !== this.#width || h !== this.#height) {
      this.#width = w;
      this.#height = h;
      this.#emitResize();
      damaged = true;
    }
    if (!this.#visible) {
      this.#visible = true;
      this.#configured = true;
      damaged = true;
    }
    if (damaged) {
      this.#redrawPending = true;
      if (!this.#attached) this.#presentBlank();
      this.#sink({ type: EventType.Refresh });
    } else {
      this.surface.request("commit");
      this.#b.conn.flush();
    }
  }

  // --- scale ------------------------------------------------------------------

  /**
   * Scale applied to buffers and reported to the application: the output
   * scale when the framebuffer is scaled (HiDPI), otherwise 1.
   */
  get #effectiveScale(): number {
    return this.#scaleFramebuffer ? this.#scale : 1;
  }

  #updateScaleFromOutputs() {
    // Only used when the compositor can't tell us the preferred scale.
    if (this.surface.version >= 6) return;
    let scale = 1;
    for (const o of this.#outputs) {
      scale = Math.max(scale, this.#b.outputScales.get(o) ?? 1);
    }
    this.#setScale(scale);
  }

  #setScale(scale: number) {
    if (!this.#scaleFramebuffer) return;
    if (scale < 1 || scale === this.#scale) return;
    this.#scale = scale;
    // The surface's buffers (shm and GPU swapchains alike) are sized in
    // physical pixels, so tell the compositor to interpret them at `scale`.
    if (this.surface.version >= 3) {
      this.surface.request("set_buffer_scale", [scale]);
    }
    this.#paintDecorations();
    this.#emitResize();
  }

  #emitResize() {
    this.#redrawPending = true;
    const fb = this.framebufferSize;
    this.#sink({
      type: EventType.Resize,
      width: this.#width,
      height: this.#height,
      framebufferWidth: fb.width,
      framebufferHeight: fb.height,
    });
  }

  // --- configure (port of xdgSurfaceHandleConfigure) ------------------------------

  #handleConfigure(serial: number) {
    this.#xdgSurface!.request("ack_configure", [serial]);

    if (this.#activated !== this.#pending.activated) {
      this.#activated = this.#pending.activated;
      this.#paintDecorations();
    }
    if (this.#maximized !== this.#pending.maximized) {
      this.#maximized = this.#pending.maximized;
      this.#sink({ type: EventType.Maximize, maximized: this.#maximized });
    }
    if (this.#fullscreen !== this.#pending.fullscreen) {
      this.#fullscreen = this.#pending.fullscreen;
      if (this.#fullscreen) this.#destroyFallbackDecorations();
      else if (
        this.#wantDecorations &&
        this.#decorationMode !== ZXDG_TOPLEVEL_DECORATION_V1_MODE_SERVER_SIDE
      ) this.#createFallbackDecorations();
    }

    const width = Math.max(this.#pending.width, 1);
    const height = Math.max(this.#pending.height, 1);
    if (width !== this.#width || height !== this.#height) {
      this.#width = width;
      this.#height = height;
      this.#paintDecorations();
      this.#emitResize();
      if (this.#visible) this.#sink({ type: EventType.Refresh });
    }

    if (!this.#visible) {
      // Allow the window to be mapped only if it either has no XDG
      // decorations or they have already received a configure event
      if (!this.#decoration || this.#decorationMode) {
        this.#visible = true;
        this.#configured = true;
        // Map the window right away with a blank frame so it shows up even
        // when the application has not drawn anything yet.
        if (!this.#attached) this.#presentBlank();
        this.#redrawPending = true;
        this.#sink({ type: EventType.Refresh });
      }
    }
  }

  #presentBlank() {
    const fb = this.framebufferSize;
    const buf = this.#pool.acquire(fb.width, fb.height);
    buf.pixels.fill(0xff000000);
    this.#attach(buf);
  }

  /** Requests a compositor frame callback, unless one is already pending. */
  #requestFrame() {
    if (this.#frameCallback) return;
    this.#frameCallback = this.surface.request("frame")!;
    this.#frameRequestedAt = performance.now();
    const cb = this.#frameCallback;
    cb.on({
      done: () => {
        cb.destroyProxy();
        if (this.#frameCallback === cb) this.#frameCallback = null;
      },
    });
  }

  /**
   * Called before a Draw event: arms vsync pacing. For canvas windows
   * present() commits the surface with this callback attached; for GPU
   * (windowSurface) windows the commit comes from the GPU driver, and
   * this callback is what paces the event loop to the compositor.
   */
  beginFrame() {
    this.#redrawPending = false;
    this.#flushDeco();
    if (!this.#configured) return;
    if (this.#frameCallback) {
      // Retry slowly if an occluded surface stops receiving callbacks.
      this.#frameRequestedAt = performance.now();
      return;
    }
    this.#requestFrame();
    this.#b.conn.flush();
  }

  #attach(buf: ShmBuffer) {
    this.surface.request("attach", [buf.buffer, 0, 0]);
    if (this.surface.version >= 4) {
      this.surface.request("damage_buffer", [0, 0, buf.width, buf.height]);
    } else {
      this.surface.request("damage", [0, 0, this.#width, this.#height]);
    }
    this.#flushDeco();
    this.#requestFrame();
    this.surface.request("commit");
    this.#attached = true;
    this.#b.conn.flush();
  }

  /** Reads the title bar height so window geometry can be set without libdecor. */
  #measureDecoToplevel() {
    const frame = this.#libdecorFrame;
    if (!frame) return;
    const x = new Int32Array(1), y = new Int32Array(1);
    this.#b.libdecor!.sym.libdecor_frame_translate_coordinate(
      frame,
      0,
      0,
      Deno.UnsafePointer.of(x)!,
      Deno.UnsafePointer.of(y)!,
    );
    this.#decoTop = y[0];
  }

  /**
   * Redraws libdecor's decorations for the latest coalesced configure. Called
   * once per presented frame (before the surface commit), so a burst of
   * configure events is answered in a single frame.
   */
  #flushDeco() {
    const pending = this.#decoPending;
    const frame = this.#libdecorFrame;
    if (!pending || !frame) return;
    // libdecor's plugins redraw the title bar and shadow synchronously in C
    // (~9ms at scale 2). Redrawing on every frame of a 240Hz resize would
    // stall the content frames too, so decorations are refreshed at most
    // every ~14ms while the content keeps following at the full rate.
    const now = performance.now();
    if (now - this.#decoLastFlush < 14) return;
    this.#decoLastFlush = now;
    this.#decoPending = null;
    const d = this.#b.libdecor!.sym;
    const state = d.libdecor_state_new(pending[0], pending[1]);
    d.libdecor_frame_commit(frame, state, null);
    d.libdecor_state_free(state);
    this.surface.request("commit");
    this.#b.conn.flush();
  }

  // --- size limits (port of updateXdgSizeLimits) --------------------------------------

  #updateSizeLimits() {
    let minW = 0, minH = 0, maxW = 0, maxH = 0;
    const extraW = this.#fallback ? BORDER * 2 : 0;
    const extraH = this.#fallback ? CAPTION + BORDER : 0;
    if (this.#resizable) {
      if (this.#minSize) {
        [minW, minH] = [this.#minSize[0] + extraW, this.#minSize[1] + extraH];
      }
      if (this.#maxSize) {
        [maxW, maxH] = [this.#maxSize[0] + extraW, this.#maxSize[1] + extraH];
      }
    } else {
      minW = maxW = this.#width + extraW;
      minH = maxH = this.#height + extraH;
    }
    const frame = this.#libdecorFrame;
    if (frame) {
      const d = this.#b.libdecor!.sym;
      d.libdecor_frame_set_min_content_size(frame, minW, minH);
      d.libdecor_frame_set_max_content_size(frame, maxW, maxH);
    } else {
      this.#toplevel!.request("set_min_size", [minW, minH]);
      this.#toplevel!.request("set_max_size", [maxW, maxH]);
    }
  }

  // --- fallback decorations ---------------------------------------------------------

  #createFallbackDecorations() {
    if (this.#fallback || !this.#b.subcompositor) return;
    const b = this.#b;
    const part = (): DecorationPart => {
      const surface = b.compositor.request("create_surface")!;
      surface.data = this;
      const subsurface = b.subcompositor!.request("get_subsurface", [
        surface,
        this.surface,
      ])!;
      return {
        surface,
        subsurface,
        pool: new BufferPool(b.shmPool!, WL_SHM_FORMAT_ARGB8888),
      };
    };
    this.#fallback = {
      top: part(),
      left: part(),
      right: part(),
      bottom: part(),
    };
    this.#paintDecorations();
    this.#updateSizeLimits();
  }

  #destroyFallbackDecorations() {
    if (!this.#fallback) return;
    for (const p of Object.values(this.#fallback)) {
      p.subsurface.request("destroy");
      p.surface.request("destroy");
      p.pool.destroy();
    }
    this.#fallback = null;
    this.#updateSizeLimits();
  }

  /** Which decoration part a surface belongs to, if any. */
  decorationPart(surface: Proxy): "top" | "left" | "right" | "bottom" | null {
    if (!this.#fallback) return null;
    for (const [k, p] of Object.entries(this.#fallback)) {
      if (p.surface === surface) {
        return k as "top" | "left" | "right" | "bottom";
      }
    }
    return null;
  }

  #paintDecorations() {
    const f = this.#fallback;
    if (!f) return;
    const s = this.#effectiveScale;
    const w = this.#width, h = this.#height;
    const bg = this.#activated ? 0xffdedede : 0xfff2f2f2;
    const fg = this.#activated ? 0xff303030 : 0xff8a8a8a;

    const paint = (
      p: DecorationPart,
      x: number,
      y: number,
      pw: number,
      ph: number,
      draw?: (px: Uint32Array, stride: number) => void,
    ) => {
      p.subsurface.request("set_position", [x, y]);
      const buf = p.pool.acquire(pw * s, ph * s);
      buf.pixels.fill(bg);
      draw?.(buf.pixels, pw * s);
      if (p.surface.version >= 3) p.surface.request("set_buffer_scale", [s]);
      p.surface.request("attach", [buf.buffer, 0, 0]);
      p.surface.request("damage", [0, 0, pw, ph]);
      p.surface.request("commit");
    };

    paint(f.top, 0, -CAPTION, w, CAPTION, (px, stride) => {
      // Caption buttons from right to left: close, maximize, minimize.
      const buttons: Hover[] = ["close", "maximize", "minimize"];
      buttons.forEach((name, i) => {
        const bx = (w - BUTTON_W * (i + 1)) * s;
        if (bx < 0) return;
        const bw = BUTTON_W * s, bh = CAPTION * s;
        if (this.#hover === name) {
          const hl = name === "close"
            ? (this.#pressed === name ? 0xffb02a2a : 0xffe04343)
            : (this.#pressed === name ? 0xffb8b8b8 : 0xffcacaca);
          fill(px, stride, bx, 0, bw, bh, hl);
        }
        const color = this.#hover === "close" && name === "close"
          ? 0xffffffff
          : fg;
        const cx = bx + Math.floor(bw / 2), cy = Math.floor(bh / 2);
        const r = 5 * s, t = Math.max(1, s);
        if (name === "close") {
          for (let d = -r; d <= r; d++) {
            fill(px, stride, cx + d, cy + d, t + s - 1, t, color);
            fill(px, stride, cx + d, cy - d, t + s - 1, t, color);
          }
        } else if (name === "maximize") {
          const box = this.#maximized ? r - s : r;
          fill(px, stride, cx - box, cy - box, box * 2 + t, t, color);
          fill(px, stride, cx - box, cy + box, box * 2 + t, t, color);
          fill(px, stride, cx - box, cy - box, t, box * 2 + t, color);
          fill(px, stride, cx + box, cy - box, t, box * 2 + t, color);
        } else {
          fill(px, stride, cx - r, cy + r - t, r * 2 + t, t, color);
        }
      });
    });
    paint(f.left, -BORDER, -CAPTION, BORDER, h + CAPTION);
    paint(f.right, w, -CAPTION, BORDER, h + CAPTION);
    paint(f.bottom, -BORDER, h, w + BORDER * 2, BORDER);
  }

  /** Hit testing on a decoration part (port of updateFallbackDecorationCursor). */
  #hitTest(part: string, x: number, y: number): { edge: Edge; button: Hover } {
    let edge = Edge.None;
    let button: Hover = null;
    if (part === "top") {
      if (y < BORDER && this.#resizable) edge = Edge.Top;
      else {
        const idx = Math.floor((this.#width - x) / BUTTON_W);
        button = idx === 0
          ? "close"
          : idx === 1
          ? "maximize"
          : idx === 2
          ? "minimize"
          : null;
      }
    } else if (part === "left") {
      edge = y < BORDER ? Edge.TopLeft : Edge.Left;
    } else if (part === "right") {
      edge = y < BORDER ? Edge.TopRight : Edge.Right;
    } else if (part === "bottom") {
      edge = x < BORDER
        ? Edge.BottomLeft
        : x > this.#width + BORDER
        ? Edge.BottomRight
        : Edge.Bottom;
    }
    if (!this.#resizable || this.#maximized) edge = Edge.None;
    return { edge, button };
  }

  decorationMotion(part: string, x: number, y: number) {
    const { edge, button } = this.#hitTest(part, x, y);
    if (button !== this.#hover) {
      this.#hover = button;
      if (!button) this.#pressed = null;
      this.#paintDecorations();
    }
    this.#b.setPointerCursor(edge !== Edge.None ? String(edge) : "arrow");
  }

  decorationLeave() {
    if (this.#hover) {
      this.#hover = null;
      this.#pressed = null;
      this.#paintDecorations();
    }
  }

  /** Port of handleFallbackDecorationButton. */
  decorationButton(
    part: string,
    x: number,
    y: number,
    button: number,
    pressed: boolean,
    serial: number,
  ) {
    const hit = this.#hitTest(part, x, y);
    const seat = this.#b.seat;
    if (button === BTN_LEFT) {
      if (pressed) {
        if (hit.button) {
          this.#pressed = hit.button;
          this.#paintDecorations();
        } else if (hit.edge !== Edge.None) {
          this.#toplevel!.request("resize", [seat, serial, hit.edge]);
        } else if (part === "top") {
          this.#toplevel!.request("move", [seat, serial]);
        }
      } else if (this.#pressed) {
        const action = this.#pressed;
        this.#pressed = null;
        this.#paintDecorations();
        if (action === hit.button) {
          if (action === "close") this.#sink({ type: EventType.Close });
          else if (action === "maximize") this.setMaximized(!this.#maximized);
          else this.setMinimized();
        }
      }
    } else if (
      button === BTN_RIGHT && pressed && part === "top" && y >= BORDER
    ) {
      this.#toplevel!.request("show_window_menu", [
        seat,
        serial,
        x,
        y - CAPTION,
      ]);
    }
  }

  dispatch(e: Parameters<EventSink>[0]) {
    this.#sink(e);
  }

  setFocused(focused: boolean) {
    if (focused === this.focused) return;
    this.focused = focused;
    this.#sink({ type: focused ? EventType.Focus : EventType.Blur });
  }

  // --- NativeWindow ---------------------------------------------------------------------

  get size() {
    return { width: this.#width, height: this.#height };
  }
  get framebufferSize() {
    const s = this.#effectiveScale;
    return { width: this.#width * s, height: this.#height * s };
  }
  get scale() {
    return this.#effectiveScale;
  }
  get maximized() {
    return this.#maximized;
  }
  get minimized() {
    // Wayland offers no way to query whether a window is minimized.
    return false;
  }
  get fullscreen() {
    return this.#fullscreen;
  }
  get visible() {
    return this.#visible;
  }
  get position() {
    // Wayland does not expose global window positions.
    return null;
  }
  get cursorPos() {
    return { x: this.cursorX, y: this.cursorY };
  }

  setTitle(title: string) {
    this.#title = title;
    const frame = this.#libdecorFrame;
    if (frame) {
      this.#b.libdecor!.sym.libdecor_frame_set_title(frame, cstr(title));
    } else {
      this.#toplevel!.request("set_title", [title]);
    }
    this.#b.conn.flush();
  }

  setSize(width: number, height: number) {
    // Like GLFW: only takes effect immediately for floating windows.
    if (this.#maximized || this.#fullscreen) return;
    this.#width = width;
    this.#height = height;
    if (!this.#resizable) this.#updateSizeLimits();
    // Coalesce libdecor decoration redraws while resizing (see
    // #libdecorConfigure and #flushDeco).
    if (this.#libdecorFrame) {
      this.#decoXdgSurface?.request("set_window_geometry", [
        0,
        -this.#decoTop,
        width,
        height + this.#decoTop,
      ]);
      this.#decoPending = [width, height];
      this.surface.request("commit");
      this.#b.conn.flush();
    }
    this.#paintDecorations();
    this.#emitResize();
    this.#sink({ type: EventType.Refresh });
    this.#b.postEmptyEvent();
  }

  setPosition(_x: number, _y: number) {
    // A Wayland client can't set its own position (same as GLFW).
  }

  setSizeLimits(min?: [number, number], max?: [number, number]) {
    this.#minSize = min;
    this.#maxSize = max;
    this.#updateSizeLimits();
    if (!this.#libdecorFrame) this.surface.request("commit");
    this.#b.conn.flush();
  }

  setResizable(resizable: boolean) {
    this.#resizable = resizable;
    const frame = this.#libdecorFrame;
    if (frame) {
      const d = this.#b.libdecor!.sym;
      if (resizable) {
        d.libdecor_frame_set_capabilities(frame, LIBDECOR_ACTION_RESIZE);
      } else {
        d.libdecor_frame_unset_capabilities(frame, LIBDECOR_ACTION_RESIZE);
      }
    } else {
      this.#updateSizeLimits();
      this.surface.request("commit");
    }
    this.#b.conn.flush();
  }

  setMaximized(maximized: boolean) {
    const frame = this.#libdecorFrame;
    if (frame) {
      const d = this.#b.libdecor!.sym;
      if (maximized) d.libdecor_frame_set_maximized(frame);
      else d.libdecor_frame_unset_maximized(frame);
    } else {
      this.#toplevel!.request(maximized ? "set_maximized" : "unset_maximized");
    }
    this.#b.conn.flush();
  }

  setMinimized() {
    const frame = this.#libdecorFrame;
    if (frame) {
      this.#b.libdecor!.sym.libdecor_frame_set_minimized(frame);
    } else {
      this.#toplevel!.request("set_minimized");
    }
    this.#b.conn.flush();
  }

  setFullscreen(fullscreen: boolean) {
    const frame = this.#libdecorFrame;
    if (frame) {
      const d = this.#b.libdecor!.sym;
      if (fullscreen) d.libdecor_frame_set_fullscreen(frame, null);
      else d.libdecor_frame_unset_fullscreen(frame);
    } else if (fullscreen) {
      this.#toplevel!.request("set_fullscreen", [null]);
    } else {
      this.#toplevel!.request("unset_fullscreen");
    }
    this.#b.conn.flush();
  }

  show() {
    // Windows are mapped when the first buffer is attached.
  }

  hide() {
    // Not supported by this backend without destroying the shell objects.
  }

  focus() {
    // Requires xdg-activation tokens; not implemented.
  }

  setCursor(icon: CursorIcon) {
    this.cursorIcon = icon;
    if (this.#b.pointerFocus === this && this.#b.pointerOnContent) {
      this.#b.setPointerCursor(icon);
    }
  }

  /** Milliseconds until a new frame should be drawn (frame callback pacing). */
  frameDelay(): number {
    // While a frame callback is pending the previous frame has not been
    // presented yet. Submitting another buffer now would allocate a new
    // shm buffer for every configure event (the compositor cannot release
    // them faster than we would create them), so wait for the callback.
    if (this.#frameCallback) {
      return Math.max(0, 1000 - (performance.now() - this.#frameRequestedAt));
    }
    return 0;
  }

  present(pixels: Uint32Array, width: number, height: number) {
    if (!this.#configured || width <= 0 || height <= 0) return;
    // Buffer size must be a multiple of the buffer scale.
    const s = this.#effectiveScale;
    const bw = width - (width % s), bh = height - (height % s);
    if (bw <= 0 || bh <= 0) return;
    const buf = this.#pool.acquire(bw, bh);
    if (bw === width && pixels.length === bw * bh) {
      buf.pixels.set(pixels);
    } else if (bw === width) {
      buf.pixels.set(pixels.subarray(0, bw * bh));
    } else {
      for (let y = 0; y < bh; y++) {
        buf.pixels.set(pixels.subarray(y * width, y * width + bw), y * bw);
      }
    }
    this.#attach(buf);
  }

  rawHandles() {
    return {
      system: "wayland" as const,
      windowHandle: this.surface.ptr,
      displayHandle: this.#b.conn.display,
    };
  }

  retainDisplay() {
    this.#b.retainDisplay();
  }

  destroy() {
    const b = this.#b;
    if (b.pointerFocus === this) b.pointerFocus = null;
    if (b.keyboardFocus === this) b.keyboardFocus = null;
    this.#destroyFallbackDecorations();
    this.#frameCallback?.destroyProxy();
    this.#decoration?.request("destroy");
    this.#decoPending = null;
    this.#decoXdgSurface = null;
    if (this.#libdecorFrame) {
      const d = this.#b.libdecor?.sym;
      d?.libdecor_frame_unref(this.#libdecorFrame);
      this.#b.libdecor?.forgetFrame(this.surface);
      this.#libdecorFrame = null;
    }
    this.#toplevel?.request("destroy");
    this.#xdgSurface?.request("destroy");
    this.surface.request("destroy");
    this.#pool.destroy();
    b.windows.delete(this);
    b.conn.flush();
  }
}

// --- Backend -------------------------------------------------------------------------

export class WaylandBackend implements Backend {
  readonly name = "wayland" as const;
  readonly conn: Connection;
  readonly windows = new Set<WaylandWindow>();
  readonly outputScales = new Map<Proxy, number>();
  shmPool: ShmPool | null = null;
  compositor!: Proxy;
  subcompositor: Proxy | null = null;
  shm!: Proxy;
  wmBase!: Proxy;
  decorationManager: Proxy | null = null;
  libdecor: Libdecor | null = null;
  #displayRetained = false;
  seat: Proxy | null = null;
  #registry: Proxy;
  #pointer: Proxy | null = null;
  #keyboard: Proxy | null = null;
  #keymap: XkbKeymap | null = null;
  #modifiers = 0;
  #repeatRate = 25;
  #repeatDelay = 600;
  #repeatTimer: ReturnType<typeof setTimeout> | undefined;
  #pointerSerial = 0;
  #pointerSurface: Proxy | null = null;
  #cursorSurface: Proxy | null = null;
  #cursorThemes = new Map<number, Deno.PointerValue>();
  #cursorName = "";
  pointerFocus: WaylandWindow | null = null;
  pointerOnContent = false;
  keyboardFocus: WaylandWindow | null = null;
  #waker = new Waker();

  constructor() {
    this.conn = new Connection(Deno.env.get("WAYLAND_DISPLAY"));
    this.#registry = this.conn.registry();
    this.#registry.on({
      global: (name, iface, version) =>
        this.#handleGlobal(name as number, iface as string, version as number),
      global_remove: () => {},
    });
    // Sync so we got all registry objects
    this.conn.roundtrip();
    // Sync so we got all initial output events
    this.conn.roundtrip();
    if (!this.wmBase) {
      throw new Error("Wayland: Failed to find xdg-shell in your compositor");
    }
    if (!this.shm) {
      throw new Error("Wayland: Failed to find wl_shm in your compositor");
    }
    if (this.shm) this.shmPool = new ShmPool(this.shm);
    if (!this.compositor) {
      throw new Error(
        "Wayland: Failed to find wl_compositor in your compositor",
      );
    }
    // Like GLFW: prefer libdecor for client side decorations when available
    if (
      !this.decorationManager && libdecorAvailable() && this.subcompositor
    ) {
      this.libdecor = Libdecor.create(this.conn);
    }
  }

  /** Keeps the wl_display alive after terminate(), for GPU surfaces. */
  retainDisplay() {
    this.#displayRetained = true;
  }

  #bind(name: number, iface: string, version: number): Proxy {
    return this.#registry.request("bind", [name, iface, version], {
      newInterface: iface,
      version,
    })!;
  }

  /** Port of registryHandleGlobal. */
  #handleGlobal(name: number, iface: string, version: number) {
    switch (iface) {
      case "wl_compositor":
        this.compositor = this.#bind(name, iface, Math.min(6, version));
        break;
      case "wl_subcompositor":
        this.subcompositor = this.#bind(name, iface, 1);
        break;
      case "wl_shm":
        this.shm = this.#bind(name, iface, 1);
        break;
      case "wl_output": {
        const output = this.#bind(name, iface, Math.min(2, version));
        this.outputScales.set(output, 1);
        output.on({
          scale: (s) => this.outputScales.set(output, s as number),
        });
        break;
      }
      case "wl_seat":
        if (!this.seat) {
          this.seat = this.#bind(name, iface, Math.min(5, version));
          this.seat.on({
            capabilities: (caps) =>
              this.#handleSeatCapabilities(caps as number),
          });
        }
        break;
      case "xdg_wm_base":
        this.wmBase = this.#bind(name, iface, 1);
        this.wmBase.on({
          ping: (serial) => this.wmBase.request("pong", [serial]),
        });
        break;
      case "zxdg_decoration_manager_v1":
        this.decorationManager = this.#bind(name, iface, 1);
        break;
    }
  }

  #handleSeatCapabilities(caps: number) {
    if (caps & WL_SEAT_CAPABILITY_POINTER && !this.#pointer) {
      this.#pointer = this.seat!.request("get_pointer")!;
      this.#pointer.on(this.#pointerHandlers());
    } else if (!(caps & WL_SEAT_CAPABILITY_POINTER) && this.#pointer) {
      this.#pointer.request(
        this.#pointer.version >= 3 ? "release" : "set_cursor",
        [],
      );
      this.#pointer = null;
    }
    if (caps & WL_SEAT_CAPABILITY_KEYBOARD && !this.#keyboard) {
      this.#keyboard = this.seat!.request("get_keyboard")!;
      this.#keyboard.on(this.#keyboardHandlers());
    } else if (!(caps & WL_SEAT_CAPABILITY_KEYBOARD) && this.#keyboard) {
      if (this.#keyboard.version >= 3) this.#keyboard.request("release");
      this.#keyboard = null;
    }
  }

  #windowOf(surface: Arg): WaylandWindow | null {
    const s = surface as Proxy | null;
    const w = s && typeof s === "object" && "data" in s ? s.data : null;
    return w instanceof WaylandWindow && this.windows.has(w) ? w : null;
  }

  // --- pointer -------------------------------------------------------------------

  #pointerHandlers(): Record<string, (...a: Arg[]) => void> {
    return {
      enter: (serial, surface, sx, sy) => {
        const window = this.#windowOf(surface);
        if (!window) return;
        this.#pointerSerial = serial as number;
        this.#pointerSurface = surface as Proxy;
        this.#cursorName = "";
        this.pointerFocus = window;
        const part = window.decorationPart(surface as Proxy);
        this.pointerOnContent = !part;
        if (part) {
          window.decorationMotion(part, sx as number, sy as number);
        } else {
          window.cursorX = sx as number;
          window.cursorY = sy as number;
          this.setPointerCursor(window.cursorIcon);
          window.dispatch({ type: EventType.MouseEnter });
        }
      },
      leave: (_serial, surface) => {
        const window = this.pointerFocus;
        if (!window) return;
        const part = window.decorationPart(surface as Proxy);
        if (part) window.decorationLeave();
        else window.dispatch({ type: EventType.MouseLeave });
        this.pointerFocus = null;
        this.#pointerSurface = null;
      },
      motion: (_time, sx, sy) => {
        const window = this.pointerFocus;
        if (!window) return;
        const x = sx as number, y = sy as number;
        const part = window.decorationPart(this.#pointerSurface!);
        if (part) {
          window.decorationMotion(part, x, y);
          this.#lastDecor = [x, y];
          return;
        }
        window.cursorX = x;
        window.cursorY = y;
        window.dispatch({ type: EventType.MouseMove, x, y });
      },
      button: (serial, _time, button, state) => {
        const window = this.pointerFocus;
        if (!window) return;
        const pressed = state === 1;
        const part = window.decorationPart(this.#pointerSurface!);
        if (part) {
          const [x, y] = this.#lastDecor;
          window.decorationButton(
            part,
            x,
            y,
            button as number,
            pressed,
            serial as number,
          );
          return;
        }
        const b = button as number;
        // Like GLFW: buttons are numbered from BTN_LEFT
        let mb: MouseButton;
        if (b === BTN_LEFT) mb = MouseButton.Left;
        else if (b === BTN_RIGHT) mb = MouseButton.Right;
        else if (b === BTN_MIDDLE) mb = MouseButton.Middle;
        else mb = (b - BTN_LEFT) as MouseButton;
        window.dispatch({
          type: pressed ? EventType.MouseDown : EventType.MouseUp,
          button: mb,
          x: window.cursorX,
          y: window.cursorY,
          mods: this.#modifiers,
        });
      },
      axis: (_time, axis, value) => {
        const window = this.pointerFocus;
        if (!window || !this.pointerOnContent) return;
        // NOTE: 10 units of motion per mouse wheel step seems to be a common ratio
        const v = -(value as number) / 10;
        window.dispatch({
          type: EventType.Wheel,
          deltaX: axis === WL_POINTER_AXIS_VERTICAL_SCROLL ? 0 : v,
          deltaY: axis === WL_POINTER_AXIS_VERTICAL_SCROLL ? v : 0,
        });
      },
    };
  }

  #lastDecor: [number, number] = [0, 0];

  /** Sets the pointer image by icon name ("arrow", …) or resize edge id. */
  setPointerCursor(name: string) {
    if (!this.#pointer || name === this.#cursorName) return;
    this.#cursorName = name;
    if (name === "hidden") {
      this.#pointer.request("set_cursor", [this.#pointerSerial, null, 0, 0]);
      return;
    }
    if (!cursorLib) return;
    const scale = this.pointerFocus?.scale ?? 1;
    let theme = this.#cursorThemes.get(scale);
    if (theme === undefined) {
      const size = parseInt(Deno.env.get("XCURSOR_SIZE") ?? "") || 24;
      const themeName = Deno.env.get("XCURSOR_THEME");
      theme = cursorLib.wl_cursor_theme_load(
        themeName ? cstr(themeName) : null,
        size * scale,
        this.shm.ptr,
      );
      this.#cursorThemes.set(scale, theme);
    }
    if (!theme) return;
    let cursor: Deno.PointerValue = null;
    for (const n of CURSOR_NAMES[name] ?? CURSOR_NAMES.arrow) {
      cursor = cursorLib.wl_cursor_theme_get_cursor(theme, cstr(n));
      if (cursor) break;
    }
    if (!cursor) return;
    // struct wl_cursor { unsigned image_count; struct wl_cursor_image **images; char *name; }
    const images = new Deno.UnsafePointerView(cursor).getPointer(8);
    const image = images && new Deno.UnsafePointerView(images).getPointer(0);
    if (!image) return;
    // struct wl_cursor_image { uint32_t width, height, hotspot_x, hotspot_y, delay; }
    const iv = new Deno.UnsafePointerView(image);
    const buffer = cursorLib.wl_cursor_image_get_buffer(image);
    if (!buffer) return;
    this.#cursorSurface ??= this.compositor.request("create_surface")!;
    const surf = this.#cursorSurface;
    this.#pointer.request("set_cursor", [
      this.#pointerSerial,
      surf,
      Math.floor(iv.getUint32(8) / scale),
      Math.floor(iv.getUint32(12) / scale),
    ]);
    if (surf.version >= 3) surf.request("set_buffer_scale", [scale]);
    surf.request("attach", [buffer, 0, 0]);
    surf.request("damage", [0, 0, iv.getUint32(0), iv.getUint32(4)]);
    surf.request("commit");
  }

  // --- keyboard ------------------------------------------------------------------

  #keyboardHandlers(): Record<string, (...a: Arg[]) => void> {
    return {
      keymap: (format, fd, size) => {
        const f = fd as number;
        if (format !== WL_KEYBOARD_KEYMAP_FORMAT_XKB_V1) {
          libc.symbols.close(f);
          return;
        }
        const len = BigInt(size as number);
        const map = libc.symbols.mmap(null, len, PROT_READ, MAP_PRIVATE, f, 0n);
        if (!map || Deno.UnsafePointer.value(map) === -1n) {
          libc.symbols.close(f);
          return;
        }
        const keymap = XkbKeymap.fromString(map);
        libc.symbols.munmap(map, len);
        libc.symbols.close(f);
        if (keymap) {
          this.#keymap?.destroy();
          this.#keymap = keymap;
        }
      },
      enter: (_serial, surface) => {
        const window = this.#windowOf(surface);
        if (!window) return;
        this.keyboardFocus = window;
        window.setFocused(true);
      },
      leave: () => {
        const window = this.keyboardFocus;
        this.#stopRepeat();
        this.keyboardFocus = null;
        window?.setFocused(false);
      },
      key: (_serial, _time, scancode, state) => {
        const window = this.keyboardFocus;
        if (!window) return;
        const code = scancode as number;
        const pressed = state === 1;
        this.#emitKey(window, code, pressed, false);
        if (pressed) {
          this.#stopRepeat();
          if (
            this.#repeatRate > 0 && (this.#keymap?.repeats(code + 8) ?? true)
          ) {
            const interval = 1000 / this.#repeatRate;
            const tick = () => {
              if (this.keyboardFocus !== window) return;
              this.#emitKey(window, code, true, true);
              this.#repeatTimer = setTimeout(tick, interval);
              this.postEmptyEvent();
            };
            this.#repeatTimer = setTimeout(tick, this.#repeatDelay);
            this.#repeatKey = code;
          }
        } else if (code === this.#repeatKey) {
          this.#stopRepeat();
        }
      },
      modifiers: (_serial, depressed, latched, locked, group) => {
        if (!this.#keymap) return;
        this.#keymap.updateMask(
          depressed as number,
          latched as number,
          locked as number,
          group as number,
        );
        this.#modifiers = this.#keymap.modifiers;
      },
      repeat_info: (rate, delay) => {
        this.#repeatRate = rate as number;
        this.#repeatDelay = delay as number;
      },
    };
  }

  #repeatKey = -1;

  #stopRepeat() {
    if (this.#repeatTimer !== undefined) clearTimeout(this.#repeatTimer);
    this.#repeatTimer = undefined;
    this.#repeatKey = -1;
  }

  #emitKey(
    window: WaylandWindow,
    scancode: number,
    pressed: boolean,
    repeat: boolean,
  ) {
    const key = EVDEV_TO_KEY[scancode] ?? Key.Unknown;
    window.dispatch({
      type: pressed ? EventType.KeyDown : EventType.KeyUp,
      key,
      code: keyName(key),
      scancode,
      mods: this.#modifiers,
      repeat,
    });
    if (pressed && this.#keymap) {
      const text = textFor(
        this.#keymap.codepoint(scancode + 8),
        this.#modifiers,
      );
      if (text) window.dispatch({ type: EventType.TextInput, text });
    }
  }

  // --- Backend ---------------------------------------------------------------------

  createWindow(config: WindowConfig, sink: EventSink): NativeWindow {
    const w = new WaylandWindow(this, config, sink);
    this.windows.add(w);
    return w;
  }

  /**
   * Dispatches everything that is available right now (port of glfw's
   * handleEvents non-blocking part). Returns the number of events handled.
   */
  #pollOnce(): number {
    let n = 0;
    if (this.libdecor) {
      // libdecor's plugin dispatches the shared wl_display and iterates the
      // GTK main context when the GTK plugin is in use.
      n += this.libdecor.dispatch(0);
    }
    n += this.conn.dispatchPending();
    if (this.conn.readIfReady(isReadable)) n += this.conn.dispatchPending();
    this.conn.flush();
    return n;
  }

  pollEvents() {
    this.#pollOnce();
  }

  async waitEvents(timeoutMs: number) {
    if (this.#pollOnce() > 0) return;
    const [ready, woke] = await waitReadable(
      [this.conn.fd, this.#waker.fd],
      timeoutMs,
    );
    if (woke) this.#waker.drain();
    if (ready) this.#pollOnce();
    else this.conn.dispatchPending();
  }

  postEmptyEvent() {
    this.#waker.wake();
  }

  terminate() {
    this.#stopRepeat();
    for (const w of [...this.windows]) w.destroy();
    for (const t of this.#cursorThemes.values()) {
      if (t) cursorLib?.wl_cursor_theme_destroy(t);
    }
    this.#keymap?.destroy();
    this.conn.flush();
    this.shmPool?.destroy();
    this.shmPool = null;
    if (this.libdecor) {
      this.libdecor.destroy();
      this.libdecor = null;
    }
    // The Vulkan/EGL driver still references the wl_display when the
    // process exits, so it must not be disconnected if a GPU surface was
    // handed out (doing so crashes in the driver at exit).
    if (!this.#displayRetained) this.conn.disconnect();
    this.#waker.close();
  }
}
