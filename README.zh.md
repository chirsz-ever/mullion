> 声明：本库及本文档由 Opus 5.5（Anthropic's Claude）生成。

[English](README.md) | 简体中文

# mullion

纯 TypeScript 实现的 Deno 跨平台窗口库：直接通过 Deno FFI
调用系统库，**不需要编译任何原生代码**，也不依赖 GLFW / SDL。

实现逻辑参考 [GLFW](../glfw)（`x11_*.c`、`wl_*.c`），API 设计参考
[deno_sdl2](https://github.com/littledivy/deno_sdl2)（`WindowBuilder`、`canvas()`、`for await … events()`）和
[dwm](https://github.com/deno-windowing/dwm)（`createWindow`、窗口属性、DOM
风格事件、`mainloop`）。

目前支持的后端：

| 后端    | 使用的系统库                                                            |
| ------- | ----------------------------------------------------------------------- |
| X11     | `libX11.so.6`、`libxkbcommon.so.0`（可选）                              |
| Wayland | `libwayland-client.so.0`、`libxkbcommon.so.0`、`libwayland-cursor.so.0` |

## 快速开始

```ts
import { EventType, WindowBuilder } from "./mod.ts";

const window = new WindowBuilder("Hello, Deno!", 640, 480).resizable().build();
const canvas = window.canvas();

for await (const event of window.events()) {
  if (event.type === EventType.Close) break;
  if (event.type === EventType.Draw) {
    canvas.setDrawColor(30, 120, 200);
    canvas.clear();
    canvas.fillCircle(320, 240, 50);
    canvas.present();
  }
}
window.close();
```

```bash
deno run --allow-ffi --allow-env examples/hello.ts
```

dwm 风格：

```ts
import { createWindow, EventType, mainloop } from "./mod.ts";

const window = createWindow({ title: "Events", width: 640, height: 400 });
addEventListener("resize", (e) => console.log(e.detail));
window.on(EventType.KeyDown, (e) => console.log(e.code, e.mods));

await mainloop(() => {/* 每帧绘制 */});
```

## 选择后端

默认规则与 GLFW 相同：`XDG_SESSION_TYPE=wayland` 时优先用 Wayland，失败再回退到
X11。 可以用环境变量强制指定：

```bash
DENO_WINDOW_BACKEND=x11 deno run --allow-ffi --allow-env examples/events.ts
```

## API 概览

- `WindowBuilder(title, w, h)`：`.resizable() .borderless() .hidden() .maximized() .fullscreen() .alwaysOnTop() .appId() .minSize() .maxSize() .build()`
- `createWindow(options)`：dwm 风格的创建方式
- `Window`
  - 属性：`title` `size` `width` `height` `framebufferSize` `scale`
    `scaleFramebuffer` `position` `cursorPosition` `focused` `maximized`
    `minimized` `fullscreen` `visible` `shouldClose` `backend`
  - 方法：`canvas()` `present(pixels)` `events(wait?)` `on(type, fn)`
    `setCursor(icon)` `setSizeLimits()` `setResizable()` `minimize()`
    `maximize()` `restore()` `show()` `hide()` `raise()` `rawHandles()`
    `windowSurface()` `close()`
  - 继承自 `EventTarget`，事件也会派发到 `globalThis`；可以对 `close` 事件调用
    `preventDefault()` 阻止 `mainloop` 关闭窗口
- `Canvas`（CPU 软件渲染，自动按 HiDPI 缩放）：`setDrawColor` `clear` `present`
  `drawPoint(s)` `drawLine(s)` `drawRect(s)` `fillRect(s)` `fillCircle`
  `putImageData` `pixels`
- `mainloop(frame?, { wait? })`、`pollEvents()`、`waitEvents(timeout?)`
- 事件：`EventType`（`close` `draw` `refresh` `resize` `move` `focus` `blur`
  `minimize` `maximize` `keydown` `keyup` `textinput` `mousemove` `mousedown`
  `mouseup` `mouseenter` `mouseleave` `wheel`），以及 `Key`（数值与 GLFW
  键码一致）、`Mod`、`MouseButton`

### HiDPI

`width` / `height` / `size` 是逻辑单位；`framebufferSize` 是物理像素大小，等于
`size × scale`。Wayland 下 `scale` 跟随输出设备的 preferred buffer scale（例如
200% 输出上为 2），所以 `Canvas`、`framebufferSize`、`present()` 和
`windowSurface()` 都按完整物理分辨率工作。设置 `scaleFramebuffer: false`（或
`.unscaledFramebuffer()`）可让帧缓冲保持逻辑大小，对应 GLFW 的
`GLFW_SCALE_FRAMEBUFFER`。

### WebGPU

`window.windowSurface()` 返回 `Deno.UnsafeWindowSurface`，需要加
`--unstable-webgpu`。它按帧缓冲（物理像素）大小创建，并会在窗口改变大小或缩放比例变化时自动调整尺寸，
因此配置画布上下文时请使用 `surface.width` / `surface.height`：

```ts
const surface = window.windowSurface();
const context = surface.getContext("webgpu") as GPUCanvasContext;
const configure = () =>
  context.configure({
    device,
    format,
    width: surface.width,
    height: surface.height,
  });
configure();
// 收到 EventType.Resize 时调用 configure()，然后用 context.getCurrentTexture() 绘制
```

```bash
deno run --allow-ffi --allow-env --unstable-webgpu examples/webgpu.ts
```

## 实现说明

```
mod.ts                      公共导出
src/window.ts               Window / WindowBuilder / mainloop（与平台无关）
src/canvas.ts               软件 2D Canvas
src/events.ts               事件类型
src/backend.ts              后端接口（相当于 GLFW 的 _GLFWplatform）
src/platform.ts             后端选择
src/xkb.ts                  libxkbcommon 绑定
src/ffi/native.ts           libc 绑定、原生内存、异步 poll、eventfd
src/x11/backend.ts          X11 后端（移植自 x11_init.c / x11_window.c）
src/wayland/client.ts       Wayland 协议运行时（替代 wayland-scanner）
src/wayland/backend.ts      Wayland 后端（移植自 wl_init.c / wl_window.c）
src/wayland/libdecor.ts     libdecor 绑定（GTK 插件装饰）
src/keys_generated.ts       由 tools/gen_keys.ts 从 GLFW 源码生成
src/wayland/protocols_generated.ts  由 tools/gen_wayland_protocols.ts 从 glfw/deps/wayland/*.xml 生成
```

- **Wayland 不需要 wayland-scanner**：生成器把协议 XML 转成 TS
  数据，启动时在原生内存中构造 `struct wl_interface` 表；请求通过
  `wl_proxy_marshal_array_flags` 发送，事件统一由一个 `wl_proxy_add_dispatcher`
  FFI 回调解码后派发。
- **不阻塞 JS 线程**：等待事件时，`poll(2)` 以 `nonblocking` FFI
  调用的方式在工作线程上执行， 定时器、Promise 和其他异步任务照常运行；`eventfd`
  用来唤醒等待。
- **装饰**：X11 由窗口管理器绘制。Wayland 在合成器支持时优先使用
  `xdg-decoration` 服务端装饰；否则，如果安装了 libdecor（`libdecor-0.so.0` 及其
  GTK 插件 `libdecor-gtk.so`），就像 GLFW 一样使用 libdecor，它在 `wl_display`
  事件之外有自己的 dispatch 循环。没有 libdecor 时，仿照 GLFW 的 fallback
  decorations 用子表面绘制客户端标题栏和边框，额外画出关闭/最大化/最小化按钮，
  支持拖动移动、边缘缩放和右键窗口菜单。可以用 `MULLION_LIBDECOR=0` 禁用
  libdecor。
- **Wayland HiDPI**：会把 `wl_surface.set_buffer_scale` 设为 preferred buffer
  scale（输出缩放）， 使 `wl_shm` 缓冲和 GPU swapchain
  都按物理分辨率解释；`framebufferSize` 向应用报告物理像素大小。
- **呈现**：`Canvas.present()` 在 X11 上走 `XPutImage`，在 Wayland 上走 `wl_shm`
  缓冲池：共用一个
  memfd/mmap，按偏移切分缓冲区并回收已释放的空间，最近用过的尺寸也会保留复用，
  因此改变窗口大小时不必为每个尺寸新建共享内存； Wayland 下 `events()` 的 `Draw`
  事件按 frame callback 节流（与显示器刷新率同步），X11 下约为 60Hz。
- **键盘**：键码表直接从 GLFW 生成（evdev → `Key`）；Wayland 用 xkbcommon
  处理键位映射、修饰键和按键重复； X11 通过
  XIM（`Xutf8LookupString`）获取文本输入，并开启 detectable auto-repeat。

重新生成代码：

```bash
deno task gen
```

## 已知限制

- 只实现了
  Linux（X11、Wayland）后端；其他平台的接口已经预留（`src/backend.ts`）。
- Wayland
  协议本身不允许客户端获取或设置窗口位置、查询最小化状态，也不允许隐藏/激活窗口，
  所以 `position` 返回 `null`，`hide()` / `raise()` 不生效（这些行为与 GLFW
  一致）。
- 暂未实现：OpenGL/EGL
  上下文、剪贴板、拖放、多显示器查询、自定义光标图像、Wayland 指针锁定、Wayland
  分数缩放、X11 HiDPI 缩放。
- Wayland 下合成器在窗口映射时会短暂发送多个 `preferred_buffer_scale`（GNOME 在
  200% 下为 2 → 1 → 2）；窗口会跟随这些变化，应用应响应 `resize`
  事件，而不要假定第一个值就是最终值。
