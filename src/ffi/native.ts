/**
 * Low level helpers: libc bindings and native memory utilities.
 *
 * Everything that must outlive a single FFI call (protocol tables, X11
 * structures, shared memory) lives in memory obtained from libc so that it
 * is never moved by the V8 garbage collector.
 */

export const libc = Deno.dlopen(
  "libc.so.6",
  {
    poll: { parameters: ["buffer", "u64", "i32"], result: "i32" },
    poll_async: {
      name: "poll",
      parameters: ["buffer", "u64", "i32"],
      result: "i32",
      nonblocking: true,
    },
    eventfd: { parameters: ["u32", "i32"], result: "i32" },
    read: { parameters: ["i32", "buffer", "usize"], result: "isize" },
    write: { parameters: ["i32", "buffer", "usize"], result: "isize" },
    memfd_create: { parameters: ["buffer", "u32"], result: "i32" },
    ftruncate: { parameters: ["i32", "i64"], result: "i32" },
    mmap: {
      parameters: ["pointer", "usize", "i32", "i32", "i32", "i64"],
      result: "pointer",
    },
    munmap: { parameters: ["pointer", "usize"], result: "i32" },
    close: { parameters: ["i32"], result: "i32" },
    calloc: { parameters: ["usize", "usize"], result: "pointer" },
    free: { parameters: ["pointer"], result: "void" },
    access: { parameters: ["buffer", "i32"], result: "i32" },
    dlopen: { parameters: ["buffer", "i32"], result: "pointer" },
    dlsym: { parameters: ["pointer", "buffer"], result: "pointer" },
  } as const,
);

export const PROT_READ = 1;
export const PROT_WRITE = 2;
export const MAP_SHARED = 1;
export const MAP_PRIVATE = 2;
export const MFD_CLOEXEC = 1;
export const POLLIN = 1;
export const RTLD_NOW = 2;

const encoder = new TextEncoder();

/** Encodes a JS string as a NUL terminated C string. */
export function cstr(s: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(s + "\0") as Uint8Array<ArrayBuffer>;
}

export function ptrValue(p: Deno.PointerValue): bigint {
  return p === null ? 0n : BigInt(Deno.UnsafePointer.value(p));
}

export function ptrFrom(v: bigint | number): Deno.PointerValue {
  return Deno.UnsafePointer.create(BigInt(v));
}

export function readCString(p: Deno.PointerValue): string | null {
  return p === null ? null : Deno.UnsafePointerView.getCString(p);
}

/** A block of zero-initialised native memory with typed views. */
export class NativeBuffer {
  readonly ptr: Deno.PointerObject;
  readonly size: number;
  readonly view: DataView;
  readonly bytes: Uint8Array;

  constructor(size: number) {
    const p = libc.symbols.calloc(BigInt(Math.max(size, 8)), 1n);
    if (p === null) throw new Error("calloc failed");
    this.ptr = p;
    this.size = size;
    const ab = Deno.UnsafePointerView.getArrayBuffer(p, Math.max(size, 8));
    this.view = new DataView(ab);
    this.bytes = new Uint8Array(ab);
  }

  setPtr(offset: number, p: Deno.PointerValue | bigint) {
    this.view.setBigUint64(
      offset,
      typeof p === "bigint" ? p : ptrValue(p),
      true,
    );
  }

  free() {
    libc.symbols.free(this.ptr);
  }
}

/** Allocates a permanent native copy of a string (never freed). */
export function nativeString(s: string): Deno.PointerObject {
  const bytes = cstr(s);
  const buf = new NativeBuffer(bytes.length);
  buf.bytes.set(bytes);
  return buf.ptr;
}

/** Looks up an exported data symbol in an already loaded shared library. */
export function dataSymbol(lib: string, name: string): Deno.PointerValue {
  const h = libc.symbols.dlopen(cstr(lib), RTLD_NOW);
  if (h === null) return null;
  return libc.symbols.dlsym(h, cstr(name));
}

export function libraryAvailable(name: string): boolean {
  return libc.symbols.dlopen(cstr(name), RTLD_NOW) !== null;
}

function pollfds(fds: number[]): [Uint8Array<ArrayBuffer>, DataView] {
  const buf = new Uint8Array(8 * fds.length);
  const dv = new DataView(buf.buffer);
  fds.forEach((fd, i) => {
    dv.setInt32(i * 8, fd, true);
    dv.setInt16(i * 8 + 4, POLLIN, true);
  });
  return [buf, dv];
}

function readyList(dv: DataView, n: number): boolean[] {
  const r: boolean[] = [];
  for (let i = 0; i < n; i++) {
    r.push((dv.getInt16(i * 8 + 6, true) & POLLIN) !== 0);
  }
  return r;
}

/**
 * Waits until one of `fds` becomes readable without blocking the JS thread
 * (poll(2) runs on a worker thread). Returns per-fd readiness.
 */
export async function waitReadable(
  fds: number[],
  timeoutMs: number,
): Promise<boolean[]> {
  const [buf, dv] = pollfds(fds);
  const t = timeoutMs < 0 ? -1 : Math.min(Math.ceil(timeoutMs), 0x7fffffff);
  const r = await libc.symbols.poll_async(buf, BigInt(fds.length), t);
  return r > 0 ? readyList(dv, fds.length) : fds.map(() => false);
}

/** Non-blocking readiness check of a single fd. */
export function isReadable(fd: number): boolean {
  const [buf, dv] = pollfds([fd]);
  return libc.symbols.poll(buf, 1n, 0) > 0 && readyList(dv, 1)[0];
}

/** An eventfd used to wake up a pending {@link waitReadable}. */
export class Waker {
  readonly fd: number;
  #buf = new BigUint64Array(1);

  constructor() {
    // EFD_CLOEXEC | EFD_NONBLOCK
    this.fd = libc.symbols.eventfd(0, 0o2000000 | 0o4000);
    if (this.fd < 0) throw new Error("eventfd failed");
  }

  wake() {
    this.#buf[0] = 1n;
    libc.symbols.write(this.fd, new Uint8Array(this.#buf.buffer), 8n);
  }

  drain() {
    libc.symbols.read(this.fd, new Uint8Array(this.#buf.buffer), 8n);
  }

  close() {
    libc.symbols.close(this.fd);
  }
}
