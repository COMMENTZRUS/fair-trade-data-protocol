# `@ftdp/sdk` — Fair Trade Data Protocol SDK

Official MIT-licensed TypeScript SDK, Merkle consent engine, Comment Protocol v1 client, and zero-dependency browser `<head>` auto-capture snippet for the **Fair Trade Data Protocol (FTDP)**.

- Website & Live Playground: https://fairtradedata.xyz
- Hosted Browser Snippet: https://fairtradedata.xyz/sdk/ftdp-snippet.js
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

## Drop-In Website Auto-Capture (`<head>`)

```html
<script src="https://fairtradedata.xyz/sdk/ftdp-snippet.js"></script>
<script>
  FTDP.init({
    endpoint: "https://ftdp-node-production.up.railway.app",
    deploymentId: "0x...",
    namespace: "your-site.com",
    consentFlags: "3"
  });
</script>
```

Passwords, credit card / CVV inputs, SSNs, file inputs, and auth/session cookies are hard-blocked inside the browser before any request is sent.

## License

MIT
