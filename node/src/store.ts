import crypto from "crypto";
import fs from "fs";
import path from "path";
import { ConsentMerkleTree, DataUnionRecord, DeploymentConfig, FtdpRecord, MarketOfferSummary } from "@ftdp/sdk";
import { DomainVerificationRecord } from "./domains";

export interface OrganizationRecord {
  id: string;
  name: string;
  adminAddress: string;
  createdAt: number;
}

export interface StoredAnonRecord {
  meta: FtdpRecord["meta"];
  flags: string;
  anon: Record<string, unknown>;
}

export interface StoredPiiRecord {
  recordId: string;
  deploymentId: string;
  uidHash: string;
  pii: Record<string, unknown>;
  storedAt: number;
}

export interface NodeSnapshot {
  organizations: Record<string, OrganizationRecord>;
  deployments: Record<string, DeploymentConfig>;
  unions: Record<string, DataUnionRecord>;
  /** deploymentId => (uidHash => latest consent flags bitmask string) */
  userFlags: Record<string, Record<string, string>>;
  /** deploymentId => StoredAnonRecord[] */
  anonRecords: Record<string, StoredAnonRecord[]>;
  /** marketAddress (lowercase) => MarketOfferSummary[] */
  marketOffers: Record<string, MarketOfferSummary[]>;
  /** deploymentId => DNS TXT verified domain records */
  domains?: Record<string, DomainVerificationRecord[]>;
  /** deploymentId => SHA-256 hex digest of per-deployment ingestion write token (`x-ftdp-write-token`) */
  deploymentWriteTokens?: Record<string, string>;
  /** Persisted DefraDB Zanzibar ACP grants tracked by GrantExpirationReaper */
  acpGrants?: Record<string, import("./reaper").TrackedAcpGrant>;
  /** Agentic Data Economy state (x402, MCP keys, receipts, stewards, KYA, A2A RFDs, webhooks) */
  agentic?: Record<string, unknown>;
}

export interface PiiSnapshot {
  /** deploymentId => StoredPiiRecord[] (physically segregated from anonRecords) */
  piiRecords: Record<string, StoredPiiRecord[]>;
}

export class FtdpStore {
  public state: NodeSnapshot;
  public piiVault: PiiSnapshot;
  private readonly dataDir?: string;

  constructor(dataDir?: string) {
    this.dataDir = dataDir;
    this.state = {
      organizations: {},
      deployments: {},
      unions: {},
      userFlags: {},
      anonRecords: {},
      marketOffers: {},
      domains: {},
    };
    this.piiVault = { piiRecords: {} };
    if (this.dataDir) {
      this.loadFromDisk();
    }
  }

  private get statePath(): string {
    return path.join(this.dataDir!, "ftdp-state.json");
  }

  private get piiPath(): string {
    return path.join(this.dataDir!, "ftdp-pii-vault.json");
  }

  private loadFromDisk() {
    fs.mkdirSync(this.dataDir!, { recursive: true });
    if (fs.existsSync(this.statePath)) {
      const loaded = JSON.parse(fs.readFileSync(this.statePath, "utf8")) as Partial<NodeSnapshot>;
      this.state = {
        organizations: loaded.organizations || {},
        deployments: loaded.deployments || {},
        unions: loaded.unions || {},
        userFlags: loaded.userFlags || {},
        anonRecords: loaded.anonRecords || {},
        marketOffers: loaded.marketOffers || {},
        domains: loaded.domains || {},
        ...(loaded.deploymentWriteTokens ? { deploymentWriteTokens: loaded.deploymentWriteTokens } : {}),
        ...(loaded.acpGrants ? { acpGrants: loaded.acpGrants } : {}),
        ...(loaded.agentic ? { agentic: loaded.agentic } : {}),
      };
    }
    if (fs.existsSync(this.piiPath)) {
      const loadedPii = JSON.parse(fs.readFileSync(this.piiPath, "utf8")) as Partial<PiiSnapshot>;
      this.piiVault = { piiRecords: loadedPii.piiRecords || {} };
    }
  }

  private writeAtomicPrivateFile(targetPath: string, content: string, tmpSuffix: string) {
    const tmpPath = `${targetPath}.${tmpSuffix}`;
    let fd: number | undefined;
    try {
      fd = fs.openSync(tmpPath, "w", 0o600);
      fs.writeFileSync(fd, content, "utf8");
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(tmpPath, targetPath);
      try {
        fs.chmodSync(targetPath, 0o600);
      } catch {
        // Best effort on platforms that ignore POSIX chmod
      }
    } catch (err) {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      throw err;
    }
  }

  persist() {
    if (!this.dataDir) return;
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    // Atomic write via unique 0o600 temp file + fsync + rename (compact JSON to minimize event-loop stalls & disk footprint)
    const tmpSuffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    this.writeAtomicPrivateFile(this.statePath, JSON.stringify(this.state), tmpSuffix);
    this.writeAtomicPrivateFile(this.piiPath, JSON.stringify(this.piiVault), tmpSuffix);
    // Best-effort directory fsync for crash durability (not supported on Windows/some filesystems)
    try {
      const dirFd = fs.openSync(this.dataDir, "r");
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      // Ignore EINVAL/EPERM on platforms that disallow fsync on directory descriptors
    }
  }

  setDeploymentWriteToken(deploymentId: string, writeTokenHash: string): void {
    if (!this.state.deploymentWriteTokens) this.state.deploymentWriteTokens = {};
    this.state.deploymentWriteTokens[deploymentId] = writeTokenHash.trim().toLowerCase();
  }

  getDeploymentWriteTokenHash(deploymentId: string): string | undefined {
    const stored = this.state.deploymentWriteTokens?.[deploymentId];
    if (stored && typeof stored === "string") return stored;
    const dep = this.state.deployments[deploymentId] as (DeploymentConfig & { writeTokenHash?: string }) | undefined;
    return typeof dep?.writeTokenHash === "string" && dep.writeTokenHash.trim()
      ? dep.writeTokenHash.trim().toLowerCase()
      : undefined;
  }

  verifyDeploymentWriteToken(deploymentId: string, candidateToken: string | undefined): boolean {
    if (!candidateToken || typeof candidateToken !== "string") return false;
    const trimmed = candidateToken.trim();
    if (!trimmed) return false;
    const expectedHash = this.getDeploymentWriteTokenHash(deploymentId);
    if (!expectedHash) return false;
    const candidateHash = crypto.createHash("sha256").update(trimmed, "utf8").digest("hex");
    const a = crypto.createHash("sha256").update(candidateHash, "utf8").digest();
    const b = crypto.createHash("sha256").update(expectedHash, "utf8").digest();
    return crypto.timingSafeEqual(a, b);
  }

  hasRecordId(deploymentId: string, recordId: string): boolean {
    const recs = this.state.anonRecords[deploymentId];
    if (!recs) return false;
    return recs.some((r) => r.meta.recordId === recordId);
  }

  buildConsentTree(deploymentId: string): ConsentMerkleTree {
    const map = this.state.userFlags[deploymentId] || {};
    const entries = Object.entries(map).map(([uidHash, flags]) => ({
      uidHash,
      flags: BigInt(flags),
    }));
    return new ConsentMerkleTree(entries);
  }

  addRecord(deploymentId: string, record: FtdpRecord): { added: boolean; duplicate: boolean } {
    if (!this.state.anonRecords[deploymentId]) this.state.anonRecords[deploymentId] = [];
    if (!this.state.userFlags[deploymentId]) this.state.userFlags[deploymentId] = {};

    if (this.hasRecordId(deploymentId, record.meta.recordId)) {
      return { added: false, duplicate: true };
    }

    this.state.anonRecords[deploymentId].push({
      meta: record.meta,
      flags: record.flags,
      anon: record.anon,
    });
    this.state.userFlags[deploymentId][record.meta.uidHash.toLowerCase()] = record.flags;

    if (record.pii && Object.keys(record.pii).length > 0) {
      if (!this.piiVault.piiRecords[deploymentId]) this.piiVault.piiRecords[deploymentId] = [];
      this.piiVault.piiRecords[deploymentId].push({
        recordId: record.meta.recordId,
        deploymentId,
        uidHash: record.meta.uidHash,
        pii: record.pii,
        storedAt: Math.floor(Date.now() / 1000),
      });
    }
    this.persist();
    return { added: true, duplicate: false };
  }

  deleteDeploymentData(deploymentId: string) {
    delete this.state.deployments[deploymentId];
    if (this.state.deploymentWriteTokens) delete this.state.deploymentWriteTokens[deploymentId];
    if (this.state.domains) delete this.state.domains[deploymentId];
    delete this.state.anonRecords[deploymentId];
    delete this.state.userFlags[deploymentId];
    delete this.piiVault.piiRecords[deploymentId];
    for (const union of Object.values(this.state.unions)) {
      union.deploymentIds = union.deploymentIds.filter((id) => id !== deploymentId);
    }
    const depLower = deploymentId.toLowerCase();
    if (this.state.acpGrants) {
      for (const [k, grant] of Object.entries(this.state.acpGrants)) {
        if (
          grant.grantorDeploymentId?.toLowerCase() === depLower ||
          grant.granteeDeploymentId?.toLowerCase() === depLower
        ) {
          delete this.state.acpGrants[k];
        }
      }
    }
    const ag = this.state.agentic as Record<string, unknown> | undefined;
    if (ag) {
      const privateUnions = ag.privateUnions as Record<string, { deploymentIds?: string[] }> | undefined;
      if (privateUnions) {
        for (const pu of Object.values(privateUnions)) {
          if (Array.isArray(pu.deploymentIds)) {
            pu.deploymentIds = pu.deploymentIds.filter((id: string) => id !== deploymentId);
          }
        }
      }
      const cleanRooms = ag.cleanRooms as Record<string, { datasets?: Array<{ deploymentId?: string }> }> | undefined;
      if (cleanRooms) {
        for (const cr of Object.values(cleanRooms)) {
          if (Array.isArray(cr.datasets)) {
            cr.datasets = cr.datasets.filter((ds) => ds.deploymentId !== deploymentId);
          }
        }
      }
      const complianceConsents = ag.complianceConsents as Record<string, { deploymentId?: string }> | undefined;
      if (complianceConsents) {
        for (const [k, rec] of Object.entries(complianceConsents)) {
          if (rec?.deploymentId === deploymentId) delete complianceConsents[k];
        }
      }
      const complianceEpochs = ag.complianceEpochs as Record<string, { deploymentId?: string }> | undefined;
      if (complianceEpochs) {
        for (const [k, rec] of Object.entries(complianceEpochs)) {
          if (rec?.deploymentId === deploymentId) delete complianceEpochs[k];
        }
      }
      const sealedEnvelopes = ag.sealedEnvelopes as
        | Record<string, { resourceId?: string; ownerActorId?: string; deploymentId?: string }>
        | undefined;
      if (sealedEnvelopes) {
        for (const [k, rec] of Object.entries(sealedEnvelopes)) {
          if (
            rec?.deploymentId === deploymentId ||
            rec?.ownerActorId === deploymentId ||
            rec?.resourceId === `deployment:${deploymentId}`
          ) {
            delete sealedEnvelopes[k];
          }
        }
      }
      const capabilityRecords = ag.capabilityRecords as
        | Record<string, { res?: string; ownerActorId?: string; deploymentId?: string }>
        | undefined;
      if (capabilityRecords) {
        for (const [k, rec] of Object.entries(capabilityRecords)) {
          if (
            rec?.deploymentId === deploymentId ||
            rec?.ownerActorId === deploymentId ||
            rec?.res === `deployment:${deploymentId}`
          ) {
            delete capabilityRecords[k];
          }
        }
      }
      const contextTraitProofs = ag.contextTraitProofs as
        | Record<string, { ownerKey?: string; deploymentId?: string }>
        | undefined;
      if (contextTraitProofs) {
        for (const [k, rec] of Object.entries(contextTraitProofs)) {
          if (rec?.deploymentId === deploymentId || rec?.ownerKey === deploymentId) {
            delete contextTraitProofs[k];
          }
        }
      }
      const computeEpochBudgets = ag.computeEpochBudgets as Record<string, unknown> | undefined;
      if (computeEpochBudgets) {
        const prefix = `${deploymentId}:`;
        for (const k of Object.keys(computeEpochBudgets)) {
          if (k.startsWith(prefix)) delete computeEpochBudgets[k];
        }
      }
    }
    this.persist();
  }
}
