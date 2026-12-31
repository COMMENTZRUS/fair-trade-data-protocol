import React, { useCallback, useEffect, useState } from "react";
import { canAttachBearerToNode, safeNodeFetch } from "../lib/api";
import { BrowserDownloadButtons } from "./BrowserDownloadButtons";
import { DEFAULT_NODE_URL, GITHUB_URL, LIVE_ZK_VALIDIUM_PROOFS } from "../lib/constants";
import { isSafeArweaveUrl, isSafeSolscanUrl } from "../lib/safeUrls";

interface LivingHistoryEntry {
  host: string;
  pathClean: string;
  cleanUrl?: string;
  titleClean: string;
  topic: string;
  intentChannel?: "ecommerce" | "search" | "video" | "social" | "news" | "web";
  intentStage?: string;
  dwellSeconds: number;
  visitedAt: number;
}

interface LivingHistorySession {
  sessionId: string;
  startedAt: number;
  endedAt: number;
  monthKey: string;
  topics: string[];
  entries: LivingHistoryEntry[];
  summary: string;
  note?: string;
  totalDwellSeconds: number;
  lightNodeVerified: boolean;
  source: "extension" | "manual-note" | "import";
}

interface LivingHistoryListResponse {
  sessions: LivingHistorySession[];
  totalInVault: number;
  matchedCount: number;
  timeline: {
    earliestAt: number | null;
    latestAt: number | null;
    totalEntries: number;
    topTopics: Array<{ topic: string; count: number }>;
    monthlyBuckets: Array<{ month: string; count: number }>;
  };
  syncKeyStatus: {
    hasSyncKey: boolean;
    keyPrefix?: string;
    createdAt?: number;
    lastUsedAt?: number;
  };
  vaultEncryption: string;
}

interface LivingHistoryChatMessage {
  role: "user" | "assistant";
  content: string;
  timeWindowLabel?: string;
  matchedSessions?: Array<{
    sessionId: string;
    date: string;
    topics: string[];
    summary: string;
    entryCount: number;
  }>;
  mode?: string;
}

type ContextGrantScope = "traits_only" | "topic_summaries" | "full_clean_sessions";

interface ContextGrantView {
  id: string;
  appName: string;
  appDid: string;
  tokenPrefix: string;
  scope: ContextGrantScope;
  allowedTopics: string[];
  lookbackDays: number;
  maxReads: number;
  readCount: number;
  createdAt: number;
  expiresAt: number;
  revokedAt?: number;
  revokedReason?: "user_ui" | "solana_l1_kill_switch";
  solanaKillSwitchHash: string;
  defraAcpStatus: "synced" | "local-only";
  lastReadAt?: number;
  status: "active" | "expired" | "revoked" | "revoked_on_solana";
}

interface TraitProofView {
  proofId: string;
  attestationSource: "encrypted-vault" | "local-device-self-attested";
  statement: {
    schema: "ftdp-trait-proof.v1";
    topic: string;
    topicLabel: string;
    claimText: string;
    regionCohort?: string;
    sessionBucket: string;
    dwellTier: string;
    piiFields: 0;
    issuedAt: number;
    expiresAt: number;
  };
  proofByteLength: number;
  vkDigest: string;
  imageId: string;
  claimDigest: string;
  solanaKillSwitchHash: string;
  createdAt: number;
}

interface TraitVerifyResult {
  proofId: string;
  valid: boolean;
  groth16Verified: boolean;
  claimMatched: boolean;
  expired: boolean;
  revoked: boolean;
  piiFields: 0;
  proofByteLength: number;
  reason?: string;
}

interface PreparedKillSwitch {
  grantId: string;
  appName: string;
  signingMessage: string;
  memoTemplate: Record<string, unknown>;
  estimatedSignedBytes: number;
  maxBytes: number;
}

const VAULT_BUNDLE_FORMAT = "ftdp-memory-vault.v1";
const PBKDF2_ITERATIONS = 210_000;

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(String(b64 || "").trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function deriveVaultAesKey(passphrase: string, saltBytes: Uint8Array): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await window.crypto.subtle.importKey(
    "raw",
    enc.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return window.crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptPortalVaultBundle(sessions: LivingHistorySession[], passphrase: string) {
  if (passphrase.length < 8) {
    throw new Error("Passphrase must be at least 8 characters");
  }
  const salt = window.crypto.getRandomValues(new Uint8Array(16));
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveVaultAesKey(passphrase, salt);
  const plaintext = new TextEncoder().encode(
    JSON.stringify({
      sessions,
      exportedAt: Math.floor(Date.now() / 1000),
    })
  );
  const ciphertext = new Uint8Array(
    await window.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext)
  );
  return {
    format: VAULT_BUNDLE_FORMAT,
    kdf: "PBKDF2-SHA256",
    iterations: PBKDF2_ITERATIONS,
    cipher: "AES-256-GCM",
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(ciphertext),
    sessionCount: sessions.length,
    exportedAt: Math.floor(Date.now() / 1000),
  };
}

async function decryptPortalVaultBundle(
  bundleObj: Record<string, unknown>,
  passphrase: string
): Promise<LivingHistorySession[]> {
  if (!bundleObj || bundleObj.format !== VAULT_BUNDLE_FORMAT) {
    throw new Error("Unrecognized vault file format (expected ftdp-memory-vault.v1)");
  }
  if (passphrase.length < 8) {
    throw new Error("Passphrase must be at least 8 characters");
  }
  const salt = base64ToBytes(String(bundleObj.saltB64 || ""));
  const iv = base64ToBytes(String(bundleObj.ivB64 || ""));
  const ciphertext = base64ToBytes(String(bundleObj.ciphertextB64 || ""));
  const key = await deriveVaultAesKey(passphrase, salt);
  const plainBuf = await window.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    ciphertext as BufferSource
  );
  const parsed = JSON.parse(new TextDecoder().decode(plainBuf)) as { sessions?: unknown };
  if (!Array.isArray(parsed?.sessions)) {
    throw new Error("Decrypted vault bundle is missing sessions array");
  }
  return parsed.sessions as LivingHistorySession[];
}

interface LivingHistoryPageProps {
  nodeUrl?: string;
  allowCustomOriginJwt?: boolean;
  isSignedIn: boolean;
  authJwt: string;
  onSignIn: () => void;
  onNotify?: (text: string, isError?: boolean) => void;
}

const TIME_PRESETS = [
  { id: "all", label: "All Time", monthsAgo: undefined },
  { id: "1m", label: "1 Month Ago", monthsAgo: 1 },
  { id: "3m", label: "3 Months Ago", monthsAgo: 3 },
  { id: "6m", label: "6 Months Ago", monthsAgo: 6 },
  { id: "12m", label: "1 Year Ago", monthsAgo: 12 },
];

const SUGGESTED_CHAT_PROMPTS = [
  "What does my browser history tell you about me?",
  "What rabbit holes have I gone down lately?",
  "What was I doing and thinking about 6 months ago?",
  "Compare what I was reading last month vs. earlier this year",
];

function formatDate(unixSec: number): string {
  try {
    return new Date(unixSec * 1000).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

function formatDateTime(unixSec: number): string {
  try {
    return new Date(unixSec * 1000).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function renderSafeBoldText(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

function normalizeSafeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hasScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;
  return isSafeHttpUrl(candidate) ? candidate : null;
}

export function LivingHistoryPage({
  nodeUrl = DEFAULT_NODE_URL,
  allowCustomOriginJwt = false,
  isSignedIn,
  authJwt,
  onSignIn,
  onNotify,
}: LivingHistoryPageProps) {
  const apiBase = (nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
  const effectiveAuthJwt = canAttachBearerToNode(apiBase, allowCustomOriginJwt) ? authJwt : "";

  const [vaultData, setVaultData] = useState<LivingHistoryListResponse | null>(null);
  const [loadingVault, setLoadingVault] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [liveZkProof, setLiveZkProof] = useState<{
    arweaveUrl: string;
    solanaUrl: string;
    unionCount: number | null;
  }>({
    arweaveUrl: LIVE_ZK_VALIDIUM_PROOFS.arweaveReceiptUrl,
    solanaUrl: LIVE_ZK_VALIDIUM_PROOFS.solanaDualAnchorUrl,
    unionCount: null,
  });
  const [networkZkState, setNetworkZkState] = useState<"loading" | "ready" | "error">("loading");
  const [networkZkStatus, setNetworkZkStatus] = useState<{
    srsMode: string;
    soundness: string;
    contributorCount: number | null;
    transcriptHash: string | null;
    groth16VkDigest: string | null;
    arweaveReceiptVerifiedAttestations: number;
    groth16PairingVerifiedAttestations: number;
    activeLightNodes: number;
  } | null>(null);
  const [installMetrics, setInstallMetrics] = useState<{
    totalFirstInstalls: number;
    activeHumans24h: number;
    activeHumans7d: number;
    activeHumans30d: number;
    downloadClicksTotal: number;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setNetworkZkState("loading");
    setNetworkZkStatus(null);
    const toNonNegInt = (v: unknown): number =>
      typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
    (async () => {
      try {
        const res = await safeNodeFetch(apiBase, "/v1/zk/receipts", { timeoutMs: 8_000 });
        if (!res.ok) return;
        const json = (await res.json()) as {
          arweaveUrl?: unknown;
          unionCount?: unknown;
          solanaAnchor?: { latestEpochAnchor?: { explorerUrl?: unknown } };
        };
        if (cancelled) return;
        setLiveZkProof({
          arweaveUrl: isSafeArweaveUrl(json.arweaveUrl)
            ? json.arweaveUrl
            : LIVE_ZK_VALIDIUM_PROOFS.arweaveReceiptUrl,
          solanaUrl: isSafeSolscanUrl(json.solanaAnchor?.latestEpochAnchor?.explorerUrl)
            ? json.solanaAnchor!.latestEpochAnchor!.explorerUrl
            : LIVE_ZK_VALIDIUM_PROOFS.solanaDualAnchorUrl,
          unionCount:
            typeof json.unionCount === "number" && Number.isFinite(json.unionCount) && json.unionCount >= 0
              ? Math.floor(json.unionCount)
              : null,
        });
      } catch {
        // Keep verified fallback proof links
      }
    })();
    (async () => {
      try {
        const res = await safeNodeFetch(apiBase, "/v1/passport/network", { timeoutMs: 8_000 });
        if (!res.ok) {
          if (!cancelled) setNetworkZkState("error");
          return;
        }
        const json = (await res.json()) as Record<string, unknown>;
        if (cancelled) return;
        setNetworkZkStatus({
          srsMode: typeof json.srsMode === "string" && json.srsMode.trim() ? json.srsMode.trim().slice(0, 64) : "deterministic-dev-default",
          soundness: typeof json.soundness === "string" && json.soundness.trim() ? json.soundness.trim().slice(0, 64) : "dev-attestation-only",
          contributorCount:
            typeof json.contributorCount === "number" && Number.isFinite(json.contributorCount) && json.contributorCount >= 0
              ? Math.floor(json.contributorCount)
              : null,
          transcriptHash:
            typeof json.transcriptHash === "string" && /^0x[0-9a-fA-F]{64}$/.test(json.transcriptHash)
              ? json.transcriptHash
              : null,
          groth16VkDigest:
            typeof json.groth16VkDigest === "string" && /^0x[0-9a-fA-F]{64}$/.test(json.groth16VkDigest)
              ? json.groth16VkDigest
              : null,
          arweaveReceiptVerifiedAttestations: toNonNegInt(json.arweaveReceiptVerifiedAttestations),
          groth16PairingVerifiedAttestations: toNonNegInt(json.groth16PairingVerifiedAttestations),
          activeLightNodes: toNonNegInt(json.activeLightNodes),
        });
        setNetworkZkState("ready");
      } catch {
        if (!cancelled) setNetworkZkState("error");
      }
    })();
    (async () => {
      try {
        const res = await safeNodeFetch(apiBase, "/v1/passport/install-metrics", { timeoutMs: 8_000 });
        if (!res.ok) return;
        const json = (await res.json()) as Record<string, unknown>;
        const clicksObj =
          json.downloadClicks && typeof json.downloadClicks === "object"
            ? (json.downloadClicks as Record<string, unknown>)
            : null;
        if (cancelled) return;
        setInstallMetrics({
          totalFirstInstalls: toNonNegInt(json.totalFirstInstalls),
          activeHumans24h: toNonNegInt(json.activeHumans24h),
          activeHumans7d: toNonNegInt(json.activeHumans7d),
          activeHumans30d: toNonNegInt(json.activeHumans30d),
          downloadClicksTotal: toNonNegInt(clicksObj?.total),
        });
      } catch {
        // Leave install metrics blank if unavailable
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiBase]);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTopic, setSelectedTopic] = useState("");
  const [activePreset, setActivePreset] = useState("all");
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
  const [focusedSessionId, setFocusedSessionId] = useState<string | null>(null);

  // Sync key minting state
  const [mintedSyncKey, setMintedSyncKey] = useState<string | null>(null);
  const [mintingKey, setMintingKey] = useState(false);

  // Quick manual reflection/session check-in form
  const [showAddForm, setShowAddForm] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [noteTopic, setNoteTopic] = useState("ai-research");
  const [noteUrl, setNoteUrl] = useState("");
  const [noteDate, setNoteDate] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  // Living History AI Chat state
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const [chatMessages, setChatMessages] = useState<LivingHistoryChatMessage[]>([
    {
      role: "assistant",
      content:
        'Ask me anything about your saved browser sessions — for example, **"What was I doing and thinking about 6 months ago?"** or **"What articles did I spend the most time reading?"** Everything stays encrypted in your private Living History Vault.',
    },
  ]);

  // Portable BYOC AI Context Vault Studio state
  const [byocTab, setByocTab] = useState<"grants" | "proofs" | "portability">("grants");
  const [contextGrants, setContextGrants] = useState<ContextGrantView[]>([]);
  const [loadingGrants, setLoadingGrants] = useState(false);
  const [grantAppName, setGrantAppName] = useState("");
  const [grantScope, setGrantScope] = useState<ContextGrantScope>("traits_only");
  const [grantTtlHours, setGrantTtlHours] = useState(168);
  const [grantTopicsInput, setGrantTopicsInput] = useState("");
  const [grantMaxReads, setGrantMaxReads] = useState(100);
  const [creatingGrant, setCreatingGrant] = useState(false);
  const [mintedGrant, setMintedGrant] = useState<{
    contextToken: string;
    mcpConfig: string;
    readEndpoint: string;
  } | null>(null);
  const [killSwitchPubkey, setKillSwitchPubkey] = useState("");
  const [preparedKillSwitch, setPreparedKillSwitch] = useState<PreparedKillSwitch | null>(null);

  const [traitProofs, setTraitProofs] = useState<TraitProofView[]>([]);
  const [loadingProofs, setLoadingProofs] = useState(false);
  const [traitTopic, setTraitTopic] = useState("");
  const [traitRegion, setTraitRegion] = useState("");
  const [traitTtlDays, setTraitTtlDays] = useState(7);
  const [generatingProof, setGeneratingProof] = useState(false);
  const [verifyResults, setVerifyResults] = useState<Record<string, TraitVerifyResult>>({});
  const [verifyingProofId, setVerifyingProofId] = useState<string | null>(null);

  const [vaultPassphrase, setVaultPassphrase] = useState("");
  const [exportingVault, setExportingVault] = useState(false);
  const [importingVault, setImportingVault] = useState(false);

  const fetchSessions = useCallback(async () => {
    if (!authJwt) {
      setVaultData(null);
      return;
    }
    setLoadingVault(true);
    setVaultError(null);
    try {
      const params = new URLSearchParams();
      if (searchQuery.trim()) params.set("q", searchQuery.trim());
      if (selectedTopic.trim()) params.set("topic", selectedTopic.trim());
      const presetObj = TIME_PRESETS.find((p) => p.id === activePreset);
      if (presetObj?.monthsAgo) params.set("monthsAgo", String(presetObj.monthsAgo));
      params.set("limit", "60");

      const res = await safeNodeFetch(apiBase, `/v1/living-history/sessions?${params.toString()}`, {
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
      });
      const json = await res.json();
      if (!res.ok) {
        setVaultError(json.error || `Could not load Living History Vault (HTTP ${res.status})`);
      } else {
        setVaultData(json);
      }
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : "Network error loading Living History Vault");
    } finally {
      setLoadingVault(false);
    }
  }, [apiBase, allowCustomOriginJwt, effectiveAuthJwt, searchQuery, selectedTopic, activePreset]);

  useEffect(() => {
    void fetchSessions();
  }, [fetchSessions]);

  const fetchByocGrants = useCallback(async () => {
    if (!effectiveAuthJwt) {
      setContextGrants([]);
      return;
    }
    setLoadingGrants(true);
    try {
      const res = await safeNodeFetch(apiBase, "/v1/living-history/context-grants", {
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
      });
      const json = (await res.json()) as { data?: ContextGrantView[] };
      if (res.ok && Array.isArray(json.data)) {
        setContextGrants(json.data);
      }
    } catch {
      // Keep current list on transient failure
    } finally {
      setLoadingGrants(false);
    }
  }, [apiBase, allowCustomOriginJwt, effectiveAuthJwt]);

  const fetchTraitProofs = useCallback(async () => {
    if (!effectiveAuthJwt) {
      setTraitProofs([]);
      return;
    }
    setLoadingProofs(true);
    try {
      const res = await safeNodeFetch(apiBase, "/v1/living-history/trait-proofs", {
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
      });
      const json = (await res.json()) as { data?: TraitProofView[] };
      if (res.ok && Array.isArray(json.data)) {
        setTraitProofs(json.data);
      }
    } catch {
      // Keep current list on transient failure
    } finally {
      setLoadingProofs(false);
    }
  }, [apiBase, allowCustomOriginJwt, effectiveAuthJwt]);

  useEffect(() => {
    if (!isSignedIn || !authJwt) return;
    void fetchByocGrants();
    void fetchTraitProofs();
  }, [isSignedIn, authJwt, fetchByocGrants, fetchTraitProofs]);

  useEffect(() => {
    if (!traitTopic && vaultData?.timeline.topTopics.length) {
      setTraitTopic(vaultData.timeline.topTopics[0].topic);
    }
  }, [traitTopic, vaultData]);

  async function handleCreateContextGrant(e: React.FormEvent) {
    e.preventDefault();
    if (!authJwt || grantAppName.trim().length < 2) {
      onNotify?.("Enter an AI app name (at least 2 characters)", true);
      return;
    }
    setCreatingGrant(true);
    try {
      const allowedTopics = grantTopicsInput
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      const res = await safeNodeFetch(apiBase, "/v1/living-history/context-grants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        body: JSON.stringify({
          appName: grantAppName.trim(),
          scope: grantScope,
          ttlHours: grantTtlHours,
          maxReads: grantMaxReads,
          ...(allowedTopics.length > 0 ? { allowedTopics } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        onNotify?.(json.error || "Could not create context grant", true);
        return;
      }
      setMintedGrant({
        contextToken: json.contextToken,
        mcpConfig: json.mcpConfig,
        readEndpoint: json.readEndpoint,
      });
      setGrantAppName("");
      setGrantTopicsInput("");
      onNotify?.("Created revocable AI context grant! Copy your token or MCP config once.");
      void fetchByocGrants();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Could not create context grant", true);
    } finally {
      setCreatingGrant(false);
    }
  }

  async function handleRevokeGrant(grantId: string, appName: string) {
    if (!authJwt) return;
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/living-history/context-grants/${encodeURIComponent(grantId)}`,
        {
          method: "DELETE",
          bearerToken: effectiveAuthJwt,
          allowCustomOriginJwt,
        }
      );
      const json = await res.json();
      if (!res.ok) {
        onNotify?.(json.error || "Could not revoke context grant", true);
        return;
      }
      onNotify?.(`Revoked access for ${appName} immediately.`);
      void fetchByocGrants();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Failed to revoke context grant", true);
    }
  }

  async function handlePrepareKillSwitch(grantId: string) {
    if (!authJwt) return;
    const pubkey = killSwitchPubkey.trim();
    if (!pubkey) {
      onNotify?.("Enter your Base58 Solana wallet address first to prepare an SPL Memo kill switch.", true);
      return;
    }
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/living-history/context-grants/${encodeURIComponent(grantId)}/kill-switch`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          bearerToken: effectiveAuthJwt,
          allowCustomOriginJwt,
          body: JSON.stringify({ solanaPubkey: pubkey }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        onNotify?.(json.error || "Could not prepare Solana kill switch", true);
        return;
      }
      setPreparedKillSwitch({
        grantId: json.grantId,
        appName: json.appName,
        signingMessage: json.signingMessage,
        memoTemplate: json.memoTemplate,
        estimatedSignedBytes: json.estimatedSignedBytes,
        maxBytes: json.maxBytes,
      });
      onNotify?.("Prepared unsigned Solana SPL Memo v2 kill switch!");
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Could not prepare kill switch", true);
    }
  }

  async function handleGenerateTraitProof(e: React.FormEvent) {
    e.preventDefault();
    const cleanTopic = traitTopic.trim().toLowerCase();
    if (!authJwt || !cleanTopic) {
      onNotify?.("Choose a topic from your vault to generate a ZK trait proof.", true);
      return;
    }
    setGeneratingProof(true);
    try {
      const res = await safeNodeFetch(apiBase, "/v1/living-history/trait-proofs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        body: JSON.stringify({
          topic: cleanTopic,
          ...(traitRegion.trim() ? { regionCohort: traitRegion.trim().toUpperCase() } : {}),
          ttlDays: traitTtlDays,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        onNotify?.(json.error || "Could not generate ZK trait proof", true);
        return;
      }
      onNotify?.(`Generated ${json.proof?.proofByteLength || 196}-byte BLS12-381 Groth16 trait proof!`);
      void fetchTraitProofs();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Failed to generate ZK trait proof", true);
    } finally {
      setGeneratingProof(false);
    }
  }

  async function handleVerifyTraitProofLive(proofId: string) {
    setVerifyingProofId(proofId);
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/living-history/trait-proofs/${encodeURIComponent(proofId)}/verify`,
        { allowCustomOriginJwt }
      );
      const json = (await res.json()) as TraitVerifyResult & { error?: string };
      if (!res.ok) {
        onNotify?.(json.error || "Verification request failed", true);
        return;
      }
      setVerifyResults((prev) => ({ ...prev, [proofId]: json }));
      onNotify?.(json.valid ? "Live Groth16 pairing verified valid (0 PII)!" : "Trait proof did not pass verification", !json.valid);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Verification error", true);
    } finally {
      setVerifyingProofId(null);
    }
  }

  async function handleExportEncryptedVault() {
    if (!authJwt) return;
    if (vaultPassphrase.length < 8) {
      onNotify?.("Enter a passphrase of at least 8 characters before exporting.", true);
      return;
    }
    setExportingVault(true);
    try {
      const res = await safeNodeFetch(apiBase, "/v1/living-history/sessions?limit=200", {
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
      });
      const json = (await res.json()) as LivingHistoryListResponse & { error?: string };
      if (!res.ok) {
        onNotify?.(json.error || "Could not load sessions for export", true);
        return;
      }
      const bundle = await encryptPortalVaultBundle(json.sessions || [], vaultPassphrase);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `living-history-vault-${new Date().toISOString().slice(0, 10)}.ftdp-vault.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify?.(`Exported ${bundle.sessionCount} AES-256-GCM encrypted session(s)!`);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Encrypted export failed", true);
    } finally {
      setExportingVault(false);
    }
  }

  async function handleImportEncryptedVault(file: File | null) {
    if (!file || !authJwt) return;
    if (vaultPassphrase.length < 8) {
      onNotify?.("Enter the vault passphrase (8+ characters) before importing.", true);
      return;
    }
    setImportingVault(true);
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      const sessions = await decryptPortalVaultBundle(parsed, vaultPassphrase);
      let imported = 0;
      for (const s of sessions.slice(0, 50)) {
        const cleanEntries = Array.isArray(s.entries)
          ? s.entries
              .slice(0, 25)
              .map((entry) => {
                const candidate = entry.cleanUrl || (entry.host ? `https://${entry.host}${entry.pathClean || ""}` : "");
                return {
                  ...(isSafeHttpUrl(candidate) ? { url: candidate } : {}),
                  titleClean: String(entry.titleClean || entry.host || "Saved page").slice(0, 120),
                  topic: String(entry.topic || "general-web").toLowerCase(),
                  dwellSeconds: Math.max(0, Number(entry.dwellSeconds || 0)),
                  visitedAt: Number(entry.visitedAt || s.startedAt || Math.floor(Date.now() / 1000)),
                };
              })
          : [];
        const saveRes = await safeNodeFetch(apiBase, "/v1/living-history/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          bearerToken: effectiveAuthJwt,
          allowCustomOriginJwt,
          body: JSON.stringify({
            startedAt: Number(s.startedAt || Math.floor(Date.now() / 1000)),
            endedAt: Number(s.endedAt || s.startedAt || Math.floor(Date.now() / 1000)),
            topics: Array.isArray(s.topics) && s.topics.length > 0 ? s.topics : ["general-web"],
            note: s.note ? String(s.note).slice(0, 500) : undefined,
            entries: cleanEntries,
            source: "import",
            lightNodeVerified: Boolean(s.lightNodeVerified),
          }),
        });
        if (saveRes.ok) imported += 1;
      }
      onNotify?.(`Decrypted & imported ${imported} session(s) into your encrypted vault!`);
      void fetchSessions();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Could not decrypt/import vault file", true);
    } finally {
      setImportingVault(false);
    }
  }

  async function handleGenerateSyncKey() {
    if (!authJwt) return;
    setMintingKey(true);
    try {
      const res = await safeNodeFetch(apiBase, "/v1/living-history/sync-key", {
        method: "POST",
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
      });
      const json = await res.json();
      if (!res.ok) {
        onNotify?.(json.error || "Failed to generate Sync Key", true);
        return;
      }
      setMintedSyncKey(json.syncKey);
      onNotify?.("Generated new Living History Sync Key! Copy & paste it into your browser extension.");
      void fetchSessions();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Failed to generate Sync Key", true);
    } finally {
      setMintingKey(false);
    }
  }

  async function handleCopyText(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      onNotify?.(`Copied ${label} to clipboard!`);
    } catch {
      onNotify?.(`Could not copy ${label}`, true);
    }
  }

  async function handleSaveManualSession(e: React.FormEvent) {
    e.preventDefault();
    if (!authJwt || (!noteText.trim() && !noteUrl.trim())) return;
    setSavingNote(true);
    try {
      const tsSec = noteDate
        ? Math.floor(new Date(`${noteDate}T12:00:00Z`).getTime() / 1000)
        : Math.floor(Date.now() / 1000);
      let normalizedNoteUrl: string | null = null;
      if (noteUrl.trim()) {
        normalizedNoteUrl = normalizeSafeHttpUrl(noteUrl);
        if (!normalizedNoteUrl) {
          onNotify?.("Enter a valid http:// or https:// URL.", true);
          return;
        }
      }
      const entries = normalizedNoteUrl
        ? [
            {
              url: normalizedNoteUrl,
              titleClean: noteText.trim().slice(0, 90) || normalizedNoteUrl,
              topic: noteTopic.trim() || "personal-reflection",
              dwellSeconds: 180,
              visitedAt: tsSec,
            },
          ]
        : [];

      const res = await safeNodeFetch(apiBase, "/v1/living-history/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        body: JSON.stringify({
          startedAt: tsSec,
          endedAt: tsSec + 180,
          topics: [noteTopic.trim() || "personal-reflection"],
          note: noteText.trim() || undefined,
          entries,
          source: "manual-note",
          lightNodeVerified: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        onNotify?.(json.error || "Could not save session", true);
        return;
      }
      setNoteText("");
      setNoteUrl("");
      setNoteDate("");
      setShowAddForm(false);
      onNotify?.("Saved encrypted session to your Living History Vault!");
      void fetchSessions();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "Could not save session", true);
    } finally {
      setSavingNote(false);
    }
  }

  async function handleDeleteSession(sessionId: string) {
    if (!authJwt) return;
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/living-history/sessions/${encodeURIComponent(sessionId)}`,
        {
          method: "DELETE",
          bearerToken: effectiveAuthJwt,
          allowCustomOriginJwt,
        }
      );
      if (res.ok) {
        onNotify?.("Permanently deleted session from your encrypted vault.");
        void fetchSessions();
      }
    } catch {
      onNotify?.("Failed to delete session", true);
    }
  }

  async function handleSendChat(overridePrompt?: string) {
    const prompt = (overridePrompt ?? chatInput).trim();
    if (!prompt || !authJwt || chatLoading) return;

    const historyPayload = chatMessages.slice(-6).map((m) => ({ role: m.role, content: m.content }));
    setChatMessages((prev) => [...prev, { role: "user", content: prompt }]);
    if (!overridePrompt) setChatInput("");
    setChatLoading(true);

    try {
      const res = await safeNodeFetch(apiBase, "/v1/living-history/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        body: JSON.stringify({
          message: prompt,
          ...(focusedSessionId ? { sessionId: focusedSessionId } : {}),
          history: historyPayload,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setChatMessages((prev) => [
          ...prev,
          { role: "assistant", content: json.error || "Could not query your Living History Vault right now." },
        ]);
      } else {
        setChatMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: json.reply,
            timeWindowLabel: json.timeWindowLabel,
            matchedSessions: json.matchedSessions,
            mode: json.mode,
          },
        ]);
      }
    } catch (err) {
      setChatMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: err instanceof Error ? err.message : "Network error talking to Living History AI.",
        },
      ]);
    } finally {
      setChatLoading(false);
    }
  }

  return (
    <main style={{ background: "#f7f3ea", minHeight: "85vh" }}>
      {/* ==================== 1. JOIN THE LIGHT NODE PROGRAM HERO ==================== */}
      <section
        style={{
          background: "linear-gradient(155deg, #061b29 0%, #0d3247 55%, #114358 100%)",
          color: "#ffffff",
          padding: "54px 0 46px",
          borderBottom: "1px solid rgba(104, 199, 189, 0.22)",
        }}
      >
        <div className="v2-container">
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))",
              gap: 32,
              alignItems: "center",
            }}
          >
            <div style={{ minWidth: 0 }}>
              <h1
                style={{
                  fontSize: "clamp(1.9rem, 3.4vw, 2.75rem)",
                  lineHeight: 1.12,
                  color: "#ffffff",
                  marginBottom: 14,
                  fontWeight: 800,
                }}
              >
                Your Private, Searchable{" "}
                <span style={{ color: "#68c7bd" }}>Living History</span> — Built Into Your Browser.
              </h1>
              <p style={{ color: "#cce2ee", fontSize: "1rem", lineHeight: 1.65, marginBottom: 20 }}>
                Ever spend an afternoon researching a topic, comparing products, or reading great
                articles — and completely forget where you saw them a month later?{" "}
                <strong>Living History App</strong> quietly organizes your non-sensitive tabs right on
                your own computer so you can <strong>search or chat with your past browsing</strong>{" "}
                anytime, while helping keep the open web privacy-safe and fair.
              </p>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                {!isSignedIn && (
                  <button type="button" className="v2-btn v2-btn-primary" onClick={onSignIn}>
                    Sign In for Optional Cloud Backup →
                  </button>
                )}
                <a
                  href={`${GITHUB_URL}/tree/main/apps/passport-extension`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="v2-btn v2-btn-glass"
                  style={{ textDecoration: "none" }}
                >
                  Inspect Open-Source Extension Code ↗
                </a>
              </div>
            </div>

            {/* Right: 3-Step Light Node Program Card */}
            <div
              style={{
                background: "rgba(6, 22, 34, 0.72)",
                border: "1px solid rgba(104, 199, 189, 0.3)",
                borderRadius: 18,
                padding: 22,
                display: "grid",
                gap: 14,
              }}
            >
              <div style={{ fontSize: "0.82rem", fontWeight: 800, color: "#68c7bd", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                How the Light Node Program Works
              </div>

              <div style={{ display: "flex", gap: 12 }}>
                <span style={{ width: 28, height: 28, borderRadius: 999, background: "#f6b94c", color: "#0b2538", fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  1
                </span>
                <div>
                  <div style={{ fontWeight: 700, color: "#ffffff", marginBottom: 2 }}>
                    Install in 1 Click (Chrome, Brave, or Firefox)
                  </div>
                  <div style={{ fontSize: "0.84rem", color: "#b6d4e4", lineHeight: 1.5 }}>
                    No account or crypto wallet needed. Your built-in <strong>Privacy Shield</strong> automatically skips banking, medical, email, login/checkout pages, keystrokes, typed form inputs, and Private windows.
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", gap: 12 }}>
                <span style={{ width: 28, height: 28, borderRadius: 999, background: "#68c7bd", color: "#0b2538", fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  2
                </span>
                <div>
                  <div style={{ fontWeight: 700, color: "#ffffff", marginBottom: 2 }}>
                    Search &amp; Chat With Your History Right Inside the Extension
                  </div>
                  <div style={{ fontSize: "0.84rem", color: "#b6d4e4", lineHeight: 1.5 }}>
                    Sessions auto-save privately on your own device with reading depth &amp; shopping badges. Ask the built-in AI <em>&quot;What was I researching 6 months ago?&quot;</em> or reopen an entire session in 1 click.
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", gap: 12 }}>
                <span style={{ width: 28, height: 28, borderRadius: 999, background: "#34d399", color: "#0b2538", fontWeight: 800, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  3
                </span>
                <div>
                  <div style={{ fontWeight: 700, color: "#ffffff", marginBottom: 2 }}>
                    Pick Data Unions to Support &amp; Verify the Network
                  </div>
                  <div style={{ fontSize: "0.84rem", color: "#b6d4e4", lineHeight: 1.5 }}>
                    Check which zero-PII Data Unions receive anonymous topic counts (or uncheck all to stop sharing trends; toggle the ZK Light Node switch off too for zero background proof checks). Your browser checks the privacy math itself, cross-checks public Solana &amp; Arweave receipts, lets you point verification at an independent community node, and includes an Escape Hatch that immediately pauses sharing and prepares an unsigned Solana SPL Memo opt-out payload for your wallet to sign and broadcast.
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Full-Width High-Contrast Download Call to Action */}
          <div style={{ marginTop: 28 }}>
            <BrowserDownloadButtons title="Install Living History App — Official Extension Stores" />
          </div>
        </div>
      </section>

      {/* ==================== 1B. WHAT THE APP DOES FOR YOU (PLAIN ENGLISH) ==================== */}
      <section style={{ padding: "52px 0 36px", borderBottom: "1px solid rgba(11, 41, 66, 0.08)" }}>
        <div className="v2-container">
          <div style={{ textAlign: "center", maxWidth: 740, margin: "0 auto 32px" }}>
            <div
              style={{
                display: "inline-block",
                fontSize: "0.74rem",
                fontWeight: 800,
                textTransform: "uppercase",
                letterSpacing: "0.08em",
                color: "#0f766e",
                background: "rgba(15, 118, 110, 0.1)",
                padding: "5px 12px",
                borderRadius: 999,
                marginBottom: 10,
              }}
            >
              In Plain English
            </div>
            <h2
              style={{
                fontSize: "clamp(1.55rem, 2.6vw, 2.15rem)",
                color: "#0b2538",
                marginBottom: 10,
                fontWeight: 800,
              }}
            >
              What Does the Living History App Actually Do for You?
            </h2>
            <p style={{ color: "#445c6e", fontSize: "0.98rem", lineHeight: 1.65 }}>
              Think of it as a <strong>private memory assistant for your browser</strong> that also
              acts like a neighborhood watch for web privacy — with zero tracking of who you are or
              anything you type.
            </p>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))",
              gap: 18,
            }}
          >
            {[
              {
                icon: "📚",
                title: "Turns Messy Tabs Into a Smart Memory Notebook",
                body: "Instead of losing links in an endless browser history list, Living History automatically groups what you read, shop, and watch into tidy sessions right on your computer — complete with Looking Back reminders from months ago, 1-click Reopen Tabs, and 1-click Copy for ChatGPT or Claude.",
              },
              {
                icon: "💬",
                title: "Chat With Your Past Research Anytime",
                body: 'Open the Ask AI tab right inside the extension and ask questions like "What trail shoes was I comparing last spring?" or "How has my research on solar panels evolved?" You can chat across all your history or zoom in on one specific session.',
              },
              {
                icon: "🛡️",
                title: "Never Reads Your Typing or Private Sites",
                body: "Banking, healthcare, email, logins, checkouts, Private windows, keystrokes, and anything you type into forms are automatically skipped. Your personal links stay on your device — only broad anonymous topic counts (like 'clean-energy' or 'running-shoes') ever leave your browser.",
              },
              {
                icon: "🤝",
                title: "You Choose Which Data Unions to Support",
                body: "Use simple checkboxes in Settings to pick which verified B2B Data Unions receive your anonymous trend counts — or uncheck all of them to keep Living History 100% local-only. Every 10 minutes, your Light Node double-checks that Data Unions stay honest and zero-PII.",
              },
              {
                icon: "🔍",
                title: "Checks Privacy Math Right on Your Device",
                body: "Instead of taking anyone's word for it, your browser verifies the zero-PII math proof directly on your own computer and checks matching public receipts timestamped on Solana and permanently archived on Arweave — zero personal browsing history ever goes on-chain.",
              },
              {
                icon: "🚪",
                title: "Zero Lock-In & 1-Click Solana Escape Hatch",
                body: "Never stuck with one server. Point your extension at any independent community FTDP server anytime — or click Force-Revoke on Solana to post a tiny signed opt-out note directly on-chain that every participating node automatically honors.",
              },
              {
                icon: "🧳",
                title: 'Portable "Bring Your Own Context" AI Memory Vaults',
                body: 'Break Big Tech AI lock-in. Keep one encrypted taste & research graph synced with DefraDB + Zanzibar ACP read grants, prove coarse traits with RISC Zero (like "frequent trail runner in the US" with zero history exposed), and use Solana SPL Memo v2 as an instant on-chain kill switch if any AI app violates terms.',
              },
            ].map((item) => (
              <div
                key={item.title}
                className="v2-card"
                style={{
                  background: "#ffffff",
                  border: "1px solid rgba(11, 41, 66, 0.1)",
                  borderRadius: 16,
                  padding: 22,
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <h3
                  style={{
                    color: "#0b2538",
                    fontSize: "1.06rem",
                    fontWeight: 800,
                    margin: 0,
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    lineHeight: 1.3,
                  }}
                >
                  <span style={{ fontSize: "1.35rem", flexShrink: 0 }}>{item.icon}</span>
                  <span>{item.title}</span>
                </h3>
                <p style={{ color: "#445c6e", fontSize: "0.88rem", lineHeight: 1.6, margin: 0 }}>
                  {item.body}
                </p>
              </div>
            ))}
          </div>

          {/* Live Independent Privacy Proof Verification Bar (Solana + Arweave) */}
          <div
            className="v2-card"
            style={{
              marginTop: 22,
              padding: "18px 22px",
              background: "#f2fbf9",
              border: "1px solid rgba(15, 118, 110, 0.28)",
              borderRadius: 16,
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 16,
            }}
          >
            <div style={{ maxWidth: 640 }}>
              <div
                style={{
                  display: "inline-flex",
                  flexWrap: "wrap",
                  gap: 8,
                  alignItems: "center",
                  marginBottom: 6,
                }}
              >
                <span
                  style={{
                    fontSize: "0.72rem",
                    fontWeight: 800,
                    textTransform: "uppercase",
                    letterSpacing: "0.06em",
                    color: "#0f766e",
                    background: "rgba(15, 118, 110, 0.12)",
                    padding: "3px 10px",
                    borderRadius: 999,
                  }}
                >
                  ● Live Independent Privacy Proof (Solana + Arweave)
                </span>
                <span style={{ fontSize: "0.76rem", fontWeight: 700, color: "#0b2538" }}>
                  {liveZkProof.unionCount !== null ? `${liveZkProof.unionCount} Pools Verified · ` : ""}
                  0 Bytes Personal Info
                </span>
              </div>
              <p style={{ color: "#3d5566", fontSize: "0.86rem", lineHeight: 1.55, margin: 0 }}>
                Your browsing history stays strictly on your device. Only the tiny public math receipt
                proving zero personal info leaked is timestamped on Solana and stored permanently on
                Arweave so anyone can inspect it directly.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <a
                href={liveZkProof.arweaveUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-primary v2-btn-sm"
                style={{ textDecoration: "none" }}
              >
                Permanent Arweave Receipt ↗
              </a>
              <a
                href={liveZkProof.solanaUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-outline v2-btn-sm"
                style={{ textDecoration: "none" }}
              >
                Solana Timestamp on Solscan ↗
              </a>
            </div>
          </div>

          {/* ZK Verifier & MPC Ceremony Status Card */}
          <div
            className="v2-card"
            style={{
              marginTop: 14,
              padding: "16px 22px",
              background: "#ffffff",
              border: "1px solid rgba(11, 41, 66, 0.12)",
              borderRadius: 16,
              display: "grid",
              gap: 12,
            }}
          >
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: "0.96rem", fontWeight: 800, color: "#0b2538" }}>
                  ZK Verifier &amp; Groth16 MPC Ceremony Status
                </h3>
                <p style={{ margin: "3px 0 0", fontSize: "0.8rem", color: "#445c6e" }}>
                  Live BLS12-381 trusted-setup transparency reported directly by the Light Node verifier endpoint.
                </p>
              </div>
              <a
                href={`${GITHUB_URL}/blob/main/docs/GROTH16-CEREMONY.md`}
                target="_blank"
                rel="noopener noreferrer"
                className="v2-btn v2-btn-outline v2-btn-sm"
                style={{ textDecoration: "none" }}
              >
                Ceremony Protocol &amp; Transcript Spec ↗
              </a>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
                gap: 10,
              }}
            >
              <div style={{ padding: "10px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                <div style={{ fontSize: "0.7rem", fontWeight: 700, color: "#475569", textTransform: "uppercase" }}>SRS Mode</div>
                <div
                  style={{
                    marginTop: 3,
                    fontSize: "0.86rem",
                    fontWeight: 800,
                    color:
                      networkZkState === "loading"
                        ? "#475569"
                        : networkZkState === "error"
                        ? "#991b1b"
                        : networkZkStatus?.srsMode === "ceremony"
                        ? "#0f766e"
                        : "#92400e",
                  }}
                >
                  {networkZkState === "ready" && networkZkStatus
                    ? networkZkStatus.srsMode
                    : networkZkState === "error"
                    ? "Unavailable"
                    : "loading…"}
                </div>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                <div style={{ fontSize: "0.7rem", fontWeight: 700, color: "#475569", textTransform: "uppercase" }}>Soundness</div>
                <div
                  style={{
                    marginTop: 3,
                    fontSize: "0.86rem",
                    fontWeight: 800,
                    color:
                      networkZkState === "loading"
                        ? "#475569"
                        : networkZkState === "error"
                        ? "#991b1b"
                        : networkZkStatus?.soundness === "ceremony-groth16"
                        ? "#0f766e"
                        : "#92400e",
                  }}
                >
                  {networkZkState === "ready" && networkZkStatus
                    ? networkZkStatus.soundness
                    : networkZkState === "error"
                    ? "Unavailable"
                    : "loading…"}
                </div>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                <div style={{ fontSize: "0.7rem", fontWeight: 700, color: "#475569", textTransform: "uppercase" }}>Ceremony Transcript</div>
                <div style={{ marginTop: 3, fontSize: "0.78rem", fontWeight: 700, color: "#0b2538", fontFamily: "ui-monospace, SFMono-Regular, monospace" }}>
                  {networkZkState === "error"
                    ? "Unavailable"
                    : networkZkStatus?.transcriptHash
                    ? `${networkZkStatus.transcriptHash.slice(0, 14)}… (${networkZkStatus.contributorCount ?? 0} rounds)`
                    : networkZkState === "ready"
                    ? "Pending 3+ party MPC"
                    : "—"}
                </div>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                <div style={{ fontSize: "0.7rem", fontWeight: 700, color: "#475569", textTransform: "uppercase" }}>Arweave DA Checks</div>
                <div style={{ marginTop: 3, fontSize: "0.86rem", fontWeight: 800, color: "#0b2538" }}>
                  {networkZkState === "ready" && networkZkStatus
                    ? networkZkStatus.arweaveReceiptVerifiedAttestations.toLocaleString()
                    : "—"}
                </div>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                <div style={{ fontSize: "0.7rem", fontWeight: 700, color: "#475569", textTransform: "uppercase" }}>Groth16 Pairings</div>
                <div style={{ marginTop: 3, fontSize: "0.86rem", fontWeight: 800, color: "#0b2538" }}>
                  {networkZkState === "ready" && networkZkStatus
                    ? networkZkStatus.groth16PairingVerifiedAttestations.toLocaleString()
                    : "—"}
                </div>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                <div style={{ fontSize: "0.7rem", fontWeight: 700, color: "#475569", textTransform: "uppercase" }}>Active Light Nodes</div>
                <div style={{ marginTop: 3, fontSize: "0.86rem", fontWeight: 800, color: "#0b2538" }}>
                  {networkZkState === "ready" && networkZkStatus
                    ? networkZkStatus.activeLightNodes.toLocaleString()
                    : "—"}
                </div>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                <div style={{ fontSize: "0.7rem", fontWeight: 700, color: "#475569", textTransform: "uppercase" }}>Pinned VK Digest</div>
                <div style={{ marginTop: 3, fontSize: "0.78rem", fontWeight: 700, color: "#0b2538", fontFamily: "ui-monospace, SFMono-Regular, monospace" }}>
                  {networkZkStatus?.groth16VkDigest ? `${networkZkStatus.groth16VkDigest.slice(0, 14)}…` : "—"}
                </div>
              </div>
            </div>
            {installMetrics && (
              <div
                style={{
                  marginTop: 12,
                  paddingTop: 12,
                  borderTop: "1px solid #e2e8f0",
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(135px, 1fr))",
                  gap: 10,
                }}
              >
                <div style={{ padding: "9px 12px", borderRadius: 10, background: "#ecfdf5", border: "1px solid #99f6e4" }}>
                  <div style={{ fontSize: "0.68rem", fontWeight: 700, color: "#0f766e", textTransform: "uppercase" }}>Zero-ID Installs</div>
                  <div style={{ marginTop: 2, fontSize: "0.9rem", fontWeight: 800, color: "#0b2538" }}>
                    {installMetrics.totalFirstInstalls.toLocaleString()}
                  </div>
                </div>
                <div style={{ padding: "9px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                  <div style={{ fontSize: "0.68rem", fontWeight: 700, color: "#475569", textTransform: "uppercase" }}>Humans · 24h</div>
                  <div style={{ marginTop: 2, fontSize: "0.9rem", fontWeight: 800, color: "#0b2538" }}>
                    {installMetrics.activeHumans24h.toLocaleString()}
                  </div>
                </div>
                <div style={{ padding: "9px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                  <div style={{ fontSize: "0.68rem", fontWeight: 700, color: "#475569", textTransform: "uppercase" }}>Humans · 7d</div>
                  <div style={{ marginTop: 2, fontSize: "0.9rem", fontWeight: 800, color: "#0b2538" }}>
                    {installMetrics.activeHumans7d.toLocaleString()}
                  </div>
                </div>
                <div style={{ padding: "9px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                  <div style={{ fontSize: "0.68rem", fontWeight: 700, color: "#475569", textTransform: "uppercase" }}>Humans · 30d</div>
                  <div style={{ marginTop: 2, fontSize: "0.9rem", fontWeight: 800, color: "#0b2538" }}>
                    {installMetrics.activeHumans30d.toLocaleString()}
                  </div>
                </div>
                <div style={{ padding: "9px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                  <div style={{ fontSize: "0.68rem", fontWeight: 700, color: "#475569", textTransform: "uppercase" }}>Download Clicks</div>
                  <div style={{ marginTop: 2, fontSize: "0.9rem", fontWeight: 800, color: "#0b2538" }}>
                    {installMetrics.downloadClicksTotal.toLocaleString()}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ==================== 1C. SEE INSIDE THE EXTENSION (v3.13.0 SCREENSHOTS) ==================== */}
      <section style={{ padding: "48px 0 42px", background: "#061b29", color: "#ffffff" }}>
        <div className="v2-container">
          <div style={{ textAlign: "center", maxWidth: 740, margin: "0 auto 34px" }}>
            <h2
              style={{
                fontSize: "clamp(1.55rem, 2.6vw, 2.15rem)",
                color: "#ffffff",
                marginBottom: 10,
                fontWeight: 800,
              }}
            >
              Three Simple Tabs — Built for Everyday Browsing
            </h2>
            <p style={{ color: "#b6d4e4", fontSize: "0.95rem", lineHeight: 1.6 }}>
              No complicated crypto menus or technical clutter. Everything lives inside three clean
              tabs right in your browser toolbar (or expand into a full browser tab anytime).
            </p>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))",
              gap: 24,
              alignItems: "start",
            }}
          >
            {[
              {
                tab: "Tab 1 · 📚 History",
                title: "Searchable Sessions, Looking Back & Badges",
                desc: "Auto-saves clean links locally with reading depth, video watch & shopping intent badges, Looking Back cards from months ago, Reopen Tabs, and 1-click Copy.",
                img: "/images/living-history-v3-history.png",
                alt: "Living History App History Tab showing Looking Back memory card, reading depth and cart intent badges, and saved sessions",
              },
              {
                tab: "Tab 2 · 💬 Ask AI",
                title: "Chat With All History or One Session",
                desc: "Ask plain-English questions about what you were exploring weeks or months ago with the compact ? prompt-starter popover — powered by private, FTDP-aware AI chat (or Bring Your Own Model via OpenRouter OAuth).",
                img: "/images/living-history-v3-chat.png",
                alt: "Living History App Ask AI Tab chatting about a saved browsing session from 6 months ago",
              },
              {
                tab: "Tab 3 · ⚙️ Settings",
                title: "Opt-In Consent, Padlock, OfferBox & Escape Hatch",
                desc: "Inspect timestamped Opt-In Consent proofs & regional legal wording (hashed locally), see the ambient Verified Permission padlock for /.well-known/ftdp-consent.json sites, match signed zero-cookie offers & relative regionCohorts locally in the Quiet OfferBox (with 1-click Already bought suppression & Blind Follow alerts), or pause sharing & prep a Solana Memo opt-out payload.",
                img: "/images/living-history-v3-settings.png",
                alt: "Living History App Settings Tab showing Data Unions to Join checkbox list, Privacy Shield blocked sites, Opt-In Consent, and Light Node status",
              },
            ].map((shot) => (
              <div
                key={shot.tab}
                style={{
                  background: "rgba(13, 36, 53, 0.85)",
                  border: "1px solid rgba(104, 199, 189, 0.25)",
                  borderRadius: 18,
                  padding: 18,
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                <div>
                  <div
                    style={{
                      fontSize: "0.72rem",
                      fontWeight: 800,
                      color: "#68c7bd",
                      textTransform: "uppercase",
                      letterSpacing: "0.06em",
                      marginBottom: 4,
                    }}
                  >
                    {shot.tab}
                  </div>
                  <h3 style={{ color: "#ffffff", fontSize: "1.05rem", fontWeight: 800, margin: "0 0 6px" }}>
                    {shot.title}
                  </h3>
                  <p style={{ color: "#b6d4e4", fontSize: "0.84rem", lineHeight: 1.55, margin: 0 }}>
                    {shot.desc}
                  </p>
                </div>
                <div
                  style={{
                    borderRadius: 14,
                    overflow: "hidden",
                    border: "1px solid rgba(104, 199, 189, 0.3)",
                    boxShadow: "0 16px 36px rgba(0, 0, 0, 0.42)",
                    background: "#071824",
                  }}
                >
                  <img
                    src={shot.img}
                    alt={shot.alt}
                    loading="lazy"
                    style={{ width: "100%", height: "auto", display: "block" }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ==================== 2. AUTHENTICATED LIVING HISTORY VAULT & AI CHAT ==================== */}
      <section style={{ padding: "42px 0 64px" }}>
        <div className="v2-container">
          {!isSignedIn || !authJwt ? (
            <div
              className="v2-card"
              style={{
                textAlign: "center",
                padding: "44px 24px",
                maxWidth: 720,
                margin: "0 auto",
                border: "1px solid rgba(11, 41, 66, 0.14)",
              }}
            >
              <div style={{ fontSize: "2rem", marginBottom: 10 }}>🔐</div>
              <h2 style={{ color: "#0b2538", marginBottom: 10, fontSize: "1.45rem" }}>
                Sign In to Open Your Private Living History Vault
              </h2>
              <p style={{ color: "#445c6e", fontSize: "0.95rem", lineHeight: 1.6, marginBottom: 22 }}>
                Your browsing sessions are strictly private and encrypted with your account&apos;s
                isolated AES-256-GCM key. Sign in with your FTDP account to generate your browser
                extension Sync Key, search past sessions, and chat with your history from months ago.
              </p>
              <button type="button" className="v2-btn v2-btn-primary" onClick={onSignIn}>
                Sign In to Living History Vault →
              </button>
            </div>
          ) : (
            <div style={{ display: "grid", gap: 22 }}>
              {/* Extension Sync Key + Vault Summary Bar */}
              <div
                className="v2-card"
                style={{
                  background: "linear-gradient(155deg, #0b2538, #103850)",
                  color: "#ffffff",
                  border: "1px solid rgba(104, 199, 189, 0.32)",
                  padding: 22,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 16,
                  }}
                >
                  <div>
                    <div style={{ fontSize: "0.72rem", fontWeight: 800, color: "#68c7bd", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                      Encrypted Personal Memory Vault · AES-256-GCM
                    </div>
                    <h2 style={{ color: "#ffffff", fontSize: "1.3rem", margin: "4px 0 4px" }}>
                      Living History Extension Sync Key
                    </h2>
                    <div style={{ fontSize: "0.84rem", color: "#b8d5e4" }}>
                      {vaultData?.syncKeyStatus.hasSyncKey ? (
                        <>
                          Active key prefix: <code style={{ color: "#fde68a" }}>{vaultData.syncKeyStatus.keyPrefix}...</code>
                          {vaultData.syncKeyStatus.lastUsedAt
                            ? ` · Last synced ${formatDateTime(vaultData.syncKeyStatus.lastUsedAt)}`
                            : " · Ready for extension sync"}
                        </>
                      ) : (
                        "Generate a personal Sync Key and paste it into your Living History App browser extension to start saving sessions automatically."
                      )}
                    </div>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                    <button
                      type="button"
                      className="v2-btn v2-btn-primary v2-btn-sm"
                      onClick={() => void handleGenerateSyncKey()}
                      disabled={mintingKey}
                    >
                      {mintingKey
                        ? "Generating..."
                        : vaultData?.syncKeyStatus.hasSyncKey
                        ? "Rotate Sync Key"
                        : "Generate Sync Key"}
                    </button>
                    <button
                      type="button"
                      className="v2-btn v2-btn-glass v2-btn-sm"
                      onClick={() => setShowAddForm((v) => !v)}
                    >
                      {showAddForm ? "Close Note Form" : "+ Log Session / Note"}
                    </button>
                  </div>
                </div>

                {mintedSyncKey && (
                  <div
                    style={{
                      marginTop: 14,
                      padding: "12px 14px",
                      borderRadius: 12,
                      background: "rgba(5, 150, 105, 0.16)",
                      border: "1px solid rgba(52, 211, 153, 0.45)",
                      display: "flex",
                      flexWrap: "wrap",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <div style={{ fontSize: "0.82rem", color: "#d1fae5" }}>
                      <strong>Copy this Sync Key once</strong> (hashed with SHA-256 on server — never shown again):{" "}
                      <code style={{ color: "#ffffff", background: "rgba(0,0,0,0.35)", padding: "3px 7px", borderRadius: 6 }}>
                        {mintedSyncKey}
                      </code>
                    </div>
                    <button
                      type="button"
                      className="v2-btn v2-btn-primary v2-btn-sm"
                      onClick={() => void handleCopyText("Living History Sync Key", mintedSyncKey)}
                    >
                      Copy Sync Key
                    </button>
                  </div>
                )}

                {showAddForm && (
                  <form
                    onSubmit={(e) => void handleSaveManualSession(e)}
                    style={{
                      marginTop: 16,
                      paddingTop: 16,
                      borderTop: "1px solid rgba(104, 199, 189, 0.22)",
                      display: "grid",
                      gap: 10,
                    }}
                  >
                    <div style={{ fontSize: "0.84rem", fontWeight: 700, color: "#fde68a" }}>
                      Log a Personal Session or Memory Check-In (Encrypted in Your Vault)
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                      <input
                        className="ftd-input"
                        placeholder="Topic (e.g. ai-research, clean-energy)"
                        value={noteTopic}
                        onChange={(e) => setNoteTopic(e.target.value)}
                      />
                      <input
                        className="ftd-input"
                        placeholder="Optional URL (query strings stripped)"
                        value={noteUrl}
                        onChange={(e) => setNoteUrl(e.target.value)}
                      />
                      <input
                        className="ftd-input"
                        type="date"
                        title="Optional session date (leave blank for today)"
                        value={noteDate}
                        onChange={(e) => setNoteDate(e.target.value)}
                      />
                    </div>
                    <textarea
                      className="ftd-input"
                      rows={2}
                      placeholder="What were you researching, reading, or thinking about in this session?"
                      value={noteText}
                      onChange={(e) => setNoteText(e.target.value)}
                      style={{ resize: "vertical" }}
                    />
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                      <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm" disabled={savingNote}>
                        {savingNote ? "Encrypting & Saving..." : "Save to Encrypted Vault"}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Main 2-Column Workspace: Searchable Sessions (Left) + Chat With Your History (Right) */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
                  gap: 22,
                  alignItems: "start",
                }}
              >
                {/* LEFT: Searchable Living History Timeline */}
                <div className="v2-card" style={{ padding: 22, minWidth: 0 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                    <div>
                      <h3 style={{ color: "#0b2538", margin: 0, fontSize: "1.15rem" }}>
                        Search Your Living History
                      </h3>
                      <div style={{ fontSize: "0.8rem", color: "#526b7d" }}>
                        {vaultData
                          ? `${vaultData.matchedCount} matching · ${vaultData.totalInVault} total encrypted session${vaultData.totalInVault === 1 ? "" : "s"}`
                          : "Loading encrypted sessions..."}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="v2-btn v2-btn-outline v2-btn-sm"
                      onClick={() => void fetchSessions()}
                      disabled={loadingVault}
                    >
                      {loadingVault ? "Refreshing..." : "Refresh"}
                    </button>
                  </div>

                  {/* Search & Topic Controls */}
                  <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 8, marginBottom: 10 }}>
                    <input
                      className="ftd-input"
                      placeholder="Search keywords, sites, notes, topics..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      style={{ background: "#ffffff", color: "#0b2538", borderColor: "#cbd5e1" }}
                    />
                    <select
                      className="ftd-input"
                      value={selectedTopic}
                      onChange={(e) => setSelectedTopic(e.target.value)}
                      style={{ background: "#ffffff", color: "#0b2538", borderColor: "#cbd5e1" }}
                    >
                      <option value="">All Topics</option>
                      {(vaultData?.timeline.topTopics || []).map((t) => (
                        <option key={t.topic} value={t.topic}>
                          {t.topic} ({t.count})
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Time-Travel Preset Buttons */}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 16 }}>
                    {TIME_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setActivePreset(preset.id)}
                        style={{
                          padding: "5px 11px",
                          borderRadius: 999,
                          fontSize: "0.76rem",
                          fontWeight: 700,
                          cursor: "pointer",
                          border: activePreset === preset.id ? "1px solid #0b2538" : "1px solid #cbd5e1",
                          background: activePreset === preset.id ? "#0b2538" : "#ffffff",
                          color: activePreset === preset.id ? "#ffffff" : "#334155",
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  {vaultError && (
                    <div
                      style={{
                        padding: 12,
                        borderRadius: 10,
                        background: "#fef2f2",
                        color: "#b91c1c",
                        fontSize: "0.84rem",
                        marginBottom: 12,
                      }}
                    >
                      {vaultError}
                    </div>
                  )}

                  {!loadingVault && vaultData && vaultData.sessions.length === 0 ? (
                    <div
                      style={{
                        padding: "28px 18px",
                        textAlign: "center",
                        borderRadius: 12,
                        background: "#f8fafc",
                        border: "1px dashed #cbd5e1",
                        color: "#475569",
                        fontSize: "0.88rem",
                        lineHeight: 1.6,
                      }}
                    >
                      {vaultData.totalInVault === 0 ? (
                        <>
                          <strong>No saved browser sessions yet.</strong>
                          <br />
                          Generate a Sync Key above and paste it into your <strong>Living History App</strong>{" "}
                          browser extension — or click <strong>+ Log Session / Note</strong> to save your first
                          encrypted memory right now!
                        </>
                      ) : (
                        <>No sessions matched your current search or timeframe filter. Try selecting <strong>All Time</strong>.</>
                      )}
                    </div>
                  ) : (
                    <div style={{ display: "grid", gap: 10, maxHeight: 540, overflowY: "auto", paddingRight: 4 }}>
                      {(vaultData?.sessions || []).map((s) => {
                        const isOpen = expandedSessionId === s.sessionId;
                        return (
                          <div
                            key={s.sessionId}
                            style={{
                              borderRadius: 12,
                              border: "1px solid #e2e8f0",
                              background: "#ffffff",
                              padding: "12px 14px",
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                              <div>
                                <div style={{ fontSize: "0.75rem", fontWeight: 700, color: "#0f766e", marginBottom: 4 }}>
                                  {formatDate(s.startedAt)} · {s.entries.length} page{s.entries.length === 1 ? "" : "s"} ·{" "}
                                  {Math.max(1, Math.round(s.totalDwellSeconds / 60))}m
                                  {s.lightNodeVerified ? " · ✓ Light Node" : ""}
                                </div>
                                <div style={{ fontSize: "0.88rem", color: "#0b2538", fontWeight: 600, lineHeight: 1.45 }}>
                                  {s.summary}
                                </div>
                                {s.note && (
                                  <div
                                    style={{
                                      marginTop: 6,
                                      fontSize: "0.82rem",
                                      color: "#334155",
                                      background: "#f8fafc",
                                      borderLeft: "3px solid #68c7bd",
                                      padding: "6px 10px",
                                      borderRadius: 6,
                                    }}
                                  >
                                    &ldquo;{s.note}&rdquo;
                                  </div>
                                )}
                              </div>
                              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFocusedSessionId(s.sessionId);
                                    onNotify?.(`Chat focused on session from ${formatDate(s.startedAt)}`);
                                  }}
                                  style={{
                                    fontSize: "0.72rem",
                                    padding: "4px 8px",
                                    borderRadius: 6,
                                    border: "1px solid #f6b94c",
                                    background: focusedSessionId === s.sessionId ? "#f6b94c" : "#fffbeb",
                                    color: "#0b2538",
                                    fontWeight: 700,
                                    cursor: "pointer",
                                  }}
                                >
                                  💬 Chat
                                </button>
                                {s.entries.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setExpandedSessionId(isOpen ? null : s.sessionId)}
                                    style={{
                                      fontSize: "0.72rem",
                                      padding: "4px 8px",
                                      borderRadius: 6,
                                      border: "1px solid #cbd5e1",
                                      background: "#f8fafc",
                                      color: "#0b2538",
                                      cursor: "pointer",
                                    }}
                                  >
                                    {isOpen ? "Hide" : "Pages"}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteSession(s.sessionId)}
                                  title="Permanently delete this session"
                                  style={{
                                    fontSize: "0.72rem",
                                    padding: "4px 8px",
                                    borderRadius: 6,
                                    border: "1px solid #fecaca",
                                    background: "#fef2f2",
                                    color: "#b91c1c",
                                    cursor: "pointer",
                                  }}
                                >
                                  Delete
                                </button>
                              </div>
                            </div>

                            <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 8 }}>
                              {s.topics.map((t) => (
                                <span
                                  key={t}
                                  style={{
                                    fontSize: "0.7rem",
                                    fontWeight: 700,
                                    background: "#eef6fb",
                                    color: "#0b4668",
                                    padding: "2px 8px",
                                    borderRadius: 999,
                                  }}
                                >
                                  #{t}
                                </span>
                              ))}
                            </div>

                            {isOpen && s.entries.length > 0 && (
                              <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid #e2e8f0", display: "grid", gap: 6 }}>
                                {s.entries.map((entry, idx) => {
                                  const href = entry.cleanUrl || `https://${entry.host}${entry.pathClean}`;
                                  const channelIcon =
                                    entry.intentChannel === "ecommerce"
                                      ? "🛒"
                                      : entry.intentChannel === "search"
                                      ? "🔍"
                                      : entry.intentChannel === "video"
                                      ? "🎬"
                                      : entry.intentChannel === "news"
                                      ? "📰"
                                      : "🌐";
                                  return (
                                    <div
                                      key={`${entry.host}-${entry.visitedAt}-${idx}`}
                                      style={{
                                        fontSize: "0.78rem",
                                        color: "#334155",
                                        display: "flex",
                                        justifyContent: "space-between",
                                        gap: 8,
                                      }}
                                    >
                                      <div style={{ minWidth: 0 }}>
                                        <span style={{ marginRight: 5 }} title={entry.intentChannel || "web"}>
                                          {channelIcon}
                                        </span>
                                        {isSafeHttpUrl(href) ? (
                                          <a
                                            href={href}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            style={{ color: "#0b4668", fontWeight: 700, textDecoration: "none" }}
                                          >
                                            {entry.titleClean} ↗
                                          </a>
                                        ) : (
                                          <span style={{ color: "#0b4668", fontWeight: 700 }}>
                                            {entry.titleClean}
                                          </span>
                                        )}
                                        <div style={{ fontSize: "0.71rem", color: "#64748b", wordBreak: "break-all" }}>
                                          {href}
                                          {entry.intentStage ? ` · ${entry.intentStage}` : ""}
                                        </div>
                                      </div>
                                      <span style={{ color: "#0f766e", fontWeight: 700, flexShrink: 0 }}>
                                        {entry.dwellSeconds}s
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* RIGHT: Chat With Your Living History AI Panel */}
                <div
                  className="v2-card"
                  style={{
                    background: "#081c29",
                    color: "#ffffff",
                    border: "1px solid rgba(104, 199, 189, 0.34)",
                    padding: 22,
                    display: "flex",
                    flexDirection: "column",
                    minHeight: 540,
                  }}
                >
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: "0.7rem", fontWeight: 800, color: "#f6b94c", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                      Private Memory AI · Owner-Only Decryption
                    </div>
                    <h3 style={{ color: "#ffffff", margin: "4px 0 2px", fontSize: "1.18rem" }}>
                      Chat With Your Living History
                    </h3>
                    <div style={{ fontSize: "0.8rem", color: "#9ec0d4", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span>
                        {focusedSessionId
                          ? "Focused on 1 selected session."
                          : "Ask what you were researching, reading, or thinking about weeks or months ago."}
                      </span>
                      {focusedSessionId && (
                        <button
                          type="button"
                          onClick={() => setFocusedSessionId(null)}
                          style={{
                            fontSize: "0.7rem",
                            padding: "2px 8px",
                            borderRadius: 999,
                            background: "rgba(246, 185, 76, 0.2)",
                            border: "1px solid rgba(246, 185, 76, 0.5)",
                            color: "#fde68a",
                            cursor: "pointer",
                          }}
                        >
                          Switch back to All History ×
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Messages Feed */}
                  <div
                    style={{
                      flex: 1,
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                      maxHeight: 360,
                      overflowY: "auto",
                      padding: "10px 4px",
                      marginBottom: 12,
                    }}
                  >
                    {chatMessages.map((msg, i) => (
                      <div
                        key={i}
                        style={{
                          alignSelf: msg.role === "user" ? "flex-end" : "flex-start",
                          maxWidth: "90%",
                          background: msg.role === "user" ? "#1d5b79" : "#0f2d40",
                          border:
                            msg.role === "user"
                              ? "1px solid rgba(104, 199, 189, 0.45)"
                              : "1px solid rgba(255, 255, 255, 0.12)",
                          borderRadius: 12,
                          padding: "10px 13px",
                          fontSize: "0.85rem",
                          lineHeight: 1.55,
                          color: "#eef6fb",
                          whiteSpace: "pre-wrap",
                        }}
                      >
                        {msg.timeWindowLabel && (
                          <div style={{ fontSize: "0.7rem", fontWeight: 700, color: "#68c7bd", marginBottom: 4 }}>
                            Timeframe: {msg.timeWindowLabel}
                            {msg.matchedSessions ? ` · ${msg.matchedSessions.length} session(s) referenced` : ""}
                          </div>
                        )}
                        <div>{renderSafeBoldText(msg.content)}</div>
                        {msg.matchedSessions && msg.matchedSessions.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 8 }}>
                            {msg.matchedSessions.slice(0, 4).map((ms) => (
                              <span
                                key={ms.sessionId}
                                style={{
                                  fontSize: "0.68rem",
                                  background: "rgba(104, 199, 189, 0.16)",
                                  color: "#9ae8df",
                                  padding: "2px 7px",
                                  borderRadius: 999,
                                }}
                              >
                                {ms.date} · {ms.topics[0] || "session"}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                    {chatLoading && (
                      <div style={{ fontSize: "0.8rem", color: "#68c7bd", paddingLeft: 6 }}>
                        Searching your encrypted Living History Vault...
                      </div>
                    )}
                  </div>

                  {/* Quick Prompt Chips */}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                    {SUGGESTED_CHAT_PROMPTS.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => void handleSendChat(p)}
                        disabled={chatLoading}
                        style={{
                          fontSize: "0.72rem",
                          padding: "5px 9px",
                          borderRadius: 999,
                          background: "rgba(104, 199, 189, 0.12)",
                          border: "1px solid rgba(104, 199, 189, 0.3)",
                          color: "#ccebf0",
                          cursor: "pointer",
                          textAlign: "left",
                        }}
                      >
                        {p}
                      </button>
                    ))}
                  </div>

                  {/* Input Bar */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSendChat();
                    }}
                    style={{ display: "flex", gap: 8 }}
                  >
                    <input
                      className="ftd-input"
                      placeholder='Ask e.g. "What was I thinking about 6 months ago?"'
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      style={{ flex: 1 }}
                    />
                    <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm" disabled={chatLoading || !chatInput.trim()}>
                      Ask →
                    </button>
                  </form>
                </div>
              </div>

              {/* Portable AI Context Vault Studio (BYOC) */}
              <div
                className="v2-card"
                style={{
                  background: "linear-gradient(155deg, #071e2d 0%, #0d3147 100%)",
                  color: "#ffffff",
                  border: "1px solid rgba(104, 199, 189, 0.35)",
                  padding: 24,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: 14,
                    marginBottom: 18,
                  }}
                >
                  <div style={{ maxWidth: 680 }}>
                    <div style={{ fontSize: "0.72rem", fontWeight: 800, color: "#68c7bd", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                      BYOC · DefraDB + Zanzibar ACP · RISC Zero + BLS12-381 · Solana SPL Memo v2
                    </div>
                    <h3 style={{ color: "#ffffff", margin: "4px 0 6px", fontSize: "1.28rem" }}>
                      🧳 Portable AI Context Vault Studio
                    </h3>
                    <p style={{ color: "#b8d5e4", fontSize: "0.86rem", lineHeight: 1.55, margin: 0 }}>
                      Grant temporary, revocable context access to any AI app or shopping assistant,
                      prove coarse traits in zero-knowledge without exposing raw browsing history,
                      or export your entire vault encrypted locally with AES-256-GCM.
                    </p>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {[
                      { id: "grants" as const, label: "🔑 AI App Access Grants" },
                      { id: "proofs" as const, label: "🛡️ ZK Trait Proofs" },
                      { id: "portability" as const, label: "🧳 Encrypted Portability" },
                    ].map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setByocTab(tab.id)}
                        style={{
                          padding: "7px 13px",
                          borderRadius: 999,
                          fontSize: "0.78rem",
                          fontWeight: 700,
                          cursor: "pointer",
                          border: byocTab === tab.id ? "1px solid #68c7bd" : "1px solid rgba(255,255,255,0.2)",
                          background: byocTab === tab.id ? "#68c7bd" : "rgba(255,255,255,0.06)",
                          color: byocTab === tab.id ? "#061b29" : "#dceef7",
                        }}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                {byocTab === "grants" && (
                  <div style={{ display: "grid", gap: 16 }}>
                    <form
                      onSubmit={(e) => void handleCreateContextGrant(e)}
                      style={{
                        background: "rgba(3, 15, 24, 0.55)",
                        border: "1px solid rgba(104, 199, 189, 0.2)",
                        borderRadius: 14,
                        padding: 16,
                        display: "grid",
                        gap: 10,
                      }}
                    >
                      <div style={{ fontSize: "0.84rem", fontWeight: 700, color: "#fde68a" }}>
                        Mint a Scoped, Revocable AI Context Token (SHA-256 hashed on server)
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 170px), 1fr))", gap: 10 }}>
                        <input
                          className="ftd-input"
                          placeholder="AI App Name (e.g. Claude Shopping)"
                          value={grantAppName}
                          onChange={(e) => setGrantAppName(e.target.value)}
                        />
                        <select
                          className="ftd-input"
                          value={grantScope}
                          onChange={(e) => setGrantScope(e.target.value as ContextGrantScope)}
                        >
                          <option value="traits_only">Traits Only (0 URLs/Titles)</option>
                          <option value="topic_summaries">Topic Summaries (0 URLs)</option>
                          <option value="full_clean_sessions">Full Clean Sessions</option>
                        </select>
                        <select
                          className="ftd-input"
                          value={grantTtlHours}
                          onChange={(e) => setGrantTtlHours(Number(e.target.value))}
                        >
                          <option value={24}>Expires in 24 hours</option>
                          <option value={168}>Expires in 7 days</option>
                          <option value={720}>Expires in 30 days</option>
                        </select>
                        <input
                          className="ftd-input"
                          placeholder="Topics filter (optional, e.g. running-shoes)"
                          value={grantTopicsInput}
                          onChange={(e) => setGrantTopicsInput(e.target.value)}
                        />
                        <input
                          className="ftd-input"
                          type="number"
                          min={1}
                          max={1000}
                          title="Maximum reads allowed"
                          value={grantMaxReads}
                          onChange={(e) => setGrantMaxReads(Math.max(1, Math.min(1000, Number(e.target.value) || 100)))}
                        />
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                        <span style={{ fontSize: "0.75rem", color: "#9ec0d4" }}>
                          Default scope <strong>traits_only</strong> strips every URL, hostname, page title, and raw timestamp.
                        </span>
                        <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm" disabled={creatingGrant}>
                          {creatingGrant ? "Minting..." : "Create Context Grant"}
                        </button>
                      </div>
                    </form>

                    {mintedGrant && (
                      <div
                        style={{
                          padding: 14,
                          borderRadius: 12,
                          background: "rgba(5, 150, 105, 0.16)",
                          border: "1px solid rgba(52, 211, 153, 0.45)",
                          display: "grid",
                          gap: 8,
                        }}
                      >
                        <div style={{ fontSize: "0.82rem", color: "#d1fae5", fontWeight: 700 }}>
                          Copy this token once — only its SHA-256 hash is stored on the node:
                        </div>
                        <code style={{ color: "#ffffff", background: "rgba(0,0,0,0.4)", padding: "6px 10px", borderRadius: 8, wordBreak: "break-all", fontSize: "0.8rem" }}>
                          {mintedGrant.contextToken}
                        </code>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                          <button
                            type="button"
                            className="v2-btn v2-btn-primary v2-btn-sm"
                            onClick={() => void handleCopyText("Context Grant Token", mintedGrant.contextToken)}
                          >
                            Copy Token
                          </button>
                          <button
                            type="button"
                            className="v2-btn v2-btn-glass v2-btn-sm"
                            onClick={() => void handleCopyText("MCP Config JSON", mintedGrant.mcpConfig)}
                          >
                            Copy MCP Config JSON
                          </button>
                        </div>
                      </div>
                    )}

                    <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 10, alignItems: "center" }}>
                      <input
                        className="ftd-input"
                        placeholder="Optional Base58 Solana wallet pubkey for SPL Memo v2 kill switch"
                        value={killSwitchPubkey}
                        onChange={(e) => setKillSwitchPubkey(e.target.value)}
                      />
                      <button
                        type="button"
                        className="v2-btn v2-btn-glass v2-btn-sm"
                        onClick={() => void fetchByocGrants()}
                        disabled={loadingGrants}
                      >
                        {loadingGrants ? "Refreshing..." : "Refresh Grants"}
                      </button>
                    </div>

                    {preparedKillSwitch && (
                      <div
                        style={{
                          padding: 14,
                          borderRadius: 12,
                          background: "rgba(245, 158, 11, 0.14)",
                          border: "1px solid rgba(246, 185, 76, 0.45)",
                          display: "grid",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                          <div style={{ fontSize: "0.82rem", color: "#fde68a", fontWeight: 700 }}>
                            ⚡ Unsigned Solana SPL Memo v2 Kill Switch ({preparedKillSwitch.appName} · {preparedKillSwitch.estimatedSignedBytes}/{preparedKillSwitch.maxBytes}B)
                          </div>
                          <div style={{ display: "flex", gap: 6 }}>
                            <button
                              type="button"
                              className="v2-btn v2-btn-primary v2-btn-sm"
                              onClick={() => void handleCopyText("Signing Message", preparedKillSwitch.signingMessage)}
                            >
                              Copy Signing Message
                            </button>
                            <button
                              type="button"
                              className="v2-btn v2-btn-glass v2-btn-sm"
                              onClick={() => void handleCopyText("SPL Memo JSON", JSON.stringify(preparedKillSwitch.memoTemplate, null, 2))}
                            >
                              Copy Memo JSON
                            </button>
                          </div>
                        </div>
                        <pre style={{ margin: 0, padding: 10, borderRadius: 8, background: "rgba(0,0,0,0.45)", color: "#fef3c7", fontSize: "0.74rem", overflowX: "auto" }}>
                          {JSON.stringify(preparedKillSwitch.memoTemplate, null, 2)}
                        </pre>
                      </div>
                    )}

                    <div style={{ display: "grid", gap: 10 }}>
                      {contextGrants.length === 0 ? (
                        <div style={{ fontSize: "0.84rem", color: "#9ec0d4", padding: "14px 16px", borderRadius: 10, border: "1px dashed rgba(158,192,212,0.3)" }}>
                          No AI app grants yet. Create one above to connect Claude, Cursor, ChatGPT, or a shopping assistant under your strict terms.
                        </div>
                      ) : (
                        contextGrants.map((g) => (
                          <div
                            key={g.id}
                            style={{
                              background: "rgba(2, 16, 25, 0.62)",
                              border: "1px solid rgba(104, 199, 189, 0.24)",
                              borderRadius: 12,
                              padding: "12px 14px",
                              display: "flex",
                              flexWrap: "wrap",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 12,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 4 }}>
                                <strong style={{ color: "#ffffff", fontSize: "0.92rem" }}>{g.appName}</strong>
                                <span style={{ fontSize: "0.7rem", fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: "rgba(104,199,189,0.16)", color: "#9ae8df" }}>
                                  {g.scope}
                                </span>
                                <span
                                  style={{
                                    fontSize: "0.7rem",
                                    fontWeight: 700,
                                    padding: "2px 8px",
                                    borderRadius: 999,
                                    background: g.status === "active" ? "rgba(16,185,129,0.2)" : "rgba(239,68,68,0.2)",
                                    color: g.status === "active" ? "#6ee7b7" : "#fca5a5",
                                  }}
                                >
                                  {g.status}
                                </span>
                                <span style={{ fontSize: "0.7rem", color: "#9ec0d4" }}>
                                  ACP: {g.defraAcpStatus}
                                </span>
                              </div>
                              <div style={{ fontSize: "0.76rem", color: "#b6d4e4" }}>
                                Prefix <code>{g.tokenPrefix}...</code> · Reads {g.readCount}/{g.maxReads} · Expires {formatDate(g.expiresAt)}
                                {g.allowedTopics.includes("*") ? "" : ` · Topics: ${g.allowedTopics.join(", ")}`}
                              </div>
                            </div>
                            {g.status === "active" && (
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                                <button
                                  type="button"
                                  className="v2-btn v2-btn-glass v2-btn-sm"
                                  onClick={() => void handlePrepareKillSwitch(g.id)}
                                >
                                  ⚡ Prepare Solana Kill Switch
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRevokeGrant(g.id, g.appName)}
                                  style={{
                                    padding: "6px 12px",
                                    borderRadius: 999,
                                    border: "1px solid rgba(248,113,113,0.45)",
                                    background: "rgba(239,68,68,0.16)",
                                    color: "#fecaca",
                                    fontSize: "0.76rem",
                                    fontWeight: 700,
                                    cursor: "pointer",
                                  }}
                                >
                                  Instant Revoke
                                </button>
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}

                {byocTab === "proofs" && (
                  <div style={{ display: "grid", gap: 16 }}>
                    <form
                      onSubmit={(e) => void handleGenerateTraitProof(e)}
                      style={{
                        background: "rgba(3, 15, 24, 0.55)",
                        border: "1px solid rgba(104, 199, 189, 0.2)",
                        borderRadius: 14,
                        padding: 16,
                        display: "grid",
                        gap: 10,
                      }}
                    >
                      <div style={{ fontSize: "0.84rem", fontWeight: 700, color: "#fde68a" }}>
                        Prove a Coarse Interest Trait (196-byte BLS12-381 Groth16 + RISC Zero ReceiptClaim)
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 170px), 1fr))", gap: 10 }}>
                        {vaultData && vaultData.timeline.topTopics.length > 0 ? (
                          <select
                            className="ftd-input"
                            value={traitTopic}
                            onChange={(e) => setTraitTopic(e.target.value)}
                          >
                            {vaultData.timeline.topTopics.map((t) => (
                              <option key={t.topic} value={t.topic}>
                                {t.topic} ({t.count} session{t.count === 1 ? "" : "s"})
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            className="ftd-input"
                            placeholder="Topic slug (e.g. trail-running)"
                            value={traitTopic}
                            onChange={(e) => setTraitTopic(e.target.value)}
                          />
                        )}
                        <input
                          className="ftd-input"
                          maxLength={2}
                          placeholder="Optional 2-letter region (e.g. US)"
                          value={traitRegion}
                          onChange={(e) => setTraitRegion(e.target.value.toUpperCase())}
                        />
                        <select
                          className="ftd-input"
                          value={traitTtlDays}
                          onChange={(e) => setTraitTtlDays(Number(e.target.value))}
                        >
                          <option value={1}>Valid for 1 day</option>
                          <option value={7}>Valid for 7 days</option>
                          <option value={30}>Valid for 30 days</option>
                        </select>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                        <span style={{ fontSize: "0.75rem", color: "#9ec0d4" }}>
                          Anyone with the verify URL can mathematically check the pairing proof — zero URLs, hosts, or history revealed.
                        </span>
                        <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm" disabled={generatingProof}>
                          {generatingProof ? "Proving..." : "Generate ZK Trait Proof"}
                        </button>
                      </div>
                    </form>

                    <div style={{ display: "grid", gap: 10 }}>
                      {loadingProofs && traitProofs.length === 0 ? (
                        <div style={{ fontSize: "0.84rem", color: "#9ec0d4" }}>Loading trait proofs...</div>
                      ) : traitProofs.length === 0 ? (
                        <div style={{ fontSize: "0.84rem", color: "#9ec0d4", padding: "14px 16px", borderRadius: 10, border: "1px dashed rgba(158,192,212,0.3)" }}>
                          No ZK trait proofs yet. Pick a topic above to prove a coarse interest (like &ldquo;Engaged reader of Trail Running in US&rdquo;) with 0 bytes of personal history.
                        </div>
                      ) : (
                        traitProofs.map((p) => {
                          const verifyUrl = `${apiBase}/v1/living-history/trait-proofs/${encodeURIComponent(p.proofId)}/verify`;
                          const vr = verifyResults[p.proofId];
                          return (
                            <div
                              key={p.proofId}
                              style={{
                                background: "rgba(2, 16, 25, 0.62)",
                                border: "1px solid rgba(52, 211, 153, 0.28)",
                                borderRadius: 12,
                                padding: "12px 14px",
                                display: "grid",
                                gap: 8,
                              }}
                            >
                              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                                <div>
                                  <div style={{ fontWeight: 700, color: "#86efac", fontSize: "0.92rem" }}>
                                    {p.statement.claimText}
                                  </div>
                                  <div style={{ fontSize: "0.75rem", color: "#b6d4e4", marginTop: 2 }}>
                                    {p.proofByteLength} B Groth16 · 0 PII · Source: {p.attestationSource} · Expires {formatDate(p.statement.expiresAt)}
                                  </div>
                                </div>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                                  <button
                                    type="button"
                                    className="v2-btn v2-btn-glass v2-btn-sm"
                                    onClick={() => void handleCopyText("Trait Proof Verify URL", verifyUrl)}
                                  >
                                    Copy Verify URL
                                  </button>
                                  <button
                                    type="button"
                                    className="v2-btn v2-btn-primary v2-btn-sm"
                                    onClick={() => void handleVerifyTraitProofLive(p.proofId)}
                                    disabled={verifyingProofId === p.proofId}
                                  >
                                    {verifyingProofId === p.proofId ? "Checking..." : "Verify Live Pairing"}
                                  </button>
                                </div>
                              </div>
                              {vr && (
                                <div
                                  style={{
                                    fontSize: "0.76rem",
                                    padding: "6px 10px",
                                    borderRadius: 8,
                                    background: vr.valid ? "rgba(16,185,129,0.16)" : "rgba(239,68,68,0.18)",
                                    color: vr.valid ? "#6ee7b7" : "#fca5a5",
                                  }}
                                >
                                  {vr.valid ? "✓ Valid Pairing Proof" : "⚠ Verification Failed"} · groth16Verified={String(vr.groth16Verified)} · claimMatched={String(vr.claimMatched)} · piiFields={vr.piiFields} · expired={String(vr.expired)} · revoked={String(vr.revoked)}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}

                {byocTab === "portability" && (
                  <div
                    style={{
                      background: "rgba(3, 15, 24, 0.55)",
                      border: "1px solid rgba(104, 199, 189, 0.2)",
                      borderRadius: 14,
                      padding: 18,
                      display: "grid",
                      gap: 12,
                    }}
                  >
                    <div style={{ fontSize: "0.86rem", fontWeight: 700, color: "#fde68a" }}>
                      Client-Side PBKDF2-SHA256 (210,000 iters) + AES-256-GCM Encrypted Bundle (.ftdp-vault.json)
                    </div>
                    <p style={{ fontSize: "0.82rem", color: "#b8d5e4", lineHeight: 1.55, margin: 0 }}>
                      Your passphrase never leaves this browser tab. Export compatible encrypted
                      bundles to move your Living History seamlessly between browsers, devices, or
                      your Living History Chrome/Brave/Firefox extension.
                    </p>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                      <input
                        className="ftd-input"
                        type="password"
                        placeholder="Vault passphrase (min 8 chars)"
                        value={vaultPassphrase}
                        onChange={(e) => setVaultPassphrase(e.target.value)}
                        style={{ minWidth: 240, flex: 1 }}
                      />
                      <button
                        type="button"
                        className="v2-btn v2-btn-primary v2-btn-sm"
                        onClick={() => void handleExportEncryptedVault()}
                        disabled={exportingVault}
                      >
                        {exportingVault ? "Encrypting..." : "Export Encrypted .ftdp-vault.json"}
                      </button>
                      <label
                        className="v2-btn v2-btn-glass v2-btn-sm"
                        style={{ cursor: importingVault ? "wait" : "pointer" }}
                      >
                        {importingVault ? "Importing..." : "Import .ftdp-vault.json"}
                        <input
                          type="file"
                          accept=".json,application/json"
                          hidden
                          disabled={importingVault}
                          onChange={(e) => {
                            const f = e.target.files?.[0] || null;
                            e.target.value = "";
                            void handleImportEncryptedVault(f);
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="v2-btn v2-btn-glass v2-btn-sm"
                        onClick={() => {
                          const topics = vaultData?.timeline.topTopics || [];
                          const md = [
                            "# My Portable Living History Context (BYOC · 0 Bytes PII)",
                            "- **Scope:** `traits_only`",
                            ...(topics.length > 0
                              ? topics.slice(0, 15).map((t) => `- **${t.topic}**: ${t.count} session(s)`)
                              : ["- No topics recorded yet."]),
                          ].join("\n");
                          void handleCopyText("Zero-URL Taste Graph", md);
                        }}
                      >
                        Copy Zero-URL Taste Graph
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ==================== 3. iOS & ANDROID APPS COMING SOON ==================== */}
      <section
        style={{
          padding: "46px 0 64px",
          background: "linear-gradient(155deg, #061b29 0%, #0d3247 100%)",
          color: "#ffffff",
          borderTop: "1px solid rgba(104, 199, 189, 0.22)",
        }}
      >
        <div className="v2-container">
          <div
            style={{
              maxWidth: 780,
              margin: "0 auto",
              textAlign: "center",
              background: "rgba(8, 28, 41, 0.78)",
              border: "1px solid rgba(104, 199, 189, 0.3)",
              borderRadius: 22,
              padding: "36px 26px",
              boxShadow: "0 18px 42px rgba(0, 0, 0, 0.28)",
            }}
          >
            <h2
              style={{
                fontSize: "clamp(1.5rem, 2.6vw, 2.1rem)",
                color: "#ffffff",
                margin: "0 0 10px",
                fontWeight: 800,
              }}
            >
              iOS &amp; Android Apps Coming Soon
            </h2>
            <p
              style={{
                color: "#c0d9e8",
                fontSize: "0.96rem",
                lineHeight: 1.65,
                maxWidth: 590,
                margin: "0 auto 24px",
              }}
            >
              Take your private Living History, AI memory chat, zero-keystroke Privacy Shield, and
              Fair Trade Light Node everywhere you browse — native mobile apps for iPhone, iPad,
              and Android are on the way.
            </p>

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "center",
                gap: 14,
              }}
            >
              {/* Apple App Store Coming Soon Badge */}
              <div
                aria-label="iOS App Store — Coming Soon"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "11px 20px",
                  borderRadius: 14,
                  background: "#020b12",
                  border: "1px solid rgba(255, 255, 255, 0.28)",
                  color: "#ffffff",
                  minWidth: 205,
                  textAlign: "left",
                }}
              >
                <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.96 6.33c.67-.81 1.12-1.94 1-3.08-.96.04-2.13.64-2.82 1.45-.61.7-1.15 1.85-.99 2.97 1.07.08 2.15-.54 2.81-1.34z" />
                </svg>
                <div style={{ lineHeight: 1.15 }}>
                  <div style={{ fontSize: "0.66rem", textTransform: "uppercase", letterSpacing: "0.06em", color: "#9ec0d4", fontWeight: 700 }}>
                    Coming Soon on the
                  </div>
                  <div style={{ fontSize: "1.08rem", fontWeight: 800, color: "#ffffff" }}>
                    App Store
                  </div>
                </div>
              </div>

              {/* Google Play Store Coming Soon Badge */}
              <div
                aria-label="Google Play Store — Coming Soon"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "11px 20px",
                  borderRadius: 14,
                  background: "#020b12",
                  border: "1px solid rgba(255, 255, 255, 0.28)",
                  color: "#ffffff",
                  minWidth: 205,
                  textAlign: "left",
                }}
              >
                <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M3.61 1.814L13.793 12 3.61 22.186a1.73 1.73 0 0 1-.61-1.32V3.134c0-.517.226-.985.61-1.32z" />
                  <path fill="#34A853" d="M17.27 8.523L13.793 12 3.61 1.814c.38-.332.912-.45 1.452-.147l12.208 6.856z" />
                  <path fill="#FBBC04" d="M20.437 10.303c1.084.609 1.084 2.785 0 3.394l-3.167 1.78L13.793 12l3.477-3.477 3.167 1.78z" />
                  <path fill="#EA4335" d="M13.793 12l3.477 3.477-12.208 6.856c-.54.303-1.072.185-1.452-.147L13.793 12z" />
                </svg>
                <div style={{ lineHeight: 1.15 }}>
                  <div style={{ fontSize: "0.66rem", textTransform: "uppercase", letterSpacing: "0.06em", color: "#9ec0d4", fontWeight: 700 }}>
                    Coming Soon on
                  </div>
                  <div style={{ fontSize: "1.08rem", fontWeight: 800, color: "#ffffff" }}>
                    Google Play
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
