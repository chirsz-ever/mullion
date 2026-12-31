// A tiny paint program exercising mouse/keyboard input and the canvas.
// deno run --allow-ffi --allow-env examples/paint.ts
import { EventType, Key, MouseButton, WindowBuilder } from "../mod.ts";

const window = new WindowBuilder(
  "Paint — drag to draw, C clears, 1-5 colors, wheel = size",
  800,
  600,
)
  .resizable()
  .minSize(200, 150)
  .build();
const canvas = window.canvas();
window.setCursor("crosshair");

const colors: [number, number, number][] = [
  [20, 20, 20],
  [220, 50, 47],
  [38, 139, 210],
  [133, 153, 0],
  [181, 137, 0],
];
let color = colors[0];
let size = 6;
let drawing = false;
let last: [number, number] | null = null;
const strokes: {
  c: [number, number, number];
  s: number;
  pts: [number, number][];
}[] = [];

for await (const e of window.events()) {
  switch (e.type) {
    case EventType.Close:
      window.close();
      break;
    case EventType.MouseDown:
      if (e.button === MouseButton.Left) {
        drawing = true;
        strokes.push({ c: color, s: size, pts: [[e.x, e.y]] });
        last = [e.x, e.y];
      }
      break;
    case EventType.MouseUp:
      drawing = false;
      last = null;
      break;
    case EventType.MouseMove:
      if (drawing && last) {
        strokes.at(-1)!.pts.push([e.x, e.y]);
        last = [e.x, e.y];
      }
      break;
    case EventType.Wheel:
      size = Math.max(1, Math.min(60, size + Math.sign(e.deltaY)));
      break;
    case EventType.KeyDown:
      if (e.key === Key.C) strokes.length = 0;
      if (e.key >= Key.Digit1 && e.key <= Key.Digit5) {
        color = colors[e.key - Key.Digit1];
      }
      if (e.key === Key.Escape) window.close();
      break;
    case EventType.Draw: {
      canvas.setDrawColor(250, 250, 245);
      canvas.clear();
      for (const st of strokes) {
        canvas.setDrawColor(...st.c);
        for (let i = 0; i < st.pts.length; i++) {
          const [x1, y1] = st.pts[Math.max(0, i - 1)], [x2, y2] = st.pts[i];
          const steps = Math.max(1, Math.hypot(x2 - x1, y2 - y1) / 2);
          for (let t = 0; t <= steps; t++) {
            canvas.fillCircle(
              x1 + (x2 - x1) * t / steps,
              y1 + (y2 - y1) * t / steps,
              st.s / 2,
            );
          }
        }
      }
      // palette
      colors.forEach((c, i) => {
        canvas.setDrawColor(...c);
        canvas.fillRect(10 + i * 28, 10, 22, 22);
        if (c === color) {
          canvas.setDrawColor(255, 255, 255);
          canvas.drawRect(8 + i * 28, 8, 26, 26);
        }
      });
      const { x, y } = window.cursorPosition;
      canvas.setDrawColor(...color, 90);
      canvas.fillCircle(x, y, size / 2);
      canvas.present();
      break;
    }
  }
}
