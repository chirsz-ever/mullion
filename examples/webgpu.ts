// WebGPU through Deno.UnsafeWindowSurface (like deno_sdl2 / dwm).
// deno run --allow-ffi --allow-env --unstable-webgpu examples/webgpu.ts
import { EventType, WindowBuilder } from "../mod.ts";

const adapter = await navigator.gpu.requestAdapter();
if (!adapter) throw new Error("no GPU adapter");
const device = await adapter.requestDevice();

const window = new WindowBuilder("WebGPU triangle", 640, 480).resizable()
  .build();
// The surface is created with the framebuffer size (physical pixels) and
// follows window resizes and scale changes on its own, so surface.width /
// surface.height stay in sync with window.framebufferSize.
const surface = window.windowSurface();
const context = surface.getContext("webgpu") as GPUCanvasContext;
const format = navigator.gpu.getPreferredCanvasFormat();
const configure = () =>
  context.configure(
    {
      device,
      format,
      width: surface.width,
      height: surface.height,
    } as GPUCanvasConfiguration,
  );
configure();

const shader = device.createShaderModule({
  code: `
    @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
      var p = array<vec2f, 3>(vec2f(0.0, 0.6), vec2f(-0.6, -0.5), vec2f(0.6, -0.5));
      return vec4f(p[i], 0.0, 1.0);
    }
    @fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
      return vec4f(0.6, 0.2 + 0.2 * sin(pos.x / 128.0), 0.2 + 0.2 * cos(pos.y / 128.0), 1.0);
    }`,
});
const pipeline = device.createRenderPipeline({
  layout: "auto",
  vertex: { module: shader, entryPoint: "vs" },
  fragment: { module: shader, entryPoint: "fs", targets: [{ format }] },
});

for await (const e of window.events()) {
  if (e.type === EventType.Close) break;
  if (e.type === EventType.Resize) {
    if (e.width > 0 && e.height > 0) {
      console.log(
        `resize: ${e.width}x${e.height} logical, ${e.framebufferWidth}x${e.framebufferHeight} px, scale ${window.scale}`,
      );
    }
    // surface.width/height are updated automatically; just reconfigure the
    // canvas context when the size actually changed.
  }
  if (e.type === EventType.Draw) {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: context.getCurrentTexture().createView(),
        clearValue: { r: 0.1, g: 0.1, b: 0.15, a: 1 },
        loadOp: "clear",
        storeOp: "store",
      }],
    });
    pass.setPipeline(pipeline);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    surface.present();
  }
}
window.close();
