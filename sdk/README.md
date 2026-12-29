# `@ftdp/sdk` — Fair Trade Data Protocol SDK

Official MIT-licensed TypeScript SDK, Merkle consent engine, Comment Protocol v1 client, and zero-dependency browser `<head>` auto-capture snippet for the **Fair Trade Data Protocol (FTDP)**.

- Website & Live Playground: https://fairtradedata.org
- Hosted Browser Snippet: https://fairtradedata.org/sdk/ftdp-snippet.js
- Open-Source Repository: https://github.com/COMMENTZRUS/fair-trade-data-protocol

## Install

```bash
npm install @ftdp/sdk
```

## Quick Start (Node / TypeScript)

```ts
import { FtdpClient, CommentProtocolClient, STANDARD_CONSENT_FLAGS } from "@ftdp/sdk";

const ftdp = new FtdpClient({
  baseUrl: "https://ftdp-node-production.up.railway.app",
});

const health = await ftdp.health();
console.log(health); // { status: "ok", storageDriver: "defradb", defradbConnected: true }

const comments = new CommentProtocolClient(ftdp, "https://ftdp-node-production.up.railway.app");
await comments.postRating({
  deploymentId: "0x...",
  namespace: "my-app",
  userId: "user-42",
  targetUri: "streamy://bafybeig...",
  score: 5,
  review: "Fair Trade Data verified!",
  flags: STANDARD_CONSENT_FLAGS.NEWS_DATA_UNION | STANDARD_CONSENT_FLAGS.KARMA_REPUTATION,
});
```

## Drop-In Website Auto-Capture (`<head>`, `v1.7.0`)

```html
<script src="https://fairtradedata.org/sdk/ftdp-snippet.js"></script>
<script>
  FTDP.init({
    endpoint: "https://ftdp-node-production.up.railway.app",
    deploymentId: "0x...",
    namespace: "your-site.com",
    consentFlags: "3",
    compliance: {
      policyVersion: "2026-04", // Legal disclosure text version: "2026-04-v1"
      jurisdiction: "AUTO", // "AUTO" | "GDPR" | "CCPA" | "TCPA" | "EU_AI_ACT" | "GLOBAL" (alias: "EU-GDPR" -> "GDPR")
      defaultListSlug: "newsletter"
    }
  });
</script>
```

Passwords, credit card / CVV inputs, SSNs, file inputs, and auth/session cookies are hard-blocked inside the browser before any request is sent. Use a scoped `writeToken` (not an operator `apiKey`) for browser-side snippet initialization.

> **`uidHash` note:** The browser snippet computes `uidHash` with WebCrypto `SHA-256` (`sha256Hex`) for zero-dependency browser compatibility, while `@ftdp/sdk`'s Node/EVM helper `hashUserId()` uses `keccak256`. Both produce 32-byte `0x`-prefixed digests accepted by `AccessPermissions.sol`.

## Compliance Proof-as-a-Service & Smart Contact Lists (`v1.7.0`)

Capture timestamped GDPR, CCPA/CPRA, and EU AI Act opt-in proofs with zero extra backend code:

```html
<!-- Declarative HTML opt-in (works before analytics consent) -->
<form data-ftdp-compliance-list="newsletter" data-ftdp-purposes="newsletter,product_updates">
  <input type="email" name="email" required />
  <input type="checkbox" data-ftdp-consent-checkbox required />
  <button type="submit">Subscribe</button>
</form>
```

```js
// Programmatic timestamped opt-in proof (POST /v1/compliance/opt-ins)
await FTDP.recordOptIn({
  email: "reader@example.com",
  listSlug: "newsletter",
  purposes: ["newsletter", "ai_model_opt_in"],
  policyVersion: "2026-04", // Default matches LEGAL_TEXT_VERSION "2026-04-v1"
  jurisdiction: "GDPR", // Alias "EU-GDPR" also maps to "GDPR"
  includeContact: true // set false to omit contactPayload (only subjectHash + proof sent)
});

// Zero-email opt-out / GDPR Art. 17 erasure (POST /v1/compliance/revocations)
// Hashes locally in browser — plaintext email is NEVER transmitted
await FTDP.recordRevocation({
  email: "reader@example.com",
  listSlug: "newsletter", // optional list scope forwarded to node
  reason: "user_opt_out"
});
```

Export auto-compliant Smart Contact Lists (`format=json|csv|hubspot|klaviyo|mailchimp`) via `GET /v1/compliance/deployments/:id/smart-contacts` and verify 196B Groth16 exclusion proofs via `GET /v1/compliance/epochs/:epochId/verify` or MCP `ftdp_verify_compliance_epoch`.

## License

MIT
