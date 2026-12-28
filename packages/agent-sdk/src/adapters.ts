import { FtdpAgentClient, X402PaymentProof } from "./index";

interface ToolSpec {
  name: string;
  description: string;
  jsonSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>) => Promise<unknown>;
}

function buildCoreToolSpecs(client: FtdpAgentClient): ToolSpec[] {
  return [
    {
      name: "ftdp_whoami",
      description: "Inspect the authenticated FTDP agent key, scopes, tenant ID, and daily spend/query ceilings.",
      jsonSchema: { type: "object", properties: {}, additionalProperties: false },
      run: () => client.callMcpTool("ftdp_whoami"),
    },
    {
      name: "ftdp_list_unions",
      description: "List active zero-PII FTDP Data Unions with per-query USDC pricing and 96.5%/3.5% split metadata.",
      jsonSchema: { type: "object", properties: {}, additionalProperties: false },
      run: () => client.listUnions(),
    },
    {
      name: "ftdp_inspect_union_schema",
      description: "Inspect a Data Union's zero-PII schema, schemaHash, consentRoot, and Steward Agent status.",
      jsonSchema: {
        type: "object",
        properties: { unionId: { type: "string" } },
        required: ["unionId"],
      },
      run: (args) => client.callMcpTool("ftdp_inspect_union_schema", { unionId: String(args.unionId || "") }),
    },
    {
      name: "ftdp_query_union",
      description: "License & query a zero-PII Data Union cohort via HTTP 402 (x402) Solana USDC micropayment.",
      jsonSchema: {
        type: "object",
        properties: {
          unionId: { type: "string" },
          topic: { type: "string" },
          region: { type: "string", description: "Optional coarse ISO-2 country or subregion/timezone cohort (e.g. US, US-ET); auto-rolls up below k=20." },
          paymentProof: {
            type: "object",
            properties: {
              nonce: { type: "string" },
              txSignature: { type: "string" },
              payer: { type: "string" },
              attestation: { type: "string" },
            },
            required: ["nonce", "txSignature"],
          },
        },
        required: ["unionId"],
      },
      run: (args) =>
        client.queryUnion(String(args.unionId || ""), {
          topic: typeof args.topic === "string" ? args.topic : undefined,
          region: typeof args.region === "string" ? args.region : undefined,
          paymentProof:
            args.paymentProof && typeof args.paymentProof === "object"
              ? (args.paymentProof as X402PaymentProof)
              : undefined,
        }),
    },
    {
      name: "ftdp_get_contributor_stats",
      description: "Get Data Union contributor publisher counts, signal shares, Sybil flags, and USDC earnings.",
      jsonSchema: {
        type: "object",
        properties: { unionId: { type: "string" } },
        required: ["unionId"],
      },
      run: (args) => client.callMcpTool("ftdp_get_contributor_stats", { unionId: String(args.unionId || "") }),
    },
    {
      name: "ftdp_get_kya_reputation",
      description: "Fetch deterministic 0-100 Know Your Agent (KYA) trust score, discount tier, and rate limit.",
      jsonSchema: {
        type: "object",
        properties: { actorId: { type: "string" } },
        required: ["actorId"],
      },
      run: (args) => client.getKyaReputation(String(args.actorId || "")),
    },
    {
      name: "ftdp_list_rfds",
      description: "List Agent-to-Agent (A2A) Request-for-Data (RFD) deals in the FTDP Deal Room.",
      jsonSchema: {
        type: "object",
        properties: { status: { type: "string", enum: ["open", "cleared", "expired", "cancelled"] } },
      },
      run: (args) =>
        client.listRfds(
          typeof args.status === "string"
            ? (args.status as "open" | "cleared" | "expired" | "cancelled")
            : undefined
        ),
    },
    {
      name: "ftdp_verify_consent_receipt",
      description: "Cryptographically verify an FTDP_CONSENT_V1 zero-PII consent & provenance receipt.",
      jsonSchema: {
        type: "object",
        properties: { receiptId: { type: "string" } },
        required: ["receiptId"],
      },
      run: (args) => client.verifyConsentReceipt(String(args.receiptId || "")),
    },
    {
      name: "ftdp_read_user_context",
      description: "Read a user's portable, revocable Living History BYOC context grant (requires valid ftdp_ctx_ token).",
      jsonSchema: {
        type: "object",
        properties: {
          contextToken: { type: "string", description: "User-issued ftdp_ctx_... grant token" },
          format: { type: "string", enum: ["json", "markdown"] },
        },
        required: [],
      },
      run: (args) =>
        client.callMcpTool("ftdp_read_user_context", {
          ...(typeof args.contextToken === "string" ? { contextToken: args.contextToken } : {}),
          ...(typeof args.format === "string" ? { format: args.format } : {}),
        }),
    },
    {
      name: "ftdp_verify_compliance_epoch",
      description: "Verify a GDPR/CCPA/EU AI Act compliance exclusion audit epoch (by epochId) or single timestamped opt-in proof (by consentProofHash).",
      jsonSchema: {
        type: "object",
        properties: {
          epochId: { type: "string", description: "Compliance epoch ID (cmp_...)" },
          consentProofHash: { type: "string", description: "0x-prefixed SHA-256 consent proof hash" },
        },
        required: [],
      },
      run: (args) =>
        client.callMcpTool("ftdp_verify_compliance_epoch", {
          ...(typeof args.epochId === "string" ? { epochId: args.epochId } : {}),
          ...(typeof args.consentProofHash === "string" ? { consentProofHash: args.consentProofHash } : {}),
        }),
    },
    {
      name: "ftdp_get_union_sample",
      description: "Fetch a free ($0.00) k>=20 zero-PII sample preview, Data Quality/Freshness SLA score (0-100), and USDC subscription plans for a Data Union.",
      jsonSchema: {
        type: "object",
        properties: {
          unionId: { type: "string" },
          topic: { type: "string" },
          region: { type: "string", description: "Optional coarse ISO-2 country or subregion/timezone cohort (e.g. US, US-ET); auto-rolls up below k=20." },
        },
        required: ["unionId"],
      },
      run: (args) =>
        client.callMcpTool("ftdp_get_union_sample", {
          unionId: String(args.unionId || ""),
          ...(typeof args.topic === "string" ? { topic: args.topic } : {}),
          ...(typeof args.region === "string" ? { region: args.region } : {}),
        }),
    },
    {
      name: "ftdp_verify_model_lineage",
      description: "Verify an EU AI Act Article 53 Model Training Lineage Manifest and its BLS12-381 Groth16 zero-PII proof by manifestId.",
      jsonSchema: {
        type: "object",
        properties: { manifestId: { type: "string" } },
        required: ["manifestId"],
      },
      run: (args) => client.callMcpTool("ftdp_verify_model_lineage", { manifestId: String(args.manifestId || "") }),
    },
    {
      name: "ftdp_verify_capability",
      description: "Verify a portable Ed25519 capability / UCAN delegation chain locally against trusted issuers, read quota, and Solana Force-Revoke.",
      jsonSchema: {
        type: "object",
        properties: {
          token: { type: "string" },
          expectedResource: { type: "string" },
          requiredAction: { type: "string" },
          requestedTopic: { type: "string" },
        },
        required: ["token"],
      },
      run: (args) =>
        client.callMcpTool("ftdp_verify_capability", {
          token: String(args.token || ""),
          ...(typeof args.expectedResource === "string" ? { expectedResource: args.expectedResource } : {}),
          ...(typeof args.requiredAction === "string" ? { requiredAction: args.requiredAction } : {}),
          ...(typeof args.requestedTopic === "string" ? { requestedTopic: args.requestedTopic } : {}),
        }),
    },
  ];
}

/**
 * Vercel AI SDK compatible tool map (`generateText({ tools: createVercelAiTools(client) })`).
 */
export function createVercelAiTools(client: FtdpAgentClient): Record<
  string,
  {
    description: string;
    parameters: Record<string, unknown>;
    execute: (args: Record<string, unknown>) => Promise<unknown>;
  }
> {
  const out: Record<
    string,
    {
      description: string;
      parameters: Record<string, unknown>;
      execute: (args: Record<string, unknown>) => Promise<unknown>;
    }
  > = {};
  for (const spec of buildCoreToolSpecs(client)) {
    out[spec.name] = {
      description: spec.description,
      parameters: spec.jsonSchema,
      execute: spec.run,
    };
  }
  return out;
}

/**
 * OpenAI Agents SDK compatible function tool array.
 */
export function createOpenAiAgentTools(client: FtdpAgentClient): Array<{
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<unknown>;
}> {
  return buildCoreToolSpecs(client).map((spec) => ({
    type: "function",
    name: spec.name,
    description: spec.description,
    parameters: spec.jsonSchema,
    execute: spec.run,
  }));
}

/**
 * LangGraph / LangChain DynamicStructuredTool-compatible tool descriptors.
 */
export function createLangGraphTools(client: FtdpAgentClient): Array<{
  name: string;
  description: string;
  schema: Record<string, unknown>;
  invoke: (input: Record<string, unknown>) => Promise<string>;
}> {
  return buildCoreToolSpecs(client).map((spec) => ({
    name: spec.name,
    description: spec.description,
    schema: spec.jsonSchema,
    invoke: async (input: Record<string, unknown>) => JSON.stringify(await spec.run(input)),
  }));
}
