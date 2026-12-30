/**
 * Living History App — Local-Only Encrypted Personal Vault & FHE-Ready Schema (v3.14.0, MIT)
 *
 * Guarantees:
 * - 100% local in-browser storage (`chrome.storage.local` / `browser.storage.local`).
 * - NEVER transmitted to FTDP servers, Data Unions, or cloud backup sync.
 * - Uses WebCrypto AES-256-GCM (random 256-bit device key before passphrase setup;
 *   PBKDF2-SHA256 600,000 iter + AES-256-GCM + RSA-OAEP-2048 sealed background inbox
 *   once a passphrase is set so zero plaintext AND zero decrypt key rest on disk while locked).
 * - Hard-blocks passwords, hidden inputs, payment cards, OTPs, SSNs, auth/token/health/tax fields.
 * - Exports typed FHE-ready schemas (`tfhe` | `bfv` | `ckks`) clearly noting that AES-256-GCM
 *   ciphertexts are NOT directly FHE-computable and must be re-encrypted under the target
 *   FHE scheme's public key on-device prior to any external compute.
 */

import { scrubPiiPreservePunctuation, scrubSecretsAndPii } from "./firewall.js";

export const PERSONAL_VAULT_FORMAT = "ftdp-personal-vault.v1";
export const PERSONAL_VAULT_STORAGE_KEY = "encryptedPersonalVault";
export const PERSONAL_VAULT_DEVICE_KEY_STORAGE = "personalVaultDeviceKeyB64";
export const MIN_PBKDF2_ITERATIONS = 210_000;
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;
export const MAX_PBKDF2_ITERATIONS = 2_000_000;
export const MAX_SITE_CONTENT_EXCERPT_CHARS = 2500;
export const MAX_SITE_CONTENT_ENTRIES = 120;
export const MAX_FORM_ENTRIES = 100;
export const MAX_VAULT_HIGHLIGHTS = 250;
export const MAX_SEALED_INBOX_ENTRIES = 150;

const ALLOWED_FORM_FIELD_KEYS = new Set([
  "email",
  "name",
  "given-name",
  "family-name",
  "tel",
  "phone",
  "street-address",
  "address-line1",
  "address-level2",
  "address-level1",
  "postal-code",
  "country",
  "organization",
]);

const HARD_BLOCKED_TYPES = new Set([
  "password",
  "hidden",
  "file",
  "color",
  "range",
  "checkbox",
  "radio",
  "submit",
  "button",
  "reset",
  "image",
]);

const HARD_BLOCKED_AUTOCOMPLETE_RE =
  /(password|new-password|current-password|one-time-code|\botp\b|cc-|iban|webauthn|username)/i;

const HARD_BLOCKED_LABEL_RE =
  /(pass(word|wd|code)|pin\b|otp|2fa|mfa|totp|token|secret|api.?key|seed|mnemonic|private.?key|cvv|cvc|cvn|ccnum|card.?num|credit.?card|cardholder|\bcard\b|security.?code|verification.?code|auth.?code|debit|expir|iban|routing|bank|account.?num|ssn|social.?sec|tax.?id|\btin\b|\bein\b|passport|driver|license|med(ical)?|health|diagnos|symptom|\brx\b|prescript|insurance|biometric|\bdob\b|birth)/i;

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const CARD_RE = /\b(?:\d[ -]*?){13,19}\b/g;
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const SECRET_KV_RE =
  /\b(password|passwd|token|secret|apikey|api_key|auth|session|cookie|ssn|cvv|cvc|iban)\s*[:=]\s*[^\s,;]{1,160}/gi;

function bytesToBase64(bytes) {
  let bin = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) {
    bin += String.fromCharCode(arr[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || "").trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function passesLuhnCheck(digits) {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function normalizeAllowedFormFieldKey(meta = {}) {
  const acRaw = String(meta.autocomplete || "").toLowerCase().trim();
  const acTokens = acRaw.split(/\s+/).filter(Boolean);
  for (const tok of acTokens) {
    if (ALLOWED_FORM_FIELD_KEYS.has(tok)) return tok;
  }
  const type = String(meta.type || "text").toLowerCase().trim();
  if (type === "email") return "email";
  if (type === "tel") return "tel";

  const hint = `${meta.name || ""} ${meta.id || ""} ${meta.ariaLabel || ""} ${meta.placeholder || ""}`
    .toLowerCase()
    .replace(/[_-]+/g, " ");
  if (/\be-?mail\b/.test(hint)) return "email";
  if (/\b(first\s*name|given\s*name)\b/.test(hint)) return "given-name";
  if (/\b(last\s*name|family\s*name|surname)\b/.test(hint)) return "family-name";
  if (/\b(full\s*name|your\s*name|\bname\b)\b/.test(hint) && !/\b(user\s*name|file\s*name|domain|host|company|card|cardholder)\b/.test(hint)) {
    return "name";
  }
  if (/\b(phone|mobile|cell|telephone|\btel\b)\b/.test(hint)) return "phone";
  if (/\b(zip|postal)\b/.test(hint)) return "postal-code";
  if (/\b(street|address\s*1|address\s*line\s*1|\baddress\b)\b/.test(hint)) return "street-address";
  if (/\b(city|town|locality)\b/.test(hint)) return "address-level2";
  if (/\b(state|province|region)\b/.test(hint)) return "address-level1";
  if (/\bcountry\b/.test(hint)) return "country";
  if (/\b(company|organization|employer|org)\b/.test(hint)) return "organization";
  return null;
}

export function isHardBlockedFormField(meta = {}) {
  const type = String(meta.type || "text").toLowerCase().trim();
  if (HARD_BLOCKED_TYPES.has(type)) return true;
  const ac = String(meta.autocomplete || "").toLowerCase().trim();
  if (ac && HARD_BLOCKED_AUTOCOMPLETE_RE.test(ac)) return true;
  const combined = `${meta.name || ""} ${meta.id || ""} ${meta.ariaLabel || ""} ${meta.placeholder || ""}`;
  if (HARD_BLOCKED_LABEL_RE.test(combined)) return true;
  return false;
}

export function isSensitiveFieldValue(rawValue, fieldKey = "") {
  const val = String(rawValue || "").trim();
  if (!val || val.length > 240) return true;
  if (SSN_RE.test(val)) {
    SSN_RE.lastIndex = 0;
    return true;
  }
  SSN_RE.lastIndex = 0;
  if (JWT_RE.test(val)) {
    JWT_RE.lastIndex = 0;
    return true;
  }
  JWT_RE.lastIndex = 0;
  const digitsOnly = val.replace(/\D/g, "");
  if (digitsOnly.length >= 13 && digitsOnly.length <= 19) {
    if (
      /^[\d\s-]+$/.test(val) ||
      (fieldKey !== "street-address" && (passesLuhnCheck(digitsOnly) || digitsOnly.length >= 15))
    ) {
      return true;
    }
  }
  if (/^[A-Fa-f0-9]{32,}$/.test(val)) return true;
  if (/^(sk-|pk_live_|rk_live_|ghp_|gho_|xoxb-|AIza)/.test(val)) return true;
  return false;
}

export function sanitizeFormSubmitFields(rawFields) {
  const list = Array.isArray(rawFields) ? rawFields.slice(0, 24) : [];
  const accepted = [];
  const seenKeys = new Set();
  let blockedCount = 0;
  for (const item of list) {
    if (!item || typeof item !== "object") {
      blockedCount += 1;
      continue;
    }
    if (isHardBlockedFormField(item)) {
      blockedCount += 1;
      continue;
    }
    const key = ALLOWED_FORM_FIELD_KEYS.has(item.fieldKey)
      ? item.fieldKey
      : normalizeAllowedFormFieldKey(item);
    if (!key) {
      blockedCount += 1;
      continue;
    }
    const val = String(item.value ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
    if (!val || isSensitiveFieldValue(val, key)) {
      blockedCount += 1;
      continue;
    }
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    accepted.push({ fieldKey: key, value: val });
  }
  return { accepted, blockedCount };
}

export function sanitizePageContentExcerpt(rawText, maxChars = MAX_SITE_CONTENT_EXCERPT_CHARS) {
  const cap = Math.max(120, Math.min(MAX_SITE_CONTENT_EXCERPT_CHARS, Math.floor(Number(maxChars) || MAX_SITE_CONTENT_EXCERPT_CHARS)));
  let text = String(rawText || "");
  text = text.replace(/<script[\s\S]*?<\/script>/gi, " ");
  text = text.replace(/<style[\s\S]*?<\/style>/gi, " ");
  text = text.replace(/<[^>]+>/g, " ");
  text = text.replace(SECRET_KV_RE, "$1=[redacted]");
  text = scrubSecretsAndPii(text, Math.max(cap, text.length), "[redacted]");
  text = text.replace(EMAIL_RE, "[email]");
  text = text.replace(SSN_RE, "[redacted]");
  text = text.replace(JWT_RE, "[token]");
  text = text.replace(CARD_RE, (m) => {
    const digits = m.replace(/\D/g, "");
    return digits.length >= 13 && digits.length <= 19 ? "[redacted]" : m;
  });
  text = text.replace(PHONE_RE, "[phone]");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > cap) {
    text = text.slice(0, cap).replace(/\s+\S*$/, "").trim();
  }
  return text;
}

export function normalizeLocalLocationOverride(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).replace(/\s+/g, " ").trim().slice(0, 64);
  if (!s) return null;
  if (EMAIL_RE.test(s) || SSN_RE.test(s) || JWT_RE.test(s)) {
    EMAIL_RE.lastIndex = 0;
    SSN_RE.lastIndex = 0;
    JWT_RE.lastIndex = 0;
    return null;
  }
  EMAIL_RE.lastIndex = 0;
  SSN_RE.lastIndex = 0;
  JWT_RE.lastIndex = 0;
  const clean = s.replace(/[^\p{L}\p{N}\s,.-]/gu, "").trim();
  return clean.slice(0, 64) || null;
}

export function createEmptyVaultPayload(nowSec = Math.floor(Date.now() / 1000)) {
  return {
    version: 1,
    updatedAt: nowSec,
    profile: {},
    location: null,
    siteContent: [],
    formEntries: [],
    highlights: [],
  };
}

export function mergeVaultEntry(vault, entry) {
  const base =
    vault && typeof vault === "object"
      ? {
          version: 1,
          updatedAt: Math.floor(Date.now() / 1000),
          profile: vault.profile && typeof vault.profile === "object" ? { ...vault.profile } : {},
          location: vault.location && typeof vault.location === "object" ? { ...vault.location } : null,
          siteContent: Array.isArray(vault.siteContent) ? [...vault.siteContent] : [],
          formEntries: Array.isArray(vault.formEntries) ? [...vault.formEntries] : [],
          highlights: Array.isArray(vault.highlights) ? [...vault.highlights] : [],
        }
      : createEmptyVaultPayload();

  if (!entry || typeof entry !== "object") return base;
  const nowSec = Math.floor(Number(entry.capturedAt) || Date.now() / 1000);
  base.updatedAt = nowSec;

  if (entry.kind === "profile" && entry.fields && typeof entry.fields === "object") {
    for (const [k, v] of Object.entries(entry.fields)) {
      const cleanKey = String(k || "").trim().toLowerCase().slice(0, 32);
      if (!cleanKey) continue;
      if (HARD_BLOCKED_LABEL_RE.test(cleanKey)) continue;
      if (v === null || v === "") {
        delete base.profile[cleanKey];
      } else {
        const cleanVal = String(v).trim().slice(0, 180);
        if (!isSensitiveFieldValue(cleanVal, cleanKey)) {
          base.profile[cleanKey] = cleanVal;
        }
      }
    }
  } else if (entry.kind === "location") {
    const label = normalizeLocalLocationOverride(entry.label);
    const regionCohort = String(entry.regionCohort || "").trim().slice(0, 24);
    base.location = label || regionCohort ? { label: label || null, regionCohort: regionCohort || null, updatedAt: nowSec } : null;
  } else if (entry.kind === "site_content") {
    const domain = String(entry.domain || "").toLowerCase().replace(/^www\./, "").slice(0, 120);
    const pathClean = String(entry.pathClean || "/").slice(0, 160);
    const titleClean = scrubPiiPreservePunctuation(String(entry.titleClean || domain), 140, "[redacted]") || domain;
    const topic = String(entry.topic || "general-web").slice(0, 64);
    const excerpt = sanitizePageContentExcerpt(entry.excerpt || "");
    if (!domain || excerpt.length < 24) return base;
    const dedupeIdx = base.siteContent.findIndex(
      (x) => x.domain === domain && x.pathClean === pathClean && Math.abs((x.capturedAt || 0) - nowSec) < 600
    );
    const record = { domain, pathClean, titleClean, topic, excerpt, capturedAt: nowSec };
    if (dedupeIdx >= 0) {
      base.siteContent[dedupeIdx] = record;
    } else {
      base.siteContent.unshift(record);
      base.siteContent = base.siteContent.slice(0, MAX_SITE_CONTENT_ENTRIES);
    }
  } else if (entry.kind === "form_submit") {
    const domain = String(entry.domain || "").toLowerCase().replace(/^www\./, "").slice(0, 120);
    const sanitized = sanitizeFormSubmitFields(entry.fields);
    if (!domain || sanitized.accepted.length === 0) return base;
    for (const f of sanitized.accepted) {
      const idx = base.formEntries.findIndex((x) => x.domain === domain && x.fieldKey === f.fieldKey);
      const record = { domain, fieldKey: f.fieldKey, value: f.value, capturedAt: nowSec };
      if (idx >= 0) {
        base.formEntries[idx] = record;
      } else {
        base.formEntries.unshift(record);
      }
    }
    base.formEntries = base.formEntries.slice(0, MAX_FORM_ENTRIES);
  } else if (entry.kind === "page_highlight") {
    const domain = String(entry.domain || "").toLowerCase().replace(/^www\./, "").slice(0, 120);
    const pathClean = String(entry.pathClean || "/").slice(0, 160);
    const titleClean = scrubPiiPreservePunctuation(String(entry.titleClean || domain), 140, "[redacted]") || domain;
    const topic = String(entry.topic || "general-web").slice(0, 64);
    const sessionId = String(entry.sessionId || "").slice(0, 64);
    const highlightKind =
      entry.highlightKind === "takeaway" || entry.highlightKind === "summary"
        ? entry.highlightKind
        : "highlight";
    const text = sanitizePageContentExcerpt(entry.text || "", 600);
    if (!domain || text.length < 8) return base;
    const key = text.toLowerCase();
    const dedupeIdx = base.highlights.findIndex(
      (x) => x.domain === domain && x.pathClean === pathClean && String(x.text || "").toLowerCase() === key
    );
    const record = {
      domain,
      pathClean,
      titleClean,
      topic,
      sessionId,
      highlightKind,
      text,
      capturedAt: nowSec,
    };
    if (dedupeIdx >= 0) {
      base.highlights[dedupeIdx] = record;
    } else {
      base.highlights.unshift(record);
      base.highlights = base.highlights.slice(0, MAX_VAULT_HIGHLIGHTS);
    }
  }
  return base;
}

export function generateDeviceKeyB64() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64(bytes);
}

async function importRawAesKey(keyBytes) {
  return crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function derivePassphraseKey(passphrase, saltBytes, iterations) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey("raw", enc.encode(String(passphrase || "")), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: saltBytes, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

function buildAadBytes(meta) {
  const aadObj = {
    format: meta.format,
    mode: meta.mode,
    kdf: meta.kdf || null,
    iterations: meta.iterations || null,
    saltB64: meta.saltB64 || null,
    updatedAt: meta.updatedAt,
  };
  if (typeof meta.sealPublicKeyDigestHex === "string" && meta.sealPublicKeyDigestHex) {
    aadObj.sealPublicKeyDigestHex = meta.sealPublicKeyDigestHex;
  }
  return new TextEncoder().encode(JSON.stringify(aadObj));
}

async function computeSealPublicKeyDigestHex(publicKeyJwk) {
  if (!publicKeyJwk || typeof publicKeyJwk !== "object" || !publicKeyJwk.n || !publicKeyJwk.e) {
    return "";
  }
  const canonical = JSON.stringify({
    e: String(publicKeyJwk.e),
    kty: String(publicKeyJwk.kty || "RSA"),
    n: String(publicKeyJwk.n),
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function generateVaultSealKeypair() {
  const kp = await crypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["encrypt", "decrypt"]
  );
  const publicKeyJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  const privateKeyJwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  return { publicKeyJwk, privateKeyJwk };
}

export async function sealEntryWithPublicKey(entry, publicKeyJwk) {
  const pubKey = await crypto.subtle.importKey(
    "jwk",
    publicKeyJwk,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"]
  );
  const ephKeyBytes = new Uint8Array(32);
  crypto.getRandomValues(ephKeyBytes);
  const ephKey = await importRawAesKey(ephKeyBytes);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(entry));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, ephKey, plaintext);
  const wrappedKey = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pubKey, ephKeyBytes);
  return {
    v: 1,
    wrappedKeyB64: bytesToBase64(new Uint8Array(wrappedKey)),
    ivB64: bytesToBase64(iv),
    ctB64: bytesToBase64(new Uint8Array(ct)),
    ts: Math.floor(Date.now() / 1000),
  };
}

export async function unsealEntryWithPrivateKey(sealed, privateKeyJwk) {
  const privKey = await crypto.subtle.importKey(
    "jwk",
    privateKeyJwk,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["decrypt"]
  );
  const rawKeyBuf = await crypto.subtle.decrypt(
    { name: "RSA-OAEP" },
    privKey,
    base64ToBytes(sealed.wrappedKeyB64)
  );
  const ephKey = await importRawAesKey(new Uint8Array(rawKeyBuf));
  const ptBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(sealed.ivB64) },
    ephKey,
    base64ToBytes(sealed.ctB64)
  );
  return JSON.parse(new TextDecoder().decode(new Uint8Array(ptBuf)));
}

export async function encryptVaultWithDeviceKey(payload, deviceKeyB64) {
  const keyBytes = base64ToBytes(deviceKeyB64);
  if (keyBytes.length !== 32) {
    throw new Error("Invalid device vault key length.");
  }
  const key = await importRawAesKey(keyBytes);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const meta = {
    format: PERSONAL_VAULT_FORMAT,
    mode: "device-key",
    updatedAt: Math.floor(Date.now() / 1000),
  };
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: buildAadBytes(meta) },
    key,
    new TextEncoder().encode(JSON.stringify(payload))
  );
  return {
    ...meta,
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(new Uint8Array(ct)),
    sealPublicKeyJwk: null,
    pendingSealedEntries: [],
  };
}

export async function decryptVaultWithDeviceKey(envelope, deviceKeyB64) {
  if (!envelope || envelope.format !== PERSONAL_VAULT_FORMAT || envelope.mode !== "device-key") {
    throw new Error("Unexpected device-key vault format.");
  }
  const keyBytes = base64ToBytes(deviceKeyB64);
  if (keyBytes.length !== 32) {
    throw new Error("Invalid device vault key length.");
  }
  const key = await importRawAesKey(keyBytes);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(envelope.ivB64), additionalData: buildAadBytes(envelope) },
    key,
    base64ToBytes(envelope.ciphertextB64)
  );
  return JSON.parse(new TextDecoder().decode(new Uint8Array(pt)));
}

export async function encryptVaultWithPassphrase(payload, passphrase, opts = {}) {
  const pw = String(passphrase || "");
  if (pw.length < 8) {
    throw new Error("Passphrase must be at least 8 characters.");
  }
  const rawIter = Number(opts.iterations);
  const iterations = Math.max(
    MIN_PBKDF2_ITERATIONS,
    Math.min(MAX_PBKDF2_ITERATIONS, Number.isInteger(rawIter) ? rawIter : DEFAULT_PBKDF2_ITERATIONS)
  );
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const saltB64 = bytesToBase64(salt);
  const sealKeys = opts.sealKeypair || (await generateVaultSealKeypair());
  const sealPublicKeyDigestHex = await computeSealPublicKeyDigestHex(sealKeys.publicKeyJwk);

  const inner = {
    vault: payload,
    sealPrivateKeyJwk: sealKeys.privateKeyJwk,
  };
  const meta = {
    format: PERSONAL_VAULT_FORMAT,
    mode: "passphrase",
    kdf: "PBKDF2-SHA256",
    iterations,
    saltB64,
    sealPublicKeyDigestHex,
    updatedAt: Math.floor(Date.now() / 1000),
  };
  const key = await derivePassphraseKey(pw, salt, iterations);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: buildAadBytes(meta) },
    key,
    new TextEncoder().encode(JSON.stringify(inner))
  );
  return {
    ...meta,
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(new Uint8Array(ct)),
    sealPublicKeyJwk: sealKeys.publicKeyJwk,
    pendingSealedEntries: Array.isArray(opts.pendingSealedEntries) ? opts.pendingSealedEntries : [],
  };
}

export async function decryptVaultWithPassphrase(envelope, passphrase) {
  if (!envelope || envelope.format !== PERSONAL_VAULT_FORMAT || envelope.mode !== "passphrase") {
    throw new Error("Unexpected passphrase vault format.");
  }
  const iterations = Number(envelope.iterations);
  if (!Number.isInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS || iterations > MAX_PBKDF2_ITERATIONS) {
    throw new Error("Invalid PBKDF2 iteration count in vault metadata.");
  }
  const key = await derivePassphraseKey(passphrase, base64ToBytes(envelope.saltB64), iterations);
  let pt;
  try {
    pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(envelope.ivB64), additionalData: buildAadBytes(envelope) },
      key,
      base64ToBytes(envelope.ciphertextB64)
    );
  } catch {
    throw new Error("Wrong passphrase or tampered local vault.");
  }
  const inner = JSON.parse(new TextDecoder().decode(new Uint8Array(pt)));
  let vault = inner?.vault || createEmptyVaultPayload();
  const privateKeyJwk = inner?.sealPrivateKeyJwk;
  const outerPub = envelope.sealPublicKeyJwk;
  const legacyNoSealDigest = !envelope.sealPublicKeyDigestHex;
  if (privateKeyJwk && outerPub) {
    if (
      String(outerPub.kty || "") !== String(privateKeyJwk.kty || "") ||
      String(outerPub.n || "") !== String(privateKeyJwk.n || "") ||
      String(outerPub.e || "") !== String(privateKeyJwk.e || "")
    ) {
      throw new Error("Locked vault sealing public key mismatch — possible storage tampering.");
    }
    if (envelope.sealPublicKeyDigestHex) {
      const actualDigest = await computeSealPublicKeyDigestHex(outerPub);
      if (actualDigest !== String(envelope.sealPublicKeyDigestHex).toLowerCase()) {
        throw new Error("Locked vault sealing public key digest mismatch — possible storage tampering.");
      }
    }
  }
  const sealedList = Array.isArray(envelope.pendingSealedEntries) ? envelope.pendingSealedEntries : [];
  const failedSealedEntries = [];
  let unsealedCount = 0;
  if (privateKeyJwk && sealedList.length > 0) {
    for (const sealed of sealedList) {
      try {
        const entry = await unsealEntryWithPrivateKey(sealed, privateKeyJwk);
        vault = mergeVaultEntry(vault, entry);
        unsealedCount += 1;
      } catch {
        // Preserve unreadable sealed entries instead of silently wiping them
        failedSealedEntries.push(sealed);
      }
    }
  }
  return {
    vault,
    sealKeypair:
      outerPub && privateKeyJwk
        ? { publicKeyJwk: outerPub, privateKeyJwk }
        : null,
    unsealedCount,
    failedSealedEntries,
    reSealRecommended: legacyNoSealDigest,
  };
}

export function buildFheReadyExport(vaultPayload, scheme = "tfhe") {
  const validScheme = scheme === "bfv" || scheme === "ckks" ? scheme : "tfhe";
  const v = vaultPayload && typeof vaultPayload === "object" ? vaultPayload : createEmptyVaultPayload();
  const typedRecords = [];

  for (const [k, val] of Object.entries(v.profile || {})) {
    typedRecords.push({
      category: "profile",
      fieldKey: k,
      encoding: "utf8",
      value: String(val),
      updatedAt: Number(v.updatedAt || 0),
    });
  }
  if (v.location) {
    typedRecords.push({
      category: "location",
      fieldKey: "geo_bucket",
      encoding: "geo_bucket",
      value: {
        label: v.location.label || null,
        regionCohort: v.location.regionCohort || null,
      },
      updatedAt: Number(v.location.updatedAt || v.updatedAt || 0),
    });
  }
  for (const s of Array.isArray(v.siteContent) ? v.siteContent : []) {
    typedRecords.push({
      category: "site_content",
      fieldKey: s.topic || "general-web",
      encoding: "utf8",
      domain: s.domain,
      titleClean: s.titleClean,
      excerpt: s.excerpt,
      updatedAt: Number(s.capturedAt || 0),
    });
  }
  for (const f of Array.isArray(v.formEntries) ? v.formEntries : []) {
    typedRecords.push({
      category: "form_submit",
      fieldKey: f.fieldKey,
      encoding: "utf8",
      domain: f.domain,
      value: f.value,
      updatedAt: Number(f.capturedAt || 0),
    });
  }
  for (const h of Array.isArray(v.highlights) ? v.highlights : []) {
    typedRecords.push({
      category: "page_highlight",
      fieldKey: h.highlightKind || "highlight",
      encoding: "utf8",
      domain: h.domain,
      titleClean: h.titleClean,
      text: h.text,
      updatedAt: Number(h.capturedAt || 0),
    });
  }

  return {
    format: "ftdp-fhe-ready-schema.v1",
    targetScheme: validScheme,
    plaintextWarning:
      "Live encrypted ad-auction matching uses Paillier additive PHE (POST /v1/retargeting/he-match). AES-256-GCM ciphertexts are NOT directly FHE-computable — re-encrypt this local typed schema under your target FHE scheme public key (TFHE/BFV/CKKS) on-device before any multi-hop FHE compute.",
    encryptionAdapter: {
      scheme: validScheme,
      status: "client_public_key_hook_ready",
      publicKeyRequired: true,
    },
    generatedAt: Math.floor(Date.now() / 1000),
    summary: {
      profileTraitCount: Object.keys(v.profile || {}).length,
      hasLocationBucket: Boolean(v.location),
      siteContentCount: Array.isArray(v.siteContent) ? v.siteContent.length : 0,
      formEntryCount: Array.isArray(v.formEntries) ? v.formEntries.length : 0,
      highlightCount: Array.isArray(v.highlights) ? v.highlights.length : 0,
    },
    typedRecords,
  };
}
