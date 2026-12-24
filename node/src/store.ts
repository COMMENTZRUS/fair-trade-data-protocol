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
        ...(loaded.acpGrants ? { acpGrants: loaded.acpGrants } : {}),
        ...(loaded.agentic ? { agentic: loaded.agentic } : {}),
      };
    }
    if (fs.existsSync(this.piiPath)) {
      const loadedPii = JSON.parse(fs.readFileSync(this.piiPath, "utf8")) as Partial<PiiSnapshot>;
      this.piiVault = { piiRecords: loadedPii.piiRecords || {} };
    }
  }

  persist() {
    if (!this.dataDir) return;
    fs.mkdirSync(this.dataDir, { recursive: true });
    // Atomic write via unique temp file + rename (compact JSON to minimize event-loop stalls & disk footprint)
    const tmpSuffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    const tmpState = `${this.statePath}.${tmpSuffix}`;
    fs.writeFileSync(tmpState, JSON.stringify(this.state), "utf8");
    fs.renameSync(tmpState, this.statePath);

    const tmpPii = `${this.piiPath}.${tmpSuffix}`;
    fs.writeFileSync(tmpPii, JSON.stringify(this.piiVault), "utf8");
    fs.renameSync(tmpPii, this.piiPath);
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
    if (this.state.domains) delete this.state.domains[deploymentId];
    delete this.state.anonRecords[deploymentId];
    delete this.state.userFlags[deploymentId];
    delete this.piiVault.piiRecords[deploymentId];
    for (const union of Object.values(this.state.unions)) {
      union.deploymentIds = union.deploymentIds.filter((id) => id !== deploymentId);
    }
    if (this.state.agentic?.privateUnions) {
      for (const pu of Object.values(this.state.agentic.privateUnions)) {
        pu.deploymentIds = pu.deploymentIds.filter((id: string) => id !== deploymentId);
      }
    }
    if (this.state.agentic?.cleanRooms) {
      for (const cr of Object.values(this.state.agentic.cleanRooms)) {
        cr.datasets = cr.datasets.filter((ds: { deploymentId?: string }) => ds.deploymentId !== deploymentId);
      }
    }
    this.persist();
  }
}
