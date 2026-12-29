import { DefraClient } from "./defraClient";
import { IntervalRunner } from "./interval";
import { FtdpStore } from "./store";

export interface TrackedAcpGrant {
  grantKey: string;
  grantorDeploymentId: string;
  granteeDeploymentId: string;
  buyerDid: string;
  docIds: string[];
  peerMultiaddr?: string;
  expires: number; // Unix timestamp (seconds)
  status?: "activating" | "active";
  version?: number;
}

export interface ReapSummary {
  checkedAt: number;
  revokedGrants: number;
  revokedRelations: number;
  droppedReplicators: number;
}

/**
 * Local Zanzibar ACP does not auto-expire relationships on Unix timestamps.
 * `GrantExpirationReaper` tracks active `AccessPermissions` grants synced to `defradb.rs`,
 * persists them into `FtdpStore` with write-ahead `"activating"` records so restarts never
 * orphan active grants, and automatically revokes `licensed_reader` relations + drops P2P
 * peer replication once `grant.expires <= now`.
 */
export class GrantExpirationReaper {
  private readonly grants = new Map<string, TrackedAcpGrant>();
  private readonly runner: IntervalRunner;
  private reapQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly defra?: DefraClient, private readonly store?: FtdpStore) {
    this.rehydrateFromStore();
    this.runner = new IntervalRunner("reaper sweep", () => this.reapExpiredGrants());
  }

  private rehydrateFromStore(): void {
    const persisted = this.store?.state.acpGrants;
    if (!persisted || typeof persisted !== "object") return;
    for (const [key, grant] of Object.entries(persisted)) {
      if (grant && typeof grant === "object" && typeof grant.expires === "number") {
        this.grants.set(key, {
          ...grant,
          docIds: Array.isArray(grant.docIds) ? [...grant.docIds] : [],
          status: grant.status || "active",
          version: typeof grant.version === "number" ? grant.version : 1,
        });
      }
    }
  }

  private persistToStore(): void {
    if (!this.store) return;
    const obj: Record<string, TrackedAcpGrant> = {};
    for (const [key, grant] of this.grants.entries()) {
      obj[key] = grant;
    }
    this.store.state.acpGrants = obj;
    this.store.persist();
  }

  async activateGrant(grant: Omit<TrackedAcpGrant, "grantKey">): Promise<TrackedAcpGrant> {
    const grantKey = `${grant.grantorDeploymentId.toLowerCase()}:${grant.granteeDeploymentId.toLowerCase()}:${grant.buyerDid}`;
    const existing = this.grants.get(grantKey);
    const version = (existing?.version ?? 0) + 1;
    const activating: TrackedAcpGrant = {
      ...grant,
      docIds: [...grant.docIds],
      grantKey,
      status: "activating",
      version,
    };

    // Write-ahead persist BEFORE mutating DefraDB so a crash midway cannot orphan ACP relations/replicators
    this.grants.set(grantKey, activating);
    this.persistToStore();

    if (this.defra) {
      for (const docId of activating.docIds) {
        await this.defra.addDocumentRelation({
          collection: "FtdpAnonRecord",
          docId,
          relation: "licensed_reader",
          actorDid: activating.buyerDid,
        });
      }
      if (activating.peerMultiaddr) {
        await this.defra.addP2pReplicator({
          collection: "FtdpAnonRecord",
          peerMultiaddr: activating.peerMultiaddr,
        });
      }
    }

    const current = this.grants.get(grantKey);
    if (current && current.version === version) {
      const full: TrackedAcpGrant = { ...activating, status: "active" };
      this.grants.set(grantKey, full);
      this.persistToStore();
      return full;
    }
    return current ?? { ...activating, status: "active" };
  }

  getActiveGrants(): TrackedAcpGrant[] {
    return Array.from(this.grants.values());
  }

  async reapExpiredGrants(nowSec = Math.floor(Date.now() / 1000)): Promise<ReapSummary> {
    // Serialize overlapping reaper sweeps via promise chain mutex
    const run = this.reapQueue.then(
      () => this.runReapSweep(nowSec),
      () => this.runReapSweep(nowSec)
    );
    this.reapQueue = run.catch(() => {});
    return run;
  }

  private async runReapSweep(nowSec: number): Promise<ReapSummary> {
    let revokedGrants = 0;
    let revokedRelations = 0;
    let droppedReplicators = 0;

    for (const [key, snapshot] of Array.from(this.grants.entries())) {
      if (snapshot.expires > nowSec) continue;
      const expectedVersion = snapshot.version ?? 0;
      const expectedExpires = snapshot.expires;

      try {
        if (this.defra) {
          for (const docId of snapshot.docIds) {
            await this.defra.deleteDocumentRelation({
              collection: "FtdpAnonRecord",
              docId,
              relation: "licensed_reader",
              actorDid: snapshot.buyerDid,
            });
            revokedRelations += 1;
          }
          if (snapshot.peerMultiaddr) {
            await this.defra.removeP2pReplicator({
              collection: "FtdpAnonRecord",
              peerMultiaddr: snapshot.peerMultiaddr,
            });
            droppedReplicators += 1;
          }
        } else {
          revokedRelations += snapshot.docIds.length;
          if (snapshot.peerMultiaddr) droppedReplicators += 1;
        }

        // Only remove grant if it was not renewed/replaced while awaiting DefraDB deletes
        const current = this.grants.get(key);
        if (
          current &&
          (current.version ?? 0) === expectedVersion &&
          current.expires === expectedExpires
        ) {
          this.grants.delete(key);
          this.persistToStore();
          revokedGrants += 1;
        }
      } catch (err) {
        console.error(JSON.stringify({ level: "error", msg: "failed to reap grant", grantKey: key, error: String(err) }));
      }
    }

    return { checkedAt: nowSec, revokedGrants, revokedRelations, droppedReplicators };
  }

  startInterval(intervalMs = 60_000) {
    this.runner.start(intervalMs);
  }

  stopInterval() {
    this.runner.stop();
  }

  async waitForIdle(timeoutMs = 5_000): Promise<void> {
    await this.runner.waitForIdle(timeoutMs);
  }
}
