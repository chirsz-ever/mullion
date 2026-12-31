/**
 * Thin bindings for libdecor (and its GTK plugin), used to draw client side
 * window decorations on Wayland compositors that do not support
 * xdg-decoration, following glfw/src/wl_window.c (createLibdecorFrame and
 * libdecorFrameHandleConfigure).
 */
import { cstr, libc, NativeBuffer, ptrValue } from "../ffi/native.ts";
import type { Connection, Proxy } from "./client.ts";

const P = "pointer" as const;

const symbols = {
  libdecor_new: { parameters: [P, P], result: P },
  libdecor_unref: { parameters: [P], result: "void" },
  libdecor_get_fd: { parameters: [P], result: "i32" },
  libdecor_dispatch: { parameters: [P, "i32"], result: "i32" },
  libdecor_decorate: { parameters: [P, P, P, P], result: P },
  libdecor_frame_unref: { parameters: [P], result: "void" },
  libdecor_frame_set_app_id: { parameters: [P, "buffer"], result: "void" },
  libdecor_frame_set_title: { parameters: [P, "buffer"], result: "void" },
  libdecor_frame_set_minimized: { parameters: [P], result: "void" },
  libdecor_frame_set_maximized: { parameters: [P], result: "void" },
  libdecor_frame_unset_maximized: { parameters: [P], result: "void" },
  libdecor_frame_set_fullscreen: { parameters: [P, P], result: "void" },
  libdecor_frame_unset_fullscreen: { parameters: [P], result: "void" },
  libdecor_frame_map: { parameters: [P], result: "void" },
  libdecor_frame_commit: { parameters: [P, P, P], result: "void" },
  libdecor_frame_set_min_content_size: {
    parameters: [P, "i32", "i32"],
    result: "void",
  },
  libdecor_frame_set_max_content_size: {
    parameters: [P, "i32", "i32"],
    result: "void",
  },
  libdecor_frame_set_capabilities: { parameters: [P, "u32"], result: "void" },
  libdecor_frame_unset_capabilities: { parameters: [P, "u32"], result: "void" },
  libdecor_frame_set_visibility: { parameters: [P, "i32"], result: "void" },
  libdecor_frame_is_visible: { parameters: [P], result: "i32" },
  libdecor_frame_close: { parameters: [P], result: "void" },
  libdecor_frame_get_xdg_surface: { parameters: [P], result: P },
  libdecor_frame_translate_coordinate: {
    parameters: [P, "i32", "i32", P, P],
    result: "void",
  },
  libdecor_configuration_get_content_size: {
    parameters: [P, P, P, P],
    result: "i32",
  },
  libdecor_configuration_get_window_state: {
    parameters: [P, P],
    result: "i32",
  },
  libdecor_state_new: { parameters: ["i32", "i32"], result: P },
  libdecor_state_free: { parameters: [P], result: "void" },
} as const;

type LibdecorSymbols = Deno.DynamicLibrary<typeof symbols>["symbols"];

export const LIBDECOR_WINDOW_STATE_ACTIVE = 1 << 0;
export const LIBDECOR_WINDOW_STATE_MAXIMIZED = 1 << 1;
export const LIBDECOR_WINDOW_STATE_FULLSCREEN = 1 << 2;
export const LIBDECOR_ACTION_RESIZE = 1 << 1;

export interface FrameHandlers {
  configure(frame: Deno.PointerObject, config: Deno.PointerValue): void;
  close(): void;
  commit(): void;
}

const frameByUserData = new Map<bigint, FrameHandlers>();
let frameInterface: NativeBuffer | null = null;
/** Keeps the FFI callback objects alive for the lifetime of the process. */
let frameCallbacks: Deno.UnsafeCallback<never>[] = [];

/** struct libdecor_frame_interface, shared by all frames. */
function frameInterfacePtr(): Deno.PointerObject {
  if (frameInterface && frameCallbacks.length) return frameInterface.ptr;
  // configure, close, commit, dismiss_popup, reserved0..reserved9
  frameInterface = new NativeBuffer(14 * 8);
  const userData = (p: Deno.PointerValue) =>
    p ? frameByUserData.get(ptrValue(p)) : undefined;
  const configure = new Deno.UnsafeCallback(
    {
      parameters: ["pointer", "pointer", "pointer"],
      result: "void",
    } as const,
    (frame, config, data) => {
      userData(data)?.configure(
        frame as Deno.PointerObject,
        config as Deno.PointerValue,
      );
    },
  );
  const close = new Deno.UnsafeCallback(
    {
      parameters: ["pointer", "pointer"],
      result: "void",
    } as const,
    (_frame, data) => userData(data)?.close(),
  );
  const commit = new Deno.UnsafeCallback(
    {
      parameters: ["pointer", "pointer"],
      result: "void",
    } as const,
    (_frame, data) => userData(data)?.commit(),
  );
  const dismiss = new Deno.UnsafeCallback(
    {
      parameters: ["pointer", "pointer", "pointer"],
      result: "void",
    } as const,
    () => {},
  );
  frameCallbacks = [configure, close, commit, dismiss] as never;
  frameInterface.setPtr(0, configure.pointer);
  frameInterface.setPtr(8, close.pointer);
  frameInterface.setPtr(16, commit.pointer);
  frameInterface.setPtr(24, dismiss.pointer);
  return frameInterface.ptr;
}

function pluginDirHasGtk(): boolean {
  const dirs = (Deno.env.get("LIBDECOR_PLUGIN_DIR") ?? "")
    .split(":")
    .filter(Boolean);
  const archDirs: Record<string, string[]> = {
    x86_64: ["/usr/lib/x86_64-linux-gnu", "/usr/lib64", "/usr/lib"],
    aarch64: ["/usr/lib/aarch64-linux-gnu", "/usr/lib64", "/usr/lib"],
    riscv64: ["/usr/lib/riscv64-linux-gnu", "/usr/lib64", "/usr/lib"],
    ppc64le: ["/usr/lib/powerpc64le-linux-gnu", "/usr/lib64", "/usr/lib"],
  };
  const candidates = dirs.concat(
    (archDirs[Deno.build.arch] ?? ["/usr/lib64", "/usr/lib"]).map((d) =>
      `${d}/libdecor/plugins-1`
    ),
  );
  // Use access(2) through FFI rather than Deno.statSync: checking the file
  // with the JS API would require --allow-read, which FFI based apps do not
  // necessarily have.
  for (const dir of candidates) {
    if (libc.symbols.access(cstr(`${dir}/libdecor-gtk.so`), 0) === 0) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true when libdecor and its GTK plugin are installed. Disable with
 * `MULLION_LIBDECOR=0`.
 */
export function libdecorAvailable(): boolean {
  const mode = Deno.env.get("MULLION_LIBDECOR")?.toLowerCase();
  if (mode === "0" || mode === "false" || mode === "fallback") return false;
  if (!pluginDirHasGtk()) return false;
  try {
    const lib = Deno.dlopen("libdecor-0.so.0", symbols);
    lib.close();
    return true;
  } catch {
    return false;
  }
}

type ErrorCallback = Deno.UnsafeCallback<{
  readonly parameters: readonly ["pointer", "i32", "pointer"];
  readonly result: "void";
}>;

export class Libdecor {
  readonly sym: LibdecorSymbols;
  readonly context: Deno.PointerObject;
  #lib: Deno.DynamicLibrary<typeof symbols>;
  #onError: ErrorCallback;

  private constructor(
    lib: Deno.DynamicLibrary<typeof symbols>,
    context: Deno.PointerObject,
    onError: ErrorCallback,
  ) {
    this.#lib = lib;
    this.sym = lib.symbols;
    this.context = context;
    this.#onError = onError;
  }

  /**
   * Creates a libdecor context and waits until its plugin finished its
   * initialization (glfw does this with a wl_display_sync roundtrip).
   */
  static create(conn: Connection): Libdecor | null {
    let lib: Deno.DynamicLibrary<typeof symbols>;
    try {
      lib = Deno.dlopen("libdecor-0.so.0", symbols);
    } catch {
      return null;
    }
    // struct libdecor_interface: error + reserved0..9
    const iface = new NativeBuffer(11 * 8);
    const onError = new Deno.UnsafeCallback(
      {
        parameters: ["pointer", "i32", "pointer"],
        result: "void",
      } as const,
      (_ctx, error, message) => {
        const msg = message
          ? Deno.UnsafePointerView.getCString(message as Deno.PointerObject)
          : "";
        console.error(`Wayland: libdecor error ${error}: ${msg}`);
      },
    );
    iface.setPtr(0, onError.pointer);
    const ctx = lib.symbols.libdecor_new(conn.display, iface.ptr);
    if (!ctx) {
      lib.close();
      onError.close();
      return null;
    }
    const deco = new Libdecor(lib, ctx as Deno.PointerObject, onError);
    // Perform an initial dispatch and flush to get the init started
    deco.dispatch(0);
    // Create a sync point to "know" when libdecor is ready for use
    const ready = { done: false };
    const callback = conn.displayProxy.request("sync")!;
    callback.on({
      done: () => {
        ready.done = true;
        callback.destroyProxy();
      },
    });
    const deadline = performance.now() + 5000;
    while (!ready.done && performance.now() < deadline) {
      deco.dispatch(10);
    }
    if (!ready.done) {
      deco.destroy();
      return null;
    }
    return deco;
  }

  dispatch(timeout: number): number {
    return this.sym.libdecor_dispatch(this.context, timeout);
  }

  createFrame(
    surface: Proxy,
    handlers: FrameHandlers,
  ): Deno.PointerObject | null {
    const key = ptrValue(surface.ptr);
    frameByUserData.set(key, handlers);
    const frame = this.sym.libdecor_decorate(
      this.context,
      surface.ptr,
      frameInterfacePtr(),
      surface.ptr,
    );
    if (!frame) frameByUserData.delete(key);
    return frame as Deno.PointerObject | null;
  }

  forgetFrame(surface: Proxy) {
    frameByUserData.delete(ptrValue(surface.ptr));
  }

  destroy() {
    this.sym.libdecor_unref(this.context);
    this.#onError.close();
    this.#lib.close();
  }
}
