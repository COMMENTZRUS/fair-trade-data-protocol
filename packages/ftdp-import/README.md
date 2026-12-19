# `@ftdp/import` — 1-Command Zero-PII Server Log Importer (MIT)

Stream **Nginx**, **Cloudflare Logpush JSONL**, or **Vercel Log Drain JSONL** files directly on your server to backfill months of historical behavioral trends into your FTDP site & Data Union with **zero raw PII ever leaving your server**.

## Quickstart

```bash
npx @ftdp/import \
  --file /var/log/nginx/access.log \
  --deployment 0xYOUR_DEPLOYMENT_ID \
  --token YOUR_FTDP_JWT_OR_API_KEY \
  --dry-run
```

Remove `--dry-run` to stream sanitized `piiFields: 0` batches straight into `POST /api/v1/deployments/:id/import/historical`.

## CLI Options

| Flag | Environment Variable | Description |
| --- | --- | --- |
| `-f, --file <path>` | — | Path to Nginx `access.log`, Cloudflare JSONL, or Vercel JSONL file |
| `--format <fmt>` | — | `auto` \| `nginx` \| `cloudflare` \| `vercel` (default: `auto`) |
| `-d, --deployment <id>` | `FTDP_DEPLOYMENT_ID` | Target FTDP `deploymentId` (`0x...`) |
| `-t, --token <token>` | `FTDP_TOKEN` / `FTDP_API_KEY` | Deployment owner Bearer JWT or operator API key |
| `-n, --node <url>` | `FTDP_NODE_URL` | FTDP Node URL (default: `https://ftdp-node-production.up.railway.app`) |
| `--dry-run` | — | Shred & preview anonymized topic counts locally without uploading |

## Built-In Privacy & Transport Protections

- **Streaming `readline` Processing:** Reads multi-gigabyte log files line by line in constant memory without loading the whole file into RAM.
- **URL-Decoded Path & PII Shredding:** Strips query strings and fragments, decodes percent-encoded path segments before redacting embedded emails, JWTs, IPv4/IPv6 addresses, credit cards, SSNs, and long hex/UUID tokens, and one-way SHA-256 hashes visitor/IP keys locally.
- **HTTPS-Only Remote Transport:** Strictly requires `https://` for remote `--node` URLs (`http://localhost` / `http://127.0.0.1` permitted for local testing) with bounded request timeouts and safe error parsing.
