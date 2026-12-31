// dwm-style: listeners on globalThis + mainloop.
// deno run --allow-ffi --allow-env examples/events.ts
import {
  createWindow,
  EventType,
  Key,
  mainloop,
  Mod,
  type WindowDomEvent,
} from "../mod.ts";

const window = createWindow({ title: "Events", width: 640, height: 400 });
const canvas = window.canvas();
console.log("backend:", window.backend, "scale:", window.scale);

const log = (e: Event) => console.log((e as WindowDomEvent).detail);
for (
  const t of [
    EventType.Resize,
    EventType.Move,
    EventType.Focus,
    EventType.Blur,
    EventType.Maximize,
    EventType.Minimize,
    EventType.MouseDown,
    EventType.MouseUp,
    EventType.MouseEnter,
    EventType.MouseLeave,
    EventType.Wheel,
    EventType.KeyUp,
    EventType.TextInput,
  ]
) addEventListener(t, log);

window.on(EventType.KeyDown, (e) => {
  console.log(
    "keydown",
    e.code,
    e.scancode,
    e.mods,
    e.repeat ? "(repeat)" : "",
  );
  if (e.key === Key.Escape) window.close();
  if (e.key === Key.F) window.fullscreen = !window.fullscreen;
  if (e.key === Key.M) window.maximized = !window.maximized;
  if (e.key === Key.I) window.minimize();
  if (e.key === Key.T && e.mods & Mod.Control) {
    window.title = `Events @ ${new Date().toLocaleTimeString()}`;
  }
});

window.on(EventType.Close, () => console.log("close requested"));

await mainloop(() => {
  canvas.setDrawColor(24, 24, 32);
  canvas.clear();
  const { x, y } = window.cursorPosition;
  canvas.setDrawColor(window.focused ? 80 : 120, 200, 120);
  canvas.fillCircle(x, y, 12);
  canvas.present();
});
console.log("all windows closed");
