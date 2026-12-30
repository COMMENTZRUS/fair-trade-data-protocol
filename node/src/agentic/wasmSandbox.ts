import crypto from "node:crypto";
import path from "node:path";
import { Worker } from "node:worker_threads";

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
export const MAX_WASM_BYTES = 2 * 1024 * 1024; // 2 MiB hard upload/fetch cap
export const DEFAULT_MAX_MEMORY_PAGES = 16; // 1 MiB linear memory cap
export const DEFAULT_WASM_TIMEOUT_MS = 250;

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
  opts?: { expectedSha256?: string; maxBytes?: number }
): WasmValidationResult {
  const maxBytes = opts?.maxBytes ?? MAX_WASM_BYTES;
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
  const validation = validateWasmBinary(params.bytes, { expectedSha256: params.expectedSha256 });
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

  const workerPath = path.join(__dirname, "wasmSandboxWorker.js");
  const timeoutMs = Math.max(25, Math.min(5_000, Math.floor(params.timeoutMs ?? DEFAULT_WASM_TIMEOUT_MS)));
  const maxMemoryPages = Math.max(1, Math.min(64, Math.floor(params.maxMemoryPages ?? DEFAULT_MAX_MEMORY_PAGES)));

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
