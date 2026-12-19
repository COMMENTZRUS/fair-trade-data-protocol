# `@ftdp/import` — 1-Command Zero-PII Server Log Importer (MIT)

Run once against **Nginx**, **Cloudflare Logpush JSONL**, or **Vercel Log Drain JSONL** files directly on your server to backfill months of historical behavioral trends into your FTDP site & Data Union with **zero raw PII ever leaving your server**.

```bash
npx @ftdp/import \
  --file /var/log/nginx/access.log \
  --deployment 0xYOUR_DEPLOYMENT_ID \
  --token YOUR_FTDP_TOKEN \
  --dry-run
```

Remove `--dry-run` to stream sanitized `piiFields: 0` batches straight into `POST /api/v1/deployments/:id/import/historical`.
