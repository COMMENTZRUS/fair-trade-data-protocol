export type UsdcPayoutRail = "solana-usdc" | "ethereum-usdc";

export type PlatformGuide = "shopify" | "wordpress" | "custom";

export type ViewMode =
  | "home"
  | "data-unions"
  | "data-feeds-pricing"
  | "union-checkout"
  | "use-cases"
  | "living-history"
  | "private-unions"
  | "clean-rooms"
  | "compliance"
  | "onboard"
  | "dashboard"
  | "learn"
  | "anti-reconstruction"
  | "developers"
  | "legal";

export interface ConsentFlagDefinition {
  bit: number;
  name: string;
  description: string;
}

export interface ConsentFlag extends ConsentFlagDefinition {
  mask: string;
}

export interface Deployment {
  id: string;
  organizationId: string;
  name: string;
  adminAddress: string;
  ownerEmail?: string;
  ownerPrivyId?: string;
  payoutRail?: UsdcPayoutRail;
  payoutWallet?: string;
  flags: ConsentFlag[];
  createdAt?: number;
}

export interface DataUnion {
  id: string;
  name: string;
  splitterAddress?: string;
  sharesTokenAddress?: string;
  upstreamSplitterAddress?: string;
  chainMode?: "evm" | "solana" | "dual";
  solana?: {
    cluster: "mainnet-beta" | "devnet" | "localnet";
    programId: string;
    splitterPda: string;
    variant: "admin" | "spl-transfer-hook";
    shareMint?: string;
    payoutMint?: string;
    payoutSymbol?: string;
  };
  kind: "ADMIN_CONTROLLED" | "ERC20_SHARES" | "VOTES_GOVERNED";
  deploymentIds: string[];
}

export interface DomainRecord {
  domain: string;
  deploymentId: string;
  txtHost: string;
  txtValue: string;
  verified: boolean;
  verifiedVia?: "dns-txt" | "html-meta";
  verifiedAt?: number;
}

export interface AutoCaptureConfig {
  pageViews: boolean;
  forms: boolean;
  clicks: boolean;
  cookies: boolean;
  scrollDepth: boolean;
  ecommerce?: boolean;
}

export interface AnalyticsPayload {
  deployment: {
    id: string;
    name: string;
    payoutRail: UsdcPayoutRail;
    payoutWallet: string;
    ownerEmail: string | null;
    createdAt: number;
  };
  domains: DomainRecord[];
  enrolledUnions: Array<{
    id: string;
    name: string;
    programId: string;
    payoutMint: string;
    payoutSymbol: string;
  }>;
  totals: {
    totalEvents: number;
    uniqueSessions: number;
    merkleLeaves: number;
    merkleRoot: string;
    unionShareUnits: number;
    claimableUsdc?: number;
    vaultBalanceUsdc?: number;
    onChainVerified?: boolean;
    estimatedUsdcAccrued: number;
    piiVaultEncryptedCount: number;
    rawPiiShared: number;
  };
  engagement?: {
    avgActiveReadSeconds: number;
    avgScrollDepthPct: number;
    completedReads: number;
    returningReaders: number;
    newReaders: number;
    returningReaderPct: number;
    outboundClicks: number;
    searchQueriesCount: number;
  };
  timeline: Array<{ label: string; events: number; uniqueSessions?: number; usdcEstimate: number }>;
  byEventType: Array<{ event: string; count: number; pct: number }>;
  byTopic: Array<{
    topic: string;
    count: number;
    avgReadSeconds?: number;
    completedReads?: number;
  }>;
  byTrafficChannel?: Array<{ channel: string; count: number; pct: number }>;
  byDeviceClass?: Array<{ device: string; count: number; pct: number }>;
  byTimeOfDay?: Array<{ bucket: "morning" | "afternoon" | "evening" | "night"; count: number }>;
  byRegion?: Array<{ code: string; label: string; events: number; sessions: number; pct: number }>;
  bySubregion?: Array<{
    code: string;
    parentCountry: string;
    label: string;
    kind: "state" | "province" | "timezone" | "subregion";
    events: number;
    sessions: number;
    pct: number;
  }>;
  topOutboundHosts?: Array<{ host: string; count: number }>;
  topSearchTerms?: Array<{ query: string; count: number }>;
  recentEvents: Array<{
    recordId: string;
    timestamp: number;
    event: string;
    topic: string;
    flags: string;
    source: string;
    piiIsolated: boolean;
    detail?: string;
  }>;
}
