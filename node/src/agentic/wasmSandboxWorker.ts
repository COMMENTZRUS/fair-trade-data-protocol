import { parentPort, workerData } from "node:worker_threads";

interface SandboxWorkerInput {
  wasmBytes: Uint8Array;
  fnName: string;
  args: number[];
  maxMemoryPages: number;
}

function readUleb128(bytes: Uint8Array, offset: number): { value: number; next: number } | null {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < bytes.length && shift <= 28) {
    const byte = bytes[pos++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result >>> 0, next: pos };
    shift += 7;
  }
  return null;
}

function precheckMemoryLimits(bytes: Uint8Array, maxMemoryPages: number): string | null {
  let pos = 8;
  while (pos < bytes.length) {
    const sectionId = bytes[pos++];
    const sizeInfo = readUleb128(bytes, pos);
    if (!sizeInfo) return "Truncated WASM section length";
    pos = sizeInfo.next;
    const sectionEnd = pos + sizeInfo.value;
    if (sectionEnd > bytes.length || sectionEnd < pos) return "WASM section extends beyond binary length";
    if (sectionId === 5) {
      const countInfo = readUleb128(bytes, pos);
      if (!countInfo) return "Invalid WASM memory section count";
      if (countInfo.value > 1) return "Multiple linear memories disallowed";
      if (countInfo.value === 1) {
        let p = countInfo.next;
        if (p >= sectionEnd) return "Truncated WASM memory flags";
        const flags = bytes[p++];
        if (flags !== 0x01) return `WASM memory must declare explicit bounded max (flags=0x${flags.toString(16)})`;
        const minInfo = readUleb128(bytes, p);
        if (!minInfo || minInfo.next > sectionEnd) return "Truncated WASM memory initial pages";
        const maxInfo = readUleb128(bytes, minInfo.next);
        if (!maxInfo || maxInfo.next > sectionEnd) return "Truncated WASM memory maximum pages";
        if (minInfo.value > maxMemoryPages || maxInfo.value > maxMemoryPages || minInfo.value > maxInfo.value) {
          return `WASM memory limits (${minInfo.value}..${maxInfo.value} pages) exceed sandbox limit (${maxMemoryPages})`;
        }
      }
      return null;
    }
    pos = sectionEnd;
  }
  return null;
}

const port = parentPort;
if (port) {
  try {
    const input = workerData as SandboxWorkerInput;
    const rawBuf = new Uint8Array(input.wasmBytes);
    const memError = precheckMemoryLimits(rawBuf, input.maxMemoryPages);
    if (memError) {
      port.postMessage({
        ok: false,
        code: "memory_limit_exceeded",
        error: memError,
      });
      process.exit(0);
    }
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
