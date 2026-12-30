import crypto from "node:crypto";
import path from "node:path";
import { Worker } from "node:worker_threads";

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
export const MAX_WASM_BYTES = 2 * 1024 * 1024; // 2 MiB hard upload/fetch cap
export const DEFAULT_MAX_MEMORY_PAGES = 16; // 1 MiB linear memory cap
export const DEFAULT_WASM_TIMEOUT_MS = 1_500;
const MAX_CONCURRENT_WASM_WORKERS = 4;
const MAX_QUEUED_WASM_WORKERS = 16;

let activeWasmWorkers = 0;
const wasmWaitQueue: Array<() => void> = [];

function acquireWasmSlot(): (() => void) | null {
  if (activeWasmWorkers < MAX_CONCURRENT_WASM_WORKERS) {
    activeWasmWorkers += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = wasmWaitQueue.shift();
      if (next) {
        next();
      } else {
        activeWasmWorkers = Math.max(0, activeWasmWorkers - 1);
      }
    };
  }
  return null;
}

function waitForWasmSlot(): Promise<(() => void) | null> {
  const immediate = acquireWasmSlot();
  if (immediate) return Promise.resolve(immediate);
  if (wasmWaitQueue.length >= MAX_QUEUED_WASM_WORKERS) return Promise.resolve(null);
  return new Promise((resolve) => {
    wasmWaitQueue.push(() => {
      let released = false;
      resolve(() => {
        if (released) return;
        released = true;
        const next = wasmWaitQueue.shift();
        if (next) {
          next();
        } else {
          activeWasmWorkers = Math.max(0, activeWasmWorkers - 1);
        }
      });
    });
  });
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

/**
 * Parses WebAssembly binary section id 5 (Memory) BEFORE instantiation so crafted modules
 * declaring huge initial/maximum linear memory pages cannot OOM the worker outside V8's heap cap.
 */
export function inspectWasmMemoryLimits(
  bytes: Uint8Array,
  maxMemoryPages = DEFAULT_MAX_MEMORY_PAGES
): { ok: true; hasMemory: boolean; initialPages?: number; maxPages?: number } | { ok: false; code: string; error: string } {
  let pos = 8;
  while (pos < bytes.length) {
    const sectionId = bytes[pos++];
    const sizeInfo = readUleb128(bytes, pos);
    if (!sizeInfo) {
      return { ok: false, code: "invalid_wasm", error: "Truncated WASM section length" };
    }
    pos = sizeInfo.next;
    const sectionEnd = pos + sizeInfo.value;
    if (sectionEnd > bytes.length || sectionEnd < pos) {
      return { ok: false, code: "invalid_wasm", error: "WASM section extends beyond binary length" };
    }
    if (sectionId === 5) {
      const countInfo = readUleb128(bytes, pos);
      if (!countInfo) {
        return { ok: false, code: "invalid_wasm", error: "Invalid WASM memory section count" };
      }
      if (countInfo.value > 1) {
        return { ok: false, code: "memory_limit_exceeded", error: "WASM module declares multiple linear memories" };
      }
      if (countInfo.value === 1) {
        let p = countInfo.next;
        if (p >= sectionEnd) {
          return { ok: false, code: "invalid_wasm", error: "Truncated WASM memory limits flag" };
        }
        const flags = bytes[p++];
        // Require non-shared 32-bit memory (0x00 or 0x01) with explicit bounded maximum (0x01)
        if (flags !== 0x01) {
          return {
            ok: false,
            code: "memory_limit_exceeded",
            error:
              flags === 0x00
                ? "WASM memory section must declare an explicit maximum page limit"
                : `Unsupported or disallowed WASM memory flags (0x${flags.toString(16)})`,
          };
        }
        const minInfo = readUleb128(bytes, p);
        if (!minInfo || minInfo.next > sectionEnd) {
          return { ok: false, code: "invalid_wasm", error: "Truncated WASM memory initial pages" };
        }
        const maxInfo = readUleb128(bytes, minInfo.next);
        if (!maxInfo || maxInfo.next > sectionEnd) {
          return { ok: false, code: "invalid_wasm", error: "Truncated WASM memory maximum pages" };
        }
        if (minInfo.value > maxMemoryPages || maxInfo.value > maxMemoryPages || minInfo.value > maxInfo.value) {
          return {
            ok: false,
            code: "memory_limit_exceeded",
            error: `WASM memory limits (${minInfo.value}..${maxInfo.value} pages) exceed sandbox cap (${maxMemoryPages} pages)`,
          };
        }
        return { ok: true, hasMemory: true, initialPages: minInfo.value, maxPages: maxInfo.value };
      }
      return { ok: true, hasMemory: false };
    }
    pos = sectionEnd;
  }
  return { ok: true, hasMemory: false };
}

export interface WasmValidationResult {
  ok: boolean;
  sha256?: string;
  importsCount?: number;
  exports?: string[];
  code?: string;
  error?: string;
}

export interface WasmExecutionResult {
  ok: boolean;
  result?: number;
  sha256?: string;
  verified: boolean;
  runtime: "v8-wasm-isolate";
  executionMs: number;
  memoryBytes?: number;
  code?: string;
  error?: string;
}

function normalizeDigest(raw?: string): string | null {
  if (!raw) return null;
  const clean = raw.trim().toLowerCase().replace(/^0x/, "");
  return /^[0-9a-f]{64}$/.test(clean) ? `0x${clean}` : null;
}

export function computeWasmSha256(bytes: Uint8Array): string {
  return `0x${crypto.createHash("sha256").update(bytes).digest("hex")}`;
}

export function validateWasmBinary(
  bytes: Uint8Array,
  opts?: { expectedSha256?: string; maxBytes?: number; maxMemoryPages?: number }
): WasmValidationResult {
  const maxBytes = opts?.maxBytes ?? MAX_WASM_BYTES;
  const maxMemoryPages = Math.max(1, Math.min(64, Math.floor(opts?.maxMemoryPages ?? DEFAULT_MAX_MEMORY_PAGES)));
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8) {
    return { ok: false, code: "invalid_wasm", error: "WASM binary must be at least 8 bytes" };
  }
  if (bytes.byteLength > maxBytes) {
    return { ok: false, code: "wasm_too_large", error: `WASM binary exceeds ${maxBytes} byte limit` };
  }
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== WASM_MAGIC[i]) {
      return { ok: false, code: "bad_magic", error: "Invalid WebAssembly v1 magic header" };
    }
  }
  const actualSha = computeWasmSha256(bytes);
  if (opts?.expectedSha256) {
    const expected = normalizeDigest(opts.expectedSha256);
    if (!expected || expected !== actualSha) {
      return {
        ok: false,
        sha256: actualSha,
        code: "sha256_mismatch",
        error: `WASM SHA-256 mismatch: expected ${opts.expectedSha256}, got ${actualSha}`,
      };
    }
  }
  const memCheck = inspectWasmMemoryLimits(bytes, maxMemoryPages);
  if (!memCheck.ok) {
    return { ok: false, sha256: actualSha, code: memCheck.code, error: memCheck.error };
  }
  const copyBuf = new Uint8Array(bytes);
  if (!WebAssembly.validate(copyBuf)) {
    return { ok: false, sha256: actualSha, code: "invalid_wasm", error: "WebAssembly.validate() rejected binary" };
  }
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(copyBuf);
  } catch (err) {
    return {
      ok: false,
      sha256: actualSha,
      code: "compile_failed",
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length > 0) {
    return {
      ok: false,
      sha256: actualSha,
      importsCount: imports.length,
      code: "disallowed_imports",
      error: `Sandbox prohibits host imports (found ${imports.length}); compile pure zero-import WASM`,
    };
  }
  const exportedNames = WebAssembly.Module.exports(mod).map((e) => e.name);
  return { ok: true, sha256: actualSha, importsCount: 0, exports: exportedNames };
}

/**
 * Executes a verified, zero-import WebAssembly binary inside an isolated Node `worker_threads`
 * sandbox with strict linear memory limits and a hard wall-clock kill timeout.
 */
export async function executeWasmInSandbox(params: {
  bytes: Uint8Array;
  expectedSha256: string;
  fnName?: string;
  args?: number[];
  timeoutMs?: number;
  maxMemoryPages?: number;
}): Promise<WasmExecutionResult> {
  const start = performance.now();
  const maxMemoryPages = Math.max(1, Math.min(64, Math.floor(params.maxMemoryPages ?? DEFAULT_MAX_MEMORY_PAGES)));
  const validation = validateWasmBinary(params.bytes, {
    expectedSha256: params.expectedSha256,
    maxMemoryPages,
  });
  if (!validation.ok) {
    return {
      ok: false,
      verified: false,
      runtime: "v8-wasm-isolate",
      executionMs: Number((performance.now() - start).toFixed(2)),
      sha256: validation.sha256,
      code: validation.code,
      error: validation.error,
    };
  }

  const releaseSlot = await waitForWasmSlot();
  if (!releaseSlot) {
    return {
      ok: false,
      verified: true,
      runtime: "v8-wasm-isolate",
      executionMs: Number((performance.now() - start).toFixed(2)),
      sha256: validation.sha256,
      code: "concurrency_limit_exceeded",
      error: "WASM sandbox is temporarily at max concurrent worker capacity; retry shortly",
    };
  }

  const workerPath = path.join(__dirname, "wasmSandboxWorker.js");
  const timeoutMs = Math.max(25, Math.min(5_000, Math.floor(params.timeoutMs ?? DEFAULT_WASM_TIMEOUT_MS)));

  try {
    return await new Promise<WasmExecutionResult>((resolve) => {
    let settled = false;
    const worker = new Worker(workerPath, {
      workerData: {
        wasmBytes: params.bytes,
        fnName: params.fnName || "score",
        args: params.args || [],
        maxMemoryPages,
      },
      resourceLimits: {
        maxOldGenerationSizeMb: 32,
        stackSizeMb: 4,
      },
    });
    const finish = (res: WasmExecutionResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => {});
      resolve(res);
    };
    const timer = setTimeout(() => {
      finish({
        ok: false,
        verified: true,
        runtime: "v8-wasm-isolate",
        sha256: validation.sha256,
        executionMs: Number((performance.now() - start).toFixed(2)),
        code: "timeout",
        error: `WASM execution exceeded ${timeoutMs}ms timeout and was terminated`,
      });
    }, timeoutMs);
    timer.unref?.();

    worker.once("message", (msg: { ok: boolean; result?: number; memoryBytes?: number; code?: string; error?: string }) => {
      finish({
        ok: msg.ok,
        result: msg.result,
        memoryBytes: msg.memoryBytes,
        sha256: validation.sha256,
        verified: true,
        runtime: "v8-wasm-isolate",
        executionMs: Number((performance.now() - start).toFixed(2)),
        ...(msg.code ? { code: msg.code } : {}),
        ...(msg.error ? { error: msg.error } : {}),
      });
    });
    worker.once("error", (err) => {
      finish({
        ok: false,
        verified: true,
        runtime: "v8-wasm-isolate",
        sha256: validation.sha256,
        executionMs: Number((performance.now() - start).toFixed(2)),
        code: "worker_error",
        error: err.message,
      });
    });
    worker.once("exit", (code) => {
      if (!settled) {
        finish({
          ok: false,
          verified: true,
          runtime: "v8-wasm-isolate",
          sha256: validation.sha256,
          executionMs: Number((performance.now() - start).toFixed(2)),
          code: "worker_exit",
          error: `WASM worker exited unexpectedly (code ${code})`,
        });
      }
    });
  });
  } finally {
    releaseSlot();
  }
}

export function getWasmSandboxStatus(verifiedBuiltinCount: number) {
  return {
    runtime: "v8-wasm-isolate",
    wasmSupported: typeof WebAssembly === "object" && typeof WebAssembly.validate === "function",
    workerIsolation: true,
    zeroHostImports: true,
    maxWasmBytes: MAX_WASM_BYTES,
    maxMemoryPages: DEFAULT_MAX_MEMORY_PAGES,
    maxMemoryBytes: DEFAULT_MAX_MEMORY_PAGES * 65_536,
    defaultTimeoutMs: DEFAULT_WASM_TIMEOUT_MS,
    verifiedBuiltinModules: verifiedBuiltinCount,
    optionalExternalAdapters: ["extism-cli", "wasmtime-cli"],
    note: "Built-in V8 WASM worker sandbox runs zero-import WebAssembly natively on Node 22+ / Alpine. External Wasmtime/Extism CLI sidecars are optional for WASI/multi-language containers.",
  };
}
