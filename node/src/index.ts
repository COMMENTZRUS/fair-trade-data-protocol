import { ethers } from "ethers";
import {
  ADMIN_SPLITTER_ABI,
  ETH_MAINNET_USDC_ADDRESS,
  hashUserId,
  SOLANA_MAINNET_PROGRAMS,
  SOLANA_MAINNET_USDC_MINT,
  STANDARD_CONSENT_FLAG_DEFINITIONS,
  STANDARD_CONSENT_FLAGS,
} from "@ftdp/sdk";
import { createFtdpServer } from "./server";
import { FtdpStore } from "./store";
import { DefraClient } from "./defraClient";
import { PiiEnvelopeCrypto } from "./piiCrypto";
import { EthersChainBridge } from "./chainBridge";
import { GrantExpirationReaper } from "./reaper";
import { DualChainMeteringWorker, MerkleCommitWorker } from "./workers";
import { DailyEpochSnapshotWorker } from "./agentic/dailySnapshot";
import { LEGACY_UNION_ALIASES } from "./agentic/agenticStore";
import { ensureDeploymentPrivateUnion } from "./agentic/enterpriseRooms";
import { enrollDeploymentInRelevantUnions } from "./agentic/unionRouting";
import { SolanaForceRevokeWorker } from "./agentic/forceRevoke";
import { AudienceBriefSyncWorker } from "./agentic/audienceBriefSync";
import { resolveSolanaUnionConfig } from "./solanaConfig";

function ensureCanonicalSolanaUnions(store: FtdpStore) {
  const { cluster, adminPid, adminSplitterPda, splPid, splSplitterPda, splShareMint, usdcMint } =
    resolveSolanaUnionConfig(process.env);
  let changed = false;

  const coreAdminUnions: Array<{ id: string; name: string }> = [
    {
      id: "ftdp-panorama-behavioral-ad-union",
      name: "Panorama Behavioral & Shopping Intent",
    },
    {
      id: "du_ecommerce_shopping_intent",
      name: "E-Commerce & Shopping Intent",
    },
    {
      id: "du_ai_training_verified",
      name: "Verified AI Training & RAG",
    },
    {
      id: "du_topnews_crypto_pulse",
      name: "News, Media & Crypto Pulse",
    },
    {
      id: "du_ugc_creator_trends",
      name: "Creator & Community Trends",
    },
  ];

  for (const def of coreAdminUnions) {
    const existing = store.state.unions[def.id];
    if (!existing) {
      store.state.unions[def.id] = {
        id: def.id,
        name: def.name,
        chainMode: "solana",
        solana: {
          cluster,
          programId: adminPid,
          splitterPda: adminSplitterPda,
          variant: "admin",
          payoutMint: usdcMint,
          payoutSymbol: "USDC",
        },
        kind: "ADMIN_CONTROLLED",
        deploymentIds: def.id === "ftdp-panorama-behavioral-ad-union" ? Object.keys(store.state.deployments) : [],
        createdAt: Math.floor(Date.now() / 1000),
      };
      changed = true;
    } else if (existing.solana) {
      if (existing.name !== def.name) {
        existing.name = def.name;
        changed = true;
      }
      if (existing.solana.programId !== adminPid) {
        existing.solana.programId = adminPid;
        if (
          existing.solana.splitterPda === "4oo3DPXPuCiAYEdwatSFi498G1o2ZBCe1uqJmCSBuGSz" ||
          existing.solana.splitterPda === "ENHUBZnTAaLhnWhmqBkcJzhiZWpXGZXa6L1e1DBy95FN"
        ) {
          existing.solana.splitterPda = adminSplitterPda;
        }
        changed = true;
      }
      if (process.env.FTDP_SOLANA_ADMIN_SPLITTER_PDA && existing.solana.splitterPda !== adminSplitterPda) {
        existing.solana.splitterPda = adminSplitterPda;
        changed = true;
      }
      if (existing.solana.payoutMint !== usdcMint || existing.solana.payoutSymbol !== "USDC") {
        existing.solana.payoutMint = usdcMint;
        existing.solana.payoutSymbol = "USDC";
        changed = true;
      }
    }
  }

  // Fold any enrolled deployments from legacy unions into their canonical targets (zero data loss)
  for (const [legacyId, targetId] of Object.entries(LEGACY_UNION_ALIASES)) {
    const legacyUnion = store.state.unions[legacyId];
    const targetUnion = store.state.unions[targetId];
    if (legacyUnion && targetUnion) {
      if (!Array.isArray(targetUnion.deploymentIds)) targetUnion.deploymentIds = [];
      for (const did of legacyUnion.deploymentIds || []) {
        if (!targetUnion.deploymentIds.includes(did)) {
          targetUnion.deploymentIds.push(did);
          changed = true;
        }
      }
    }
  }

  // Ensure every non-smoke/non-test deployment is enrolled in its relevant canonical open B2B Data Unions
  for (const dep of Object.values(store.state.deployments)) {
    if (!dep?.id || /\b(smoke|test)\b/i.test(dep.name || "")) continue;
    const depMeta = dep as typeof dep & {
      autoEnrollUnions?: boolean;
      payoutRequiresDomainVerification?: boolean;
    };
    // Respect explicit opt-out persisted on POST /api/v1/deployments
    if (depMeta.autoEnrollUnions === false) continue;
    // Do not auto-enroll unverified self-service deployments on startup until DNS verification completes
    if (depMeta.payoutRequiresDomainVerification) {
      const hasVerifiedDomain = (store.state.domains?.[dep.id] || []).some((d) => d?.verified === true);
      if (!hasVerifiedDomain) continue;
    }
    const domainHints = (store.state.domains?.[dep.id] || [])
      .map((d) => d.domain)
      .filter((d): d is string => typeof d === "string" && d.length > 0)
      .join(" ");
    const res = enrollDeploymentInRelevantUnions(store, dep.id, {
      name: dep.name,
      domain: domainHints,
    });
    if (res.changed) changed = true;
  }

  // Ensure every non-smoke/non-test deployment (including Free Community Tier) owns a Private Data Union
  for (const dep of Object.values(store.state.deployments)) {
    if (!dep?.id || /\b(smoke|test)\b/i.test(dep.name || "")) continue;
    const firstDomain = (store.state.domains?.[dep.id] || [])
      .map((d) => d.domain)
      .find((d): d is string => typeof d === "string" && d.length > 0);
    const pduRes = ensureDeploymentPrivateUnion(store, dep, { domain: firstDomain });
    if (pduRes?.changed) changed = true;
  }

  // Only expose the optional SPL Token-2022 transfer-hook contract variant when explicitly opted in
  if (process.env.FTDP_ENABLE_SPL_HOOK_UNION === "true") {
    const existingSpl = store.state.unions["ftdp-spl-transfer-hook-union-mainnet"];
    if (!existingSpl && splSplitterPda) {
      store.state.unions["ftdp-spl-transfer-hook-union-mainnet"] = {
        id: "ftdp-spl-transfer-hook-union-mainnet",
        name: "FTDP Transfer-Hook USDC Data Union (Solana Mainnet-Beta — MultiSplitter)",
        chainMode: "solana",
        solana: {
          cluster,
          programId: splPid,
          splitterPda: splSplitterPda,
          variant: "spl-transfer-hook",
          ...(splShareMint ? { shareMint: splShareMint } : {}),
          payoutMint: usdcMint,
          payoutSymbol: "USDC",
          splitMints: [usdcMint],
        },
        kind: "ERC20_SHARES",
        deploymentIds: Object.keys(store.state.deployments),
        createdAt: Math.floor(Date.now() / 1000),
      };
      changed = true;
    } else if (existingSpl?.solana) {
      if (existingSpl.solana.programId !== splPid) {
        existingSpl.solana.programId = splPid;
        changed = true;
      }
      if (splSplitterPda && existingSpl.solana.splitterPda !== splSplitterPda) {
        existingSpl.solana.splitterPda = splSplitterPda;
        changed = true;
      }
      if (splShareMint && existingSpl.solana.shareMint !== splShareMint) {
        existingSpl.solana.shareMint = splShareMint;
        changed = true;
      }
    }
  }

  if (changed) {
    store.persist();
  }
}

function seedDemoData(store: FtdpStore, piiCrypto: PiiEnvelopeCrypto) {
  if (Object.keys(store.state.deployments).length > 0) return;

  const panoramaDepId = ethers.keccak256(ethers.toUtf8Bytes("deployment:panorama-web-v1"));
  const topNewsDepId = ethers.keccak256(ethers.toUtf8Bytes("deployment:top-news-app-v1"));
  const newsDataId = ethers.keccak256(ethers.toUtf8Bytes("dataset:news-engagement-anon"));

  store.state.organizations["org-panorama"] = {
    id: "org-panorama",
    name: "Panorama Inc. (Private App Deployment)",
    adminAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    createdAt: Math.floor(Date.now() / 1000),
  };
  store.state.organizations["org-topnews"] = {
    id: "org-topnews",
    name: "Top News Collective",
    adminAddress: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
    createdAt: Math.floor(Date.now() / 1000),
  };

  const defaultFlags = STANDARD_CONSENT_FLAG_DEFINITIONS.slice(0, 4).map((f) => ({ ...f }));

  store.state.deployments[panoramaDepId] = {
    id: panoramaDepId,
    organizationId: "org-panorama",
    name: "Panorama Web",
    adminAddress: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    flags: defaultFlags,
    createdAt: Math.floor(Date.now() / 1000),
  };
  store.state.deployments[topNewsDepId] = {
    id: topNewsDepId,
    organizationId: "org-topnews",
    name: "Top News Reader",
    adminAddress: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
    flags: defaultFlags,
    createdAt: Math.floor(Date.now() / 1000),
  };

  const rootSplitter = "0x1000000000000000000000000000000000000001";
  const panoramaSubSplitter = "0x2000000000000000000000000000000000000002";
  const topNewsSubSplitter = "0x3000000000000000000000000000000000000003";

  store.state.unions["news-curation-root"] = {
    id: "news-curation-root",
    name: "News & Curation Data Union (Tier-1 Root)",
    splitterAddress: rootSplitter,
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [panoramaDepId, topNewsDepId],
    createdAt: Math.floor(Date.now() / 1000),
  };
  store.state.unions["panorama-pool"] = {
    id: "panorama-pool",
    name: "Panorama Contributor Pool (Tier-2 AutoPull)",
    splitterAddress: panoramaSubSplitter,
    upstreamSplitterAddress: rootSplitter,
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [panoramaDepId],
    createdAt: Math.floor(Date.now() / 1000),
  };
  store.state.unions["topnews-pool"] = {
    id: "topnews-pool",
    name: "Top News Contributor Pool (Tier-2 AutoPull)",
    splitterAddress: topNewsSubSplitter,
    upstreamSplitterAddress: rootSplitter,
    kind: "ADMIN_CONTROLLED",
    deploymentIds: [topNewsDepId],
    createdAt: Math.floor(Date.now() / 1000),
  };

  store.addRecord(panoramaDepId, {
    meta: {
      recordId: "seed-pan-1",
      deploymentId: panoramaDepId,
      uidHash: hashUserId("panorama", "alice"),
      dataId: newsDataId,
      schemaVersion: "1.0.0",
      timestamp: Math.floor(Date.now() / 1000),
      source: "webSdk",
    },
    flags: (
      STANDARD_CONSENT_FLAGS.ANALYTICS |
      STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION |
      STANDARD_CONSENT_FLAGS.AI_TRAINING
    ).toString(),
    anon: {
      event: "story_curated",
      topic: "ai-infrastructure",
      sentiment: 0.92,
      contributorWallet: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
    },
    pii: piiCrypto.encrypt(panoramaDepId, { email: "alice@example.com" }) as unknown as Record<string, unknown>,
  });

  store.addRecord(topNewsDepId, {
    meta: {
      recordId: "seed-tn-1",
      deploymentId: topNewsDepId,
      uidHash: hashUserId("top-news", "bob"),
      dataId: newsDataId,
      schemaVersion: "1.0.0",
      timestamp: Math.floor(Date.now() / 1000),
      source: "mobileNode",
    },
    flags: (STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION | STANDARD_CONSENT_FLAGS.AI_TRAINING).toString(),
    anon: {
      event: "headline_vote",
      topic: "open-protocols",
      karmaDelta: 15,
      contributorWallet: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
    },
  });

  store.state.marketOffers["0x381cfafe120c0c2ffb35fdbb06791c4bfd61eeab"] = [
    {
      id: "1",
      deploymentId: panoramaDepId,
      dataId: newsDataId,
      title: "News & Curation Data Union — Real-Time Engagement Feed",
      description:
        "De-identified curation, topic velocity, and karma signals pooled from Panorama & Top News. Proceeds split in O(1) via Tier-1/Tier-2 MultiSplitters.",
      paymentToken: ETH_MAINNET_USDC_ADDRESS,
      pricePerSecond: "10000000",
      minDuration: 86400,
      maxDuration: 31536000,
      beneficiary: rootSplitter,
      requiredFlags: "6",
      active: true,
    },
  ];
  store.persist();
}

function parseIntervalEnv(name: string, defaultMs: number, minMs = 5_000): number {
  const raw = process.env[name];
  if (!raw || !raw.trim()) return defaultMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < minMs) {
    console.warn(
      JSON.stringify({ level: "warn", msg: `Invalid ${name}; using default`, defaultMs })
    );
    return defaultMs;
  }
  return Math.floor(parsed);
}

const WEAK_PLACEHOLDER_RE = /(?:^change-me|change-me|dev-keyring|replica-.*change-me)/i;
function assertProductionSecretSafety() {
  const isProd =
    process.env.NODE_ENV === "production" ||
    Boolean(process.env.RAILWAY_ENVIRONMENT) ||
    process.env.FTDP_REQUIRE_AUTH === "true";
  if (!isProd) return;
  const requiredMinLen: Record<string, number> = {
    FTDP_JWT_SECRET: 32,
    FTDP_PII_MASTER_KEY: 32,
    FTDP_API_KEY: 16,
  };
  for (const key of ["FTDP_JWT_SECRET", "FTDP_PII_MASTER_KEY", "FTDP_API_KEY"] as const) {
    const val = (process.env[key] || "").trim();
    if (!val) {
      throw new Error(`${key} must be set in production (NODE_ENV=production, RAILWAY_ENVIRONMENT, or FTDP_REQUIRE_AUTH=true)`);
    }
    if (WEAK_PLACEHOLDER_RE.test(val) || val.length < requiredMinLen[key]) {
      throw new Error(`${key} is set to a weak, placeholder, or too-short value in production (min ${requiredMinLen[key]} chars)`);
    }
  }
  const optionalMinLen: Array<[string, number]> = [
    ["HELIUS_WEBHOOK_SECRET", 16],
    ["FTDP_CSV_EXPORT_PEPPER", 32],
    ["DEFRADB_IDENTITY_TOKEN", 16],
    ["FTDP_ZK_WORKER_SECRET", 16],
  ];
  for (const [key, minLen] of optionalMinLen) {
    const val = (process.env[key] || "").trim();
    if (val && (WEAK_PLACEHOLDER_RE.test(val) || val.length < minLen)) {
      throw new Error(
        `${key} is set to a weak, placeholder, or too-short value in production (min ${minLen} chars)`
      );
    }
  }
  const opPrivKey = (process.env.FTDP_OPERATOR_PRIVATE_KEY || "").trim();
  if (opPrivKey && (WEAK_PLACEHOLDER_RE.test(opPrivKey) || !/^(?:0x)?[0-9a-fA-F]{64}$/.test(opPrivKey))) {
    throw new Error("FTDP_OPERATOR_PRIVATE_KEY must be a valid 32-byte hex private key in production");
  }
  const ceremonyKeyPath = (process.env.FTDP_ZK_CEREMONY_KEY_PATH || "").trim();
  if (process.env.FTDP_ZK_STRICT_CEREMONY === "true" && !ceremonyKeyPath) {
    throw new Error(
      "FTDP_ZK_STRICT_CEREMONY=true requires FTDP_ZK_CEREMONY_KEY_PATH in production"
    );
  }
  if (!ceremonyKeyPath) {
    const devSrsOptIn = process.env.FTDP_ALLOW_DEV_GROTH16_SRS === "true";
    if (!devSrsOptIn) {
      throw new Error(
        "FTDP_ZK_CEREMONY_KEY_PATH is required in production. Set FTDP_ALLOW_DEV_GROTH16_SRS=true explicitly to allow dev-attestation-only Groth16 SRS."
      );
    }
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "FTDP_ZK_CEREMONY_KEY_PATH is unset in production (FTDP_ALLOW_DEV_GROTH16_SRS=true); Groth16 proofs are marked soundness=dev-attestation-only.",
      })
    );
  }
  const strict = process.env.FTDP_STRICT_PROD_SECRETS === "true";
  for (const key of ["FTDP_RECEIPT_SIGNING_SECRET", "FTDP_CAPABILITY_SIGNING_SEED"] as const) {
    const val = (process.env[key] || "").trim();
    if (!val) {
      if (strict) {
        throw new Error(`${key} must be set when FTDP_STRICT_PROD_SECRETS=true`);
      }
      console.warn(
        JSON.stringify({
          level: "warn",
          msg: `${key} is unset in production; deriving isolated key via HKDF from FTDP_JWT_SECRET (set explicitly for independent key rotation).`,
        })
      );
    } else if (WEAK_PLACEHOLDER_RE.test(val) || val.length < 32) {
      throw new Error(`${key} is set to a weak, placeholder, or too-short value in production (min 32 chars)`);
    }
  }
}

assertProductionSecretSafety();

const port = Number(process.env.PORT || 4000);
const host = process.env.HOST || "0.0.0.0";
const store = new FtdpStore(process.env.FTDP_DATA_DIR || undefined);
const piiCrypto = new PiiEnvelopeCrypto(process.env.FTDP_PII_MASTER_KEY || undefined);

if (piiCrypto.isEphemeralKey && (process.env.FTDP_DATA_DIR || process.env.DEFRADB_URL)) {
  console.warn(
    JSON.stringify({
      level: "warn",
      msg: "FTDP_PII_MASTER_KEY is unset while persistence is enabled; encrypted PII will not be decryptable after restart",
    })
  );
}

const defraClient =
  process.env.FTDP_STORAGE_DRIVER === "defradb" || process.env.DEFRADB_URL
    ? new DefraClient({
        baseUrl: process.env.DEFRADB_URL || "http://127.0.0.1:9181",
        identityToken: process.env.DEFRADB_IDENTITY_TOKEN || undefined,
      })
    : undefined;

const chainBridge =
  process.env.FTDP_RPC_URL &&
  process.env.FTDP_CLIENT_CONFIG_ADDRESS &&
  process.env.FTDP_ACCESS_PERMISSIONS_ADDRESS
    ? new EthersChainBridge({
        rpcUrl: process.env.FTDP_RPC_URL,
        clientConfigAddress: process.env.FTDP_CLIENT_CONFIG_ADDRESS,
        accessPermissionsAddress: process.env.FTDP_ACCESS_PERMISSIONS_ADDRESS,
        operatorPrivateKey: process.env.FTDP_OPERATOR_PRIVATE_KEY || undefined,
      })
    : undefined;

const reaper = new GrantExpirationReaper(defraClient, store);
reaper.startInterval(parseIntervalEnv("FTDP_REAPER_INTERVAL_MS", 60_000));

let merkleWorker: MerkleCommitWorker | undefined;
let meteringWorker: DualChainMeteringWorker | undefined;
let meteringEvmProvider: ethers.JsonRpcProvider | undefined;

if (process.env.FTDP_ENABLE_WORKERS === "true") {
  if (chainBridge) {
    merkleWorker = new MerkleCommitWorker(store, chainBridge);
    merkleWorker.start(parseIntervalEnv("FTDP_MERKLE_INTERVAL_MS", 300_000));
  }

  const rpcUrl = process.env.FTDP_RPC_URL;
  const operatorKey = process.env.FTDP_OPERATOR_PRIVATE_KEY;
  const solanaOwnerPubkey = process.env.FTDP_SOLANA_OWNER_PUBKEY || undefined;

  // Start DualChainMeteringWorker when EITHER EVM credentials OR Solana owner pubkey are configured
  if ((rpcUrl && operatorKey) || solanaOwnerPubkey) {
    let explicitEvmChainId: bigint | undefined;
    if (rpcUrl && operatorKey) {
      const rawChainId = (process.env.FTDP_CHAIN_ID || "").trim();
      if (!rawChainId || !/^\d+$/.test(rawChainId) || BigInt(rawChainId) <= 0n) {
        throw new Error(
          "FTDP_CHAIN_ID must be explicitly configured as a positive integer when EVM metering relay is enabled"
        );
      }
      explicitEvmChainId = BigInt(rawChainId);
    }
    const provider = rpcUrl && operatorKey ? new ethers.JsonRpcProvider(rpcUrl) : undefined;
    meteringEvmProvider = provider;
    const wallet = provider && operatorKey ? new ethers.Wallet(operatorKey, provider) : undefined;
    meteringWorker = new DualChainMeteringWorker({
      store,
      persistDigests: true,
      ...(wallet && provider && explicitEvmChainId !== undefined
        ? {
            evmSigner: wallet,
            evmChainId: explicitEvmChainId,
            getEvmNonce: async (splitterAddress) => {
              const splitter = new ethers.Contract(splitterAddress, ADMIN_SPLITTER_ABI, provider);
              return BigInt(await splitter.nonces(wallet.address));
            },
            onEvmRelay: async (payload) => {
              const splitter = new ethers.Contract(payload.splitterAddress, ADMIN_SPLITTER_ABI, wallet);
              const tx = await splitter.setSharesMultiMeta(
                payload.updates.map((u) => ({ shareholder: u.shareholder, shares: u.shares })),
                payload.deadline,
                payload.v,
                payload.r,
                payload.s
              );
              const receipt = await tx.wait();
              if (!receipt || receipt.status !== 1) {
                throw new Error(`EVM setSharesMultiMeta tx reverted or missing receipt (${tx.hash})`);
              }
              console.log(
                JSON.stringify({
                  level: "info",
                  msg: "relayed EVM setSharesMultiMeta",
                  unionId: payload.unionId,
                  txHash: receipt.hash || tx.hash,
                })
              );
              return true;
            },
          }
        : {}),
      solanaOwnerPubkey,
      onSolanaRelay: async (unionId, plans) => {
        console.log(
          JSON.stringify({
            level: "warn",
            msg: "generated Solana Data Union modify_shares plans (dry-log only; tx submission not wired in DualChainMeteringWorker)",
            unionId,
            instructionCount: plans.length,
          })
        );
        // Do NOT advance lastSolanaDigest until a real Solana tx submitter confirms on-chain
        return false;
      },
    });
    meteringWorker.start(parseIntervalEnv("FTDP_METERING_INTERVAL_MS", 600_000));
  }
}

const dailySnapshotWorker =
  process.env.FTDP_ZK_AUTO_PROVE !== "false" ? new DailyEpochSnapshotWorker(store) : null;

const isReplicaMode = (process.env.FTDP_FEDERATED_MODE || "").trim().toLowerCase() === "replica";
const isProdRuntime = process.env.NODE_ENV === "production" || Boolean(process.env.RAILWAY_ENVIRONMENT);
const revokeInboxAddress = (
  process.env.FTDP_SOLANA_REVOKE_INBOX_ADDRESS ||
  process.env.FTDP_PRIVY_ANCHOR_WALLET_ADDRESS ||
  ""
).trim();
const forceRevokeWorker =
  !isReplicaMode && revokeInboxAddress && process.env.FTDP_SOLANA_REVOKE_SCANNER !== "false"
    ? new SolanaForceRevokeWorker(store, revokeInboxAddress)
    : null;
const audienceBriefSyncWorker =
  !isReplicaMode && process.env.FTDP_AUDIENCE_BRIEF_SYNC !== "false"
    ? new AudienceBriefSyncWorker(store, {
        piiCrypto,
        directWebhookUrl: process.env.FTDP_PANORAMA_BRIEF_WEBHOOK_URL || undefined,
        directWebhookSecret: process.env.FTDP_PANORAMA_BRIEF_WEBHOOK_SECRET || undefined,
      })
    : null;
if (
  isProdRuntime &&
  !isReplicaMode &&
  !revokeInboxAddress &&
  process.env.FTDP_SOLANA_REVOKE_SCANNER !== "false"
) {
  console.warn(
    JSON.stringify({
      level: "warn",
      msg: "SolanaForceRevokeWorker disabled: neither FTDP_SOLANA_REVOKE_INBOX_ADDRESS nor FTDP_PRIVY_ANCHOR_WALLET_ADDRESS is set (relying on Helius webhook only).",
    })
  );
}
async function bootstrap() {
  await store.initAsync();
  if (process.env.FTDP_SEED_DEMO === "true") {
    seedDemoData(store, piiCrypto);
  }
  ensureCanonicalSolanaUnions(store);
  const { server, setDraining } = createFtdpServer({
    store,
    apiKey: process.env.FTDP_API_KEY || undefined,
    jwtSecret: process.env.FTDP_JWT_SECRET || undefined,
    corsOrigin: process.env.FTDP_CORS_ORIGIN || (isProdRuntime ? "https://fairtradedata.org" : "*"),
    rpcUrl: process.env.FTDP_RPC_URL || undefined,
    accessPermissionsAddress: process.env.FTDP_ACCESS_PERMISSIONS_ADDRESS || undefined,
    defraClient,
    piiCrypto,
    chainBridge,
    reaper,
    privyAppId: process.env.PRIVY_APP_ID || undefined,
    privyVerificationKey: process.env.PRIVY_VERIFICATION_KEY || undefined,
  });

  server.listen(port, host, () => {
    console.log(
      JSON.stringify({
        level: "info",
        msg: "ftdp-node listening",
        host,
        port,
        storageDriver: defraClient ? "defradb" : store.getStorageDriver(),
        migratedFromLegacy: store.migratedFromLegacy,
        workersEnabled: Boolean(merkleWorker || meteringWorker),
      })
    );
    setImmediate(() => {
      if (dailySnapshotWorker) {
        dailySnapshotWorker.start();
      }
      if (forceRevokeWorker) {
        const hasPrimaryPollEnv = Boolean((process.env.FTDP_FORCE_REVOKE_POLL_MS || "").trim());
        const revokePollMs = hasPrimaryPollEnv
          ? parseIntervalEnv("FTDP_FORCE_REVOKE_POLL_MS", 300_000)
          : parseIntervalEnv("FTDP_SOLANA_REVOKE_INTERVAL_MS", 300_000);
        forceRevokeWorker.start(revokePollMs);
      }
      if (audienceBriefSyncWorker) {
        const briefSyncMs = parseIntervalEnv("FTDP_AUDIENCE_BRIEF_SYNC_MS", 3_600_000);
        audienceBriefSyncWorker.start(briefSyncMs);
      }
    });
  });

  let shuttingDown = false;
  const shutdown = (reason: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    setDraining(true);
    console.log(JSON.stringify({ level: "info", msg: "shutting down ftdp-node", reason }));

    reaper.stopInterval();
    merkleWorker?.stop();
    meteringWorker?.stop();
    dailySnapshotWorker?.stop();
    forceRevokeWorker?.stop();
    audienceBriefSyncWorker?.stop();

    const forceExitTimer = setTimeout(() => {
      console.error(JSON.stringify({ level: "error", msg: "graceful shutdown timed out; forcing exit" }));
      process.exit(exitCode || 1);
    }, 10_000);
    forceExitTimer.unref?.();

    const forceCloseConnectionsTimer = setTimeout(() => {
      server.closeAllConnections?.();
    }, 8_000);
    forceCloseConnectionsTimer.unref?.();

    server.closeIdleConnections?.();
    const closeHttp = new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    const waitWorkerIdle = async (worker: unknown, timeoutMs = 5_000): Promise<void> => {
      if (!worker || typeof worker !== "object") return;
      const w = worker as { waitForIdle?: (ms?: number) => Promise<void>; running?: boolean };
      if (typeof w.waitForIdle === "function") {
        await w.waitForIdle(timeoutMs);
        return;
      }
      const deadline = Date.now() + timeoutMs;
      while (w.running === true && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 50);
          t.unref?.();
        });
      }
    };
    const waitWorkers = Promise.allSettled([
      reaper.waitForIdle(5_000),
      merkleWorker?.waitForIdle(5_000) ?? Promise.resolve(),
      meteringWorker?.waitForIdle(5_000) ?? Promise.resolve(),
      waitWorkerIdle(dailySnapshotWorker, 5_000),
      waitWorkerIdle(forceRevokeWorker, 5_000),
      waitWorkerIdle(audienceBriefSyncWorker, 5_000),
    ]);

    void Promise.allSettled([closeHttp, waitWorkers])
      .then(() => store.flush())
      .catch((err) => {
        console.error(JSON.stringify({ level: "error", msg: "store flush failed on shutdown", error: String(err) }));
      })
      .finally(() => {
        clearTimeout(forceCloseConnectionsTimer);
        clearTimeout(forceExitTimer);
        try {
          chainBridge?.destroy?.();
        } catch {
          // ignore
        }
        try {
          meteringEvmProvider?.destroy();
        } catch {
          // ignore
        }
        store.close();
        process.exit(exitCode);
      });
  };

  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => shutdown(sig, 0));
  }
  process.on("unhandledRejection", (reason) => {
    console.error(JSON.stringify({ level: "error", msg: "unhandledRejection", error: String(reason) }));
  });
  process.on("uncaughtException", (err) => {
    console.error(JSON.stringify({ level: "fatal", msg: "uncaughtException", error: String(err) }));
    shutdown("uncaughtException", 1);
  });
}

void bootstrap().catch((err) => {
  console.error(JSON.stringify({ level: "fatal", msg: "ftdp-node startup failed", error: String(err) }));
  store.close();
  process.exit(1);
});
