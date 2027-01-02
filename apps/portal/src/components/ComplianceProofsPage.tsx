import React, { useCallback, useEffect, useRef, useState } from "react";
import { canAttachBearerToNode, safeNodeFetch } from "../lib/api";
import { DEFAULT_NODE_URL } from "../lib/constants";
import { isSafeArweaveUrl, isSafeSolscanUrl } from "../lib/safeUrls";
import { Deployment } from "../lib/types";
import { CompliancePluginId, PluginLogo } from "./PluginLogos";
import { CompliancePricingSection, type ComplianceCreditPackId } from "./CompliancePricingSection";
import { ComplianceManifestPanel } from "./ComplianceManifestPanel";
import { ComplianceWebhooksPanel } from "./ComplianceWebhooksPanel";
import { SiteOwnerGuideBar } from "./SiteOwnerGuideBar";

interface ComplianceProofsPageProps {
  nodeUrl?: string;
  allowCustomOriginJwt?: boolean;
  isSignedIn: boolean;
  authJwt: string;
  myDeployments: Deployment[];
  selectedDepId?: string;
  onSelectDeployment?: (depId: string) => void;
  onSignIn: () => void;
  onOpenDevelopers: () => void;
  copyText?: (label: string, text: string) => void;
  notify?: (text: string, isError?: boolean) => void;
  embedded?: boolean;
  defaultTab?: "simulator" | "studio" | "blind" | "manifest" | "webhooks" | "billing" | "verifier";
}

interface SimContact {
  id: string;
  email: string;
  name: string;
  purposes: string[];
  consentTimestampIso: string;
  consentProofHash: string;
  subjectHash: string;
  revoked: boolean;
}

interface SimProofResult {
  valid: boolean;
  groth16Verified: boolean;
  piiFields: 0;
  claimDigest: string;
  journalDigest: string;
  vkDigest: string;
  proofByteLength: number;
  statement: {
    epochId: string;
    consentMerkleRoot: string;
    revocationMerkleRoot: string;
    activeConsentedCount: number;
    revokedExcludedCount: number;
    jurisdictions: string[];
  };
}

interface ComplianceOverview {
  deploymentId: string;
  totals: {
    totalConsents: number;
    activeConsents: number;
    revokedConsents: number;
    erasedEnvelopes: number;
  };
  consentMerkleRoot: string;
  revocationMerkleRoot: string;
  smartContactLists: Array<{ listSlug: string; activeCount: number; revokedCount: number }>;
  byJurisdiction: Record<string, number>;
  byPurpose: Record<string, number>;
  readiness: {
    gdprReady: boolean;
    ccpaReady: boolean;
    euAiActReady: boolean;
    zeroPiiPublicProofs: boolean;
  };
  epochs: Array<{
    epochId: string;
    consentMerkleRoot: string;
    revocationMerkleRoot: string;
    activeConsentedCount: number;
    revokedExcludedCount: number;
    proofByteLength: number;
    claimDigest: string;
    vkDigest: string;
    receiptId: string;
    arweaveUrl: string | null;
    solanaExplorerUrl: string | null;
    verifyUrl: string;
    createdAt: number;
  }>;
}

interface SmartContactRow {
  consentId: string;
  subjectHash: string;
  email?: string;
  name?: string;
  listSlug: string;
  purposes: string[];
  jurisdiction: string;
  policyVersion: string;
  consentTimestampIso: string;
  consentProofHash: string;
  verifyUrl: string;
}

async function sha256PrefixedBrowser(input: string): Promise<string> {
  const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return (
    "0x" +
    Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
  );
}

const INITIAL_SIM_CONTACTS: SimContact[] = [
  {
    id: "s1",
    email: "alice@newsreader.org",
    name: "Alice M.",
    purposes: ["marketing_email", "analytics"],
    consentTimestampIso: "2026-12-20T14:22:08.000Z",
    subjectHash: "0x8a1f3b2c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e701",
    consentProofHash: "0x4f90c2a8b1e3d4f5061728394a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c601",
    revoked: false,
  },
  {
    id: "s2",
    email: "ben@saasbuyer.io",
    name: "Ben K.",
    purposes: ["product_updates", "ai_training"],
    consentTimestampIso: "2026-12-21T09:05:41.000Z",
    subjectHash: "0x9b2e4c3d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e702",
    consentProofHash: "0x5a01d3b9c2f4e5a61728394a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c602",
    revoked: false,
  },
  {
    id: "s3",
    email: "carla@eu-citizen.de",
    name: "Carla V.",
    purposes: ["marketing_email", "ai_training"],
    consentTimestampIso: "2026-12-18T18:40:12.000Z",
    subjectHash: "0xac3f5d4e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e703",
    consentProofHash: "0x6b12e4c0d3a5f6b728394a5b6c7d8e9f0a1b2c3d4e5f60718293a4b5c603",
    revoked: true,
  },
];

function isSafeStripeRedirectUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && (parsed.hostname === "stripe.com" || parsed.hostname.endsWith(".stripe.com"));
  } catch {
    return false;
  }
}

function resolveSafeCertPath(raw: unknown, apiBase: string, revHash: string): string {
  const fallbackPath = `/v1/compliance/revocations/${encodeURIComponent(revHash)}/certificate`;
  if (typeof raw !== "string" || !raw.trim()) return fallbackPath;
  try {
    const parsed = new URL(raw, apiBase);
    const base = new URL(apiBase);
    const sameApiOrigin = parsed.origin === base.origin;
    const samePageHttps =
      typeof window !== "undefined" &&
      parsed.protocol === "https:" &&
      parsed.origin === window.location.origin;
    if (
      (sameApiOrigin || samePageHttps) &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname.startsWith("/v1/compliance/revocations/")
    ) {
      return `${parsed.pathname}${parsed.search}`;
    }
  } catch {
    // fall back to canonical path
  }
  return fallbackPath;
}

function hasStripeReturnQueryParam(): boolean {
  try {
    const sp = new URLSearchParams(window.location.search);
    return Boolean(sp.get("stripe_session_id")) || sp.get("stripe_canceled") === "1";
  } catch {
    return false;
  }
}

export function ComplianceProofsPage({
  nodeUrl = DEFAULT_NODE_URL,
  allowCustomOriginJwt = false,
  isSignedIn,
  authJwt,
  myDeployments,
  selectedDepId: controlledSelectedDepId,
  onSelectDeployment,
  onSignIn,
  onOpenDevelopers,
  copyText,
  notify,
  embedded = false,
  defaultTab = "simulator",
}: ComplianceProofsPageProps) {
  const apiBase = (nodeUrl || DEFAULT_NODE_URL).replace(/\/+$/, "");
  const effectiveAuthJwt = canAttachBearerToNode(apiBase, allowCustomOriginJwt) ? authJwt : "";
  const [activeTab, setActiveTab] = useState<"simulator" | "studio" | "blind" | "manifest" | "webhooks" | "billing" | "verifier">(() =>
    embedded && hasStripeReturnQueryParam() ? "billing" : defaultTab
  );
  const [activePlugin, setActivePlugin] = useState<CompliancePluginId>("shopify");

  useEffect(() => {
    if (embedded && hasStripeReturnQueryParam()) {
      setActiveTab("billing");
      return;
    }
    setActiveTab(defaultTab);
  }, [defaultTab, embedded]);

  // Tab 1: Interactive Simulator (no login)
  const [simContacts, setSimContacts] = useState<SimContact[]>(INITIAL_SIM_CONTACTS);
  const [simJurisdiction, setSimJurisdiction] = useState<"GDPR" | "CCPA" | "TCPA" | "EU_AI_ACT" | "GLOBAL">("GDPR");
  const [newEmail, setNewEmail] = useState("");
  const [newName, setNewName] = useState("");
  const [simProving, setSimProving] = useState(false);
  const [simProof, setSimProof] = useState<SimProofResult | null>(null);
  const [gateMode, setGateMode] = useState<"whitelist" | "blacklist">("whitelist");
  const [gatePurpose, setGatePurpose] = useState<"marketing_email" | "marketing_sms" | "voice_call">("marketing_email");
  const [gateHour, setGateHour] = useState<number>(14);

  // Tab 2: Live Deployment Studio (signed in)
  const [internalSelectedDepId, setInternalSelectedDepId] = useState(myDeployments[0]?.id || "");
  const isControlledDep = controlledSelectedDepId !== undefined;
  const selectedDepId = isControlledDep ? controlledSelectedDepId : internalSelectedDepId;
  const setSelectedDepId = useCallback(
    (nextId: string) => {
      if (onSelectDeployment) onSelectDeployment(nextId);
      if (!isControlledDep) setInternalSelectedDepId(nextId);
    },
    [isControlledDep, onSelectDeployment]
  );
  const selectedDepIdRef = useRef(selectedDepId);
  selectedDepIdRef.current = selectedDepId;
  const planStatusReqIdRef = useRef(0);
  const blindHistoryReqIdRef = useRef(0);
  const [overview, setOverview] = useState<ComplianceOverview | null>(null);
  const [contacts, setContacts] = useState<SmartContactRow[]>([]);
  const [loadingStudio, setLoadingStudio] = useState(false);
  const [provingEpoch, setProvingEpoch] = useState(false);
  const [listFilter, setListFilter] = useState("");
  const [debouncedListFilter, setDebouncedListFilter] = useState("");
  const [purposeFilter, setPurposeFilter] = useState("");
  const [contactSearch, setContactSearch] = useState("");
  const [contactPage, setContactPage] = useState(1);
  const [revokingHash, setRevokingHash] = useState<string | null>(null);
  const [certRefreshToken, setCertRefreshToken] = useState(0);
  const [latestRevCert, setLatestRevCert] = useState<{
    revocationProofHash: string;
    certificateStatus: string;
    timeline: string[];
    url: string;
  } | null>(null);

  // Tab 3: Blind Email Relay & Quiet OfferBox
  const [blindSponsor, setBlindSponsor] = useState("");
  const [blindSubject, setBlindSubject] = useState("");
  const [blindBody, setBlindBody] = useState("");
  const [blindListSlug, setBlindListSlug] = useState("");
  const [blindPurpose, setBlindPurpose] = useState("marketing_email");
  const [blindKind, setBlindKind] = useState<"blind_email" | "offerbox" | "survey">("blind_email");
  const [blindSending, setBlindSending] = useState(false);
  const [blindResult, setBlindResult] = useState<{
    campaignId: string;
    recipientCount: number;
    deliveredViaRelay: number;
    emailsExposedToSender: number;
  } | null>(null);
  const [blindHistory, setBlindHistory] = useState<
    Array<{
      campaignId: string;
      kind: string;
      purpose: string;
      sponsorName: string;
      subject: string;
      recipientCount: number;
      deliveredViaRelay: number;
      emailsExposedToSender: number;
      createdAt?: number;
      createdAtIso?: string;
    }>
  >([]);
  const [loadingBlindHistory, setLoadingBlindHistory] = useState(false);

  // Tab 4: Public Verifier + Deletion Certificates + Post-SSL Manifest Checker
  const [verifyQuery, setVerifyQuery] = useState("");
  const [verifyMode, setVerifyMode] = useState<"proof" | "certificate">("proof");
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyResult, setVerifyResult] = useState<Record<string, unknown> | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [manifestDomain, setManifestDomain] = useState("fairtradedata.org");
  const [manifestChecking, setManifestChecking] = useState(false);
  const [manifestResult, setManifestResult] = useState<Record<string, unknown> | null>(null);
  const [selectedLegalJur, setSelectedLegalJur] = useState<"GDPR" | "CCPA" | "TCPA" | "EU_AI_ACT" | "GLOBAL">("GDPR");
  const [detectedJurLabel, setDetectedJurLabel] = useState("");
  const [legalTemplates, setLegalTemplates] = useState<
    Array<{
      jurisdiction: string;
      version: string;
      regionLabel: string;
      statutoryReferences: string[];
      optInText: string;
      optOutText: string;
      optInTextHash: string;
      optOutTextHash: string;
    }>
  >([]);

  // Live Compliance SaaS Credit Pack & Legacy Checkout State
  const [checkoutPackId, setCheckoutPackId] = useState<ComplianceCreditPackId | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutRail, setCheckoutRail] = useState<"stripe" | "usdc" | null>(null);
  const [stripeEnabled, setStripeEnabled] = useState(false);
  const [stripeWebhookConfigured, setStripeWebhookConfigured] = useState(false);
  const [stripePortalBusy, setStripePortalBusy] = useState(false);
  const [pendingStripeSessionId, setPendingStripeSessionId] = useState<string | null>(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      return sp.get("stripe_credit_session_id") || sp.get("stripe_session_id");
    } catch {
      return null;
    }
  });
  const [pendingStripeIsCredit] = useState<boolean>(() => {
    try {
      return Boolean(new URLSearchParams(window.location.search).get("stripe_credit_session_id"));
    } catch {
      return false;
    }
  });
  const [stripeCanceledNotice, setStripeCanceledNotice] = useState<boolean>(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      return sp.get("stripe_canceled") === "1";
    } catch {
      return false;
    }
  });
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [stripe503Fallback, setStripe503Fallback] = useState<{
    packId: ComplianceCreditPackId;
  } | null>(null);
  const [checkoutInvoice, setCheckoutInvoice] = useState<{
    deploymentId: string;
    packId: ComplianceCreditPackId;
    recordsIncluded: number;
    amountUsdc: number;
    amountBaseUnits: string;
    recipient: string;
    mint: string;
    nonce: string;
    memo: string;
    expiresAt: string;
    network: string;
  } | null>(null);
  const [checkoutTxSig, setCheckoutTxSig] = useState("");
  const [checkoutActivated, setCheckoutActivated] = useState<{
    subscriptionId: string;
    planId: string;
    expiresAtIso: string;
    txSignature: string;
    paymentRail?: "usdc" | "stripe";
    creditsAdded?: number;
    balanceRecords?: number;
  } | null>(null);
  const [relayProvider, setRelayProvider] = useState<string>("");
  const [planStatus, setPlanStatus] = useState<{
    quotaPeriod?: "year" | "month";
    hasActiveStripeSubscription?: boolean;
    hasStripeCustomer?: boolean;
    stripeSubscriptionStatus?: string | null;
    creditBalanceRecords?: number;
    creditBalanceUsd?: number;
    freeMonthlyRecords?: number;
    paygMaxMonthlyRecords?: number;
    activePlan: { id: string; name: string; priceMonthlyUsdc: number };
    subscription: { expiresAtIso: string; txSignature: string; paymentRail?: "usdc" | "stripe"; stripeManaged?: boolean } | null;
    usage: {
      receiptsIssued: number;
      receiptsLimit: number;
      freeUsed?: number;
      freeRemaining?: number;
      billableUsed?: number;
      receiptPeriod?: "year" | "month";
      blindEmailsSent: number;
      blindEmailsLimit: number;
    };
  } | null>(null);
  const [stripeConfirmRetryCount, setStripeConfirmRetryCount] = useState(0);
  const [stripeConfirmRetryable, setStripeConfirmRetryable] = useState(false);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const confirmedStripeSessionRef = useRef<string | null>(null);
  const inFlightStripeSessionRef = useRef<string | null>(null);
  const prevDepIdRef = useRef<string>(selectedDepId);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedListFilter(listFilter), 300);
    return () => window.clearTimeout(timer);
  }, [listFilter]);

  useEffect(() => {
    setContactPage(1);
  }, [listFilter, purposeFilter]);

  // Reset all per-deployment state cleanly whenever selectedDepId changes
  useEffect(() => {
    if (prevDepIdRef.current === selectedDepId) return;
    prevDepIdRef.current = selectedDepId;
    setCheckoutInvoice(null);
    setCheckoutActivated(null);
    setCheckoutError(null);
    setStripe503Fallback(null);
    setCheckoutTxSig("");
    setLatestRevCert(null);
    setOverview(null);
    setContacts([]);
    setBlindHistory([]);
    setBlindResult(null);
    setContactPage(1);
    setContactSearch("");
    setListFilter("");
    setDebouncedListFilter("");
    setPurposeFilter("");
    setPlanStatus(null);
  }, [selectedDepId]);

  // Scroll billing status into view on standalone Stripe return
  useEffect(() => {
    if (!embedded && hasStripeReturnQueryParam()) {
      window.setTimeout(() => {
        document.getElementById("compliance-billing-status")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 100);
    }
  }, [embedded]);

  useEffect(() => {
    let active = true;
    safeNodeFetch(apiBase, "/v1/compliance/tiers", { allowCustomOriginJwt })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { relayProvider?: string; stripeEnabled?: boolean; stripeWebhookConfigured?: boolean } | null) => {
        if (!active || !json) return;
        if (json.relayProvider) setRelayProvider(json.relayProvider);
        setStripeEnabled(Boolean(json.stripeEnabled));
        setStripeWebhookConfigured(Boolean(json.stripeWebhookConfigured));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [apiBase, allowCustomOriginJwt]);

  useEffect(() => {
    if (!stripeCanceledNotice) return;
    try {
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.delete("stripe_canceled");
      window.history.replaceState(null, "", nextUrl.toString());
    } catch {
      // ignore URL rewrite errors
    }
  }, [stripeCanceledNotice]);

  const fetchPlanStatus = useCallback(async (targetDepId?: string) => {
    const depToFetch = targetDepId || selectedDepId;
    const reqId = ++planStatusReqIdRef.current;
    if (!effectiveAuthJwt || !depToFetch) {
      if (!targetDepId) setPlanStatus(null);
      return;
    }
    try {
      const r = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(depToFetch)}/plan`,
        { bearerToken: effectiveAuthJwt, allowCustomOriginJwt }
      );
      if (reqId !== planStatusReqIdRef.current) return;
      if (!targetDepId && selectedDepIdRef.current !== depToFetch) return;
      if (r.ok) {
        const json = await r.json();
        if (reqId === planStatusReqIdRef.current && (targetDepId || selectedDepIdRef.current === depToFetch)) {
          setPlanStatus(json);
        }
      }
    } catch {
      // ignore transient errors
    }
  }, [apiBase, allowCustomOriginJwt, effectiveAuthJwt, selectedDepId]);

  useEffect(() => {
    if (isSignedIn && effectiveAuthJwt && selectedDepId) {
      void fetchPlanStatus();
    } else {
      setPlanStatus(null);
    }
  }, [isSignedIn, effectiveAuthJwt, selectedDepId, fetchPlanStatus]);

  const fetchPlanStatusRef = useRef(fetchPlanStatus);
  fetchPlanStatusRef.current = fetchPlanStatus;

  useEffect(() => {
    if (!pendingStripeSessionId || !effectiveAuthJwt) return;
    if (confirmedStripeSessionRef.current === pendingStripeSessionId) return;
    if (inFlightStripeSessionRef.current === pendingStripeSessionId) return;

    let savedDep: string | null = null;
    try {
      savedDep = window.localStorage.getItem("ftdp_pending_stripe_dep");
    } catch {
      // ignore storage errors
    }

    let depId = "";
    if (savedDep) {
      if (myDeployments.some((d) => d.id === savedDep)) {
        depId = savedDep;
      } else {
        if (myDeployments.length > 0) {
          setCheckoutError(
            "This Stripe checkout session belongs to a site not found in your currently loaded account. Switch to that account/site to confirm."
          );
          setStripeConfirmRetryable(false);
        }
        return;
      }
    } else {
      depId = selectedDepId;
    }
    if (!depId) return;

    const clearPendingStripeReturn = () => {
      setPendingStripeSessionId(null);
      setStripeConfirmRetryable(false);
      try {
        window.localStorage.removeItem("ftdp_pending_stripe_dep");
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.delete("stripe_session_id");
        window.history.replaceState(null, "", nextUrl.toString());
      } catch {
        // ignore cleanup errors
      }
    };

    let active = true;
    inFlightStripeSessionRef.current = pendingStripeSessionId;
    setCheckoutBusy(true);
    setCheckoutRail("stripe");
    setCheckoutError(null);
    setStripeConfirmRetryable(false);
    (async () => {
      let shouldClear = false;
      try {
        const endpoint = pendingStripeIsCredit
          ? `/v1/compliance/deployments/${encodeURIComponent(depId)}/stripe/credit-confirm`
          : `/v1/compliance/deployments/${encodeURIComponent(depId)}/stripe/confirm`;
        const res = await safeNodeFetch(apiBase, endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          bearerToken: effectiveAuthJwt,
          allowCustomOriginJwt,
          body: JSON.stringify({ sessionId: pendingStripeSessionId }),
        });
        const json = (await res.json().catch(() => ({}))) as {
          activated?: boolean;
          credited?: boolean;
          creditsAdded?: number;
          balanceRecords?: number;
          error?: string;
          message?: string;
          subscription?: {
            subscriptionId: string;
            planId: string;
            expiresAtIso: string;
            txSignature: string;
            paymentRail?: "usdc" | "stripe";
          };
        };
        if (!active) return;
        if (res.ok && json.credited) {
          confirmedStripeSessionRef.current = pendingStripeSessionId;
          shouldClear = true;
          setCheckoutActivated({
            subscriptionId: `credits:${json.balanceRecords ?? 0}`,
            planId: "payg-credits",
            expiresAtIso: "",
            txSignature: `stripe:credit:cs:${pendingStripeSessionId}`,
            paymentRail: "stripe",
            creditsAdded: json.creditsAdded,
            balanceRecords: json.balanceRecords,
          });
          setStripeCanceledNotice(false);
          setCheckoutInvoice(null);
          setStripe503Fallback(null);
          notifyRef.current?.(`Added ${(json.creditsAdded || 0).toLocaleString("en-US")} consent record credits via Stripe!`);
          await fetchPlanStatusRef.current(depId);
        } else if (res.ok && json.activated && json.subscription) {
          confirmedStripeSessionRef.current = pendingStripeSessionId;
          shouldClear = true;
          setCheckoutActivated({
            ...json.subscription,
            paymentRail: "stripe",
          });
          setStripeCanceledNotice(false);
          setCheckoutInvoice(null);
          setStripe503Fallback(null);
          notifyRef.current?.(`Activated ${json.subscription.planId} via Stripe!`);
          await fetchPlanStatusRef.current(depId);
          if (!active) return;
          if (depId !== selectedDepId) {
            setCheckoutBusy(false);
            setCheckoutRail(null);
            clearPendingStripeReturn();
            setOverview(null);
            setContacts([]);
            setBlindHistory([]);
            setBlindResult(null);
            setLatestRevCert(null);
            setContactPage(1);
            setContactSearch("");
            setListFilter("");
            setDebouncedListFilter("");
            setPurposeFilter("");
            prevDepIdRef.current = depId;
            setSelectedDepId(depId);
          }
        } else {
          const retryable = res.status >= 500 || res.status === 429;
          shouldClear = !retryable;
          setStripeConfirmRetryable(retryable);
          setCheckoutError(
            res.status === 403
              ? "Signed-in account does not own the website for this Stripe session (HTTP 403). Sign in with the owning account."
              : json.message || json.error || `Could not confirm Stripe payment (HTTP ${res.status}).`
          );
        }
      } catch {
        if (active) {
          setStripeConfirmRetryable(true);
          setCheckoutError("Network error confirming Stripe checkout session. Your session ID was kept — click Retry to confirm.");
        }
      } finally {
        if (inFlightStripeSessionRef.current === pendingStripeSessionId) {
          inFlightStripeSessionRef.current = null;
        }
        if (active) {
          setCheckoutBusy(false);
          setCheckoutRail(null);
          if (shouldClear) clearPendingStripeReturn();
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [pendingStripeSessionId, effectiveAuthJwt, allowCustomOriginJwt, selectedDepId, setSelectedDepId, myDeployments, apiBase, stripeConfirmRetryCount]);

  const startStripeCreditCheckout = async (packId: ComplianceCreditPackId) => {
    if (!isSignedIn || !effectiveAuthJwt) {
      onSignIn();
      return;
    }
    if (!selectedDepId) {
      setCheckoutError("Register or select a website deployment first in your Site Owner Dashboard.");
      return;
    }
    const targetDepId = selectedDepId;
    setCheckoutPackId(packId);
    setCheckoutRail("stripe");
    setCheckoutBusy(true);
    setCheckoutError(null);
    setStripe503Fallback(null);
    setCheckoutInvoice(null);
    setCheckoutActivated(null);
    setStripeCanceledNotice(false);
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(targetDepId)}/stripe/credit-checkout`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          bearerToken: effectiveAuthJwt,
          allowCustomOriginJwt,
          body: JSON.stringify({ packId }),
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        checkoutUrl?: string;
        error?: string;
        message?: string;
      };
      if (selectedDepIdRef.current !== targetDepId) return;
      if (res.ok && json.checkoutUrl) {
        if (!isSafeStripeRedirectUrl(json.checkoutUrl)) {
          setCheckoutError("Received an unexpected checkout redirect URL from billing server.");
          return;
        }
        try {
          window.localStorage.setItem("ftdp_pending_stripe_dep", targetDepId);
        } catch {
          // ignore storage errors
        }
        window.location.assign(json.checkoutUrl);
      } else if (res.status === 503) {
        setStripe503Fallback({ packId });
        setCheckoutError(
          json.message ||
            "Stripe card checkout is temporarily unavailable (HTTP 503). You can pay with Solana USDC below."
        );
      } else {
        setCheckoutError(json.message || json.error || `Could not open Stripe Checkout (HTTP ${res.status}).`);
      }
    } catch {
      if (selectedDepIdRef.current === targetDepId) {
        setCheckoutError("Network error starting Stripe checkout.");
      }
    } finally {
      setCheckoutBusy(false);
      setCheckoutRail(null);
    }
  };

  const openStripePortal = async () => {
    if (!effectiveAuthJwt || !selectedDepId) return;
    const targetDepId = selectedDepId;
    setStripePortalBusy(true);
    setCheckoutError(null);
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(targetDepId)}/stripe/portal`,
        {
          method: "POST",
          bearerToken: effectiveAuthJwt,
          allowCustomOriginJwt,
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        portalUrl?: string;
        error?: string;
        message?: string;
      };
      if (selectedDepIdRef.current !== targetDepId) return;
      if (res.ok && json.portalUrl) {
        if (!isSafeStripeRedirectUrl(json.portalUrl)) {
          setCheckoutError("Received an unexpected Billing Portal redirect URL from billing server.");
          return;
        }
        window.location.assign(json.portalUrl);
      } else {
        setCheckoutError(json.message || json.error || `Could not open Billing Portal (HTTP ${res.status}).`);
      }
    } catch {
      if (selectedDepIdRef.current === targetDepId) {
        setCheckoutError("Network error opening Stripe Billing Portal.");
      }
    } finally {
      setStripePortalBusy(false);
    }
  };

  const requestComplianceCreditInvoice = async (packId: ComplianceCreditPackId) => {
    if (!isSignedIn || !effectiveAuthJwt) {
      onSignIn();
      return;
    }
    if (!selectedDepId) {
      setCheckoutError("Register or select a website deployment first in your Site Owner Dashboard.");
      return;
    }
    const targetDepId = selectedDepId;
    setCheckoutPackId(packId);
    setCheckoutRail("usdc");
    setCheckoutBusy(true);
    setCheckoutError(null);
    setStripe503Fallback(null);
    setCheckoutActivated(null);
    setCheckoutTxSig("");
    setStripeCanceledNotice(false);
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(targetDepId)}/credits/purchase`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          bearerToken: effectiveAuthJwt,
          allowCustomOriginJwt,
          body: JSON.stringify({ packId }),
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        pack?: { recordsIncluded?: number };
        paymentRequirements?: {
          amountUsdc: number;
          amountBaseUnits: string;
          recipient: string;
          mint: string;
          nonce: string;
          memo: string;
          expiresAt: string;
          network: string;
        };
      };
      if (selectedDepIdRef.current !== targetDepId) return;
      if (res.status === 402 && json.paymentRequirements) {
        setCheckoutInvoice({
          deploymentId: targetDepId,
          packId,
          recordsIncluded: json.pack?.recordsIncluded || (packId === "pack-2000" ? 200_000 : 20_000),
          ...json.paymentRequirements,
        });
      } else {
        setCheckoutError(json.message || json.error || `Could not create invoice (HTTP ${res.status}).`);
      }
    } catch {
      if (selectedDepIdRef.current === targetDepId) {
        setCheckoutError("Network error requesting Solana USDC invoice.");
      }
    } finally {
      setCheckoutBusy(false);
      setCheckoutRail(null);
    }
  };

  const confirmCompliancePayment = async () => {
    if (!checkoutInvoice || !effectiveAuthJwt) return;
    const invoiceDepId = checkoutInvoice.deploymentId;
    const txSignature = checkoutTxSig.trim();
    if (txSignature.length < 64) {
      setCheckoutError("Paste a valid finalized Solana transaction signature.");
      return;
    }
    setCheckoutBusy(true);
    setCheckoutError(null);
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(invoiceDepId)}/credits/purchase`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          bearerToken: effectiveAuthJwt,
          allowCustomOriginJwt,
          body: JSON.stringify({
            packId: checkoutInvoice.packId,
            paymentProof: {
              nonce: checkoutInvoice.nonce,
              txSignature,
            },
          }),
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        credited?: boolean;
        creditsAdded?: number;
        balanceRecords?: number;
        error?: string;
        message?: string;
      };
      if (selectedDepIdRef.current !== invoiceDepId) return;
      if (res.ok && json.credited) {
        setCheckoutActivated({
          subscriptionId: `credits:${json.balanceRecords ?? 0}`,
          planId: "payg-credits",
          expiresAtIso: "",
          txSignature,
          paymentRail: "usdc",
          creditsAdded: json.creditsAdded,
          balanceRecords: json.balanceRecords,
        });
        setCheckoutInvoice(null);
        setCheckoutTxSig("");
        notify?.(`Added ${(json.creditsAdded || 0).toLocaleString("en-US")} consent record credits via Solana USDC!`);
        await fetchPlanStatus(invoiceDepId);
      } else {
        setCheckoutError(json.message || json.error || `Payment verification failed (HTTP ${res.status}).`);
      }
    } catch {
      if (selectedDepIdRef.current === invoiceDepId) {
        setCheckoutError("Network error verifying Solana USDC payment.");
      }
    } finally {
      setCheckoutBusy(false);
    }
  };

  useEffect(() => {
    if (embedded) return;
    let active = true;
    safeNodeFetch(apiBase, "/v1/compliance/legal-text?jurisdiction=AUTO", { allowCustomOriginJwt })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { detected?: { jurisdiction?: string; country?: string }; all?: typeof legalTemplates } | null) => {
        if (!active || !json) return;
        if (Array.isArray(json.all)) setLegalTemplates(json.all);
        if (json.detected?.jurisdiction) {
          const j = json.detected.jurisdiction;
          if (j === "GDPR" || j === "CCPA" || j === "TCPA" || j === "EU_AI_ACT" || j === "GLOBAL") {
            setSelectedLegalJur(j);
            setDetectedJurLabel(json.detected.country ? `${j} (auto-detected from ${json.detected.country})` : j);
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [apiBase, allowCustomOriginJwt, embedded]);

  useEffect(() => {
    if (!selectedDepId && myDeployments.length > 0) {
      setSelectedDepId(myDeployments[0].id);
    }
  }, [selectedDepId, setSelectedDepId, myDeployments]);

  const handleCopy = (label: string, text: string) => {
    if (copyText) {
      copyText(label, text);
    } else if (navigator.clipboard) {
      void navigator.clipboard
        .writeText(text)
        .then(() => notify?.(`Copied ${label}!`))
        .catch(() => notify?.(`Could not copy ${label} — please select and copy manually.`, true));
    } else {
      notify?.(`Clipboard unavailable — please select and copy ${label} manually.`, true);
    }
  };

  const fetchStudioData = useCallback(async (signal?: AbortSignal) => {
    const depId = selectedDepId;
    if (!effectiveAuthJwt || !depId) return;
    setLoadingStudio(true);
    try {
      const qs = new URLSearchParams();
      if (debouncedListFilter.trim()) qs.set("listSlug", debouncedListFilter.trim().toLowerCase());
      if (purposeFilter.trim()) qs.set("purpose", purposeFilter.trim().toLowerCase());
      const [ovRes, scRes] = await Promise.all([
        safeNodeFetch(
          apiBase,
          `/v1/compliance/deployments/${encodeURIComponent(depId)}/overview`,
          { bearerToken: effectiveAuthJwt, allowCustomOriginJwt, signal }
        ),
        safeNodeFetch(
          apiBase,
          `/v1/compliance/deployments/${encodeURIComponent(depId)}/smart-contacts?${qs.toString()}`,
          { bearerToken: effectiveAuthJwt, allowCustomOriginJwt, signal }
        ),
      ]);
      if (signal?.aborted || selectedDepIdRef.current !== depId) return;
      const errors: string[] = [];
      if (ovRes.ok) {
        setOverview((await ovRes.json()) as ComplianceOverview);
      } else {
        setOverview(null);
        const body = (await ovRes.json().catch(() => ({}))) as { error?: string };
        errors.push(`Overview (HTTP ${ovRes.status}): ${body.error || ovRes.statusText || "request failed"}`);
      }
      if (scRes.ok) {
        const scJson = (await scRes.json()) as { contacts?: SmartContactRow[] };
        setContacts(Array.isArray(scJson.contacts) ? scJson.contacts : []);
      } else {
        setContacts([]);
        const body = (await scRes.json().catch(() => ({}))) as { error?: string };
        errors.push(`Smart contacts (HTTP ${scRes.status}): ${body.error || scRes.statusText || "request failed"}`);
      }
      if (errors.length > 0 && !signal?.aborted) {
        notifyRef.current?.(errors.join(" · "), true);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      notifyRef.current?.("Could not load compliance studio data right now.", true);
    } finally {
      if (!signal?.aborted) setLoadingStudio(false);
    }
  }, [apiBase, allowCustomOriginJwt, effectiveAuthJwt, selectedDepId, debouncedListFilter, purposeFilter]);

  useEffect(() => {
    if (activeTab !== "studio" || !isSignedIn || !effectiveAuthJwt || !selectedDepId) return;
    const ctrl = new AbortController();
    void fetchStudioData(ctrl.signal);
    return () => {
      ctrl.abort();
    };
  }, [activeTab, isSignedIn, effectiveAuthJwt, selectedDepId, fetchStudioData]);

  async function handleAddSimOptIn(e: React.FormEvent) {
    e.preventDefault();
    const em = newEmail.trim().toLowerCase();
    if (!em || !em.includes("@")) {
      notify?.("Enter a valid sample email to simulate opt-in hashing.", true);
      return;
    }
    const iso = new Date().toISOString();
    const subjectHash = await sha256PrefixedBrowser(`sim-compliance:contact:${em}`);
    const consentProofHash = await sha256PrefixedBrowser(`ftdp:compliance-optin:v1|sim|${subjectHash}|${simJurisdiction}|${iso}`);
    setSimContacts((prev) => [
      {
        id: `s_${Date.now()}`,
        email: em,
        name: newName.trim() || "Subscriber",
        purposes: ["marketing_email", "ai_training"],
        consentTimestampIso: iso,
        subjectHash,
        consentProofHash,
        revoked: false,
      },
      ...prev,
    ]);
    setNewEmail("");
    setNewName("");
    setSimProof(null);
  }

  async function handleRunSimulatorProof() {
    setSimProving(true);
    try {
      const res = await safeNodeFetch(apiBase, "/v1/compliance/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        allowCustomOriginJwt,
        body: JSON.stringify({
          jurisdiction: simJurisdiction,
          contacts: simContacts.map((c) => ({
            subjectHash: c.subjectHash,
            purposes: c.purposes,
            revoked: c.revoked,
          })),
        }),
      });
      const json = (await res.json()) as SimProofResult & { error?: string };
      if (!res.ok) {
        notify?.(json.error || "Simulator proof failed", true);
        return;
      }
      setSimProof(json);
      notify?.("Generated & verified live 196-byte BLS12-381 Groth16 exclusion proof!");
    } catch (err) {
      notify?.(err instanceof Error ? err.message : "Could not reach FTDP node for simulation.", true);
    } finally {
      setSimProving(false);
    }
  }

  async function handleProveLiveEpoch() {
    if (!effectiveAuthJwt || !selectedDepId) return;
    const targetDepId = selectedDepId;
    setProvingEpoch(true);
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(targetDepId)}/epochs/prove`,
        {
          method: "POST",
          bearerToken: effectiveAuthJwt,
          allowCustomOriginJwt,
        }
      );
      const json = (await res.json()) as { epoch?: { epochId: string }; error?: string };
      if (!res.ok) {
        notify?.(json.error || "Could not prove regulatory audit epoch", true);
        return;
      }
      notify?.(`Proved regulatory audit epoch ${json.epoch?.epochId || ""}!`);
      if (selectedDepIdRef.current === targetDepId) void fetchStudioData();
    } catch (err) {
      notify?.(err instanceof Error ? err.message : "Failed to prove epoch", true);
    } finally {
      setProvingEpoch(false);
    }
  }

  const fetchBlindHistory = useCallback(async (signal?: AbortSignal) => {
    const depId = selectedDepId;
    const reqId = ++blindHistoryReqIdRef.current;
    if (!effectiveAuthJwt || !depId) return;
    setLoadingBlindHistory(true);
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(depId)}/blind-campaigns`,
        { bearerToken: effectiveAuthJwt, allowCustomOriginJwt, signal }
      );
      if (signal?.aborted || reqId !== blindHistoryReqIdRef.current || selectedDepIdRef.current !== depId) return;
      if (res.ok) {
        const json = (await res.json()) as { campaigns?: typeof blindHistory };
        if (reqId === blindHistoryReqIdRef.current && selectedDepIdRef.current === depId) {
          setBlindHistory(Array.isArray(json.campaigns) ? json.campaigns : []);
        }
      } else {
        setBlindHistory([]);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      // ignore transient errors
    } finally {
      if (!signal?.aborted && reqId === blindHistoryReqIdRef.current) setLoadingBlindHistory(false);
    }
  }, [apiBase, allowCustomOriginJwt, effectiveAuthJwt, selectedDepId]);

  useEffect(() => {
    if (activeTab !== "blind" || !isSignedIn || !effectiveAuthJwt || !selectedDepId) return;
    const ctrl = new AbortController();
    void fetchBlindHistory(ctrl.signal);
    return () => {
      ctrl.abort();
    };
  }, [activeTab, isSignedIn, effectiveAuthJwt, selectedDepId, fetchBlindHistory]);

  async function handleRevokeContact(subjectHash: string, label: string) {
    if (!effectiveAuthJwt || !selectedDepId) return;
    const targetDepId = selectedDepId;
    const confirmed = window.confirm(
      `Revoke and erase consent for ${label}? This adds them to the Open-Loop Suppression list and generates a Chain-of-Custody Deletion Certificate.`
    );
    if (!confirmed) return;
    setRevokingHash(subjectHash);
    try {
      const res = await safeNodeFetch(apiBase, "/v1/compliance/revocations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        body: JSON.stringify({
          deploymentId: targetDepId,
          subjectHash,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        revocationProofHash?: string;
        deletionCertificateUrl?: string;
        error?: string;
      };
      if (!res.ok || !json.revocationProofHash) {
        notify?.(json.error || `Revocation failed (HTTP ${res.status})`, true);
        return;
      }
      const safeCertPath = resolveSafeCertPath(json.deletionCertificateUrl, apiBase, json.revocationProofHash);
      const certUrl = `${apiBase}${safeCertPath}`;
      let timeline: string[] = [];
      let status = "pending";
      try {
        const cRes = await safeNodeFetch(apiBase, safeCertPath, { allowCustomOriginJwt });
        if (cRes.ok) {
          const cJson = (await cRes.json()) as { timeline?: string[]; certificateStatus?: string };
          if (Array.isArray(cJson.timeline)) timeline = cJson.timeline;
          if (cJson.certificateStatus) status = cJson.certificateStatus;
        }
      } catch {
        // certificate still accessible at URL
      }
      if (selectedDepIdRef.current === targetDepId) {
        setLatestRevCert({
          revocationProofHash: json.revocationProofHash,
          certificateStatus: status,
          timeline,
          url: certUrl,
        });
        setCertRefreshToken((n) => n + 1);
        await fetchStudioData();
      }
      notify?.(`Revoked ${label} & generated Deletion Certificate!`);
    } catch {
      notify?.("Network error revoking contact.", true);
    } finally {
      setRevokingHash(null);
    }
  }

  async function handleExportContacts(format: "csv" | "hubspot" | "klaviyo" | "mailchimp" | "zapier" | "suppression") {
    if (!effectiveAuthJwt || !selectedDepId) return;
    const qs = new URLSearchParams({ format });
    if (listFilter.trim()) qs.set("listSlug", listFilter.trim().toLowerCase());
    if (purposeFilter.trim()) qs.set("purpose", purposeFilter.trim().toLowerCase());
    try {
      const res = await safeNodeFetch(
        apiBase,
        `/v1/compliance/deployments/${encodeURIComponent(selectedDepId)}/smart-contacts?${qs.toString()}`,
        { bearerToken: effectiveAuthJwt, allowCustomOriginJwt }
      );
      if (!res.ok) {
        notify?.(`Export failed (HTTP ${res.status})`, true);
        return;
      }
      const text = await res.text();
      const ext = format === "csv" ? "csv" : "json";
      const mime = format === "csv" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8";
      const blob = new Blob([text], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ftdp-smart-contacts-${format}-${new Date().toISOString().slice(0, 10)}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify?.(`Downloaded auto-compliant ${format.toUpperCase()} Smart Contact List!`);
    } catch {
      notify?.("Could not export Smart Contact List", true);
    }
  }

  async function handleSendBlindCampaign(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveAuthJwt || !selectedDepId) return;
    if (!blindSponsor.trim() || !blindSubject.trim() || !blindBody.trim()) {
      notify?.("Fill in sender name, subject, and message first.", true);
      return;
    }
    const targetDepId = selectedDepId;
    setBlindSending(true);
    setBlindResult(null);
    try {
      const res = await safeNodeFetch(apiBase, "/v1/compliance/blind-campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        bearerToken: effectiveAuthJwt,
        allowCustomOriginJwt,
        body: JSON.stringify({
          deploymentId: targetDepId,
          ...(blindListSlug.trim() ? { listSlug: blindListSlug.trim().toLowerCase() } : {}),
          purpose: blindPurpose,
          kind: blindKind,
          sponsorName: blindSponsor.trim(),
          subject: blindSubject.trim(),
          bodyText: blindBody.trim(),
        }),
      });
      const json = (await res.json()) as {
        campaign?: {
          campaignId: string;
          recipientCount: number;
          deliveredViaRelay: number;
          emailsExposedToSender: number;
        };
        error?: string;
      };
      if (res.ok && json.campaign) {
        if (selectedDepIdRef.current === targetDepId) {
          setBlindResult(json.campaign);
          void fetchBlindHistory();
        }
        if (json.campaign.deliveredViaRelay > 0) {
          notify?.(
            `Relayed to ${json.campaign.deliveredViaRelay} of ${json.campaign.recipientCount} opted-in recipients with 0 emails exposed!`
          );
        } else {
          notify?.(
            `Queued for ${json.campaign.recipientCount} opted-in recipients in Quiet OfferBox (0 relayed via email, 0 emails exposed).`
          );
        }
      } else {
        notify?.(json.error || `Blind campaign failed (HTTP ${res.status})`, true);
        return;
      }
    } catch (err) {
      notify?.(err instanceof Error ? err.message : "Could not send blind campaign", true);
    } finally {
      setBlindSending(false);
    }
  }

  async function handlePublicVerify(e: React.FormEvent) {
    e.preventDefault();
    const q = verifyQuery.trim();
    if (!q) return;
    setVerifyLoading(true);
    setVerifyError(null);
    setVerifyResult(null);
    try {
      const isEpoch = q.startsWith("cmp_");
      const path =
        verifyMode === "certificate"
          ? `/v1/compliance/revocations/${encodeURIComponent(q)}/certificate`
          : isEpoch
          ? `/v1/compliance/epochs/${encodeURIComponent(q)}/verify`
          : `/v1/compliance/proofs/${encodeURIComponent(q)}/verify`;
      const res = await safeNodeFetch(apiBase, path, { allowCustomOriginJwt });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setVerifyError(String(json.error || `Not found (HTTP ${res.status})`));
        return;
      }
      setVerifyResult(json);
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : "Verification request failed");
    } finally {
      setVerifyLoading(false);
    }
  }

  async function handleVerifyManifest(e: React.FormEvent) {
    e.preventDefault();
    const dom = manifestDomain.trim();
    if (!dom) return;
    setManifestChecking(true);
    setManifestResult(null);
    try {
      const res = await safeNodeFetch(apiBase, "/v1/compliance/manifest/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        allowCustomOriginJwt,
        body: JSON.stringify({ domain: dom }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      setManifestResult(json);
    } catch (err) {
      setManifestResult({ valid: false, reason: err instanceof Error ? err.message : "Check failed" });
    } finally {
      setManifestChecking(false);
    }
  }

  const declarativeHtmlSnippet = `<form data-ftdp-compliance-list="newsletter-eu"
      data-ftdp-purposes="marketing_email,product_updates"
      data-ftdp-jurisdiction="GDPR"
      data-ftdp-policy-version="2026-04">
  <input type="email" name="email" placeholder="you@company.com" required />
  <input type="text" name="name" placeholder="First name" />
  <label>
    <input type="checkbox" data-ftdp-consent-checkbox required />
    I agree to receive updates (timestamped cryptographic consent proof — off-chain until epoch anchored).
  </label>
  <button type="submit">Subscribe</button>
</form>`;

  const jsApiSnippet = `// 1. Initialize snippet v1.8.0 (AUTO region detection + versioned legal wording 2026-04-v1)
FTDP.init({
  endpoint: "${apiBase}",
  deploymentId: "${selectedDepId || "YOUR_DEPLOYMENT_ID"}",
  consentFlags: "11",
  compliance: {
    policyVersion: "2026-04",
    jurisdiction: "AUTO", // Auto-detects GDPR, CCPA, TCPA, EU_AI_ACT, or GLOBAL
    defaultListSlug: "newsletter"
  }
});

// 2. Timestamped opt-in proof (embeds regional legal text snapshot + SHA-256 hash)
const proof = await FTDP.recordOptIn({
  email: "alice@example.com",
  name: "Alice",
  purposes: ["marketing_email", "ai_training"],
  evidenceText: "Checked newsletter & AI opt-in box"
});

// 3. SMS / TCPA opt-in with quiet-hours timezone
await FTDP.recordOptIn({
  phone: "(415) 555-0199",
  jurisdiction: "TCPA",
  quietHoursTimezone: "America/New_York",
  purposes: ["marketing_sms"]
});

// 4. Zero-PII revocation (hashes locally + snapshots regional opt-out wording)
await FTDP.recordRevocation({
  email: "alice@example.com",
  reason: "gdpr_erasure_request"
});

// 5. Real-time ESP / dialer Send-Gate check
const gate = await FTDP.checkSendGate({
  mode: "whitelist", // or "blacklist" (Open-Loop Suppression)
  purpose: "marketing_sms",
  phone: "(415) 555-0199"
});`;

  const saasPullSnippet = `# Pull auto-compliant Smart Contact Lists into HubSpot, Klaviyo, Mailchimp, or Zapier
curl "${apiBase}/v1/compliance/deployments/${selectedDepId || "YOUR_DEPLOYMENT_ID"}/smart-contacts?format=hubspot&purpose=marketing_email" \\
  -H "x-ftdp-agent-key: ftdp_agt_YOUR_SCOPED_KEY"

# Open-Loop Blacklist / Suppression List (only revoked & Solana Force-Revoked hashes, 0 PII)
curl "${apiBase}/v1/compliance/deployments/${selectedDepId || "YOUR_DEPLOYMENT_ID"}/smart-contacts?format=suppression" \\
  -H "x-ftdp-agent-key: ftdp_agt_YOUR_SCOPED_KEY"`;

  const depPlaceholder = selectedDepId || "YOUR_DEPLOYMENT_ID";
  const GH_PLUGINS = "https://github.com/COMMENTZRUS/fair-trade-data-protocol/tree/main/packages/ftdp-plugins";
  const pluginOrder: CompliancePluginId[] = [
    "shopify",
    "wordpress",
    "hubspot",
    "klaviyo",
    "mailchimp",
    "zapier",
    "sendgrid",
    "twilio",
  ];
  const pluginConfigs: Record<
    CompliancePluginId,
    {
      name: string;
      badge: string;
      ctaLabel: string;
      downloadUrl: string;
      downloadFilename: string;
      sourceUrl: string;
      tagline: string;
      modeLabel: string;
      steps: string[];
      endpointLabel: string;
      pullUrl: string;
      sampleTitle: string;
      sampleCommand: string;
      webhookNote: string;
    }
  > = {
    shopify: {
      name: "Shopify",
      badge: "App + Theme + Web Pixel",
      ctaLabel: "Download App .zip",
      downloadUrl: "/downloads/ftdp-shopify-app-v2.1.0.zip",
      downloadFilename: "ftdp-shopify-app-v2.1.0.zip",
      sourceUrl: `${GH_PLUGINS}/shopify`,
      tagline: "Hosted multi-tenant Shopify gateway + Theme App Extension, privacy-gated Web Pixel, TCPA pre-send CLI & HMAC-verified GDPR/CCPA/TCPA webhooks.",
      modeLabel: "Hosted Gateway + App v2.1.0",
      steps: [
        "Use the hosted FTDP gateway URLs below in Shopify Partners (zero self-hosting required) — or download ftdp-shopify-app.zip to self-host or run scripts/check-tcpa.mjs.",
        "Set SHOPIFY_CLIENT_ID and SHOPIFY_API_SECRET on ftdp-node to activate 1-click OAuth (/v1/integrations/shopify/install) and automatic customers/update & customers/redact handling.",
        "Add the FTDP Consent Form, Opt-Out Portal, and Privacy Badge blocks in your Shopify Theme Editor — zero write tokens ever appear in HTML.",
      ],
      endpointLabel: "Hosted Shopify Gateway Routes",
      pullUrl: `${apiBase}/v1/integrations/shopify/webhooks/${depPlaceholder}   |   ${apiBase}/v1/integrations/shopify/proxy/${depPlaceholder}/opt-in`,
      sampleTitle: "Quick Launch (Zero Dependencies)",
      sampleCommand: `unzip ftdp-shopify-app.zip && cd ftdp-shopify-compliance
cp .env.example .env
npm test && npm start

# Includes:
# - Theme blocks: ftdp-consent-form, ftdp-opt-out-portal, ftdp-privacy-badge
# - Web Pixel: strictly gated by customerPrivacy.analyticsProcessingAllowed
# - GDPR customers/redact -> zero-PII FTDP revocation`,
      webhookNote: "Verifies X-Shopify-Hmac-Sha256 & App Proxy HMAC timing-safely. Raw emails/phones never leave on revocation.",
    },
    wordpress: {
      name: "WordPress",
      badge: "WooCommerce + Forms",
      ctaLabel: "Download Plugin .zip",
      downloadUrl: "/downloads/ftdp-wordpress-plugin-v2.1.1.zip",
      downloadFilename: "ftdp-wordpress-plugin-v2.1.1.zip",
      sourceUrl: `${GH_PLUGINS}/wordpress/ftdp-compliance`,
      tagline: "Upload-and-activate WordPress plugin with a dedicated TCPA Send-Gate tab, Audit Evidence CSV export, WooCommerce checkboxes, CF7 & WPForms hooks, WP Eraser & cron sync.",
      modeLabel: "Installable WP Plugin v2.1.1",
      steps: [
        "Download ftdp-wordpress-plugin.zip and upload via WP Admin -> Plugins -> Add New -> Upload Plugin, then click Activate.",
        "Open Settings -> FTDP Compliance and enter your Deployment ID, Write Token, and optional Scoped Agent Key (stored strictly inside PHP/wp_options).",
        "Embed [ftdp_consent_form], [ftdp_opt_out_form], [ftdp_privacy_badge], or turn on WooCommerce checkout, CF7, WPForms & hourly suppression sync.",
      ],
      endpointLabel: "WordPress REST Proxy & Webhook Endpoint",
      pullUrl: `POST /wp-json/ftdp/v1/opt-in   |   POST /wp-json/ftdp/v1/revoke   |   POST /wp-json/ftdp/v1/webhook`,
      sampleTitle: "Shortcodes & WooCommerce Features",
      sampleCommand: `[ftdp_consent_form list="wp-newsletter" show_sms="yes"]
[ftdp_opt_out_form]
[ftdp_privacy_badge]

// Also active automatically:
// - WooCommerce checkout Email + TCPA SMS checkboxes & order proof hash meta
// - Native WP Tools -> Erase Personal Data hook
// - 1-click HubSpot / Klaviyo / Mailchimp / Zapier / Suppression exports in WP Admin`,
      webhookNote: "Creates a zero-PII local receipt table (wp_ftdp_consent_log) holding only SHA-256 hashes & proof IDs — never raw emails or phone numbers.",
    },
    hubspot: {
      name: "HubSpot",
      badge: "CRM & Marketing Hub",
      ctaLabel: "Get Connector .zip",
      downloadUrl: "/downloads/ftdp-hubspot-connector-v2.1.0.zip",
      downloadFilename: "ftdp-hubspot-connector-v2.1.0.zip",
      sourceUrl: `${GH_PLUGINS}/connectors/hubspot`,
      tagline: "Keep HubSpot lists 100% opt-in verified automatically — unsubscribes and Solana Force-Revokes sync in seconds with batch upsert.",
      modeLabel: "Hosted Sync + Closed-Loop Whitelist",
      steps: [
        "Import custom-properties.json (inside the connector ZIP) into HubSpot Contact Properties.",
        "Run ftdp-hubspot-sync.mjs on a schedule (or call the URL below) to upsert only active proof-backed contacts.",
        "Subscribe a signed webhook for compliance.revoked so opted-out contacts are flagged and suppressed immediately.",
      ],
      endpointLabel: "HubSpot Feed Endpoint",
      pullUrl: `${apiBase}/v1/compliance/deployments/${depPlaceholder}/smart-contacts?format=hubspot`,
      sampleTitle: "Run Zero-Dependency Sync Script",
      sampleCommand: `FTDP_DEPLOYMENT_ID="${depPlaceholder}" \\
FTDP_AGENT_KEY="ftdp_agt_YOUR_SCOPED_KEY" \\
HUBSPOT_PRIVATE_APP_TOKEN="pat-na1-YOUR_TOKEN" \\
node connectors/hubspot/ftdp-hubspot-sync.mjs`,
      webhookNote: "Webhook events: compliance.opt_in_recorded, compliance.revoked (HMAC-SHA256 signed, zero emails in webhook body).",
    },
    klaviyo: {
      name: "Klaviyo",
      badge: "Email & SMS Flows",
      ctaLabel: "Get Connector .zip",
      downloadUrl: "/downloads/ftdp-klaviyo-connector-v2.1.0.zip",
      downloadFilename: "ftdp-klaviyo-connector-v2.1.0.zip",
      sourceUrl: `${GH_PLUGINS}/connectors/klaviyo`,
      tagline: "Feed Klaviyo with proof-backed email & TCPA SMS profiles via FTDP's hosted encrypted sync gateway or standalone connector.",
      modeLabel: "Hosted Sync + Closed-Loop TCPA",
      steps: [
        "Capture email or phone opt-ins with FTDP.recordOptIn() (phone numbers normalize to E.164 and hash locally on revoke).",
        "Run ftdp-klaviyo-sync.mjs to submit a profile-bulk-import-job directly into your Klaviyo List.",
        "Check POST /v1/compliance/check before SMS flows to honor 8 AM–9 PM local quiet hours and reassigned-number opt-outs.",
      ],
      endpointLabel: "Klaviyo Feed Endpoint",
      pullUrl: `${apiBase}/v1/compliance/deployments/${depPlaceholder}/smart-contacts?format=klaviyo`,
      sampleTitle: "Run Bulk Profile Import Sync",
      sampleCommand: `FTDP_DEPLOYMENT_ID="${depPlaceholder}" \\
FTDP_AGENT_KEY="ftdp_agt_YOUR_SCOPED_KEY" \\
KLAVIYO_PRIVATE_API_KEY="pk_YOUR_KEY" \\
KLAVIYO_LIST_ID="YOUR_LIST_ID" \\
node connectors/klaviyo/ftdp-klaviyo-sync.mjs`,
      webhookNote: "Every profile carries ftdp_consent_proof_hash & ftdp_verify_url so your legal team can audit any campaign send in 1 click.",
    },
    mailchimp: {
      name: "Mailchimp",
      badge: "Newsletters & Audiences",
      ctaLabel: "Get Connector .zip",
      downloadUrl: "/downloads/ftdp-mailchimp-connector-v2.1.0.zip",
      downloadFilename: "ftdp-mailchimp-connector-v2.1.0.zip",
      sourceUrl: `${GH_PLUGINS}/connectors/mailchimp`,
      tagline: "Only email subscribers who actually checked the box — with a permanent timestamped receipt attached to every member.",
      modeLabel: "Closed-Loop Whitelist + Tags",
      steps: [
        "Create FTDP_PROOF and FTDP_TS merge fields in your Mailchimp Audience settings.",
        "Run ftdp-mailchimp-sync.mjs to upsert verified members with merge fields and ftdp:<jurisdiction> tags.",
        "Listen for compliance.revoked webhooks to archive or unsubscribe anyone who opts out or triggers Solana Force-Revoke.",
      ],
      endpointLabel: "Mailchimp Feed Endpoint",
      pullUrl: `${apiBase}/v1/compliance/deployments/${depPlaceholder}/smart-contacts?format=mailchimp`,
      sampleTitle: "Run Audience Upsert Sync",
      sampleCommand: `FTDP_DEPLOYMENT_ID="${depPlaceholder}" \\
FTDP_AGENT_KEY="ftdp_agt_YOUR_SCOPED_KEY" \\
MAILCHIMP_API_KEY="YOUR_KEY-us21" \\
MAILCHIMP_LIST_ID="YOUR_AUDIENCE_ID" \\
node connectors/mailchimp/ftdp-mailchimp-sync.mjs`,
      webhookNote: "Tags auto-populate with your list slug and jurisdiction (e.g. ftdp:GDPR, ftdp:CCPA, ftdp:TCPA).",
    },
    zapier: {
      name: "Zapier",
      badge: "No-Code · 7,000+ Apps",
      ctaLabel: "Get Blueprint .zip",
      downloadUrl: "/downloads/ftdp-zapier-blueprint-v2.1.0.zip",
      downloadFilename: "ftdp-zapier-blueprint-v2.1.0.zip",
      sourceUrl: `${GH_PLUGINS}/zapier`,
      tagline: "Zero engineering needed. Connect FTDP Smart Contact Lists, instant revocations, and pre-send gates to 7,000+ apps in 5 minutes.",
      modeLabel: "Catch Hook + Hourly Sync + Gate",
      steps: [
        "Import zapier/zapier-smart-list-recipe.json patterns using Webhooks by Zapier -> Catch Hook.",
        "Filter event == compliance.revoked to unsubscribe contacts in HubSpot, Klaviyo, Mailchimp, SendGrid, and Twilio automatically.",
        "Or run an hourly Schedule -> GET ?format=zapier -> Looping by Zapier to push freshly verified opt-ins anywhere.",
      ],
      endpointLabel: "Zapier Feed Endpoint",
      pullUrl: `${apiBase}/v1/compliance/deployments/${depPlaceholder}/smart-contacts?format=zapier`,
      sampleTitle: "Register Zapier Catch Hook",
      sampleCommand: `curl -X POST "${apiBase}/v1/compliance/deployments/${depPlaceholder}/webhooks" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer YOUR_OWNER_JWT" \\
  -d '{
    "url": "https://hooks.zapier.com/hooks/catch/123456/abcdef/",
    "events": ["compliance.opt_in_recorded", "compliance.revoked", "compliance.blind_campaign_sent"]
  }'`,
      webhookNote: "Includes all 3 ready-to-import Zap patterns inside ftdp-zapier-blueprint.zip.",
    },
    sendgrid: {
      name: "SendGrid",
      badge: "Open-Loop Suppression",
      ctaLabel: "Get Gate Helper .zip",
      downloadUrl: "/downloads/ftdp-sendgrid-connector-v2.1.0.zip",
      downloadFilename: "ftdp-sendgrid-connector-v2.1.0.zip",
      sourceUrl: `${GH_PLUGINS}/connectors/sendgrid`,
      tagline: "Keep sending with SendGrid without replacing your database — block revoked & Solana Force-Revoked contacts and attach X-FTDP-Consent-Proof headers.",
      modeLabel: "Open-Loop Blacklist + Header Proof",
      steps: [
        "Import sendWithFtdpGate() from connectors/sendgrid/ftdp-sendgrid-gate.mjs into your email worker.",
        "FTDP checks POST /v1/compliance/check in blacklist or whitelist mode before SendGrid sends a single message.",
        "Every allowed email automatically carries the X-FTDP-Consent-Proof header for cryptographic recipient/audit verification.",
      ],
      endpointLabel: "Open-Loop Suppression Endpoint",
      pullUrl: `${apiBase}/v1/compliance/deployments/${depPlaceholder}/smart-contacts?format=suppression`,
      sampleTitle: "Use SendGrid Pre-Send Gate",
      sampleCommand: `import { sendWithFtdpGate } from "./connectors/sendgrid/ftdp-sendgrid-gate.mjs";

const res = await sendWithFtdpGate({
  deploymentId: "${depPlaceholder}",
  writeToken: process.env.FTDP_WRITE_TOKEN,
  sendGridApiKey: process.env.SENDGRID_API_KEY,
  from: "hello@yourdomain.com",
  to: "subscriber@example.com",
  subject: "Monthly Digest",
  text: "Sent only after live FTDP suppression check.",
  mode: "blacklist" // or "whitelist"
});`,
      webhookNote: "Returns 0 bytes of raw PII on suppression feed — only revoked SHA-256 subjectHashes.",
    },
    twilio: {
      name: "Twilio",
      badge: "TCPA SMS & Voice Gate",
      ctaLabel: "Get SMS Gate .zip",
      downloadUrl: "/downloads/ftdp-twilio-connector-v2.1.0.zip",
      downloadFilename: "ftdp-twilio-connector-v2.1.0.zip",
      sourceUrl: `${GH_PLUGINS}/connectors/twilio`,
      tagline: "Protect every text and phone call against $500–$1,500 TCPA penalties: blocks quiet hours (9 PM–8 AM local) and reassigned numbers automatically.",
      modeLabel: "Closed-Loop TCPA Send-Gate",
      steps: [
        "Collect phone consent with FTDP.recordOptIn({ phone, jurisdiction: 'TCPA', quietHoursTimezone }) on Shopify, WordPress, or web.",
        "Call sendSmsWithFtdpGate() from connectors/twilio/ftdp-twilio-gate.mjs right before hitting Twilio Messages API.",
        "Reassigned-number revocations and Solana Force-Revokes block outbound SMS/voice immediately.",
      ],
      endpointLabel: "TCPA Real-Time Send-Gate",
      pullUrl: `${apiBase}/v1/compliance/check`,
      sampleTitle: "Send TCPA-Gated SMS via Twilio",
      sampleCommand: `import { sendSmsWithFtdpGate } from "./connectors/twilio/ftdp-twilio-gate.mjs";

const res = await sendSmsWithFtdpGate({
  deploymentId: "${depPlaceholder}",
  writeToken: process.env.FTDP_WRITE_TOKEN,
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID,
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN,
  fromNumber: "+14155550100",
  toNumber: "(415) 555-0199",
  quietHoursTimezone: "America/New_York",
  body: "Order ready! Reply STOP anytime."
});`,
      webhookNote: "Enforces local 8 AM–9 PM recipient quiet hours for marketing_sms and voice_call automatically.",
    },
  };

  const activePluginInfo = pluginConfigs[activePlugin];

  const activeSimContacts = simContacts.filter((c) => !c.revoked);
  const revokedSimContacts = simContacts.filter((c) => c.revoked);
  const isQuietHour = (gatePurpose === "marketing_sms" || gatePurpose === "voice_call") && (gateHour < 8 || gateHour >= 21);
  const simGateResults = simContacts.map((c) => {
    if (c.revoked) return { contact: c, decision: "block" as const, reason: "revoked_opt_out" };
    if (isQuietHour) return { contact: c, decision: "block" as const, reason: "tcpa_quiet_hours" };
    if (gateMode === "whitelist" && !c.purposes.includes(gatePurpose)) {
      return { contact: c, decision: "block" as const, reason: "purpose_not_consented" };
    }
    return {
      contact: c,
      decision: "allow" as const,
      reason: gateMode === "whitelist" ? "verified_opt_in" : "no_suppression_found",
    };
  });

  const PAGE_SIZE = 25;
  const searchTerm = contactSearch.trim().toLowerCase();
  const filteredContacts = searchTerm
    ? contacts.filter((c) =>
        [c.email, c.name, c.subjectHash, c.listSlug, c.jurisdiction, ...(c.purposes || [])]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(searchTerm)
      )
    : contacts;
  const totalContactPages = Math.max(1, Math.ceil(filteredContacts.length / PAGE_SIZE));
  const safeContactPage = Math.min(contactPage, totalContactPages);
  const pagedContacts = filteredContacts.slice(
    (safeContactPage - 1) * PAGE_SIZE,
    safeContactPage * PAGE_SIZE
  );

  const stripeCheckoutEnabled = stripeEnabled && stripeWebhookConfigured;

  const billingPanel = (
    <>
      <CompliancePricingSection
        mode="checkout"
        gridId={embedded ? "dashboard-pricing" : "pricing"}
        activePlanId={planStatus?.activePlan?.id}
        stripeEnabled={stripeCheckoutEnabled}
        isSignedIn={isSignedIn}
        checkoutBusy={checkoutBusy}
        checkoutPackId={checkoutPackId}
        checkoutRail={checkoutRail}
        creditBalanceRecords={planStatus?.creditBalanceRecords}
        freeUsed={planStatus?.usage?.freeUsed ?? planStatus?.usage?.receiptsIssued}
        marginBottom={18}
        onSelectFree={() => {
          if (!isSignedIn) onSignIn();
          else setActiveTab("studio");
        }}
        onBuyCreditsCard={(packId) => void startStripeCreditCheckout(packId)}
        onBuyCreditsUsdc={(packId) => void requestComplianceCreditInvoice(packId)}
        onCopyEmail={(email) => handleCopy("Enterprise Contact Email", email)}
      />

      {(planStatus || relayProvider || stripeCanceledNotice || (pendingStripeSessionId && !isSignedIn) || checkoutError || checkoutInvoice || checkoutActivated) && (
        <div id="compliance-billing-status" className="v2-card" style={{ padding: 18, marginBottom: embedded ? 0 : 24, border: "1px solid rgba(14, 165, 233, 0.35)", background: "#f8fcff" }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: checkoutInvoice || checkoutError || checkoutActivated || stripeCanceledNotice || (pendingStripeSessionId && !isSignedIn) ? 12 : 0 }}>
            <div style={{ fontSize: "0.85rem", color: "var(--v2-navy)" }}>
              {planStatus ? (
                <>
                  <strong>Active Plan:</strong> {planStatus.activePlan.name} ·{" "}
                  <span>
                    {planStatus.usage.receiptsIssued.toLocaleString("en-US")} / {planStatus.usage.receiptsLimit.toLocaleString("en-US")} records / {planStatus.usage.receiptPeriod === "year" || planStatus.quotaPeriod === "year" ? "yr" : "mo"}
                  </span>
                  {planStatus.usage.blindEmailsLimit > 0 && (
                    <> · <span>{planStatus.usage.blindEmailsSent.toLocaleString("en-US")} / {planStatus.usage.blindEmailsLimit.toLocaleString("en-US")} relay sends</span></>
                  )}
                  {planStatus.subscription?.expiresAtIso && (
                    <> · expires {new Date(planStatus.subscription.expiresAtIso).toLocaleDateString("en-US")}</>
                  )}
                </>
              ) : (
                <span>
                  {stripeCheckoutEnabled
                    ? "Live Card (Stripe) & Solana Mainnet-Beta SPL USDC checkout (zero utility tokens)."
                    : <>Live Solana Mainnet-Beta SPL USDC checkout via <code>x402</code> (zero utility tokens).</>}
                </span>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              {(planStatus?.hasActiveStripeSubscription || planStatus?.hasStripeCustomer || planStatus?.subscription?.stripeManaged) && stripeEnabled && (
                <button
                  type="button"
                  className="v2-btn v2-btn-outline v2-btn-sm"
                  disabled={stripePortalBusy}
                  onClick={() => void openStripePortal()}
                >
                  {stripePortalBusy ? "Opening Portal..." : "Manage Billing / Cancel →"}
                </button>
              )}
              {isSignedIn && myDeployments.length > 0 && (
                <select
                  aria-label="Deployment for compliance plan"
                  value={selectedDepId}
                  onChange={(e) => setSelectedDepId(e.target.value)}
                  style={{ padding: "5px 8px", borderRadius: 8, border: "1px solid var(--v2-border)", fontSize: "0.8rem" }}
                >
                  {myDeployments.map((d) => (
                    <option key={d.id} value={d.id}>{d.name || d.id}</option>
                  ))}
                </select>
              )}
              {relayProvider && (
                <span className={`v2-pill ${relayProvider === "offerbox-only" ? "aqua" : "live"}`}>
                  Relay: {relayProvider === "offerbox-only" ? "OfferBox (BYO SMTP/Resend ready)" : relayProvider.toUpperCase()}
                </span>
              )}
            </div>
          </div>

          {pendingStripeSessionId && !isSignedIn && (
            <div style={{ padding: 10, borderRadius: 8, background: "#eff6ff", border: "1px solid #bfdbfe", color: "#1e40af", fontSize: "0.82rem", marginBottom: 10, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span>Sign in to finish confirming your Stripe checkout session (<code>{pendingStripeSessionId.slice(0, 18)}...</code>).</span>
              <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={onSignIn}>
                Sign In to Confirm →
              </button>
            </div>
          )}

          {stripeCanceledNotice && (
            <div style={{ padding: 10, borderRadius: 8, background: "#fefce8", border: "1px solid #fde68a", color: "#854d0e", fontSize: "0.82rem", marginBottom: 10 }}>
              Stripe checkout was canceled — no charge was made.
            </div>
          )}

          {checkoutError && (
            <div style={{ padding: 10, borderRadius: 8, background: "#fef2f2", border: "1px solid #fecaca", color: "#991b1b", fontSize: "0.82rem", marginBottom: 10, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span>{checkoutError}</span>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {stripe503Fallback && (
                  <button
                    type="button"
                    className="v2-btn v2-btn-primary v2-btn-sm"
                    disabled={checkoutBusy}
                    onClick={() => void requestComplianceCreditInvoice(stripe503Fallback.packId)}
                  >
                    Pay with Solana USDC instead →
                  </button>
                )}
                {stripeConfirmRetryable && pendingStripeSessionId && (
                  <button
                    type="button"
                    className="v2-btn v2-btn-outline v2-btn-sm"
                    disabled={checkoutBusy}
                    onClick={() => setStripeConfirmRetryCount((n) => n + 1)}
                  >
                    Retry Confirm
                  </button>
                )}
              </div>
            </div>
          )}

          {checkoutActivated && (
            <div style={{ padding: 12, borderRadius: 8, background: "#ecfdf5", border: "1px solid #a7f3d0", color: "#065f46", fontSize: "0.84rem", marginBottom: 10 }}>
              {checkoutActivated.creditsAdded ? (
                <>
                  <strong>Credits Added!</strong> +{checkoutActivated.creditsAdded.toLocaleString("en-US")} consent records credited (new balance:{" "}
                  <strong>{(checkoutActivated.balanceRecords ?? 0).toLocaleString("en-US")} records</strong>, never expires).{" "}
                </>
              ) : (
                <>
                  <strong>Plan Activated!</strong> Subscription <code>{checkoutActivated.subscriptionId}</code> ({checkoutActivated.planId}) is active
                  {checkoutActivated.expiresAtIso ? (
                    <> through <strong>{new Date(checkoutActivated.expiresAtIso).toLocaleDateString()}</strong></>
                  ) : null}
                  .{" "}
                </>
              )}
              {checkoutActivated.paymentRail === "stripe" || checkoutActivated.txSignature.startsWith("stripe:") ? (
                <span>Managed via Stripe Billing.</span>
              ) : (
                <a href={`https://solscan.io/tx/${encodeURIComponent(checkoutActivated.txSignature)}`} target="_blank" rel="noopener noreferrer" style={{ color: "#047857", textDecoration: "underline" }}>
                  View on Solscan ↗
                </a>
              )}
            </div>
          )}

          {checkoutInvoice && (
            <div style={{ padding: 14, borderRadius: 10, background: "#0b2232", color: "#e2f1f8", fontSize: "0.82rem", display: "grid", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <strong style={{ color: "#fde68a" }}>
                  Step 1: Send exactly ${checkoutInvoice.amountUsdc.toLocaleString("en-US")} USDC on Solana Mainnet-Beta ({checkoutInvoice.recordsIncluded.toLocaleString("en-US")} record credits)
                </strong>
                <span style={{ color: "#94b8cc", fontSize: "0.75rem" }}>
                  Expires {new Date(checkoutInvoice.expiresAt).toLocaleTimeString()}
                </span>
              </div>
              <div style={{ display: "grid", gap: 6, fontFamily: "var(--v2-mono)", fontSize: "0.76rem" }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <span style={{ color: "#8ee0d6" }}>Recipient:</span>
                  <code style={{ wordBreak: "break-all" }}>{checkoutInvoice.recipient}</code>
                  <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => handleCopy("USDC Recipient", checkoutInvoice.recipient)}>Copy</button>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <span style={{ color: "#8ee0d6" }}>Required Memo:</span>
                  <code style={{ wordBreak: "break-all" }}>{checkoutInvoice.memo}</code>
                  <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => handleCopy("SPL Memo", checkoutInvoice.memo)}>Copy</button>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <span style={{ color: "#8ee0d6" }}>USDC Mint:</span>
                  <code style={{ wordBreak: "break-all" }}>{checkoutInvoice.mint}</code>
                </div>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
                <input
                  type="text"
                  value={checkoutTxSig}
                  onChange={(e) => setCheckoutTxSig(e.target.value)}
                  placeholder="Step 2: Paste finalized Solana tx signature..."
                  style={{ flex: "1 1 280px", padding: "8px 10px", borderRadius: 8, border: "1px solid rgba(142,224,214,0.4)", background: "#071722", color: "#fff", fontSize: "0.82rem" }}
                />
                <button
                  type="button"
                  className="v2-btn v2-btn-gold v2-btn-sm"
                  disabled={checkoutBusy}
                  onClick={() => void confirmCompliancePayment()}
                >
                  {checkoutBusy
                    ? "Verifying On-Chain..."
                    : `Verify & Add ${checkoutInvoice.recordsIncluded.toLocaleString("en-US")} Credits →`}
                </button>
                <button
                  type="button"
                  className="v2-btn v2-btn-glass v2-btn-sm"
                  onClick={() => { setCheckoutInvoice(null); setCheckoutError(null); }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );

  const Wrapper = embedded ? "div" : "main";
  return (
    <Wrapper style={{ background: "#f7f3ea", minHeight: embedded ? undefined : "85vh" }}>
      {!embedded && (
        <>
      {/* ==================== HERO ==================== */}
      <section
        style={{
          background: "linear-gradient(155deg, #061b29 0%, #0d3247 55%, #114358 100%)",
          color: "#ffffff",
          padding: "56px 0 46px",
          borderBottom: "1px solid rgba(104, 199, 189, 0.25)",
        }}
      >
        <div className="v2-container">
          <div style={{ maxWidth: 840 }}>
            <h1 style={{ fontSize: "clamp(1.95rem, 3.8vw, 2.95rem)", lineHeight: 1.12, color: "#ffffff", margin: "0 0 14px" }}>
              Compliance — SSL for <span style={{ color: "#fde68a" }}>After</span> the Form
            </h1>
            <p style={{ color: "#c8e0ed", fontSize: "1.03rem", lineHeight: 1.65, margin: "0 0 22px" }}>
              HTTPS (SSL) keeps data safe while it travels from a form to a server — and then stops.
              <strong style={{ color: "#ffffff" }}> FTDP Compliance protects what happens next.</strong>{" "}
              Every email or phone opt-in gets a tamper-proof receipt, automatically keeps{" "}
              <strong style={{ color: "#fde68a" }}>HubSpot, Klaviyo, Mailchimp &amp; Zapier</strong> synced
              with only allowed contacts, blocks illegal texts after 9 PM, and lets companies send blind
              offers without ever seeing raw email addresses.
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <button
                type="button"
                className="v2-btn v2-btn-gold"
                onClick={() => document.getElementById("plugin-hub")?.scrollIntoView({ behavior: "smooth" })}
              >
                Get Shopify, WordPress &amp; CRM Plugins →
              </button>
              <button
                type="button"
                className="v2-btn v2-btn-glass"
                onClick={() => {
                  setActiveTab("simulator");
                  document.getElementById("compliance-studio")?.scrollIntoView({ behavior: "smooth" });
                }}
              >
                Try Live Send-Gate &amp; Proof Simulator
              </button>
              <button type="button" className="v2-btn v2-btn-glass" onClick={onOpenDevelopers}>
                Developer Docs
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="v2-band v2-band-sand" style={{ paddingTop: 36, paddingBottom: 32 }}>
        <div className="v2-container">
          {billingPanel}
        </div>
      </section>

      <SiteOwnerGuideBar />

      {/* ==================== POST-SSL DATA TRANSPORT DIAGRAM ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <div style={{ maxWidth: 740, marginBottom: 20 }}>
            <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
              SSL Locks the Pipe. FTDP Locks the Permission.
            </h2>
            <p className="v2-section-lead" style={{ margin: 0 }}>
              In plain English: the little padlock in your browser stops hackers from eavesdropping while
              you click <strong>Submit</strong>. Once your email lands in a company&apos;s database, SSL&apos;s
              job is over. FTDP picks up where SSL ends — carrying your permission rules everywhere that
              contact goes.
            </p>
          </div>
          <div className="v2-grid-4" style={{ gap: 14 }}>
            <div className="v2-card" style={{ padding: 18, borderTop: "4px solid #64748b" }}>
              <span className="v2-pill" style={{ marginBottom: 8 }}>Step 1 · HTTPS / SSL (Today)</span>
              <h3 style={{ margin: "0 0 6px", color: "var(--v2-navy)", fontSize: "1rem" }}>Encrypts in Transit</h3>
              <p style={{ fontSize: "0.83rem", color: "var(--v2-slate)", lineHeight: 1.55, margin: 0 }}>
                Protects your form submission on its way to the server. Stops there once saved.
              </p>
            </div>
            <div className="v2-card" style={{ padding: 18, borderTop: "4px solid #0ea5e9" }}>
              <span className="v2-pill aqua" style={{ marginBottom: 8 }}>Step 2 · FTDP Receipt</span>
              <h3 style={{ margin: "0 0 6px", color: "var(--v2-navy)", fontSize: "1rem" }}>Stamps Permission</h3>
              <p style={{ fontSize: "0.83rem", color: "var(--v2-slate)", lineHeight: 1.55, margin: 0 }}>
                Saves a timestamped SHA-256 proof of <em>what</em> you agreed to (email, SMS, AI, GDPR, TCPA).
              </p>
            </div>
            <div className="v2-card" style={{ padding: 18, borderTop: "4px solid #10b981" }}>
              <span className="v2-pill live" style={{ marginBottom: 8 }}>Step 3 · Smart Lists &amp; Gate</span>
              <h3 style={{ margin: "0 0 6px", color: "var(--v2-navy)", fontSize: "1rem" }}>Governs Every Send</h3>
              <p style={{ fontSize: "0.83rem", color: "var(--v2-slate)", lineHeight: 1.55, margin: 0 }}>
                HubSpot, Klaviyo, Mailchimp, Zapier &amp; Twilio check the list automatically before emailing or texting.
              </p>
            </div>
            <div className="v2-card" style={{ padding: 18, borderTop: "4px solid #f59e0b" }}>
              <span className="v2-pill gold" style={{ marginBottom: 8 }}>Step 4 · 1-Click Revoke</span>
              <h3 style={{ margin: "0 0 6px", color: "var(--v2-navy)", fontSize: "1rem" }}>Erases &amp; Proves It</h3>
              <p style={{ fontSize: "0.83rem", color: "var(--v2-slate)", lineHeight: 1.55, margin: 0 }}>
                Opt-outs erase stored emails, sync instantly via webhooks &amp; Solana L1, and generate Groth16 proofs.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== ALL 8 MERCHANT PLUGINS & CONNECTORS HUB ==================== */}
      <section id="plugin-hub" className="v2-band" style={{ background: "#eef4f5", borderTop: "1px solid rgba(13,50,71,0.08)", borderBottom: "1px solid rgba(13,50,71,0.08)" }}>
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: 16, marginBottom: 20 }}>
            <div>
              <h2 className="v2-section-h2" style={{ marginBottom: 6 }}>
                Install on Your Store, CMS &amp; Marketing Stack
              </h2>
              <p className="v2-section-lead" style={{ margin: 0, maxWidth: 720 }}>
                Full-featured plugins for <strong>Shopify</strong> and <strong>WordPress / WooCommerce</strong>,
                plus zero-dependency connectors for <strong>HubSpot</strong>, <strong>Klaviyo</strong>,{" "}
                <strong>Mailchimp</strong>, <strong>Zapier</strong>, <strong>SendGrid</strong>, and{" "}
                <strong>Twilio</strong>. Click any platform to inspect setup or download directly.
              </p>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <a
                href="/downloads/ftdp-wordpress-plugin-v2.1.1.zip"
                download="ftdp-wordpress-plugin-v2.1.1.zip"
                className="v2-btn v2-btn-primary v2-btn-sm"
                style={{ textDecoration: "none" }}
              >
                ↓ WordPress v2.1.1 .zip
              </a>
              <a
                href="/downloads/ftdp-shopify-app-v2.1.0.zip"
                download="ftdp-shopify-app-v2.1.0.zip"
                className="v2-btn v2-btn-primary v2-btn-sm"
                style={{ textDecoration: "none" }}
              >
                ↓ Shopify v2.1.0 .zip
              </a>
              <a
                href="/downloads/ftdp-marketing-connectors-v2.1.0.zip"
                download="ftdp-marketing-connectors-v2.1.0.zip"
                className="v2-btn v2-btn-outline v2-btn-sm"
                style={{ textDecoration: "none" }}
              >
                ↓ All 6 Connectors v2.1.0 .zip
              </a>
            </div>
          </div>

          {/* 8 Visual Plugin Cards with Brand Logos & Direct CTAs */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12, marginBottom: 20 }}>
            {pluginOrder.map((id) => {
              const p = pluginConfigs[id];
              const isSelected = activePlugin === id;
              return (
                <article
                  key={id}
                  aria-label={`${p.name} integration`}
                  style={{
                    textAlign: "left",
                    padding: "16px",
                    borderRadius: 14,
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                    border: isSelected ? "2px solid #0d3247" : "1px solid rgba(13,50,71,0.15)",
                    background: isSelected ? "#0d3247" : "#ffffff",
                    color: isSelected ? "#ffffff" : "#0d3247",
                    boxShadow: isSelected ? "0 12px 28px rgba(13,50,71,0.22)" : "0 2px 6px rgba(13,50,71,0.04)",
                    transition: "transform 0.12s ease, box-shadow 0.12s ease",
                  }}
                >
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setActivePlugin(id)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      width: "100%",
                      background: "transparent",
                      border: 0,
                      padding: 0,
                      color: "inherit",
                      font: "inherit",
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <PluginLogo id={id} size={36} />
                    <span style={{ minWidth: 0, display: "block" }}>
                      <span style={{ display: "block", fontSize: "1.02rem", fontWeight: 800, lineHeight: 1.15 }}>{p.name}</span>
                      <span style={{ display: "block", fontSize: "0.72rem", opacity: isSelected ? 0.85 : 0.68 }}>{p.badge}</span>
                    </span>
                  </button>
                  <div
                    style={{
                      marginTop: "auto",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <a
                      href={p.downloadUrl}
                      download={p.downloadFilename}
                      onClick={() => setActivePlugin(id)}
                      style={{
                        fontSize: "0.74rem",
                        fontWeight: 700,
                        color: isSelected ? "#fde68a" : "#0d7377",
                        textDecoration: "underline",
                        textUnderlineOffset: 2,
                      }}
                    >
                      ↓ {p.ctaLabel}
                    </a>
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      aria-label={isSelected ? `${p.name} details shown` : `View ${p.name} setup details`}
                      onClick={() => setActivePlugin(id)}
                      style={{
                        background: "transparent",
                        border: 0,
                        padding: 0,
                        font: "inherit",
                        fontSize: "0.74rem",
                        fontWeight: 700,
                        color: isSelected ? "#fde68a" : "#0d7377",
                        cursor: "pointer",
                      }}
                    >
                      {isSelected ? "Active" : "Details →"}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {/* Active Plugin Detail Panel */}
          <div className="v2-card" style={{ padding: 26 }}>
            <div className="v2-grid-2" style={{ gap: 24, alignItems: "start" }}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 10 }}>
                  <PluginLogo id={activePlugin} size={44} />
                  <div>
                    <h3 style={{ margin: 0, color: "var(--v2-navy)", fontSize: "1.35rem" }}>{activePluginInfo.name} Integration</h3>
                    <span className="v2-pill aqua" style={{ marginTop: 4 }}>{activePluginInfo.modeLabel}</span>
                  </div>
                </div>
                <p style={{ fontSize: "0.93rem", color: "var(--v2-slate)", lineHeight: 1.6, margin: "0 0 14px" }}>
                  {activePluginInfo.tagline}
                </p>
                <ol style={{ margin: "0 0 16px", paddingLeft: 20, display: "grid", gap: 8, fontSize: "0.87rem", color: "var(--v2-navy)", lineHeight: 1.55 }}>
                  {activePluginInfo.steps.map((s, idx) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ol>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
                  <a
                    href={activePluginInfo.downloadUrl}
                    download={activePluginInfo.downloadFilename}
                    className="v2-btn v2-btn-gold v2-btn-sm"
                    style={{ textDecoration: "none" }}
                  >
                    ↓ {activePluginInfo.ctaLabel}
                  </a>
                  <a
                    href={activePluginInfo.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="v2-btn v2-btn-outline v2-btn-sm"
                    style={{ textDecoration: "none" }}
                  >
                    View Source on GitHub ↗
                  </a>
                </div>
                <div style={{ fontSize: "0.78rem", color: "var(--v2-slate)", background: "#f2f7f8", padding: "10px 12px", borderRadius: 10 }}>
                  {activePluginInfo.webhookNote}
                </div>
              </div>
              <div style={{ display: "grid", gap: 12 }}>
                <div className="v2-code-card" style={{ margin: 0 }}>
                  <div className="v2-code-header">
                    <span>{activePluginInfo.endpointLabel}</span>
                    <button
                      type="button"
                      onClick={() => handleCopy(`${activePluginInfo.name} Endpoint`, activePluginInfo.pullUrl)}
                      style={{ background: "none", border: "none", color: "#8ee0d6", fontWeight: 700, cursor: "pointer", fontSize: "0.74rem" }}
                    >
                      Copy
                    </button>
                  </div>
                  <pre className="v2-code-pre" style={{ fontSize: "0.72rem" }}>{activePluginInfo.pullUrl}</pre>
                </div>
                <div className="v2-code-card" style={{ margin: 0 }}>
                  <div className="v2-code-header">
                    <span>{activePluginInfo.sampleTitle}</span>
                    <button
                      type="button"
                      onClick={() => handleCopy(`${activePluginInfo.name} Setup`, activePluginInfo.sampleCommand)}
                      style={{ background: "none", border: "none", color: "#8ee0d6", fontWeight: 700, cursor: "pointer", fontSize: "0.74rem" }}
                    >
                      Copy
                    </button>
                  </div>
                  <pre className="v2-code-pre" style={{ fontSize: "0.72rem" }}>{activePluginInfo.sampleCommand}</pre>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
        </>
      )}

      {/* ==================== INTERACTIVE STUDIO ==================== */}
      <section
        id="compliance-studio"
        className="v2-band v2-band-dark"
        style={embedded ? { borderRadius: 16, padding: "24px 0" } : undefined}
      >
        <div className="v2-container">
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: 16, marginBottom: 20 }}>
            <div>
              <h2 className="v2-section-h2" style={{ color: "#ffffff", marginBottom: 6 }}>
                Smart Contact Lists &amp; Exclusion Proof Studio
              </h2>
              <p style={{ color: "#c2dbe8", fontSize: "0.94rem", margin: 0, maxWidth: 680 }}>
                Test live GDPR/CCPA revocation exclusion without logging in, manage your site&apos;s
                auto-compliant SaaS contact feeds, or verify any public audit epoch hash.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {[
                { id: "simulator" as const, label: "Live Simulator" },
                { id: "studio" as const, label: "Contacts & Lists" },
                { id: "blind" as const, label: "Blind Campaigns" },
                { id: "manifest" as const, label: "Manifest & Deletion Certs" },
                { id: "webhooks" as const, label: "Webhooks" },
                ...(embedded ? [{ id: "billing" as const, label: "Billing & Plans" }] : []),
                { id: "verifier" as const, label: "Verifier" },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  style={{
                    padding: "8px 14px",
                    borderRadius: 999,
                    fontSize: "0.8rem",
                    fontWeight: 700,
                    cursor: "pointer",
                    border: activeTab === t.id ? "1px solid #68c7bd" : "1px solid rgba(255,255,255,0.22)",
                    background: activeTab === t.id ? "#68c7bd" : "rgba(255,255,255,0.06)",
                    color: activeTab === t.id ? "#061b29" : "#dceef7",
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {activeTab === "simulator" && (
            <div style={{ display: "grid", gap: 18 }}>
              <div className="v2-grid-2">
                <div className="v2-card-dark" style={{ padding: 20 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
                    <h3 style={{ color: "#ffffff", margin: 0, fontSize: "1.08rem" }}>
                      1. Timestamped Opt-Ins &amp; Instant Revocation
                    </h3>
                    <select
                      className="ftd-input"
                      aria-label="Simulator jurisdiction"
                      value={simJurisdiction}
                      onChange={(e) => setSimJurisdiction(e.target.value as "GDPR" | "CCPA" | "TCPA" | "EU_AI_ACT" | "GLOBAL")}
                      style={{ width: "auto" }}
                    >
                      <option value="GDPR">GDPR</option>
                      <option value="CCPA">CCPA</option>
                      <option value="TCPA">TCPA (SMS/Voice)</option>
                      <option value="EU_AI_ACT">EU AI Act</option>
                      <option value="GLOBAL">Global</option>
                    </select>
                  </div>

                  <form onSubmit={(e) => void handleAddSimOptIn(e)} style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 6 }}>
                    <input
                      className="ftd-input"
                      placeholder="synthetic-user@example.org"
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      style={{ flex: 2, minWidth: 180 }}
                    />
                    <input
                      className="ftd-input"
                      placeholder="Name"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      style={{ flex: 1, minWidth: 110 }}
                    />
                    <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm">
                      + Add Opt-In
                    </button>
                  </form>
                  <div style={{ fontSize: "0.72rem", color: "#9ec0d4", marginBottom: 12 }}>
                    Use synthetic values — hashed locally via SHA-256 in your browser; only pre-hashed <code>subjectHash</code> values are sent to <code>/v1/compliance/simulate</code>.
                  </div>

                  <div style={{ display: "grid", gap: 8 }}>
                    {simContacts.map((c) => (
                      <div
                        key={c.id}
                        style={{
                          padding: "10px 12px",
                          borderRadius: 10,
                          background: c.revoked ? "rgba(239,68,68,0.12)" : "rgba(16,185,129,0.1)",
                          border: c.revoked ? "1px solid rgba(248,113,113,0.35)" : "1px solid rgba(52,211,153,0.3)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 10,
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: "0.86rem", fontWeight: 700, color: c.revoked ? "#fca5a5" : "#86efac" }}>
                            {c.name} · {c.email} ({c.revoked ? "REVOKED / ERASED" : "ACTIVE OPT-IN"})
                          </div>
                          <div style={{ fontSize: "0.72rem", color: "#b6d4e4", fontFamily: "var(--v2-mono)" }}>
                            {c.consentTimestampIso} · {c.subjectHash.slice(0, 18)}...
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSimContacts((prev) =>
                              prev.map((row) => (row.id === c.id ? { ...row, revoked: !row.revoked } : row))
                            );
                            setSimProof(null);
                          }}
                          className="v2-btn v2-btn-glass v2-btn-sm"
                        >
                          {c.revoked ? "Restore" : "Revoke / Erase"}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="v2-card-dark" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 14 }}>
                  <div>
                    <h3 style={{ color: "#ffffff", margin: "0 0 6px", fontSize: "1.08rem" }}>
                      2. Auto-Compliant Smart Contact List Output
                    </h3>
                    <p style={{ fontSize: "0.82rem", color: "#9ec0d4", margin: 0 }}>
                      Revoked users vanish automatically — only contacts with active, timestamped
                      consent proofs feed HubSpot, Klaviyo, Mailchimp, or AI pipelines.
                    </p>
                  </div>

                  <div style={{ background: "rgba(2,16,25,0.65)", borderRadius: 10, padding: 12, border: "1px solid rgba(104,199,189,0.25)" }}>
                    <div style={{ fontSize: "0.74rem", fontWeight: 700, color: "#6ee7b7", marginBottom: 6 }}>
                      ACTIVE SAAS FEED: {activeSimContacts.length} allowed · {revokedSimContacts.length} excluded automatically
                    </div>
                    {activeSimContacts.length === 0 ? (
                      <div style={{ fontSize: "0.82rem", color: "#9ec0d4" }}>All contacts revoked — 0 contacts exported.</div>
                    ) : (
                      activeSimContacts.map((c) => (
                        <div key={c.id} style={{ fontSize: "0.78rem", color: "#e2f1f8", padding: "3px 0" }}>
                          ✓ <strong>{c.email}</strong> · proof <code>{c.consentProofHash.slice(0, 14)}...</code>
                        </div>
                      ))
                    )}
                  </div>

                  <button
                    type="button"
                    className="v2-btn v2-btn-gold"
                    onClick={() => void handleRunSimulatorProof()}
                    disabled={simProving}
                  >
                    {simProving ? "Generating BLS12-381 Groth16 Proof..." : "Generate Real BLS12-381 Exclusion Proof"}
                  </button>

                  {simProof && (
                    <div
                      style={{
                        padding: 12,
                        borderRadius: 10,
                        background: simProof.valid ? "rgba(5,150,105,0.16)" : "rgba(239,68,68,0.18)",
                        border: simProof.valid ? "1px solid rgba(52,211,153,0.45)" : "1px solid rgba(248,113,113,0.45)",
                        fontSize: "0.75rem",
                        color: "#e6f9ed",
                        fontFamily: "var(--v2-mono)",
                        display: "grid",
                        gap: 4,
                        wordBreak: "break-all",
                      }}
                    >
                      <div>
                        <strong>{simProof.valid ? "✓ VERIFIED" : "⚠ INVALID"}</strong> · {simProof.proofByteLength} B BLS12-381 Groth16 · piiFields={simProof.piiFields}
                      </div>
                      <div>active={simProof.statement.activeConsentedCount} · excluded={simProof.statement.revokedExcludedCount} · jurisdiction={simProof.statement.jurisdictions.join(",")}</div>
                      <div>consentRoot={simProof.statement.consentMerkleRoot.slice(0, 26)}...</div>
                      <div>revocationRoot={simProof.statement.revocationMerkleRoot.slice(0, 26)}...</div>
                      <div>claimDigest={simProof.claimDigest.slice(0, 26)}...</div>
                    </div>
                  )}
                </div>
              </div>

              <div className="v2-card-dark" style={{ padding: 20 }}>
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 12 }}>
                  <div>
                    <h3 style={{ color: "#ffffff", margin: "0 0 4px", fontSize: "1.05rem" }}>
                      3. Whitelist vs Blacklist Send-Gate &amp; TCPA Quiet-Hours Preview
                    </h3>
                    <p style={{ margin: 0, fontSize: "0.8rem", color: "#9ec0d4" }}>
                      <strong>Closed-Loop Whitelist</strong> only allows people with proof.{" "}
                      <strong>Open-Loop Blacklist</strong> sends to anyone except revoked or Solana Force-Revoked contacts.
                    </p>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                    <select
                      className="ftd-input"
                      aria-label="Send-gate mode"
                      value={gateMode}
                      onChange={(e) => setGateMode(e.target.value as "whitelist" | "blacklist")}
                      style={{ width: "auto" }}
                    >
                      <option value="whitelist">Closed-Loop Whitelist</option>
                      <option value="blacklist">Open-Loop Blacklist</option>
                    </select>
                    <select
                      className="ftd-input"
                      aria-label="Send-gate purpose"
                      value={gatePurpose}
                      onChange={(e) => setGatePurpose(e.target.value as "marketing_email" | "marketing_sms" | "voice_call")}
                      style={{ width: "auto" }}
                    >
                      <option value="marketing_email">Email</option>
                      <option value="marketing_sms">Marketing SMS (TCPA)</option>
                      <option value="voice_call">Voice Call (TCPA)</option>
                    </select>
                    {(gatePurpose === "marketing_sms" || gatePurpose === "voice_call") && (
                      <select
                        className="ftd-input"
                        aria-label="Recipient local hour"
                        value={gateHour}
                        onChange={(e) => setGateHour(Number(e.target.value))}
                        style={{ width: "auto" }}
                      >
                        <option value={14}>2:00 PM local (Allowed)</option>
                        <option value={22}>10:00 PM local (Quiet Hours)</option>
                        <option value={6}>6:00 AM local (Quiet Hours)</option>
                      </select>
                    )}
                  </div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8 }}>
                  {simGateResults.map(({ contact, decision, reason }) => (
                    <div
                      key={contact.id}
                      style={{
                        padding: "9px 12px",
                        borderRadius: 10,
                        background: decision === "allow" ? "rgba(16,185,129,0.12)" : "rgba(239,68,68,0.14)",
                        border: decision === "allow" ? "1px solid rgba(52,211,153,0.35)" : "1px solid rgba(248,113,113,0.35)",
                        fontSize: "0.78rem",
                        color: decision === "allow" ? "#86efac" : "#fca5a5",
                      }}
                    >
                      <strong>{decision === "allow" ? "ALLOW" : "BLOCK"}</strong> · {contact.name}
                      <div style={{ fontSize: "0.7rem", opacity: 0.85, fontFamily: "var(--v2-mono)" }}>{reason}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === "studio" && (
            <div className="v2-card-dark" style={{ padding: 22 }}>
              {!isSignedIn || !effectiveAuthJwt ? (
                <div style={{ textAlign: "center", padding: "24px 12px" }}>
                  <h3 style={{ color: "#ffffff", marginBottom: 8 }}>Sign In to Manage Your Smart Contact Lists</h3>
                  <p style={{ color: "#b8d5e4", fontSize: "0.9rem", maxWidth: 560, margin: "0 auto 16px" }}>
                    View decrypted owner-only contacts backed by AES-256-GCM envelopes, download
                    auto-compliant HubSpot/Klaviyo/Mailchimp/CSV feeds, and prove live regulatory audit epochs.
                  </p>
                  <button type="button" className="v2-btn v2-btn-gold" onClick={onSignIn}>
                    Sign In to Compliance Studio →
                  </button>
                </div>
              ) : myDeployments.length === 0 ? (
                <div style={{ color: "#c2dbe8", fontSize: "0.9rem" }}>
                  No website deployments linked to your account yet. Connect a website first to start capturing timestamped opt-ins.
                </div>
              ) : (
                <div style={{ display: "grid", gap: 16 }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between" }}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                      <select
                        className="ftd-input"
                        aria-label="Deployment for contacts and lists"
                        value={selectedDepId}
                        onChange={(e) => setSelectedDepId(e.target.value)}
                      >
                        {myDeployments.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name} ({d.id.slice(0, 10)}...)
                          </option>
                        ))}
                      </select>
                      <input
                        className="ftd-input"
                        placeholder="Filter list slug..."
                        value={listFilter}
                        onChange={(e) => setListFilter(e.target.value)}
                      />
                      <select
                        className="ftd-input"
                        aria-label="Filter contacts by purpose"
                        value={purposeFilter}
                        onChange={(e) => setPurposeFilter(e.target.value)}
                      >
                        <option value="">All purposes</option>
                        <option value="marketing_email">marketing_email</option>
                        <option value="transactional_sms">transactional_sms</option>
                        <option value="marketing_sms">marketing_sms</option>
                        <option value="voice_call">voice_call</option>
                        <option value="surveys">surveys</option>
                        <option value="analytics">analytics</option>
                        <option value="ai_training">ai_training</option>
                        <option value="product_updates">product_updates</option>
                        <option value="ad_personalization">ad_personalization</option>
                        <option value="data_union">data_union</option>
                      </select>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void fetchStudioData()} disabled={loadingStudio}>
                        {loadingStudio ? "Refreshing..." : "Refresh"}
                      </button>
                      <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={() => void handleProveLiveEpoch()} disabled={provingEpoch}>
                        {provingEpoch ? "Proving..." : "Prove Regulatory Audit Epoch"}
                      </button>
                    </div>
                  </div>

                  {overview && (
                    <div className="v2-grid-4">
                      <div style={{ background: "rgba(2,16,25,0.6)", padding: 14, borderRadius: 10 }}>
                        <div style={{ fontSize: "0.72rem", color: "#9ec0d4", textTransform: "uppercase" }}>Active Consents</div>
                        <div style={{ fontSize: "1.4rem", fontWeight: 800, color: "#6ee7b7" }}>{overview.totals.activeConsents}</div>
                      </div>
                      <div style={{ background: "rgba(2,16,25,0.6)", padding: 14, borderRadius: 10 }}>
                        <div style={{ fontSize: "0.72rem", color: "#9ec0d4", textTransform: "uppercase" }}>Revoked &amp; Erased</div>
                        <div style={{ fontSize: "1.4rem", fontWeight: 800, color: "#fca5a5" }}>{overview.totals.revokedConsents}</div>
                      </div>
                      <div style={{ background: "rgba(2,16,25,0.6)", padding: 14, borderRadius: 10 }}>
                        <div style={{ fontSize: "0.72rem", color: "#9ec0d4", textTransform: "uppercase" }}>Proved Audit Epochs</div>
                        <div style={{ fontSize: "1.4rem", fontWeight: 800, color: "#fde68a" }}>{overview.epochs.length}</div>
                      </div>
                      <div style={{ background: "rgba(2,16,25,0.6)", padding: 14, borderRadius: 10 }}>
                        <div style={{ fontSize: "0.72rem", color: "#9ec0d4", textTransform: "uppercase" }}>EU AI Act Ready</div>
                        <div style={{ fontSize: "1.4rem", fontWeight: 800, color: overview.readiness.euAiActReady ? "#6ee7b7" : "#fbbf24" }}>
                          {overview.readiness.euAiActReady ? "Yes ✓" : "Prove Epoch"}
                        </div>
                      </div>
                    </div>
                  )}

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    <button type="button" className="v2-btn v2-btn-primary v2-btn-sm" onClick={() => void handleExportContacts("csv")}>
                      Download CSV
                    </button>
                    <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void handleExportContacts("hubspot")}>
                      Export HubSpot JSON
                    </button>
                    <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void handleExportContacts("klaviyo")}>
                      Export Klaviyo JSON
                    </button>
                    <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void handleExportContacts("mailchimp")}>
                      Export Mailchimp JSON
                    </button>
                    <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void handleExportContacts("zapier")}>
                      Export Zapier JSON
                    </button>
                    <button type="button" className="v2-btn v2-btn-outline v2-btn-sm" style={{ color: "#fca5a5", borderColor: "rgba(248,113,113,0.45)" }} onClick={() => void handleExportContacts("suppression")}>
                      Export Suppression (Blacklist)
                    </button>
                  </div>

                  {/* 3-Step First-Run Setup Checklist */}
                  {contacts.length === 0 && (
                    <div
                      style={{
                        background: "rgba(15, 118, 110, 0.14)",
                        border: "1px solid rgba(104, 199, 189, 0.35)",
                        borderRadius: 12,
                        padding: 16,
                        display: "grid",
                        gap: 10,
                      }}
                    >
                      <div style={{ fontSize: "0.86rem", fontWeight: 700, color: "#9ae8df" }}>
                        Quick Setup Checklist (3 Steps to Live Smart Contacts)
                      </div>
                      <div style={{ display: "grid", gap: 8, fontSize: "0.82rem", color: "#dceef7" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                          <span><strong style={{ color: "#6ee7b7" }}>✓ 1.</strong> Website deployment connected ({myDeployments.find((d) => d.id === selectedDepId)?.name || selectedDepId})</span>
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                          <span><strong style={{ color: "#fde68a" }}>○ 2.</strong> Configure &amp; publish <code>/.well-known/ftdp-consent.json</code> + add snippet or plugin</span>
                          <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => setActiveTab("manifest")}>
                            Open Manifest Editor →
                          </button>
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                          <span><strong style={{ color: "#fde68a" }}>○ 3.</strong> Connect Zapier / HubSpot / Klaviyo webhook &amp; send a test ping</span>
                          <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => setActiveTab("webhooks")}>
                            Connect Webhook →
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {latestRevCert && (
                    <div
                      style={{
                        background: "rgba(5, 150, 105, 0.16)",
                        border: "1px solid #34d399",
                        borderRadius: 12,
                        padding: 14,
                        display: "grid",
                        gap: 6,
                        fontSize: "0.8rem",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                        <strong style={{ color: "#86efac" }}>
                          Live Deletion Certificate Created ({latestRevCert.certificateStatus.toUpperCase()})
                        </strong>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => handleCopy("Deletion Certificate URL", latestRevCert.url)}>
                            Copy URL
                          </button>
                          <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => setActiveTab("manifest")}>
                            View All Certificates →
                          </button>
                          <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => setLatestRevCert(null)}>
                            Dismiss
                          </button>
                        </div>
                      </div>
                      <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.73rem", color: "#d1fae5" }}>
                        <div>Proof: {latestRevCert.revocationProofHash.slice(0, 26)}...</div>
                        {latestRevCert.timeline.map((line, i) => (
                          <div key={i}>• {line}</div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
                    <input
                      className="ftd-input"
                      placeholder="Search email, name, hash, list, region..."
                      value={contactSearch}
                      onChange={(e) => {
                        setContactSearch(e.target.value);
                        setContactPage(1);
                      }}
                      style={{ flex: "1 1 240px", maxWidth: 380 }}
                    />
                    <span style={{ fontSize: "0.78rem", color: "#9ec0d4" }}>
                      {filteredContacts.length === 0
                        ? "0 contacts"
                        : `Showing ${(safeContactPage - 1) * PAGE_SIZE + 1}–${Math.min(safeContactPage * PAGE_SIZE, filteredContacts.length)} of ${filteredContacts.length}`}
                    </span>
                  </div>

                  <div style={{ display: "grid", gap: 8 }}>
                    {pagedContacts.length === 0 ? (
                      <div style={{ fontSize: "0.84rem", color: "#9ec0d4", padding: 14, borderRadius: 10, border: "1px dashed rgba(158,192,212,0.3)" }}>
                        {contacts.length === 0
                          ? <>No active opt-in contacts yet for this deployment. Add <code>data-ftdp-compliance-list</code> to any form or call <code>FTDP.recordOptIn()</code>.</>
                          : "No contacts match your search filter."}
                      </div>
                    ) : (
                      pagedContacts.map((c) => {
                        const rowLabel = c.email || c.subjectHash.slice(0, 18) + "...";
                        return (
                          <div
                            key={c.consentId}
                            style={{
                              background: "rgba(2,16,25,0.6)",
                              border: "1px solid rgba(104,199,189,0.22)",
                              borderRadius: 10,
                              padding: "10px 12px",
                              display: "flex",
                              justifyContent: "space-between",
                              flexWrap: "wrap",
                              alignItems: "center",
                              gap: 8,
                              fontSize: "0.8rem",
                            }}
                          >
                            <div>
                              <strong style={{ color: "#ffffff" }}>{rowLabel}</strong>
                              {c.name ? ` · ${c.name}` : ""} · <span style={{ color: "#9ae8df" }}>{c.listSlug}</span> · {c.jurisdiction}
                              <div style={{ fontSize: "0.72rem", color: "#9ec0d4" }}>
                                {c.consentTimestampIso} · {c.purposes.join(", ")} · policy {c.policyVersion}
                              </div>
                            </div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                              <button
                                type="button"
                                className="v2-btn v2-btn-glass v2-btn-sm"
                                onClick={() => handleCopy("Consent Proof Verify URL", c.verifyUrl)}
                              >
                                Copy Proof URL
                              </button>
                              <button
                                type="button"
                                className="v2-btn v2-btn-outline v2-btn-sm"
                                style={{ color: "#fca5a5", borderColor: "rgba(248,113,113,0.45)" }}
                                disabled={revokingHash === c.subjectHash}
                                onClick={() => void handleRevokeContact(c.subjectHash, rowLabel)}
                              >
                                {revokingHash === c.subjectHash ? "Revoking..." : "Revoke & Erase"}
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {totalContactPages > 1 && (
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="v2-btn v2-btn-glass v2-btn-sm"
                        disabled={safeContactPage <= 1}
                        onClick={() => setContactPage((p) => Math.max(1, p - 1))}
                      >
                        ← Previous
                      </button>
                      <span style={{ fontSize: "0.78rem", color: "#b8d5e4" }}>
                        Page {safeContactPage} of {totalContactPages}
                      </span>
                      <button
                        type="button"
                        className="v2-btn v2-btn-glass v2-btn-sm"
                        disabled={safeContactPage >= totalContactPages}
                        onClick={() => setContactPage((p) => Math.min(totalContactPages, p + 1))}
                      >
                        Next →
                      </button>
                    </div>
                  )}

                  {overview && overview.epochs.length > 0 && (
                    <div style={{ display: "grid", gap: 8 }}>
                      <div style={{ fontSize: "0.82rem", fontWeight: 700, color: "#fde68a" }}>Latest Regulatory Audit Epochs</div>
                      {overview.epochs.slice(0, 5).map((ep) => (
                        <div
                          key={ep.epochId}
                          style={{
                            background: "rgba(5,150,105,0.12)",
                            border: "1px solid rgba(52,211,153,0.3)",
                            borderRadius: 10,
                            padding: "10px 12px",
                            display: "flex",
                            justifyContent: "space-between",
                            flexWrap: "wrap",
                            alignItems: "center",
                            gap: 8,
                            fontSize: "0.78rem",
                          }}
                        >
                          <div>
                            <strong style={{ color: "#86efac" }}>{ep.epochId}</strong> · {ep.activeConsentedCount} active · {ep.revokedExcludedCount} excluded · {ep.proofByteLength} B Groth16
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                            <button
                              type="button"
                              className="v2-btn v2-btn-glass v2-btn-sm"
                              onClick={() => handleCopy("Epoch Verify URL", ep.verifyUrl)}
                            >
                              Copy Verify URL
                            </button>
                            {isSafeArweaveUrl(ep.arweaveUrl) && (
                              <a href={ep.arweaveUrl} target="_blank" rel="noopener noreferrer" className="v2-btn v2-btn-glass v2-btn-sm" style={{ textDecoration: "none" }}>
                                Arweave ↗
                              </a>
                            )}
                            {isSafeSolscanUrl(ep.solanaExplorerUrl) && (
                              <a href={ep.solanaExplorerUrl} target="_blank" rel="noopener noreferrer" className="v2-btn v2-btn-glass v2-btn-sm" style={{ textDecoration: "none" }}>
                                Solscan ↗
                              </a>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === "blind" && (
            <div className="v2-card-dark" style={{ padding: 22, display: "grid", gap: 16 }}>
              <div>
                <h3 style={{ color: "#ffffff", margin: "0 0 6px", fontSize: "1.15rem" }}>
                  Blind Email Relay &amp; Quiet OfferBox
                </h3>
                <p style={{ margin: 0, color: "#b8d5e4", fontSize: "0.9rem", lineHeight: 1.55, maxWidth: 740 }}>
                  Reach up to 1,000 opted-in people with a campaign, survey, or offer{" "}
                  <strong style={{ color: "#fde68a" }}>without ever seeing their email address or phone number</strong>.
                  Emails decrypt only in server memory for optional SMTP relay delivery — or drop quietly
                  inside the bottom-right <strong>Gift Box icon</strong> (Quiet OfferBox) in each user&apos;s Living History extension where they can read or dismiss anytime — while Opt-In Consent receipts live cleanly in <strong>Settings → Opt-In Consent</strong>.
                </p>
              </div>
              {relayProvider === "offerbox-only" && (
                <div
                  style={{
                    padding: "10px 14px",
                    borderRadius: 10,
                    background: "rgba(245, 158, 11, 0.14)",
                    border: "1px solid rgba(251, 191, 36, 0.45)",
                    color: "#fde68a",
                    fontSize: "0.82rem",
                    lineHeight: 1.5,
                  }}
                >
                  <strong>Email Relay Notice:</strong> Managed SMTP email sending is not configured on this node yet (set{" "}
                  <code>FTDP_BLIND_RELAY_FROM</code> + <code>RESEND_API_KEY</code> or <code>SENDGRID_API_KEY</code> in Railway).{" "}
                  <strong>Quiet OfferBox</strong> campaigns work live right now with zero email exposure.
                </div>
              )}
              {!isSignedIn || !effectiveAuthJwt || myDeployments.length === 0 ? (
                <div style={{ padding: "18px 14px", borderRadius: 12, background: "rgba(2,16,25,0.55)", border: "1px dashed rgba(104,199,189,0.35)" }}>
                  <p style={{ color: "#c8e0ed", fontSize: "0.88rem", margin: "0 0 12px" }}>
                    Sign in with a connected website deployment to dispatch a live zero-exposure Blind Email or OfferBox campaign.
                  </p>
                  {!isSignedIn && (
                    <button type="button" className="v2-btn v2-btn-gold v2-btn-sm" onClick={onSignIn}>
                      Sign In to Launch Blind Campaign →
                    </button>
                  )}
                </div>
              ) : (
                <form onSubmit={(e) => void handleSendBlindCampaign(e)} style={{ display: "grid", gap: 12 }}>
                  <div className="v2-grid-3" style={{ gap: 10 }}>
                    <select className="ftd-input" aria-label="Deployment for blind campaign" value={selectedDepId} onChange={(e) => setSelectedDepId(e.target.value)}>
                      {myDeployments.map((d) => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                      ))}
                    </select>
                    <select className="ftd-input" aria-label="Blind campaign type" value={blindKind} onChange={(e) => setBlindKind(e.target.value as "blind_email" | "offerbox" | "survey")}>
                      <option value="blind_email">Blind Email Relay</option>
                      <option value="offerbox">Quiet OfferBox Item</option>
                      <option value="survey">Opted-In Survey</option>
                    </select>
                    <select className="ftd-input" aria-label="Blind campaign consent purpose" value={blindPurpose} onChange={(e) => setBlindPurpose(e.target.value)}>
                      <option value="marketing_email">marketing_email</option>
                      <option value="surveys">surveys</option>
                      <option value="product_updates">product_updates</option>
                    </select>
                  </div>
                  <div className="v2-grid-2" style={{ gap: 10 }}>
                    <input
                      className="ftd-input"
                      placeholder="Sender / Brand name (e.g. Acme Outdoor)"
                      value={blindSponsor}
                      onChange={(e) => setBlindSponsor(e.target.value)}
                    />
                    <input
                      className="ftd-input"
                      placeholder="Optional list slug (leave blank for all active)"
                      value={blindListSlug}
                      onChange={(e) => setBlindListSlug(e.target.value)}
                    />
                  </div>
                  <input
                    className="ftd-input"
                    placeholder="Subject line (no personal info allowed)"
                    value={blindSubject}
                    onChange={(e) => setBlindSubject(e.target.value)}
                  />
                  <textarea
                    className="ftd-input"
                    rows={3}
                    placeholder="Message body (zero raw PII — automatically firewall checked)"
                    value={blindBody}
                    onChange={(e) => setBlindBody(e.target.value)}
                  />
                  <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                    <button type="submit" className="v2-btn v2-btn-gold" disabled={blindSending}>
                      {blindSending ? "Dispatching..." : "Send Blind Campaign (0 Emails Exposed)"}
                    </button>
                    {blindResult && (
                      <span style={{ fontSize: "0.82rem", color: "#86efac", fontFamily: "var(--v2-mono)" }}>
                        ✓ {blindResult.campaignId} · {blindResult.recipientCount} matched · {blindResult.deliveredViaRelay} relayed · emailsExposed={blindResult.emailsExposedToSender}
                      </span>
                    )}
                  </div>
                </form>
              )}

              {isSignedIn && effectiveAuthJwt && myDeployments.length > 0 && (
                <div style={{ display: "grid", gap: 8, paddingTop: 10, borderTop: "1px solid rgba(104,199,189,0.2)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <div style={{ fontSize: "0.85rem", fontWeight: 700, color: "#fde68a" }}>
                      Sent Blind Campaigns History ({blindHistory.length})
                    </div>
                    <button type="button" className="v2-btn v2-btn-glass v2-btn-sm" onClick={() => void fetchBlindHistory()} disabled={loadingBlindHistory}>
                      {loadingBlindHistory ? "Refreshing..." : "Refresh"}
                    </button>
                  </div>
                  {blindHistory.length === 0 ? (
                    <div style={{ fontSize: "0.8rem", color: "#9ec0d4" }}>
                      No campaigns sent yet for this site.
                    </div>
                  ) : (
                    blindHistory.slice(0, 20).map((camp) => (
                      <div
                        key={camp.campaignId}
                        style={{
                          background: "rgba(2,16,25,0.6)",
                          border: "1px solid rgba(104,199,189,0.2)",
                          borderRadius: 10,
                          padding: "10px 12px",
                          display: "flex",
                          justifyContent: "space-between",
                          flexWrap: "wrap",
                          gap: 8,
                          fontSize: "0.78rem",
                        }}
                      >
                        <div>
                          <strong style={{ color: "#ffffff" }}>{camp.subject}</strong>{" "}
                          <span style={{ color: "#8ee0d6" }}>({camp.kind})</span> · {camp.sponsorName}
                          <div style={{ fontSize: "0.71rem", color: "#9ec0d4" }}>
                            <code>{camp.campaignId}</code> · {camp.purpose}
                            {camp.createdAtIso ? ` · ${new Date(camp.createdAtIso).toLocaleString()}` : ""}
                          </div>
                        </div>
                        <div style={{ fontFamily: "var(--v2-mono)", fontSize: "0.73rem", color: "#86efac" }}>
                          {camp.recipientCount} matched · {camp.deliveredViaRelay} relayed · 0 exposed
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === "manifest" && (
            <ComplianceManifestPanel
              apiBase={apiBase}
              allowCustomOriginJwt={allowCustomOriginJwt}
              isSignedIn={isSignedIn}
              authJwt={effectiveAuthJwt}
              selectedDepId={selectedDepId}
              deployments={myDeployments.map((d) => ({ id: d.id, name: d.name }))}
              onSelectDeployment={setSelectedDepId}
              onSignIn={onSignIn}
              onCopy={handleCopy}
              notify={notify}
              refreshToken={certRefreshToken}
            />
          )}

          {activeTab === "webhooks" && (
            <ComplianceWebhooksPanel
              apiBase={apiBase}
              allowCustomOriginJwt={allowCustomOriginJwt}
              isSignedIn={isSignedIn}
              authJwt={effectiveAuthJwt}
              selectedDepId={selectedDepId}
              deployments={myDeployments.map((d) => ({ id: d.id, name: d.name }))}
              onSelectDeployment={setSelectedDepId}
              onSignIn={onSignIn}
              onCopy={handleCopy}
              notify={notify}
            />
          )}

          {activeTab === "billing" && (
            <div className="v2-card" style={{ padding: 22, background: "#f8fafc" }}>
              {billingPanel}
            </div>
          )}

          {activeTab === "verifier" && (
            <div className="v2-card-dark" style={{ padding: 22, display: "grid", gap: 14 }}>
              <h3 style={{ color: "#ffffff", margin: 0, fontSize: "1.1rem" }}>
                Public Regulator &amp; Auditor Verification Portal (0 Bytes PII)
              </h3>
              <form onSubmit={(e) => void handlePublicVerify(e)} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <select
                  className="ftd-input"
                  aria-label="Verification lookup mode"
                  value={verifyMode}
                  onChange={(e) => setVerifyMode(e.target.value as "proof" | "certificate")}
                  style={{ width: "auto" }}
                >
                  <option value="proof">Consent Proof / Epoch</option>
                  <option value="certificate">Deletion Certificate</option>
                </select>
                <input
                  className="ftd-input"
                  placeholder={verifyMode === "certificate" ? "Enter revocationProofHash (0x...)" : "Enter epochId (cmp_...) or consentProofHash (0x...)"}
                  value={verifyQuery}
                  onChange={(e) => setVerifyQuery(e.target.value)}
                  style={{ flex: 1, minWidth: 260 }}
                />
                <button type="submit" className="v2-btn v2-btn-gold v2-btn-sm" disabled={verifyLoading}>
                  {verifyLoading ? "Verifying..." : "Verify Live"}
                </button>
              </form>
              {verifyError && (
                <div style={{ padding: 12, borderRadius: 10, background: "rgba(239,68,68,0.18)", color: "#fca5a5", fontSize: "0.84rem" }}>
                  {verifyError}
                </div>
              )}
              {verifyResult && (
                <pre
                  style={{
                    margin: 0,
                    padding: 14,
                    borderRadius: 10,
                    background: "rgba(0,0,0,0.45)",
                    color: "#86efac",
                    fontSize: "0.76rem",
                    overflowX: "auto",
                  }}
                >
                  {JSON.stringify(verifyResult, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      </section>

      {!embedded && (
        <>
      {/* ==================== POST-SSL STANDARDS & FREE "LET'S ENCRYPT" TIER ==================== */}
      <section className="v2-band" style={{ background: "#f2f7f8", borderTop: "1px solid rgba(13,50,71,0.08)" }}>
        <div className="v2-container">
          <div className="v2-grid-2" style={{ gap: 20, marginBottom: 28, alignItems: "start" }}>
            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill aqua" style={{ marginBottom: 8 }}>Second Padlock Standard</span>
              <h3 style={{ margin: "0 0 8px", color: "var(--v2-navy)", fontSize: "1.2rem" }}>
                Domain Consent Manifest (<code>/.well-known/ftdp-consent.json</code>)
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", lineHeight: 1.55, margin: "0 0 12px" }}>
                Just like TLS certificates bind a domain to a key, publishing this JSON lets Living History
                light up the calm <strong>🔒 Verified Permission</strong> padlock before a visitor submits a form.
              </p>
              <form onSubmit={(e) => void handleVerifyManifest(e)} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                <input
                  className="ftd-input"
                  value={manifestDomain}
                  onChange={(e) => setManifestDomain(e.target.value)}
                  placeholder="fairtradedata.org"
                  style={{ flex: 1, minWidth: 180, background: "#f8fafc", color: "#0d3247", borderColor: "#cbd5e1" }}
                />
                <button type="submit" className="v2-btn v2-btn-primary v2-btn-sm" disabled={manifestChecking}>
                  {manifestChecking ? "Checking..." : "Check Domain Padlock"}
                </button>
              </form>
              {manifestResult && (
                <div
                  style={{
                    padding: 10,
                    borderRadius: 10,
                    fontSize: "0.78rem",
                    background: manifestResult.valid ? "#ecfdf5" : "#fef2f2",
                    border: manifestResult.valid ? "1px solid #6ee7b7" : "1px solid #fca5a5",
                    color: manifestResult.valid ? "#065f46" : "#991b1b",
                  }}
                >
                  {manifestResult.valid ? (
                    <>
                      <strong>🔒 Verified Permission</strong> · {String(manifestResult.domain)} · policy{" "}
                      <code>{String(manifestResult.policyVersion)}</code> · {String(manifestResult.subProcessorCount)} sub-processors declared
                    </>
                  ) : (
                    <>Not verified: {String(manifestResult.reason || "Manifest missing")}</>
                  )}
                </div>
              )}
              <div style={{ marginTop: 10, fontSize: "0.76rem", display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                <a
                  href="/.well-known/ftdp-consent.json"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: "#0d7377", fontWeight: 700 }}
                >
                  View live fairtradedata.org/.well-known/ftdp-consent.json ↗
                </a>
                <span style={{ color: "var(--v2-slate)" }}>
                  Declares all 5 regions (GDPR, CCPA, TCPA, EU AI Act, Global) + <code>legalText</code> endpoint
                </span>
              </div>
              <div
                style={{
                  marginTop: 12,
                  paddingTop: 10,
                  borderTop: "1px solid rgba(13,50,71,0.08)",
                  fontSize: "0.76rem",
                  color: "var(--v2-slate)",
                  lineHeight: 1.5,
                }}
              >
                <strong style={{ color: "var(--v2-navy)" }}>Isolated Epoch Anchoring &amp; Auto-Region Plugins:</strong>{" "}
                Every compliance audit epoch publishes its own dedicated zero-PII Arweave Turbo receipt, revocation root,
                and Solana Memo v2 anchor (never overwriting Data Union anchors) and replicates across federated DefraDB
                peers. WordPress &amp; Shopify plugins auto-tag visitor jurisdiction (<code>AUTO</code>) from CDN headers,
                billing/customer address, and browser locale out of the box.
              </div>
            </div>

            <div className="v2-card" style={{ padding: 22 }}>
              <span className="v2-pill gold" style={{ marginBottom: 8 }}>HTTP / SMTP Headers &amp; Deletion Certs</span>
              <h3 style={{ margin: "0 0 8px", color: "var(--v2-navy)", fontSize: "1.2rem" }}>
                Verify Permission in One Header Check
              </h3>
              <p style={{ fontSize: "0.86rem", color: "var(--v2-slate)", lineHeight: 1.55, margin: "0 0 12px" }}>
                Every FTDP webhook, SendGrid email, and outbound API reply attaches machine-readable headers
                so receivers never have to trust PDF policies. And every opt-out produces a signed
                <strong> Chain-of-Custody Deletion Certificate</strong> tracking sub-processor ack times.
              </p>
              <pre className="v2-code-pre" style={{ background: "#061b29", color: "#9ae8df", borderRadius: 10, padding: 12, margin: 0, fontSize: "0.74rem" }}>{`X-FTDP-Consent-Proof: 0x4f90c2a8...
X-FTDP-Receipt: cns_9a81bc20...
X-FTDP-Manifest: 0x8a3f9d2c...

// Deletion Certificate timeline:
// HubSpot acked at T+2s
// Klaviyo acked at T+3s
// Groth16 excluded in epoch cmp_...`}</pre>
            </div>
          </div>

          {embedded && activeTab !== "billing" && billingPanel}

          {/* Regional Legal Consent Wording Snapshot Viewer */}
          <div className="v2-card" style={{ padding: 22 }}>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 14 }}>
              <div>
                <span className="v2-pill aqua" style={{ marginBottom: 6 }}>Versioned Legal Wording · v2026-04-v1</span>
                <h3 style={{ margin: 0, color: "var(--v2-navy)", fontSize: "1.2rem" }}>
                  Exact Regional Consent Language Saved With Every Timestamp
                </h3>
                <p style={{ margin: "4px 0 0", fontSize: "0.85rem", color: "var(--v2-slate)" }}>
                  Auto-tagged by visitor region (CDN edge headers + browser locale). Both the exact{" "}
                  <strong>opt-in</strong> and <strong>opt-out</strong> words — and their SHA-256 hashes — are
                  bound to the receipt, replicated zero-PII across federated DefraDB nodes, and anchored on Arweave/Solana per audit epoch.
                  {detectedJurLabel ? ` Active detection: ${detectedJurLabel}.` : ""}
                </p>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {(["GDPR", "CCPA", "TCPA", "EU_AI_ACT", "GLOBAL"] as const).map((j) => (
                  <button
                    key={j}
                    type="button"
                    onClick={() => setSelectedLegalJur(j)}
                    className={selectedLegalJur === j ? "v2-btn v2-btn-primary v2-btn-sm" : "v2-btn v2-btn-outline v2-btn-sm"}
                  >
                    {j.replace("_", " ")}
                  </button>
                ))}
              </div>
            </div>
            {(() => {
              const tpl = legalTemplates.find((t) => t.jurisdiction === selectedLegalJur);
              if (!tpl) {
                return (
                  <div style={{ fontSize: "0.82rem", color: "var(--v2-slate)" }}>
                    Loading live regional disclosure templates from <code>/v1/compliance/legal-text</code>...
                  </div>
                );
              }
              return (
                <div className="v2-grid-2" style={{ gap: 14 }}>
                  <div style={{ background: "#f0fdf4", border: "1px solid #86efac", borderRadius: 12, padding: 14 }}>
                    <div style={{ fontSize: "0.74rem", fontWeight: 800, color: "#065f46", marginBottom: 6 }}>
                      OPT-IN DISCLOSURE · {tpl.regionLabel}
                    </div>
                    <p style={{ margin: "0 0 8px", fontSize: "0.83rem", color: "#064e3b", lineHeight: 1.55 }}>{tpl.optInText}</p>
                    <div style={{ fontSize: "0.7rem", color: "#047857", fontFamily: "var(--v2-mono)" }}>
                      sha256: {tpl.optInTextHash.slice(0, 28)}...
                    </div>
                  </div>
                  <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 12, padding: 14 }}>
                    <div style={{ fontSize: "0.74rem", fontWeight: 800, color: "#991b1b", marginBottom: 6 }}>
                      OPT-OUT / ERASURE CONFIRMATION · {tpl.version}
                    </div>
                    <p style={{ margin: "0 0 8px", fontSize: "0.83rem", color: "#7f1d1d", lineHeight: 1.55 }}>{tpl.optOutText}</p>
                    <div style={{ fontSize: "0.7rem", color: "#b91c1c", fontFamily: "var(--v2-mono)" }}>
                      sha256: {tpl.optOutTextHash.slice(0, 28)}...
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      </section>

      {/* ==================== SNIPPET v1.8.0 INTEGRATION ==================== */}
      <section className="v2-band v2-band-cream">
        <div className="v2-container">
          <h2 className="v2-section-h2" style={{ marginBottom: 8 }}>
            Auto-Compliant Smart Contact Lists in 3 Lines of HTML
          </h2>
          <p className="v2-section-lead">
            Add <code>data-ftdp-compliance-list</code> to any newsletter, waitlist, or checkout form —
            or call <code>FTDP.recordOptIn()</code> &amp; <code>FTDP.checkSendGate()</code> directly — and feed
            HubSpot, Klaviyo, Mailchimp, Zapier, SendGrid, or Twilio strictly allowed contacts.
          </p>

          <div className="v2-grid-2" style={{ marginBottom: 16 }}>
            <div className="v2-code-card" style={{ margin: 0 }}>
              <div className="v2-code-header">
                <span>1. Declarative HTML Form (Zero Extra JS)</span>
                <button
                  type="button"
                  onClick={() => handleCopy("HTML Compliance Form", declarativeHtmlSnippet)}
                  style={{ background: "none", border: "none", color: "#8ee0d6", fontWeight: 700, cursor: "pointer", fontSize: "0.74rem" }}
                >
                  Copy
                </button>
              </div>
              <pre className="v2-code-pre">{declarativeHtmlSnippet}</pre>
            </div>

            <div className="v2-code-card" style={{ margin: 0 }}>
              <div className="v2-code-header">
                <span>2. Programmatic JS API (v1.8.0)</span>
                <button
                  type="button"
                  onClick={() => handleCopy("FTDP v1.8.0 JS API", jsApiSnippet)}
                  style={{ background: "none", border: "none", color: "#8ee0d6", fontWeight: 700, cursor: "pointer", fontSize: "0.74rem" }}
                >
                  Copy
                </button>
              </div>
              <pre className="v2-code-pre">{jsApiSnippet}</pre>
            </div>
          </div>

          <div className="v2-code-card" style={{ margin: 0 }}>
            <div className="v2-code-header">
              <span>3. Feed SaaS CRM &amp; AI Pipelines (Auto-Compliant Smart Contact List Pull)</span>
              <button
                type="button"
                onClick={() => handleCopy("Smart Contact List cURL", saasPullSnippet)}
                style={{ background: "none", border: "none", color: "#8ee0d6", fontWeight: 700, cursor: "pointer", fontSize: "0.74rem" }}
              >
                Copy
              </button>
            </div>
            <pre className="v2-code-pre">{saasPullSnippet}</pre>
          </div>
        </div>
      </section>
        </>
      )}
    </Wrapper>
  );
}
