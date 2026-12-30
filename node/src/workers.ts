import crypto from "crypto";
import { Signer } from "ethers";
import {
  HolderShareUpdate,
  signSetSharesMultiMeta,
  SolanaDataUnionClient,
  SolanaInstructionPlan,
} from "@ftdp/sdk";
import { FtdpStore } from "./store";
import { ChainBridge } from "./chainBridge";
import { GrantExpirationReaper } from "./reaper";
import { IntervalRunner } from "./interval";
import { meterUnionContributionsAsync } from "./metering";

export interface MerkleWorkerRunResult {
  checkedDeployments: number;
  committed: Array<{ deploymentId: string; merkleRoot: string; txHash: string }>;
  skippedUnchanged: number;
}

/**
 * Periodically commits updated opt-in consent Merkle roots to `AccessPermissions.setOptInMerkleRoot()`.
 * Idempotent: tracks the last committed root per deployment and skips unchanged deployments to save gas.
 */
export class MerkleCommitWorker {
  private readonly lastCommittedRoot = new Map<string, string>();
  private readonly runner: IntervalRunner;

  constructor(private readonly store: FtdpStore, private readonly chainBridge: ChainBridge) {
    this.runner = new IntervalRunner("merkle commit worker", () => this.runOnce());
  }

  async runOnce(): Promise<MerkleWorkerRunResult> {
    const depIds = Object.keys(this.store.state.userFlags);
    const committed: Array<{ deploymentId: string; merkleRoot: string; txHash: string }> = [];
    let skippedUnchanged = 0;

    for (const depId of depIds) {
      const summary = this.store.getMerkleSummary(depId);
      if (summary.leafCount === 0 || summary.stale) continue;

      if (this.lastCommittedRoot.get(depId) === summary.root) {
        skippedUnchanged += 1;
        continue;
      }

      try {
        const { txHash } = await this.chainBridge.commitOptInMerkleRoot(depId, summary.root);
        this.lastCommittedRoot.set(depId, summary.root);
        committed.push({ deploymentId: depId, merkleRoot: summary.root, txHash });
      } catch (err) {
        console.error(JSON.stringify({ level: "error", msg: "merkle commit failed", deploymentId: depId, error: String(err) }));
      }
    }

    return { checkedDeployments: depIds.length, committed, skippedUnchanged };
  }

  start(intervalMs = 300_000) {
    this.runner.start(intervalMs);
  }

  stop() {
    this.runner.stop();
  }

  async waitForIdle(timeoutMs = 5_000): Promise<void> {
    await this.runner.waitForIdle(timeoutMs);
  }
}

export interface EvmShareRelayPayload {
  unionId: string;
  splitterAddress: string;
  updates: HolderShareUpdate[];
  deadline: bigint;
  v: number;
  r: string;
  s: string;
}

export interface DualChainMeteringWorkerOptions {
  store: FtdpStore;
  evmSigner?: Pick<Signer, "signTypedData">;
  evmChainId?: bigint;
  getEvmNonce?: (splitterAddress: string) => Promise<bigint>;
  onEvmRelay?: (payload: EvmShareRelayPayload) => Promise<boolean | void>;
  solanaOwnerPubkey?: string;
  onSolanaRelay?: (unionId: string, plans: SolanaInstructionPlan[]) => Promise<boolean | void>;
  requiredFlags?: bigint;
  weightPerRecord?: bigint;
  persistDigests?: boolean;
}

export interface MeteringWorkerRunResult {
  checkedUnions: number;
  evmRelayed: number;
  solanaRelayed: number;
  skippedUnchanged: number;
}

/**
 * Periodically meters consented contributions across all registered Data Unions,
 * detects changes via deterministic per-chain digests, signs EIP-712 `SetSharesMulti` payloads for EVM
 * and builds Anchor `modify_shares` instruction plans for Solana `admin` unions.
 */
export class DualChainMeteringWorker {
  private readonly lastEvmDigest = new Map<string, string>();
  private readonly lastSolanaDigest = new Map<string, string>();
  private readonly runner: IntervalRunner;

  constructor(private readonly opts: DualChainMeteringWorkerOptions) {
    this.rehydrateDigests();
    this.runner = new IntervalRunner("metering worker", () => this.runOnce());
  }

  private rehydrateDigests(): void {
    if (!this.opts.persistDigests) return;
    const persisted = (this.opts.store.state as { meteringDigests?: { evm?: Record<string, string>; solana?: Record<string, string> } }).meteringDigests;
    if (persisted?.evm) {
      for (const [k, v] of Object.entries(persisted.evm)) this.lastEvmDigest.set(k, v);
    }
    if (persisted?.solana) {
      for (const [k, v] of Object.entries(persisted.solana)) this.lastSolanaDigest.set(k, v);
    }
  }

  private saveDigests(): void {
    if (!this.opts.persistDigests) return;
    const state = this.opts.store.state as { meteringDigests?: { evm: Record<string, string>; solana: Record<string, string> } };
    state.meteringDigests = {
      evm: Object.fromEntries(this.lastEvmDigest.entries()),
      solana: Object.fromEntries(this.lastSolanaDigest.entries()),
    };
    this.opts.store.persist({ piiDirty: false });
  }

  async runOnce(nowSec = Math.floor(Date.now() / 1000)): Promise<MeteringWorkerRunResult> {
    const unions = Object.values(this.opts.store.state.unions);
    const requiredFlags = this.opts.requiredFlags ?? 0n;
    const weightPerRecord = this.opts.weightPerRecord ?? 100n;

    let evmRelayed = 0;
    let solanaRelayed = 0;
    let skippedUnchanged = 0;

    for (const union of unions) {
      const { evmUpdates, solanaUpdates } = await meterUnionContributionsAsync(this.opts.store, union, {
        requiredFlags,
        weightPerRecord,
      });

      if (evmUpdates.length === 0 && solanaUpdates.length === 0) continue;

      const evmDigest = crypto
        .createHash("sha256")
        .update(JSON.stringify(evmUpdates.map((u) => [u.shareholder, u.shares.toString()])))
        .digest("hex");
      const solDigest = crypto
        .createHash("sha256")
        .update(JSON.stringify(solanaUpdates.map((u) => [u.shareholder, u.shares])))
        .digest("hex");

      const evmSplitter = union.evm?.splitterAddress || union.splitterAddress;
      const canRelayEvm = Boolean(evmSplitter && evmUpdates.length > 0 && this.opts.evmSigner && this.opts.onEvmRelay);
      // Skip `spl-transfer-hook` unions — they track shares via Token-2022 balances, not `modify_shares`
      const canRelaySol = Boolean(
        union.solana &&
          union.solana.variant !== "spl-transfer-hook" &&
          solanaUpdates.length > 0 &&
          this.opts.solanaOwnerPubkey &&
          this.opts.onSolanaRelay
      );

      const evmChanged = canRelayEvm && this.lastEvmDigest.get(union.id) !== evmDigest;
      const solChanged = canRelaySol && this.lastSolanaDigest.get(union.id) !== solDigest;

      if (!evmChanged && !solChanged) {
        if (canRelayEvm || canRelaySol) skippedUnchanged += 1;
        continue;
      }

      if (evmChanged && evmSplitter && this.opts.evmSigner && this.opts.onEvmRelay) {
        try {
          const resolvedChainId = this.opts.evmChainId ?? (union.evm?.chainId !== undefined ? BigInt(union.evm.chainId) : undefined);
          if (resolvedChainId === undefined) {
            throw new Error(`Missing evmChainId for union "${union.id}" (configure FTDP_CHAIN_ID)`);
          }
          const baseNonce = this.opts.getEvmNonce ? await this.opts.getEvmNonce(evmSplitter) : 0n;
          const deadline = BigInt(nowSec + 3600);
          // Chunk EVM setSharesMultiMeta batches to <= 150 updates per tx (configurable 1..200) to avoid block gas OOG reverts
          const rawBatchSize = Number(process.env.FTDP_EVM_SHARES_BATCH_SIZE || 150);
          const evmBatchSize = Number.isFinite(rawBatchSize)
            ? Math.max(1, Math.min(200, Math.floor(rawBatchSize)))
            : 150;
          let chunkIdx = 0;
          let allChunksSubmitted = true;
          for (let offset = 0; offset < evmUpdates.length; offset += evmBatchSize) {
            const updateChunk = evmUpdates.slice(offset, offset + evmBatchSize);
            const signed = await signSetSharesMultiMeta(this.opts.evmSigner, {
              splitterAddress: evmSplitter,
              chainId: resolvedChainId,
              updates: updateChunk,
              nonce: baseNonce + BigInt(chunkIdx),
              deadline,
            });
            const outcome = await this.opts.onEvmRelay({
              unionId: union.id,
              splitterAddress: evmSplitter,
              updates: updateChunk,
              ...signed,
            });
            if (outcome === false) {
              allChunksSubmitted = false;
              break;
            }
            chunkIdx += 1;
          }
          if (allChunksSubmitted) {
            this.lastEvmDigest.set(union.id, evmDigest);
            this.saveDigests();
            evmRelayed += 1;
          }
        } catch (err) {
          console.error(JSON.stringify({ level: "error", msg: "EVM metering relay failed", unionId: union.id, error: String(err) }));
        }
      }

      if (solChanged && union.solana && this.opts.solanaOwnerPubkey && this.opts.onSolanaRelay) {
        try {
          const solClient = new SolanaDataUnionClient(union.solana);
          const plans = solClient.buildAdminShareUpdates(this.opts.solanaOwnerPubkey, solanaUpdates);
          const outcome = await this.opts.onSolanaRelay(union.id, plans);
          if (outcome !== false) {
            this.lastSolanaDigest.set(union.id, solDigest);
            this.saveDigests();
            solanaRelayed += 1;
          }
        } catch (err) {
          console.error(JSON.stringify({ level: "error", msg: "Solana metering relay failed", unionId: union.id, error: String(err) }));
        }
      }
    }

    return { checkedUnions: unions.length, evmRelayed, solanaRelayed, skippedUnchanged };
  }

  start(intervalMs = 600_000) {
    this.runner.start(intervalMs);
  }

  stop() {
    this.runner.stop();
  }

  async waitForIdle(timeoutMs = 5_000): Promise<void> {
    await this.runner.waitForIdle(timeoutMs);
  }
}

/**
 * Syncs on-chain `AccessPermissions.AccessSet` events into `GrantExpirationReaper`
 * so purchased grants automatically provision DefraDB Zanzibar ACP `licensed_reader` relations
 * and auto-revoke when `expires` lapses.
 */
export async function syncAccessSetEventToReaper(params: {
  reaper: GrantExpirationReaper;
  grantorDeploymentId: string;
  granteeDeploymentId: string;
  buyerDid: string;
  docIds: string[];
  peerMultiaddr?: string;
  expires: number;
}) {
  return params.reaper.activateGrant({
    grantorDeploymentId: params.grantorDeploymentId,
    granteeDeploymentId: params.granteeDeploymentId,
    buyerDid: params.buyerDid,
    docIds: params.docIds,
    peerMultiaddr: params.peerMultiaddr,
    expires: params.expires,
  });
}
