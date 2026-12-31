import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ethers } from "ethers";
import { DEMO_DEPLOYMENTS, DEMO_UNIONS } from "./demoData";
import { createFtdpApi, isDefaultNodeOrigin, isSafeNodeBaseUrl } from "./lib/api";
import {
  computeFlagMask,
  DEFAULT_NODE_URL,
  GITHUB_URL,
  STANDARD_CONSENT_FLAGS,
} from "./lib/constants";
import { normalizeDomainInput, slugify, truncateAddress } from "./lib/format";
import { SNIPPET_VERSION } from "./lib/snippet";
import {
  AutoCaptureConfig,
  ConsentFlagDefinition,
  DataUnion,
  Deployment,
  DomainRecord,
  UsdcPayoutRail,
  ViewMode,
} from "./lib/types";
import { LearnPages, LearnTopic } from "./components/LearnPages";
import { DeveloperHub } from "./components/DeveloperHub";
import { OnboardWizard } from "./components/OnboardWizard";
import { PublisherDashboard } from "./components/PublisherDashboard";
import { LegalPages, LegalTopic } from "./components/LegalPages";
import { useFtdpAuth } from "./components/PrivyAuthProvider";
import { Navbar } from "./components/Navbar";
import { Footer } from "./components/Footer";
import { LandingPage } from "./components/LandingPage";
import { DataUnionsPage, type DataUnionsSection } from "./components/DataUnionsPage";
import { DataFeedsPricingPage } from "./components/DataFeedsPricingPage";
import { DataUnionCheckoutPage, type CheckoutTier } from "./components/DataUnionCheckoutPage";
import { UseCasesPage } from "./components/UseCasesPage";
import { LivingHistoryPage } from "./components/LivingHistoryPage";
import { PrivateUnionsPage } from "./components/PrivateUnionsPage";
import { CleanRoomsPage } from "./components/CleanRoomsPage";
import { ComplianceProofsPage } from "./components/ComplianceProofsPage";
import { AntiReconstructionPage } from "./components/AntiReconstructionPage";

function pushRoute(route: string) {
  if (typeof window === "undefined") return;
  const trimmed = route.replace(/^[/#]+/, "");
  const target = trimmed ? `/${trimmed}` : "/";
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (current !== target) {
    window.history.pushState(null, "", target);
  }
}

export default function App() {
  const [view, setView] = useState<ViewMode>("home");
  const [learnTopic, setLearnTopic] = useState<LearnTopic>("how-it-works");
  const [legalTopic, setLegalTopic] = useState<LegalTopic>("privacy");
  const [dataUnionsSection, setDataUnionsSection] = useState<DataUnionsSection>("unions");
  const [checkoutTarget, setCheckoutTarget] = useState<{ unionId?: string; tier: CheckoutTier }>({ tier: "30d" });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError?: boolean } | null>(null);

  // Live node, Privy & dual-USDC wallet state
  const privyAuth = useFtdpAuth();
  const [nodeUrl, setNodeUrlState] = useState(DEFAULT_NODE_URL);
  const [allowCustomOriginJwt, setAllowCustomOriginJwt] = useState(false);
  const [nodeOnline, setNodeOnline] = useState(false);
  const [defradbConnected, setDefradbConnected] = useState(false);
  const [solanaWallet, setSolanaWallet] = useState("");
  const [evmWallet, setEvmWallet] = useState("");
  const [authJwt, setAuthJwt] = useState("");
  const authJwtRef = useRef("");
  authJwtRef.current = authJwt;

  const [deployments, setDeployments] = useState<Deployment[]>(DEMO_DEPLOYMENTS);
  const [deploymentsLoaded, setDeploymentsLoaded] = useState(false);
  const [mySiteIds, setMySiteIds] = useState<string[]>([]);
  const [wizardSessionKey, setWizardSessionKey] = useState(0);
  const [unions, setUnions] = useState<DataUnion[]>(DEMO_UNIONS);

  // Developer Hub & Website Onboarding state
  const [selectedDepId, setSelectedDepId] = useState<string>(DEMO_DEPLOYMENTS[0].id);
  const [flagBits, setFlagBits] = useState<number[]>([0, 1, 2]);
  const [merkleRoot, setMerkleRoot] = useState<string>("Connect ftdp-node for live committed root");
  const [eventTopic, setEventTopic] = useState<string>("fair-trade-data");
  const [domainInput, setDomainInput] = useState<string>("your-site.com");
  const [domains, setDomains] = useState<DomainRecord[]>([]);
  const [activeDomain, setActiveDomain] = useState<DomainRecord | null>(null);
  const [autoCapture, setAutoCapture] = useState<AutoCaptureConfig>({
    pageViews: true,
    forms: true,
    clicks: true,
    cookies: true,
    scrollDepth: true,
  });
  const [meterResult, setMeterResult] = useState<Record<string, unknown> | null>(null);

  const api = useMemo(
    () => createFtdpApi(nodeUrl, () => authJwtRef.current, { allowCustomOriginJwt }),
    [nodeUrl, allowCustomOriginJwt]
  );

  const notify = useCallback((text: string, isError = false) => {
    setStatusMsg({ text, isError });
  }, []);

  const setNodeUrl = useCallback(
    (next: string) => {
      setNodeUrlState(next);
      setAllowCustomOriginJwt(false);
      if (next.trim() && !isSafeNodeBaseUrl(next)) {
        notify(
          "Custom node URL must use https:// (http:// is allowed only for localhost/127.0.0.1). Requests are blocked until valid.",
          true
        );
      } else if (next.trim() && !isDefaultNodeOrigin(next) && authJwtRef.current) {
        notify(
          "Custom node origin detected — Bearer JWT is withheld by default for security.",
          false
        );
      }
    },
    [notify]
  );

  // Auto-dismiss status toasts
  useEffect(() => {
    if (!statusMsg) return;
    const timer = window.setTimeout(
      () => setStatusMsg(null),
      statusMsg.isError ? 8000 : 5500
    );
    return () => window.clearTimeout(timer);
  }, [statusMsg]);

  // Clear stale metering output whenever selected deployment changes
  useEffect(() => {
    setMeterResult(null);
  }, [selectedDepId]);

  function goHome() {
    setView("home");
    setMobileMenuOpen(false);
    pushRoute("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openLearn(topic: LearnTopic) {
    setLearnTopic(topic);
    setView("learn");
    setMobileMenuOpen(false);
    pushRoute(topic === "roadmap" ? "roadmap" : topic === "data-unions" ? "data-unions-guide" : topic);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openDataUnions() {
    setView("data-unions");
    setMobileMenuOpen(false);
    pushRoute("data-unions");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openDataFeedsPricing() {
    setView("data-feeds-pricing");
    setMobileMenuOpen(false);
    pushRoute("data-feeds-pricing");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openOnboard() {
    setWizardSessionKey((k) => k + 1);
    setView("onboard");
    setMobileMenuOpen(false);
    pushRoute("onboard");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openDashboard(targetDepId?: string) {
    if (targetDepId) setSelectedDepId(targetDepId);
    setView("dashboard");
    setMobileMenuOpen(false);
    pushRoute("dashboard");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openLegal(topic: LegalTopic) {
    setLegalTopic(topic);
    setView("legal");
    setMobileMenuOpen(false);
    pushRoute(topic);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openDevelopers() {
    setView("developers");
    setMobileMenuOpen(false);
    pushRoute("developers");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openUnionCheckout(unionId: string, tier: CheckoutTier = "30d") {
    setCheckoutTarget({ unionId, tier });
    setView("union-checkout");
    setMobileMenuOpen(false);
    const params = new URLSearchParams({ union: unionId, tier });
    pushRoute(`union-checkout?${params.toString()}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openDataUnionsSection(section: DataUnionsSection = "unions") {
    setDataUnionsSection(section);
    setView("data-unions");
    setMobileMenuOpen(false);
    pushRoute(section === "passes" ? "data-unions?tab=passes" : "data-unions");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openUseCases() {
    setView("use-cases");
    setMobileMenuOpen(false);
    pushRoute("use-cases");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openLivingHistory() {
    setView("living-history");
    setMobileMenuOpen(false);
    pushRoute("living-history");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openPrivateUnions() {
    setView("private-unions");
    setMobileMenuOpen(false);
    pushRoute("private-unions");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openCleanRooms() {
    setView("clean-rooms");
    setMobileMenuOpen(false);
    pushRoute("clean-rooms");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openComplianceProofs() {
    setView("compliance");
    setMobileMenuOpen(false);
    pushRoute("compliance");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openAntiReconstruction() {
    setView("anti-reconstruction");
    setMobileMenuOpen(false);
    pushRoute("data-attacks");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // Bidirectional clean pathname + ?query + legacy #hash backward compatibility + Back/Forward sync
  useEffect(() => {
    const syncRoute = () => {
      const searchParams = new URLSearchParams(window.location.search);
      const qView = searchParams.get("view")?.toLowerCase() || "";
      const cleanPath = (window.location.pathname || "/").replace(/^\/+|\/+$/g, "").toLowerCase();
      const rawHash = (window.location.hash || "").replace(/^#/, "");
      const [hashPathRaw, hashQueryRaw] = rawHash.split("?");
      const hashPath = (hashPathRaw || "").toLowerCase();
      const hashParams = new URLSearchParams(hashQueryRaw || "");

      const isKnownLegacyHashRoute =
        !cleanPath &&
        Boolean(hashPath) &&
        hashPath !== "fair-trade-data-passport" &&
        hashPath !== "talk-to-your-data-unions" &&
        hashPath !== "contact" &&
        !hashPath.startsWith("lnp-");

      const h = cleanPath || (isKnownLegacyHashRoute ? hashPath : "") || qView;
      const routeParams = isKnownLegacyHashRoute ? hashParams : searchParams;

      if (isKnownLegacyHashRoute) {
        const qs = hashQueryRaw ? `?${hashQueryRaw}` : window.location.search || "";
        const upgraded = hashPath === "home" ? "/" : `/${hashPath}${qs}`;
        window.history.replaceState(null, "", upgraded);
      }

      if (!h || h === "home") {
        setView("home");
      } else if (
        h === "data-feeds-pricing" ||
        h === "feeds-pricing" ||
        h === "feed-pricing" ||
        h === "data-pricing"
      ) {
        setView("data-feeds-pricing");
      } else if (h === "union-checkout" || h === "checkout" || h === "subscribe") {
        const rawTier = (routeParams.get("tier") || "30d").toLowerCase();
        const tier: CheckoutTier = rawTier === "24h" || rawTier === "annual" ? rawTier : "30d";
        const unionId = routeParams.get("union") || routeParams.get("unionId") || undefined;
        setCheckoutTarget({ unionId: unionId || undefined, tier });
        setView("union-checkout");
      } else if (h === "data-unions" || h === "unions" || h === "live-unions" || h === "marketplace") {
        const tabParam = (routeParams.get("tab") || "").toLowerCase();
        setDataUnionsSection(
          tabParam === "passes" ||
            tabParam === "algorithms" ||
            tabParam === "bounties" ||
            tabParam === "public-goods"
            ? tabParam
            : "unions"
        );
        setView("data-unions");
      } else if (h === "data-unions-guide") {
        setLearnTopic("data-unions");
        setView("learn");
      } else if (h === "living-history" || h === "light-node") {
        setView("living-history");
      } else if (h === "private-unions" || h === "private-data-unions") {
        setView("private-unions");
      } else if (h === "clean-rooms" || h === "data-clean-rooms" || h === "cleanroom") {
        setView("clean-rooms");
      } else if (
        h === "compliance" ||
        h === "compliance-proofs" ||
        h === "gdpr" ||
        h === "ccpa" ||
        h === "eu-ai-act" ||
        h === "smart-contacts"
      ) {
        setView("compliance");
      } else if (
        h === "data-attacks" ||
        h === "dataattacks" ||
        h === "attacks" ||
        h === "anti-reconstruction" ||
        h === "privacy-defense" ||
        h === "reconstruction" ||
        h === "differential-privacy"
      ) {
        setView("anti-reconstruction");
      } else if (h === "use-cases" || h === "usecases" || h === "visual-guide" || h === "comic") {
        setView("use-cases");
      } else if (h === "onboard" || h === "get-started") {
        setView("onboard");
      } else if (h === "dashboard") {
        setView("dashboard");
      } else if (h === "privacy" || h === "terms" || h === "cookies" || h === "security" || h === "dpa") {
        setLegalTopic(h as LegalTopic);
        setView("legal");
      } else if (h === "roadmap") {
        setLearnTopic("roadmap");
        setView("learn");
      } else if (h === "developers" || h === "api" || h === "docs") {
        setView("developers");
      } else if (h === "light-nodes" || h === "light-node-program") {
        setLearnTopic("light-nodes");
        setView("learn");
      } else if (
        h === "how-it-works" ||
        h === "user-journey" ||
        h === "privacy-defradb" ||
        h === "ecosystem"
      ) {
        setLearnTopic(h as LearnTopic);
        setView("learn");
      } else {
        setView("home");
      }
    };
    syncRoute();
    window.addEventListener("hashchange", syncRoute);
    window.addEventListener("popstate", syncRoute);
    return () => {
      window.removeEventListener("hashchange", syncRoute);
      window.removeEventListener("popstate", syncRoute);
    };
  }, []);

  const refreshFromNode = useCallback(async () => {
    try {
      const health = await api.getHealth();
      setNodeOnline(true);
      setDefradbConnected(Boolean(health.defradbConnected));

      const [depList, unionList] = await Promise.all([
        api.listDeployments(),
        api.listUnions(),
      ]);
      if (depList.length > 0) {
        setDeployments(depList);
        setDeploymentsLoaded(true);
        // Preserve current selectedDepId if still present
        setSelectedDepId((prev) =>
          prev && depList.some((d) => d.id === prev) ? prev : depList[0].id
        );
      }
      // Prefer live node unions without prepending stale DEMO_UNIONS on top
      if (unionList.length > 0) {
        setUnions(unionList);
      }
    } catch {
      setNodeOnline(false);
      setDefradbConnected(false);
    }
  }, [api]);

  useEffect(() => {
    void refreshFromNode();
  }, [refreshFromNode]);

  // Reset per-account site cache when owner identity changes, then restore owned sites
  const ownerIdentityKey = [privyAuth.privyUserId, privyAuth.email, solanaWallet, evmWallet]
    .map((s) => (s || "").trim().toLowerCase())
    .filter(Boolean)
    .join("|");

  useEffect(() => {
    setMySiteIds([]);
    if (!nodeOnline || !ownerIdentityKey) return;

    const ownerKeys = [privyAuth.privyUserId, privyAuth.email, solanaWallet, evmWallet]
      .map((s) => (s || "").trim())
      .filter(Boolean);
    let cancelled = false;

    api
      .listDeployments(ownerKeys)
      .then((owned) => {
        if (cancelled) return;
        if (owned.length > 0) {
          setDeployments((prev) => {
            const byId = new Map<string, Deployment>();
            for (const d of owned) byId.set(d.id, d);
            for (const d of prev) if (!byId.has(d.id)) byId.set(d.id, d);
            return Array.from(byId.values());
          });
          setMySiteIds(owned.map((d) => d.id));
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [api, nodeOnline, ownerIdentityKey, privyAuth.privyUserId, privyAuth.email, solanaWallet, evmWallet, authJwt]);

  // Sync Privy embedded Solana & Ethereum USDC wallets + exchange Privy JWT for FTDP Bearer JWT
  const prevPrivyAuthenticatedRef = useRef(privyAuth.authenticated);
  useEffect(() => {
    const wasAuthenticated = prevPrivyAuthenticatedRef.current;
    prevPrivyAuthenticatedRef.current = privyAuth.authenticated;
    if (!privyAuth.authenticated) {
      if (wasAuthenticated) {
        setAuthJwt("");
        setSolanaWallet("");
        setEvmWallet("");
        setMySiteIds([]);
        setMeterResult(null);
      }
      return;
    }
    if (privyAuth.solanaWallet) setSolanaWallet(privyAuth.solanaWallet);
    if (privyAuth.evmWallet) setEvmWallet(privyAuth.evmWallet);

    if (!nodeOnline) return;
    let cancelled = false;
    (async () => {
      const accessToken = await privyAuth.getAccessToken();
      if (!accessToken || cancelled) return;
      try {
        const auth = await api.verifyPrivyAuth({
          accessToken,
          walletAddress: privyAuth.solanaWallet || undefined,
          evmWalletAddress: privyAuth.evmWallet || undefined,
          email: privyAuth.email || undefined,
        });
        if (!cancelled && auth.token) {
          setAuthJwt(auth.token);
        }
      } catch {
        // Keep Privy session active client-side if node verification is temporarily unavailable
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    api,
    privyAuth.authenticated,
    privyAuth.solanaWallet,
    privyAuth.evmWallet,
    privyAuth.email,
    privyAuth.getAccessToken,
    nodeOnline,
  ]);

  function handlePrimarySignIn() {
    if (privyAuth.privyEnabled) {
      privyAuth.login();
    } else {
      void connectSolanaWallet();
    }
  }

  async function handleSignOut() {
    if (privyAuth.authenticated) {
      await privyAuth.logout();
    }
    setSolanaWallet("");
    setEvmWallet("");
    setAuthJwt("");
    setMySiteIds([]);
    setMeterResult(null);
    notify("Signed out.");
  }

  async function connectEvmWallet() {
    const eth = (
      window as unknown as {
        ethereum?: {
          request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
        };
      }
    ).ethereum;
    if (!eth) {
      notify(
        "No Ethereum wallet detected. Install MetaMask or sign in with Email/Google for an embedded 0x wallet.",
        true
      );
      return;
    }
    try {
      const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      if (!accounts?.[0]) return;
      const addr = ethers.getAddress(accounts[0]);
      setEvmWallet(addr);

      // Perform cryptographic EIP-191 sign-in against ftdp-node for a real 24h Bearer JWT
      if (nodeOnline) {
        try {
          const { nonce } = await api.requestEvmNonce(addr);
          const signature = (await eth.request({
            method: "personal_sign",
            params: [nonce, addr],
          })) as string;
          if (!signature) {
            setAuthJwt("");
            notify(`Connected Ethereum wallet ${truncateAddress(addr)} (sign-in skipped — no JWT session issued).`, true);
            return;
          }
          const verified = await api.verifyEvmAuth(addr, signature);
          if (verified.token) {
            setAuthJwt(verified.token);
            notify(`Verified Ethereum EIP-191 sign-in for ${truncateAddress(addr)}!`);
            return;
          }
          setAuthJwt("");
          notify(`Connected Ethereum wallet ${truncateAddress(addr)}, but server did not issue a session JWT.`, true);
          return;
        } catch (signErr) {
          setAuthJwt("");
          const detail = signErr instanceof Error ? signErr.message : "signature declined";
          notify(`Connected Ethereum wallet ${truncateAddress(addr)}, but sign-in was not completed (${detail}).`, true);
          return;
        }
      }
      notify(`Connected Ethereum USDC wallet ${truncateAddress(addr)}`);
    } catch (err) {
      notify(`Ethereum wallet connection cancelled: ${String(err)}`, true);
    }
  }

  async function connectSolanaWallet() {
    const sol = (
      window as unknown as {
        solana?: {
          connect: () => Promise<{ publicKey: { toString: () => string } }>;
          signMessage?: (msg: Uint8Array, encoding?: string) => Promise<{ signature: Uint8Array }>;
        };
      }
    ).solana;
    if (!sol) {
      notify(
        "No Solana wallet detected. Install Phantom or Solflare to connect on Solana Mainnet-Beta.",
        true
      );
      return;
    }
    try {
      const res = await sol.connect();
      const pubkey = res.publicKey.toString();
      setSolanaWallet(pubkey);

      // Perform cryptographic Ed25519 sign-in against live ftdp-node if available
      if (nodeOnline && sol.signMessage) {
        try {
          const { nonce } = await api.requestSolanaNonce(pubkey);
          const signed = await sol.signMessage(new TextEncoder().encode(nonce), "utf8");
          let bin = "";
          for (const b of signed.signature) bin += String.fromCharCode(b);
          const sigB64 = btoa(bin);
          const auth = await api.verifySolanaAuth(pubkey, sigB64);
          if (auth.token) {
            setAuthJwt(auth.token);
            notify(`Verified Solana Ed25519 sign-in for ${truncateAddress(pubkey)}!`);
            return;
          }
          setAuthJwt("");
          notify(`Connected Solana wallet ${truncateAddress(pubkey)}, but server did not issue a session JWT.`, true);
          return;
        } catch (signErr) {
          setAuthJwt("");
          const detail = signErr instanceof Error ? signErr.message : "signature declined";
          notify(`Connected Solana wallet ${truncateAddress(pubkey)}, but sign-in was not completed (${detail}).`, true);
          return;
        }
      }
      notify(`Connected Solana wallet ${truncateAddress(pubkey)}`);
    } catch (err) {
      notify(`Solana wallet connection cancelled: ${String(err)}`, true);
    }
  }

  // Sync Merkle root and domains only on developer/dashboard views with a real loaded deployment
  // (avoids 404s on placeholder DEMO_DEPLOYMENTS IDs and 401s on unauthenticated homepage visits)
  useEffect(() => {
    setDomains([]);
    setActiveDomain(null);
    if (!nodeOnline || !deploymentsLoaded || !selectedDepId) {
      setMerkleRoot("Connect ftdp-node for live committed root");
      return;
    }
    if (view !== "developers" && view !== "dashboard") {
      return;
    }
    setMerkleRoot("Loading committed root...");
    let cancelled = false;

    api
      .getMerkleRoot(selectedDepId)
      .then((d) => {
        if (!cancelled) {
          setMerkleRoot(
            d.merkleRoot
              ? `${d.merkleRoot} (${d.leafCount ?? 0} leaves)`
              : "No committed leaves yet"
          );
        }
      })
      .catch(() => {
        if (!cancelled) setMerkleRoot("Unavailable for selected deployment");
      });

    if (authJwt) {
      api
        .listDomains(selectedDepId)
        .then((list) => {
          if (!cancelled) {
            setDomains(list);
            setActiveDomain(list[0] || null);
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [api, authJwt, deploymentsLoaded, nodeOnline, selectedDepId, view]);

  async function copyText(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify(`Copied ${label} to clipboard.`);
    } catch {
      notify(`Select and copy ${label} manually.`, true);
    }
  }

  async function quickOnboardWebsite(params: {
    existingDeploymentId?: string;
    siteName: string;
    domain: string;
    payoutRail: UsdcPayoutRail;
    payoutWallet: string;
    unionId: string;
  }): Promise<{
    deploymentId: string;
    domainRecord: DomainRecord;
    privateUnion?: { id: string; name: string };
  } | null> {
    const trimmedWallet = params.payoutWallet.trim();
    const fallbackWallet =
      params.payoutRail === "ethereum-usdc" ? evmWallet || "" : solanaWallet || "";
    const resolvedWallet = trimmedWallet || fallbackWallet || undefined;

    try {
      let activeDep: Deployment;
      let createdPrivateUnion: { id: string; name: string } | undefined;

      if (params.existingDeploymentId) {
        // Reuse existing deployment on Step 2 re-submit instead of creating duplicate orphans
        activeDep = await api.updateDeployment(params.existingDeploymentId, {
          name: params.siteName,
          payoutRail: params.payoutRail,
          payoutWallet: resolvedWallet || "",
        });
      } else {
        const slug = slugify(params.domain, "store");
        const depId = ethers.keccak256(ethers.toUtf8Bytes(`ftdp:${slug}:${Date.now()}`));
        const organizationId = `org-${slug}`;
        const created = await api.createDeployment({
          id: depId,
          organizationId,
          name: params.siteName,
          adminAddress: resolvedWallet,
          ownerEmail: privyAuth.email || undefined,
          payoutRail: params.payoutRail,
          payoutWallet: resolvedWallet,
          unionId: params.unionId,
          domain: params.domain,
          flags: STANDARD_CONSENT_FLAGS,
        });
        activeDep = created.data;
        createdPrivateUnion = created.privateUnion;
        if (created.enrolledUnionIds.length > 0) {
          setUnions((prev) =>
            prev.map((u) =>
              created.enrolledUnionIds.includes(u.id) && !u.deploymentIds.includes(activeDep.id)
                ? { ...u, deploymentIds: [...u.deploymentIds, activeDep.id] }
                : u
            )
          );
        }
      }

      const rec = await api.addDomain(activeDep.id, params.domain);

      setDeployments((prev) => [activeDep, ...prev.filter((d) => d.id !== activeDep.id)]);
      setMySiteIds((prev) => [activeDep.id, ...prev.filter((id) => id !== activeDep.id)]);
      setSelectedDepId(activeDep.id);
      setDomains((prev) => [rec, ...prev.filter((d) => d.domain !== rec.domain)]);
      setActiveDomain(rec);
      setDomainInput(rec.domain);
      notify(
        params.existingDeploymentId
          ? `Updated ${activeDep.name} and refreshed DNS TXT record for ${rec.domain}.`
          : createdPrivateUnion
          ? `Account & Private Data Union created for ${params.siteName} (included free)! Now add the DNS TXT record in Step 2.`
          : `Account created for ${params.siteName}! Now add the DNS TXT record in Step 2.`
      );
      return {
        deploymentId: activeDep.id,
        domainRecord: rec,
        ...(createdPrivateUnion ? { privateUnion: createdPrivateUnion } : {}),
      };
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
      return null;
    }
  }

  async function addDomainForWebsite(depId: string, domain: string): Promise<DomainRecord | null> {
    const cleaned = normalizeDomainInput(domain);
    if (!cleaned) {
      notify("Enter a valid domain name (e.g. yourstore.com).", true);
      return null;
    }
    try {
      const rec = await api.addDomain(depId, cleaned);
      if (depId === selectedDepId) {
        setDomains((prev) => [rec, ...prev.filter((d) => d.domain !== rec.domain)]);
        setActiveDomain(rec);
      }
      notify(`DNS TXT record ready for ${rec.domain}. Add it at your domain host and click Verify.`);
      return rec;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
      return null;
    }
  }

  async function updateWebsiteFlags(
    depId: string,
    flags: ConsentFlagDefinition[]
  ): Promise<boolean> {
    try {
      const payload = await api.updateDeploymentFlags(depId, flags);
      const updatedFlags = payload.data?.flags || payload.flags || [];
      setDeployments((prev) =>
        prev.map((d) =>
          d.id === depId
            ? payload.data
              ? payload.data
              : { ...d, flags: updatedFlags }
            : d
        )
      );
      notify(`Saved ${updatedFlags.length} consent flag(s) to live ftdp-node.`);
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
      return false;
    }
  }

  async function updateWebsiteSettings(
    depId: string,
    updates: { name: string; payoutRail: UsdcPayoutRail; payoutWallet: string }
  ): Promise<boolean> {
    try {
      const updated = await api.updateDeployment(depId, updates);
      setDeployments((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      notify(`Updated USDC payout settings for "${updated.name}".`);
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
      return false;
    }
  }

  async function deleteWebsite(depId: string): Promise<boolean> {
    try {
      await api.deleteDeployment(depId);
      const remaining = deployments.filter((d) => d.id !== depId);
      setDeployments(remaining);
      setMySiteIds((prev) => prev.filter((id) => id !== depId));
      setUnions((prev) =>
        prev.map((u) => ({
          ...u,
          deploymentIds: u.deploymentIds.filter((id) => id !== depId),
        }))
      );
      if (selectedDepId === depId) {
        setSelectedDepId(remaining[0]?.id || "");
        setDomains([]);
        setActiveDomain(null);
      }
      notify("Website removed from your account and unenrolled from data unions.");
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
      return false;
    }
  }

  async function verifyDomainForDeployment(
    depId: string,
    targetDomain: string
  ): Promise<DomainRecord | null> {
    try {
      const payload = await api.verifyDomain(depId, targetDomain);
      const rec = payload.data;
      if (depId === selectedDepId) {
        setDomains((prev) => prev.map((d) => (d.domain === rec.domain ? rec : d)));
        setActiveDomain(rec);
      }
      notify(
        payload.matchedHost
          ? `Verified ${rec.domain} via ${payload.matchedHost}!`
          : `Verified ${rec.domain}!`
      );
      return rec;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      notify(
        msg.toLowerCase().includes("txt") || msg.toLowerCase().includes("meta")
          ? "We didn't see the DNS TXT record or HTML <meta name=\"ftdp-verify\"> tag yet — wait 1–2 minutes after saving and click Verify again."
          : msg,
        true
      );
      return null;
    }
  }

  async function sendTestEventForDeployment(
    depId: string,
    payoutWallet: string,
    payoutRail: UsdcPayoutRail,
    eventType = "article_read_complete",
    topic = "artificial-intelligence",
    extraAnon: Record<string, unknown> = {}
  ): Promise<boolean> {
    try {
      const uidHash = ethers.keccak256(ethers.toUtf8Bytes(`store-test:${depId}:${Date.now()}`));
      const anonWalletFields: Record<string, string> = { payoutRail };
      if (payoutRail === "ethereum-usdc") {
        const ethAddr = payoutWallet.trim() || evmWallet;
        if (ethAddr) anonWalletFields.contributorWallet = ethAddr;
        if (solanaWallet) anonWalletFields.contributorSolanaWallet = solanaWallet;
      } else {
        const solAddr = payoutWallet.trim() || solanaWallet;
        if (solAddr) anonWalletFields.contributorSolanaWallet = solAddr;
      }

      const data = await api.ingestRecord({
        meta: {
          recordId: `ftdp-test-${Date.now()}`,
          deploymentId: depId,
          uidHash,
          schemaVersion: "1.0.0",
          timestamp: Math.floor(Date.now() / 1000),
          source: "webSdk",
        },
        flags: "11",
        anon: {
          event: eventType,
          topic,
          snippetVersion: SNIPPET_VERSION,
          ...extraAnon,
          ...anonWalletFields,
        },
        pii: { hint: "encrypted-local-only" },
      });
      if (data.merkleRoot) {
        setMerkleRoot(`${data.merkleRoot} (${data.leafCount} leaves)`);
      }
      notify("Connection live! Test behavioral event committed safely with zero PII shared.");
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
      return false;
    }
  }

  async function createSelfServiceDeployment(siteName: string, orgName: string, unionId: string) {
    const trimmedName = siteName.trim();
    if (!trimmedName) {
      notify("Enter a name for your website or app.", true);
      return;
    }
    const slug = slugify(orgName.trim() || trimmedName, "publisher-site");
    const depId = ethers.keccak256(ethers.toUtf8Bytes(`ftdp:${slug}:${Date.now()}`));
    const organizationId = `org-${slug}`;
    const payoutRail: UsdcPayoutRail = !solanaWallet && evmWallet ? "ethereum-usdc" : "solana-usdc";
    const payoutWallet = payoutRail === "ethereum-usdc" ? evmWallet || undefined : solanaWallet || undefined;

    try {
      const { data: created, enrolledUnionIds: enrolled, privateUnion } = await api.createDeployment({
        id: depId,
        organizationId,
        name: trimmedName,
        adminAddress: payoutWallet,
        ownerEmail: privyAuth.email || undefined,
        payoutRail,
        payoutWallet,
        unionId,
        flags: STANDARD_CONSENT_FLAGS,
      });

      setDeployments((prev) => [created, ...prev.filter((d) => d.id !== created.id)]);
      if (privyAuth.authenticated || solanaWallet || evmWallet) {
        setMySiteIds((prev) => [created.id, ...prev.filter((id) => id !== created.id)]);
      }
      if (enrolled.length > 0) {
        setUnions((prev) =>
          prev.map((u) =>
            enrolled.includes(u.id) && !u.deploymentIds.includes(created.id)
              ? { ...u, deploymentIds: [...u.deploymentIds, created.id] }
              : u
          )
        );
      }
      setSelectedDepId(created.id);
      setDomains([]);
      setActiveDomain(null);
      notify(
        privateUnion
          ? `Created "${created.name}" + Private Data Union (${privateUnion.id})${enrolled.length > 0 ? ` & enrolled in ${enrolled[0]}` : ""}!`
          : enrolled.length > 0
          ? `Created "${created.name}" & enrolled in ${enrolled[0]}! Next: verify your domain DNS TXT.`
          : `Created your isolated FTDP deployment "${created.name}" (${truncateAddress(created.id, 10, 0)})!`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function registerDomainChallenge(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDepId) {
      notify("Create or select a deployment first.", true);
      return;
    }
    await addDomainForWebsite(selectedDepId, domainInput);
  }

  async function verifyDomainChallenge(targetDomain: string) {
    if (!selectedDepId) {
      notify("Create or select a deployment first.", true);
      return;
    }
    await verifyDomainForDeployment(selectedDepId, targetDomain);
  }

  async function emitSampleRecord() {
    if (!selectedDepId) {
      notify("Create or select a deployment first.", true);
      return;
    }
    const activeMask = computeFlagMask(flagBits);
    try {
      const uidHash = ethers.keccak256(
        ethers.toUtf8Bytes(`portal:${solanaWallet || evmWallet || privyAuth.email || "sandbox"}`)
      );
      const anonPayload: Record<string, unknown> = {
        event: "producer_signal",
        topic: eventTopic,
      };
      if (solanaWallet) anonPayload.contributorSolanaWallet = solanaWallet;
      if (evmWallet) anonPayload.contributorWallet = evmWallet;

      const data = await api.ingestRecord({
        meta: {
          recordId: `ftdp-${Date.now()}`,
          deploymentId: selectedDepId,
          uidHash,
          schemaVersion: "1.0.0",
          timestamp: Math.floor(Date.now() / 1000),
          source: "webSdk",
        },
        flags: activeMask,
        anon: anonPayload,
        pii: { hint: "aes-256-gcm-encrypted-in-defradb-pii-vault" },
      });
      setMerkleRoot(`${data.merkleRoot} (${data.leafCount} leaves)`);
      notify(
        data.defraDocId
          ? `Committed live to Source Network defradb.rs (${data.defraDocId})!`
          : `Ingested record ${data.recordId} and updated Merkle root!`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function runUnionMetering(unionId: string) {
    try {
      const data = await api.meterUnion(unionId, "2");
      setMeterResult(data);
      notify(`Metered ${data.totalConsentedRecords ?? 0} consented records for ${unionId}.`);
    } catch (err) {
      setMeterResult(null);
      notify(err instanceof Error ? err.message : `Metering failed for ${unionId}.`, true);
    }
  }

  const ownerLookup = new Set(
    [privyAuth.privyUserId, privyAuth.email, solanaWallet, evmWallet]
      .map((s) => (s || "").trim().toLowerCase())
      .filter(Boolean)
  );
  const myDeployments = deployments.filter((d) => {
    if (mySiteIds.includes(d.id)) return true;
    if (ownerLookup.size === 0) return false;
    return (
      ownerLookup.has((d.ownerPrivyId || "").toLowerCase()) ||
      ownerLookup.has((d.ownerEmail || "").toLowerCase()) ||
      ownerLookup.has((d.adminAddress || "").toLowerCase()) ||
      ownerLookup.has((d.payoutWallet || "").toLowerCase())
    );
  });

  const isSignedIn = Boolean(
    privyAuth.authenticated || ((solanaWallet || evmWallet) && (!nodeOnline || Boolean(authJwt)))
  );

  return (
    <>
      <Navbar
        view={view}
        learnTopic={learnTopic}
        mobileMenuOpen={mobileMenuOpen}
        setMobileMenuOpen={setMobileMenuOpen}
        authenticated={privyAuth.authenticated}
        privyEnabled={privyAuth.privyEnabled}
        userEmail={privyAuth.email}
        solanaWallet={solanaWallet}
        evmWallet={evmWallet}
        hasBearerJwt={Boolean(authJwt)}
        nodeOnline={nodeOnline}
        onGoHome={goHome}
        onOpenDataUnions={openDataUnions}
        onOpenUseCases={openUseCases}
        onOpenLivingHistory={openLivingHistory}
        onOpenPrivateUnions={openPrivateUnions}
        onOpenCleanRooms={openCleanRooms}
        onOpenComplianceProofs={openComplianceProofs}
        onOpenAntiReconstruction={openAntiReconstruction}
        onOpenLearn={openLearn}
        onOpenOnboard={openOnboard}
        onOpenDashboard={() => openDashboard()}
        onOpenDevelopers={openDevelopers}
        onSignIn={handlePrimarySignIn}
        onSignOut={() => void handleSignOut()}
      />

      {view === "home" && (
        <LandingPage
          isSignedIn={isSignedIn}
          privyEnabled={privyAuth.privyEnabled}
          nodeUrl={nodeUrl}
          nodeOnline={nodeOnline}
          defradbConnected={defradbConnected}
          onSignIn={handlePrimarySignIn}
          onOpenDashboard={() => openDashboard()}
          onOpenOnboard={openOnboard}
          onOpenDataUnions={openDataUnions}
          onOpenDataFeedsPricing={openDataFeedsPricing}
          onOpenUseCases={openUseCases}
          onOpenLivingHistory={openLivingHistory}
          onOpenPrivateUnions={openPrivateUnions}
          onOpenCleanRooms={openCleanRooms}
          onOpenComplianceProofs={openComplianceProofs}
          onOpenAntiReconstruction={openAntiReconstruction}
          onOpenLearn={openLearn}
          onOpenDevelopers={openDevelopers}
          copyText={copyText}
        />
      )}

      {view === "data-unions" && (
        <DataUnionsPage
          nodeUrl={nodeUrl}
          allowCustomOriginJwt={allowCustomOriginJwt}
          isSignedIn={isSignedIn}
          authJwt={authJwt}
          initialSection={dataUnionsSection}
          onSignIn={handlePrimarySignIn}
          onOpenCheckout={openUnionCheckout}
          onOpenOnboard={openOnboard}
          onOpenDashboard={() => openDashboard()}
          onOpenPrivateUnions={openPrivateUnions}
          onOpenCleanRooms={openCleanRooms}
          onOpenLivingHistory={openLivingHistory}
          onOpenComplianceProofs={openComplianceProofs}
          onOpenDevelopers={openDevelopers}
          copyText={copyText}
          notify={notify}
        />
      )}

      {view === "data-feeds-pricing" && (
        <DataFeedsPricingPage
          nodeUrl={nodeUrl}
          onOpenCheckout={openUnionCheckout}
          onOpenDataUnions={openDataUnionsSection}
          onOpenPrivateUnions={openPrivateUnions}
          onOpenCleanRooms={openCleanRooms}
          onOpenDevelopers={openDevelopers}
          onOpenDpa={() => openLegal("dpa")}
          onOpenDataAttacks={openAntiReconstruction}
        />
      )}

      {view === "union-checkout" && (
        <DataUnionCheckoutPage
          nodeUrl={nodeUrl}
          allowCustomOriginJwt={allowCustomOriginJwt}
          isSignedIn={isSignedIn}
          authJwt={authJwt}
          initialUnionId={checkoutTarget.unionId}
          initialTier={checkoutTarget.tier}
          onSignIn={handlePrimarySignIn}
          onBackToUnions={(section) => openDataUnionsSection(section || "passes")}
          onOpenDevelopers={openDevelopers}
          copyText={copyText}
          notify={notify}
        />
      )}

      {view === "use-cases" && (
        <UseCasesPage
          onOpenOnboard={openOnboard}
          onOpenDevelopers={openDevelopers}
          onOpenDashboard={() => openDashboard()}
          onOpenComplianceProofs={openComplianceProofs}
        />
      )}

      {view === "living-history" && (
        <LivingHistoryPage
          nodeUrl={nodeUrl}
          allowCustomOriginJwt={allowCustomOriginJwt}
          isSignedIn={isSignedIn}
          authJwt={authJwt}
          onSignIn={handlePrimarySignIn}
          onNotify={notify}
        />
      )}

      {view === "private-unions" && (
        <PrivateUnionsPage
          api={api}
          isSignedIn={isSignedIn}
          hasBearerJwt={Boolean(authJwt)}
          myDeployments={myDeployments}
          onSignIn={handlePrimarySignIn}
          onOpenCleanRooms={openCleanRooms}
          onOpenDevelopers={openDevelopers}
          copyText={copyText}
          notify={notify}
        />
      )}

      {view === "clean-rooms" && (
        <CleanRoomsPage
          api={api}
          isSignedIn={isSignedIn}
          hasBearerJwt={Boolean(authJwt)}
          myDeployments={myDeployments}
          onSignIn={handlePrimarySignIn}
          onOpenPrivateUnions={openPrivateUnions}
          onOpenDevelopers={openDevelopers}
          copyText={copyText}
          notify={notify}
        />
      )}

      {view === "compliance" && (
        <ComplianceProofsPage
          nodeUrl={nodeUrl}
          allowCustomOriginJwt={allowCustomOriginJwt}
          isSignedIn={isSignedIn}
          authJwt={authJwt}
          myDeployments={myDeployments}
          onSignIn={handlePrimarySignIn}
          onOpenDevelopers={openDevelopers}
          copyText={copyText}
          notify={notify}
        />
      )}

      {view === "onboard" && (
        <OnboardWizard
          key={wizardSessionKey}
          nodeUrl={nodeUrl}
          solanaWallet={solanaWallet}
          evmWallet={evmWallet}
          userEmail={privyAuth.email}
          authenticated={privyAuth.authenticated}
          connectedSiteCount={myDeployments.length}
          onSignIn={handlePrimarySignIn}
          onConnectWallet={connectSolanaWallet}
          onConnectEvmWallet={connectEvmWallet}
          unions={unions}
          onQuickOnboard={quickOnboardWebsite}
          onVerifyDomain={verifyDomainForDeployment}
          onSendTestEvent={sendTestEventForDeployment}
          copyText={copyText}
          onOpenDashboard={openDashboard}
          onOpenDevelopers={openDevelopers}
        />
      )}

      {view === "dashboard" && (
        <PublisherDashboard
          api={api}
          nodeUrl={nodeUrl}
          allowCustomOriginJwt={allowCustomOriginJwt}
          nodeOnline={nodeOnline}
          defradbConnected={defradbConnected}
          authenticated={privyAuth.authenticated}
          hasBearerJwt={Boolean(authJwt)}
          authJwt={authJwt}
          userEmail={privyAuth.email}
          solanaWallet={solanaWallet}
          evmWallet={evmWallet}
          myDeployments={myDeployments}
          selectedDepId={selectedDepId}
          setSelectedDepId={setSelectedDepId}
          unions={unions}
          onSignIn={handlePrimarySignIn}
          onStartOnboard={openOnboard}
          onOpenPrivateUnions={openPrivateUnions}
          onOpenCleanRooms={openCleanRooms}
          onOpenComplianceProofs={openComplianceProofs}
          onOpenDevelopers={openDevelopers}
          onAddDomain={addDomainForWebsite}
          onVerifyDomain={verifyDomainForDeployment}
          onUpdateFlags={updateWebsiteFlags}
          onUpdateSettings={updateWebsiteSettings}
          onDeleteWebsite={deleteWebsite}
          onSendLiveSampleEvent={sendTestEventForDeployment}
          onRunMetering={runUnionMetering}
          meterResult={meterResult}
          copyText={copyText}
          notify={notify}
        />
      )}

      {view === "learn" && (
        <LearnPages
          topic={learnTopic}
          onSelectTopic={openLearn}
          onOpenOnboard={openOnboard}
        />
      )}

      {view === "anti-reconstruction" && (
        <AntiReconstructionPage
          onOpenCleanRooms={openCleanRooms}
          onOpenLivingHistory={openLivingHistory}
          onOpenDevelopers={openDevelopers}
          onOpenOnboard={openOnboard}
          githubUrl={GITHUB_URL}
        />
      )}

      {view === "developers" && (
        <DeveloperHub
          nodeUrl={nodeUrl}
          setNodeUrl={setNodeUrl}
          hasBearerJwt={Boolean(authJwt)}
          allowCustomOriginJwt={allowCustomOriginJwt}
          setAllowCustomOriginJwt={setAllowCustomOriginJwt}
          nodeOnline={nodeOnline}
          defradbConnected={defradbConnected}
          refreshFromNode={() => void refreshFromNode()}
          deployments={deployments}
          selectedDepId={selectedDepId}
          setSelectedDepId={setSelectedDepId}
          onCreateDeployment={createSelfServiceDeployment}
          domains={domains}
          activeDomain={activeDomain}
          setActiveDomain={setActiveDomain}
          domainInput={domainInput}
          setDomainInput={setDomainInput}
          registerDomainChallenge={registerDomainChallenge}
          verifyDomainChallenge={verifyDomainChallenge}
          flagBits={flagBits}
          setFlagBits={setFlagBits}
          merkleRoot={merkleRoot}
          eventTopic={eventTopic}
          setEventTopic={setEventTopic}
          emitSampleRecord={emitSampleRecord}
          autoCapture={autoCapture}
          setAutoCapture={setAutoCapture}
          unions={unions}
          runUnionMetering={runUnionMetering}
          meterResult={meterResult}
          solanaWallet={solanaWallet}
          copyText={copyText}
          githubUrl={GITHUB_URL}
        />
      )}

      {view === "legal" && (
        <LegalPages
          topic={legalTopic}
          onSelectTopic={(t) => openLegal(t)}
          githubUrl={GITHUB_URL}
        />
      )}

      <Footer
        githubUrl={GITHUB_URL}
        onGoHome={goHome}
        onOpenDataUnions={openDataUnions}
        onOpenDataFeedsPricing={openDataFeedsPricing}
        onOpenUseCases={openUseCases}
        onOpenLivingHistory={openLivingHistory}
        onOpenPrivateUnions={openPrivateUnions}
        onOpenCleanRooms={openCleanRooms}
        onOpenComplianceProofs={openComplianceProofs}
        onOpenAntiReconstruction={openAntiReconstruction}
        onOpenOnboard={openOnboard}
        onOpenDashboard={() => openDashboard()}
        onOpenLearn={openLearn}
        onOpenDevelopers={openDevelopers}
        onOpenLegal={openLegal}
      />

      {statusMsg && (
        <div
          role={statusMsg.isError ? "alert" : "status"}
          className={`ftd-status-toast ${statusMsg.isError ? "error" : ""}`}
        >
          <span>{statusMsg.text}</span>
          <button
            type="button"
            className="ftd-btn ftd-btn-dark-outline ftd-btn-sm"
            onClick={() => setStatusMsg(null)}
          >
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}
