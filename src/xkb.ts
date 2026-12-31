/**
 * Minimal libxkbcommon bindings (keymap handling for Wayland and keysym to
 * Unicode conversion for both backends).
 */
import { cstr } from "./ffi/native.ts";
import { Mod } from "./events.ts";

const symbols = {
  xkb_context_new: { parameters: ["i32"], result: "pointer" },
  xkb_keymap_new_from_string: {
    parameters: ["pointer", "pointer", "i32", "i32"],
    result: "pointer",
  },
  xkb_keymap_unref: { parameters: ["pointer"], result: "void" },
  xkb_keymap_mod_get_index: {
    parameters: ["pointer", "buffer"],
    result: "u32",
  },
  xkb_keymap_key_repeats: { parameters: ["pointer", "u32"], result: "i32" },
  xkb_state_new: { parameters: ["pointer"], result: "pointer" },
  xkb_state_unref: { parameters: ["pointer"], result: "void" },
  xkb_state_update_mask: {
    parameters: ["pointer", "u32", "u32", "u32", "u32", "u32", "u32"],
    result: "i32",
  },
  xkb_state_key_get_utf32: { parameters: ["pointer", "u32"], result: "u32" },
  xkb_state_mod_index_is_active: {
    parameters: ["pointer", "u32", "i32"],
    result: "i32",
  },
  xkb_keysym_to_utf32: { parameters: ["u32"], result: "u32" },
} as const;

let lib: Deno.DynamicLibrary<typeof symbols> | null | undefined;

export function loadXkb(): Deno.DynamicLibrary<typeof symbols> | null {
  if (lib === undefined) {
    try {
      lib = Deno.dlopen("libxkbcommon.so.0", symbols);
    } catch {
      lib = null;
    }
  }
  return lib;
}

const XKB_STATE_MODS_EFFECTIVE = 1 << 3;
const XKB_KEYMAP_FORMAT_TEXT_V1 = 1;
const INVALID = 0xffffffff;

/** Wraps an xkb keymap + state pair built from a compositor keymap string. */
export class XkbKeymap {
  readonly keymap: Deno.PointerObject;
  readonly state: Deno.PointerObject;
  #mods: [number, number][] = [];

  private constructor(keymap: Deno.PointerObject, state: Deno.PointerObject) {
    const x = loadXkb()!;
    this.keymap = keymap;
    this.state = state;
    const table: [string, Mod][] = [
      ["Shift", Mod.Shift],
      ["Control", Mod.Control],
      ["Mod1", Mod.Alt],
      ["Mod4", Mod.Super],
      ["Lock", Mod.CapsLock],
      ["Mod2", Mod.NumLock],
    ];
    for (const [name, bit] of table) {
      const idx = x.symbols.xkb_keymap_mod_get_index(keymap, cstr(name));
      if (idx !== INVALID) this.#mods.push([idx, bit]);
    }
  }

  static #context: Deno.PointerValue = null;

  /** Builds a keymap from a NUL terminated keymap string in native memory. */
  static fromString(str: Deno.PointerObject): XkbKeymap | null {
    const x = loadXkb();
    if (!x) return null;
    XkbKeymap.#context ??= x.symbols.xkb_context_new(0);
    if (!XkbKeymap.#context) return null;
    const km = x.symbols.xkb_keymap_new_from_string(
      XkbKeymap.#context,
      str,
      XKB_KEYMAP_FORMAT_TEXT_V1,
      0,
    );
    if (!km) return null;
    const st = x.symbols.xkb_state_new(km);
    if (!st) {
      x.symbols.xkb_keymap_unref(km);
      return null;
    }
    return new XkbKeymap(km, st);
  }

  updateMask(
    depressed: number,
    latched: number,
    locked: number,
    group: number,
  ) {
    loadXkb()!.symbols.xkb_state_update_mask(
      this.state,
      depressed,
      latched,
      locked,
      0,
      0,
      group,
    );
  }

  get modifiers(): number {
    const x = loadXkb()!;
    let m = 0;
    for (const [idx, bit] of this.#mods) {
      if (
        x.symbols.xkb_state_mod_index_is_active(
          this.state,
          idx,
          XKB_STATE_MODS_EFFECTIVE,
        ) === 1
      ) m |= bit;
    }
    return m;
  }

  /** Unicode codepoint produced by an X/xkb keycode (evdev + 8), or 0. */
  codepoint(keycode: number): number {
    return loadXkb()!.symbols.xkb_state_key_get_utf32(this.state, keycode);
  }

  repeats(keycode: number): boolean {
    return loadXkb()!.symbols.xkb_keymap_key_repeats(this.keymap, keycode) ===
      1;
  }

  destroy() {
    const x = loadXkb()!;
    x.symbols.xkb_state_unref(this.state);
    x.symbols.xkb_keymap_unref(this.keymap);
  }
}

/** Converts an X11 keysym to a Unicode codepoint (0 if none). */
export function keysymToCodepoint(keysym: number): number {
  const x = loadXkb();
  if (x) return x.symbols.xkb_keysym_to_utf32(keysym);
  // Latin-1 keysyms map 1:1, directly encoded Unicode keysyms use 0x01000000.
  if (
    (keysym >= 0x20 && keysym <= 0x7e) || (keysym >= 0xa0 && keysym <= 0xff)
  ) {
    return keysym;
  }
  if ((keysym & 0xff000000) === 0x01000000) return keysym & 0x00ffffff;
  return 0;
}

/** Text produced by a key press, following GLFW's char callback rules. */
export function textFor(codepoint: number, mods: number): string | null {
  if (codepoint < 32 || (codepoint > 126 && codepoint < 160)) return null;
  if (mods & (Mod.Control | Mod.Super)) return null;
  return String.fromCodePoint(codepoint);
}
