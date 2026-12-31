/** Generates src/keys_generated.ts from GLFW headers.  deno run -A tools/gen_keys.ts [glfw-dir] */
const root = Deno.args[0] ?? new URL("../../glfw", import.meta.url).pathname;
const h = Deno.readTextFileSync(root + "/include/GLFW/glfw3.h");
const wl = Deno.readTextFileSync(root + "/src/wl_init.c");
const ev = Deno.readTextFileSync("/usr/include/linux/input-event-codes.h");
const keys: [string, number][] = [];
for (const m of h.matchAll(/^#define GLFW_KEY_(\w+)\s+(\d+)/gm)) {
  keys.push([m[1], +m[2]]);
}
const camel = (s: string) =>
  s.split("_").map((p) => /^\d+$/.test(p) ? p : p[0] + p.slice(1).toLowerCase())
    .join("");
const name = (s: string) => /^\d$/.test(s) ? "Digit" + s : camel(s);
const evc = new Map<string, number>();
for (const m of ev.matchAll(/^#define (KEY_\w+)\s+(\d+|0x[0-9a-f]+)/gim)) {
  evc.set(m[1], Number(m[2]));
}
let out =
  "// Generated from glfw/include/GLFW/glfw3.h and glfw/src/wl_init.c (createKeyTables)\n\n";
out +=
  "/** Keyboard keys (values match GLFW key tokens). */\nexport enum Key {\n  Unknown = -1,\n";
for (const [k, v] of keys) out += `  ${name(k)} = ${v},\n`;
out +=
  "}\n\n/** Linux evdev scancode -> Key. Shared by Wayland and X11 (X keycode = evdev + 8). */\nexport const EVDEV_TO_KEY: Record<number, Key> = {\n";
for (const m of wl.matchAll(/keycodes\[(KEY_\w+)\]\s*=\s*GLFW_KEY_(\w+);/g)) {
  const code = evc.get(m[1]);
  if (code === undefined) throw m[1];
  out += `  ${code}: Key.${name(m[2])}, // ${m[1]}\n`;
}
out += "};\n";
Deno.writeTextFileSync(
  new URL("../src/keys_generated.ts", import.meta.url).pathname,
  out,
);
