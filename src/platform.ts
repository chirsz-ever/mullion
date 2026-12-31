/**
 * Backend selection, following GLFW's platform selection rules
 * (glfw/src/platform.c, _glfwSelectPlatform):
 *
 * - `DENO_WINDOW_BACKEND=x11|wayland` forces a backend.
 * - Otherwise Wayland is used when `XDG_SESSION_TYPE=wayland` and a
 *   compositor is reachable (`WAYLAND_DISPLAY`), falling back to X11.
 */
import type { Backend } from "./backend.ts";
import { WaylandBackend } from "./wayland/backend.ts";
import { X11Backend } from "./x11/backend.ts";

let backend: Backend | null = null;

export type BackendName = "x11" | "wayland";

function create(name: BackendName): Backend {
  return name === "wayland" ? new WaylandBackend() : new X11Backend();
}

function select(): Backend {
  if (Deno.build.os !== "linux") {
    throw new Error(`mullion: unsupported platform ${Deno.build.os}`);
  }
  const forced = Deno.env.get("DENO_WINDOW_BACKEND")?.toLowerCase();
  if (forced === "x11" || forced === "wayland") return create(forced);
  if (forced) throw new Error(`mullion: unknown backend "${forced}"`);

  const errors: string[] = [];
  const session = Deno.env.get("XDG_SESSION_TYPE");
  const order: BackendName[] = session === "wayland" ||
      (!Deno.env.get("DISPLAY") && Deno.env.get("WAYLAND_DISPLAY"))
    ? ["wayland", "x11"]
    : ["x11", "wayland"];
  for (const name of order) {
    try {
      return create(name);
    } catch (e) {
      errors.push(`${name}: ${(e as Error).message}`);
    }
  }
  throw new Error(`mullion: no usable backend (${errors.join("; ")})`);
}

/** @internal Returns the shared backend, creating it on first use. */
export function getBackend(): Backend {
  backend ??= select();
  return backend;
}

/** @internal Shuts down the backend once the last window is closed. */
export function releaseBackend() {
  backend?.terminate();
  backend = null;
}

/** Name of the backend that is (or would be) used. */
export function currentBackend(): BackendName {
  return getBackend().name;
}
