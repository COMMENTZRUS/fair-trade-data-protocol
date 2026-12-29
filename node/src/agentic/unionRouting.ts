import { FtdpStore } from "../store";

/**
 * Canonical open B2B data unions that accept website deployment self-enrollment
 * without requiring an operator API key.
 */
export const CANONICAL_OPEN_B2B_UNIONS = new Set<string>([
  "ftdp-panorama-behavioral-ad-union",
  "du_ecommerce_shopping_intent",
  "du_ai_training_verified",
  "du_topnews_crypto_pulse",
  "du_ugc_creator_trends",
]);

const NEWS_CRYPTO_RE =
  /\b(news|media|crypto(?:currency|currencies)?|web3|defi|nfts?|tokens?|blockchains?|solana|ethereum|bitcoin|btc|eth|financ(?:e|es|ial|ing)|trading|topnews|panorama(?:protocol)?|fairtrade(?:data)?|unstoppable(?:code)?|floorguard(?:ians?)?|markets?)\b/i;

const UGC_CREATOR_RE =
  /\b(comments?(?:protocol)?|stream(?:y|s|ing|er|ers)?|videos?|music|audio|podcasts?|films?|cinema|ratemy[a-z0-9]*|creators?|ugc|communit(?:y|ies)|social|forums?|reviews?|(?:video)?clips?)\b/i;

const ECOMMERCE_SHOPPING_RE =
  /\b(shop(?:s|ping|per|pers|front)?|store(?:s|front)?|cart|checkout|commerce|ecomm(?:erce)?|merch(?:andise)?|marketplaces?|pric(?:e|es|ing)|products?|deals?|retail(?:er|ers)?|preorders?|panorama(?:protocol)?|unstoppable(?:code)?|floorguard(?:ians?)?)\b/i;

export interface UnionRoutingHints {
  name?: string;
  domain?: string;
  namespace?: string;
  category?: string;
  autoEnrollUnions?: boolean;
}

/**
 * Deterministically maps a website deployment to the canonical open B2B Data Unions
 * relevant to its domain, name, namespace, and optional category hints.
 *
 * Every consenting website joins the two universal open pools:
 * - `ftdp-panorama-behavioral-ad-union` (behavioral engagement & ad intent)
 * - `du_ai_training_verified` (consent-verified web provenance / AI training & RAG)
 *
 * Category-specific unions (`du_topnews_crypto_pulse`, `du_ugc_creator_trends`,
 * `du_ecommerce_shopping_intent`) are added when the site matches their domain vertical.
 */
export function inferRelevantUnionIds(hints: UnionRoutingHints): string[] {
  const result = new Set<string>([
    "ftdp-panorama-behavioral-ad-union",
    "du_ai_training_verified",
  ]);
  const raw = [hints.name, hints.domain, hints.namespace, hints.category]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ")
    .toLowerCase();
  const normalized = raw.replace(/[._/-]+/g, " ");
  if (NEWS_CRYPTO_RE.test(normalized)) {
    result.add("du_topnews_crypto_pulse");
  }
  if (UGC_CREATOR_RE.test(normalized)) {
    result.add("du_ugc_creator_trends");
  }
  if (ECOMMERCE_SHOPPING_RE.test(normalized)) {
    result.add("du_ecommerce_shopping_intent");
  }
  return Array.from(result);
}

/**
 * Enrolls a deployment into every relevant canonical open B2B union currently present
 * in `store.state.unions`. Idempotent and never duplicates deployment IDs.
 */
export function enrollDeploymentInRelevantUnions(
  store: FtdpStore,
  deploymentId: string,
  hints: UnionRoutingHints
): { enrolledUnionIds: string[]; changed: boolean } {
  const dep = Object.hasOwn(store.state.deployments, deploymentId)
    ? (store.state.deployments[deploymentId] as { autoEnrollUnions?: boolean } | undefined)
    : undefined;
  if (hints.autoEnrollUnions === false || dep?.autoEnrollUnions === false) {
    return { enrolledUnionIds: [], changed: false };
  }

  const targetUnions = inferRelevantUnionIds(hints);
  const enrolledUnionIds: string[] = [];
  let changed = false;

  for (const uid of targetUnions) {
    if (!CANONICAL_OPEN_B2B_UNIONS.has(uid)) continue;
    const union = store.state.unions[uid];
    if (!union) continue;
    if (!Array.isArray(union.deploymentIds)) union.deploymentIds = [];
    if (!union.deploymentIds.includes(deploymentId)) {
      union.deploymentIds.push(deploymentId);
      changed = true;
    }
    enrolledUnionIds.push(uid);
  }

  return { enrolledUnionIds, changed };
}
