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
| `--max-rows <n>` | — | Maximum sanitized rows to emit (default: `5000`; warns when capped) |
| `--allow-unsalted` | — | Explicitly allow unkeyed SHA-256 fallback when `FTDP_IMPORT_SALT` is unset (not recommended for raw IPv4 logs) |
| `--dry-run` | — | Shred & preview anonymized topic counts locally without uploading |

## Built-In Privacy & Transport Protections

- **Streaming `readline` Parse + Bounded Batch Upload:** Reads multi-gigabyte log files line by line without loading the raw log file into RAM, buffers up to `--max-rows` sanitized `piiFields: 0` rows (default `5000`, warning loudly if capped), and uploads in chunks of 400.
- **Required Secret HMAC Pseudonymization:** Live uploads fail closed unless `FTDP_IMPORT_SALT` is set (keyed HMAC-SHA256) or `--allow-unsalted` is explicitly passed, preventing trivial IPv4 rainbow-table reversal.
- **Multi-Pass URL-Decoded Path & PII Shredding:** Strips query strings, fragments, and matrix parameters (`;jsessionid=...`), runs up to 3 safe percent-decode passes (with per-sequence `%XX` fallback on malformed `%`), and redacts embedded emails, JWTs, IPv4/IPv6 (including compressed/mapped forms), credit cards, SSNs, API/agent/context keys, UUIDs, long hex tokens, and sensitive route segments (`auth`, `session`, `secret`, `key`, `code`, `oauth`, `reset-password`, etc.).
- **HTTPS-Only Remote Transport:** Strictly requires `https://` for remote `--node` URLs (rejecting credentials, query strings, and fragments; `http://localhost`, `http://127.0.0.1`, and `http://[::1]` permitted for local testing) with bounded request timeouts and safe error parsing.
