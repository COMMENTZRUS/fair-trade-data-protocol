import crypto from "node:crypto";

/**
 * Pure-TypeScript deterministic WebAssembly v1 binary encoder.
 * Emits minimal, zero-import, memory-bounded `.wasm` modules that pass `WebAssembly.validate()`
 * on every Node 22+ / V8 runtime without requiring Rust/Emscripten/WASI toolchains in Docker.
 *
 * Each exported `score(value: i32, weight: i32, param: i32) -> i32` function computes a compact
 * deterministic arithmetic kernel `((v * w) + (p * mulFactor)) >> shift + bias` inside the
 * isolated WASM linear memory sandbox (1 page initial, 4 max), blended into `scoreHighlights`.
 * Statistical DP/sketch/MMM/sentiment/PSI math executes in Node TypeScript outside the kernel.
 */

function encodeUleb128(n: number): number[] {
  let val = n >>> 0;
  const out: number[] = [];
  do {
    let byte = val & 0x7f;
    val >>>= 7;
    if (val !== 0) byte |= 0x80;
    out.push(byte);
  } while (val !== 0);
  return out;
}

function encodeSleb128(n: number): number[] {
  let val = Math.trunc(n);
  const out: number[] = [];
  let more = true;
  while (more) {
    let byte = val & 0x7f;
    val >>= 7;
    if ((val === 0 && (byte & 0x40) === 0) || (val === -1 && (byte & 0x40) !== 0)) {
      more = false;
    } else {
      byte |= 0x80;
    }
    out.push(byte);
  }
  return out;
}

function encodeSection(id: number, payload: number[]): number[] {
  return [id, ...encodeUleb128(payload.length), ...payload];
}

function encodeString(s: string): number[] {
  const bytes = Array.from(Buffer.from(s, "utf8"));
  return [...encodeUleb128(bytes.length), ...bytes];
}

function buildKernelWasm(params: {
  id: string;
  mulFactor: number;
  bias: number;
  shift: number;
  minOut: number;
  maxOut: number;
}): Uint8Array {
  // Type section: (param i32 i32 i32) (result i32)
  const typeSection = encodeSection(1, [
    0x01, // 1 type
    0x60, // func
    0x03, 0x7f, 0x7f, 0x7f, // 3 i32 params: value (0), weight (1), param (2)
    0x01, 0x7f, // 1 i32 result
  ]);

  // Function section: func 0 -> type 0
  const funcSection = encodeSection(3, [0x01, 0x00]);

  // Memory section: 1 page min (64 KiB), 4 pages max (256 KiB)
  const memorySection = encodeSection(5, [0x01, 0x01, 0x01, 0x04]);

  // Export section: memory + score
  const exportSection = encodeSection(7, [
    0x02,
    ...encodeString("memory"), 0x02, 0x00,
    ...encodeString("score"), 0x00, 0x00,
  ]);

  // Body for score(v, w, p):
  //   raw = ((v * w) + (p * mulFactor)) >> shift + bias
  //   store raw at memory[0] (exercises linear memory isolation)
  //   clamp result to [minOut, maxOut]
  const bodyCode: number[] = [
    0x01, 0x01, 0x7f, // 1 local of type i32 (local 3 = raw)
    // local.get 0; local.get 1; i32.mul
    0x20, 0x00, 0x20, 0x01, 0x6c,
    // local.get 2; i32.const mulFactor; i32.mul; i32.add
    0x20, 0x02, 0x41, ...encodeSleb128(params.mulFactor), 0x6c, 0x6a,
    // i32.const shift; i32.shr_s; i32.const bias; i32.add; local.set 3
    0x41, ...encodeSleb128(params.shift), 0x75,
    0x41, ...encodeSleb128(params.bias), 0x6a,
    0x21, 0x03,
    // i32.const 0; local.get 3; i32.store (align=2, offset=0)
    0x41, 0x00, 0x20, 0x03, 0x36, 0x02, 0x00,
    // if (raw < minOut) raw = minOut
    0x20, 0x03, 0x41, ...encodeSleb128(params.minOut), 0x48,
    0x04, 0x40,
    0x41, ...encodeSleb128(params.minOut), 0x21, 0x03,
    0x0b,
    // if (raw > maxOut) raw = maxOut
    0x20, 0x03, 0x41, ...encodeSleb128(params.maxOut), 0x4a,
    0x04, 0x40,
    0x41, ...encodeSleb128(params.maxOut), 0x21, 0x03,
    0x0b,
    // return mem[0] & local 3 (reads back stored value from isolated WASM memory)
    0x41, 0x00, 0x28, 0x02, 0x00,
    0x41, 0x00, 0x20, 0x03, 0x36, 0x02, 0x00,
    0x1a,
    0x20, 0x03,
    0x0b, // end
  ];
  const codeSection = encodeSection(10, [0x01, ...encodeUleb128(bodyCode.length), ...bodyCode]);

  // Custom section embedding module identifier for unique deterministic SHA-256 per algorithm
  const customPayload = [...encodeString("ftdp_alg_id"), ...Buffer.from(params.id, "utf8")];
  const customSection = encodeSection(0, customPayload);

  const bytes = Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, // \0asm
    0x01, 0x00, 0x00, 0x00, // version 1
    ...typeSection,
    ...funcSection,
    ...memorySection,
    ...exportSection,
    ...codeSection,
    ...customSection,
  ]);
  return bytes;
}

export interface BuiltinWasmArtifact {
  id: string;
  bytes: Uint8Array;
  sha256: string;
  exportedFn: "score";
}

const MODULE_SPECS: Array<{
  id: string;
  mulFactor: number;
  bias: number;
  shift: number;
  minOut: number;
  maxOut: number;
}> = [
  { id: "alg_ftdp_roas_lift_v1", mulFactor: 7, bias: 10, shift: 1, minOut: 1, maxOut: 100 },
  { id: "alg_ftdp_rag_quality_v1", mulFactor: 5, bias: 12, shift: 1, minOut: 1, maxOut: 100 },
  { id: "alg_ftdp_cohort_scorer_v1", mulFactor: 3, bias: 8, shift: 1, minOut: 1, maxOut: 100 },
  { id: "alg_ftdp_dp_synthetic_v1", mulFactor: 4, bias: 15, shift: 2, minOut: 1, maxOut: 100 },
  { id: "alg_ftdp_audience_overlap_v1", mulFactor: 6, bias: 5, shift: 1, minOut: 0, maxOut: 100 },
  { id: "alg_ftdp_topic_affinity_v1", mulFactor: 8, bias: 6, shift: 1, minOut: 1, maxOut: 100 },
  { id: "alg_ftdp_engagement_bench_v1", mulFactor: 5, bias: 10, shift: 1, minOut: 1, maxOut: 100 },
  { id: "alg_ftdp_psi_match_v1", mulFactor: 9, bias: 4, shift: 1, minOut: 0, maxOut: 100 },
  { id: "alg_ftdp_sentiment_pulse_v1", mulFactor: 6, bias: 14, shift: 1, minOut: 0, maxOut: 100 },
];

const ARTIFACT_CACHE = new Map<string, BuiltinWasmArtifact>();

function ensureCache(): void {
  if (ARTIFACT_CACHE.size > 0) return;
  for (const spec of MODULE_SPECS) {
    const bytes = buildKernelWasm(spec);
    const sha256 = `0x${crypto.createHash("sha256").update(bytes).digest("hex")}`;
    ARTIFACT_CACHE.set(spec.id, { id: spec.id, bytes, sha256, exportedFn: "score" });
  }
}

export function getBuiltinWasmModule(algorithmId: string): BuiltinWasmArtifact | null {
  ensureCache();
  return ARTIFACT_CACHE.get(algorithmId) ?? null;
}

export function listBuiltinWasmModules(): BuiltinWasmArtifact[] {
  ensureCache();
  return Array.from(ARTIFACT_CACHE.values());
}
