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
 * persists them into `FtdpStore` so restarts never orphan active grants, and automatically
 * revokes `licensed_reader` relations + drops P2P peer replication once `grant.expires <= now`.
 */
export class GrantExpirationReaper {
  private readonly grants = new Map<string, TrackedAcpGrant>();
  private readonly runner: IntervalRunner;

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
    const full: TrackedAcpGrant = { ...grant, grantKey };

    if (this.defra) {
      for (const docId of full.docIds) {
        await this.defra.addDocumentRelation({
          collection: "FtdpAnonRecord",
          docId,
          relation: "licensed_reader",
          actorDid: full.buyerDid,
        });
      }
      if (full.peerMultiaddr) {
        await this.defra.addP2pReplicator({
          collection: "FtdpAnonRecord",
          peerMultiaddr: full.peerMultiaddr,
        });
      }
    }

    this.grants.set(grantKey, full);
    this.persistToStore();
    return full;
  }

  getActiveGrants(): TrackedAcpGrant[] {
    return Array.from(this.grants.values());
  }

  async reapExpiredGrants(nowSec = Math.floor(Date.now() / 1000)): Promise<ReapSummary> {
    let revokedGrants = 0;
    let revokedRelations = 0;
    let droppedReplicators = 0;

    for (const [key, grant] of Array.from(this.grants.entries())) {
      if (grant.expires > nowSec) continue;

      try {
        if (this.defra) {
          for (const docId of grant.docIds) {
            await this.defra.deleteDocumentRelation({
              collection: "FtdpAnonRecord",
              docId,
              relation: "licensed_reader",
              actorDid: grant.buyerDid,
            });
            revokedRelations += 1;
          }
          if (grant.peerMultiaddr) {
            await this.defra.removeP2pReplicator({
              collection: "FtdpAnonRecord",
              peerMultiaddr: grant.peerMultiaddr,
            });
            droppedReplicators += 1;
          }
        } else {
          revokedRelations += grant.docIds.length;
          if (grant.peerMultiaddr) droppedReplicators += 1;
        }

        this.grants.delete(key);
        revokedGrants += 1;
      } catch (err) {
        console.error(JSON.stringify({ level: "error", msg: "failed to reap grant", grantKey: key, error: String(err) }));
      }
    }

    if (revokedGrants > 0) {
      this.persistToStore();
    }

    return { checkedAt: nowSec, revokedGrants, revokedRelations, droppedReplicators };
  }

  startInterval(intervalMs = 60_000) {
    this.runner.start(intervalMs);
  }

  stopInterval() {
    this.runner.stop();
  }
}
