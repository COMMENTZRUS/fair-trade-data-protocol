import { parentPort, workerData } from "node:worker_threads";

interface SandboxWorkerInput {
  wasmBytes: Uint8Array;
  fnName: string;
  args: number[];
  maxMemoryPages: number;
}

const port = parentPort;
if (port) {
  try {
    const input = workerData as SandboxWorkerInput;
    const rawBuf = new Uint8Array(input.wasmBytes);
    const mod = new WebAssembly.Module(rawBuf);

    // Fail-closed: strictly prohibit host imports (zero WASI, zero filesystem, zero network, zero env)
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length > 0) {
      port.postMessage({
        ok: false,
        code: "disallowed_imports",
        error: `WASM module requests ${imports.length} host import(s); sandbox enforces zero host imports`,
      });
    } else {
      const instance = new WebAssembly.Instance(mod, {});
      const mem = instance.exports.memory;
      let memoryBytes = 0;
      if (mem instanceof WebAssembly.Memory) {
        memoryBytes = mem.buffer.byteLength;
        if (memoryBytes > input.maxMemoryPages * 65_536) {
          port.postMessage({
            ok: false,
            code: "memory_limit_exceeded",
            error: `WASM memory (${memoryBytes} B) exceeds sandbox limit (${input.maxMemoryPages} pages)`,
          });
          process.exit(0);
        }
      }
      const fn = instance.exports[input.fnName];
      if (typeof fn !== "function") {
        port.postMessage({
          ok: false,
          code: "missing_export",
          error: `Exported WASM function "${input.fnName}" not found`,
        });
      } else {
        const result = (fn as (...a: number[]) => number)(...input.args.map((x) => Math.trunc(Number(x) || 0)));
        if (mem instanceof WebAssembly.Memory) {
          memoryBytes = mem.buffer.byteLength;
        }
        port.postMessage({ ok: true, result, memoryBytes });
      }
    }
  } catch (err) {
    port.postMessage({
      ok: false,
      code: "wasm_trap",
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
