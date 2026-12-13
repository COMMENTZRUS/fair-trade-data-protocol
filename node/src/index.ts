import { ethers } from "ethers";
import { ADMIN_SPLITTER_ABI, hashUserId, STANDARD_CONSENT_FLAGS } from "@ftdp/sdk";
import { createFtdpServer } from "./server";
import { FtdpStore } from "./store";
import { DefraClient } from "./defraClient";
import { PiiEnvelopeCrypto } from "./piiCrypto";
import { EthersChainBridge } from "./chainBridge";
import { GrantExpirationReaper } from "./reaper";
import { DualChainMeteringWorker, MerkleCommitWorker } from "./workers";

function ensureCanonicalSolanaUnions(store: FtdpStore) {
  const cluster = (process.env.FTDP_SOLANA_CLUSTER || "mainnet-beta") as "mainnet-beta" | "devnet" | "localnet";
  const adminPid =
    process.env.FTDP_SOLANA_ADMIN_UNION_PROGRAM_ID || "5wHkEuLUCebJJ99fTbCqDJsHd6sY2ydfabcUTSb1y8uK";
  const splPid =
    process.env.FTDP_SOLANA_SPL_UNION_PROGRAM_ID || "7SnCic1zDU5M7a4GvYTNHjZH7y4ykbrRknLC5nRmyFsw";
  const usdcMint =
    process.env.FTDP_SOLANA_USDC_MINT || "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  let changed = false;

  const existingAdmin = store.state.unions["ftdp-panorama-behavioral-ad-union"];
  if (!existingAdmin) {
    store.state.unions["ftdp-panorama-behavioral-ad-union"] = {
      id: "ftdp-panorama-behavioral-ad-union",
      name: "Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — USDC MultiSplitter)",
      chainMode: "solana",
      solana: {
        cluster,
        programId: adminPid,
        splitterPda: adminPid,
        variant: "admin",
        payoutMint: usdcMint,
        payoutSymbol: "USDC",
      },
      kind: "ADMIN_CONTROLLED",
      deploymentIds: Object.keys(store.state.deployments),
      createdAt: Math.floor(Date.now() / 1000),
    };
    changed = true;
  } else if (existingAdmin.solana) {
    if (existingAdmin.solana.programId !== adminPid) {
      existingAdmin.solana.programId = adminPid;
      if (
        existingAdmin.solana.splitterPda === "4oo3DPXPuCiAYEdwatSFi498G1o2ZBCe1uqJmCSBuGSz" ||
        existingAdmin.solana.splitterPda === "ENHUBZnTAaLhnWhmqBkcJzhiZWpXGZXa6L1e1DBy95FN"
      ) {
        existingAdmin.solana.splitterPda = adminPid;
      }
      changed = true;
    }
    if (existingAdmin.solana.payoutMint !== usdcMint || existingAdmin.solana.payoutSymbol !== "USDC") {
      existingAdmin.solana.payoutMint = usdcMint;
      existingAdmin.solana.payoutSymbol = "USDC";
      existingAdmin.name = "Panorama Behavioral Ad Data Union (Solana Mainnet-Beta — USDC MultiSplitter)";
      changed = true;
    }
  }

  const existingSpl = store.state.unions["ftdp-spl-transfer-hook-union-mainnet"];
  if (!existingSpl) {
    store.state.unions["ftdp-spl-transfer-hook-union-mainnet"] = {
      id: "ftdp-spl-transfer-hook-union-mainnet",
      name: "FTDP Transfer-Hook USDC Data Union (Solana Mainnet-Beta — MultiSplitter)",
      chainMode: "solana",
      solana: {
        cluster,
        programId: splPid,
        splitterPda: splPid,
        variant: "spl-transfer-hook",
        payoutMint: usdcMint,
        payoutSymbol: "USDC",
        splitMints: [usdcMint],
      },
      kind: "ERC20_SHARES",
      deploymentIds: Object.keys(store.state.deployments),
      createdAt: Math.floor(Date.now() / 1000),
    };
    changed = true;
  } else if (existingSpl.solana) {
    if (existingSpl.solana.programId !== splPid) {
      existingSpl.solana.programId = splPid;
      if (existingSpl.solana.splitterPda === "412hhEqVzEcx6xhWemRP4TZcaffzensarnnzpCmHXgo9") {
        existingSpl.solana.splitterPda = splPid;
      }
      changed = true;
    }
    if (existingSpl.solana.payoutMint !== usdcMint || existingSpl.solana.payoutSymbol !== "USDC") {
      existingSpl.solana.payoutMint = usdcMint;
      existingSpl.solana.payoutSymbol = "USDC";
      existingSpl.solana.splitMints = [usdcMint];
      changed = true;
    }
  }

  if (changed) {
    store.persist();
  }
}

function seedDemoData(store: FtdpStore) {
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

  const defaultFlags = [
    { bit: 0, mask: "1", name: "Analytics", description: "Anonymous usage telemetry" },
    { bit: 1, mask: "2", name: "News Data Union", description: "Share de-identified reading & curation signals" },
    { bit: 2, mask: "4", name: "AI Training", description: "License anonymized signals to AI labs" },
    { bit: 3, mask: "8", name: "Ad Personalization", description: "Fair Trade Data Ad Network preferences" },
  ];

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
    flags: (STANDARD_CONSENT_FLAGS.ANALYTICS | STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION | STANDARD_CONSENT_FLAGS.AI_TRAINING).toString(),
    anon: {
      event: "story_curated",
      topic: "ai-infrastructure",
      sentiment: 0.92,
      contributorWallet: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
    },
    pii: { email: "alice@example.com" },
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
      description: "De-identified curation, topic velocity, and karma signals pooled from Panorama & Top News. Proceeds split in O(1) via Tier-1/Tier-2 MultiSplitters.",
      paymentToken: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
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

const port = Number(process.env.PORT || 4000);
const host = process.env.HOST || "0.0.0.0";
const store = new FtdpStore(process.env.FTDP_DATA_DIR || undefined);

if (process.env.FTDP_SEED_DEMO === "true") {
  seedDemoData(store);
}
ensureCanonicalSolanaUnions(store);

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

const reaper = new GrantExpirationReaper(defraClient);
reaper.startInterval(Number(process.env.FTDP_REAPER_INTERVAL_MS || 60_000));

let merkleWorker: MerkleCommitWorker | undefined;
let meteringWorker: DualChainMeteringWorker | undefined;

if (process.env.FTDP_ENABLE_WORKERS === "true") {
  if (chainBridge) {
    merkleWorker = new MerkleCommitWorker(store, chainBridge);
    merkleWorker.start(Number(process.env.FTDP_MERKLE_INTERVAL_MS || 300_000));
  }

  const rpcUrl = process.env.FTDP_RPC_URL;
  const operatorKey = process.env.FTDP_OPERATOR_PRIVATE_KEY;
  if (rpcUrl && operatorKey) {
    const provider = new ethers.JsonRpcProvider(rpcUrl);
    const wallet = new ethers.Wallet(operatorKey, provider);
    meteringWorker = new DualChainMeteringWorker({
      store,
      evmSigner: wallet,
      evmChainId: BigInt(process.env.FTDP_CHAIN_ID || "100"),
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
        console.log(
          JSON.stringify({
            level: "info",
            msg: "relayed EVM setSharesMultiMeta",
            unionId: payload.unionId,
            txHash: tx.hash,
          })
        );
      },
      solanaOwnerPubkey: process.env.FTDP_SOLANA_OWNER_PUBKEY || undefined,
      onSolanaRelay: async (unionId, plans) => {
        console.log(
          JSON.stringify({
            level: "info",
            msg: "generated Solana Data Union modify_shares plans",
            unionId,
            instructionCount: plans.length,
          })
        );
      },
    });
    meteringWorker.start(Number(process.env.FTDP_METERING_INTERVAL_MS || 600_000));
  }
}

const { server } = createFtdpServer({
  store,
  apiKey: process.env.FTDP_API_KEY || undefined,
  jwtSecret: process.env.FTDP_JWT_SECRET || undefined,
  corsOrigin: process.env.FTDP_CORS_ORIGIN || "*",
  rpcUrl: process.env.FTDP_RPC_URL || undefined,
  accessPermissionsAddress: process.env.FTDP_ACCESS_PERMISSIONS_ADDRESS || undefined,
  defraClient,
  piiCrypto: new PiiEnvelopeCrypto(process.env.FTDP_PII_MASTER_KEY || undefined),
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
      storageDriver: defraClient ? "defradb" : process.env.FTDP_DATA_DIR ? "file" : "memory",
      workersEnabled: Boolean(merkleWorker || meteringWorker),
    })
  );
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(JSON.stringify({ level: "info", msg: "shutting down ftdp-node", signal: sig }));
    reaper.stopInterval();
    merkleWorker?.stop();
    meteringWorker?.stop();
    server.close(() => process.exit(0));
  });
}
