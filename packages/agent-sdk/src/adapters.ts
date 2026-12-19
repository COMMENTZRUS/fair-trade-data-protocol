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
