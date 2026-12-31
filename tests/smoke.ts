// Opens a window for ~2s, animates the canvas and reports what happened.
// DENO_WINDOW_BACKEND=x11|wayland deno run --allow-ffi --allow-env tests/smoke.ts
import { EventType, WindowBuilder } from "../mod.ts";

const window = new WindowBuilder("mullion smoke test", 320, 200).resizable()
  .build();
const canvas = window.canvas();
const seen: Record<string, number> = {};
const start = performance.now();
let frames = 0;
for await (const e of window.events()) {
  seen[e.type] = (seen[e.type] ?? 0) + 1;
  if (e.type === EventType.Draw) {
    frames++;
    canvas.setDrawColor(frames % 255, 100, 200);
    canvas.clear();
    canvas.fillCircle(160, 100, 40);
    canvas.present();
  }
  if (e.type === EventType.Close || performance.now() - start > 2000) break;
}
const secs = (performance.now() - start) / 1000;
console.log(JSON.stringify({
  backend: window.backend,
  size: window.size,
  framebuffer: window.framebufferSize,
  scale: window.scale,
  visible: window.visible,
  fps: Math.round(frames / secs),
  events: seen,
}));
window.close();
