# Deploying the API to Cloud Run (asia-southeast1)

Nothing here has been applied or verified against a real project. Goal: stay in
the free tier even under attack, so the instance cap and `min-instances=0` are
not optional.

## Before the first deploy
1. MongoDB Atlas: replica set (transactions are required), IP/VPC access for Cloud Run, backups on, then create the product-search indexes.
2. Secret Manager entries: `ecommerce-database-url`, `ecommerce-jwt-secret` (long random string), `ecommerce-internal-proxy-secret`. Add the mail (`SMTP_*`), storage (`R2_*` or `SUPABASE_*`) and OAuth values the same way if used, and reference them in the yaml.
3. Build and push the image: `gcloud builds submit --tag asia-southeast1-docker.pkg.dev/PROJECT/ecommerce/api:TAG` (uses the repo `Dockerfile`).
4. Fill the `PROJECT`, `IMAGE`, `ADMIN_ORIGIN`, `SHOP_ORIGIN` placeholders in `cloud-run.service.yaml`, then `gcloud run services replace`.
5. Run `yarn enums:check` locally (both frontends' generated enums must match).

## Settings that matter (all in the yaml)
- `maxScale: 3`, `minScale: 0`, CPU throttled outside requests, concurrency 40, 30 s timeout.
- `NODE_ENV=production` hides Swagger and enables the production CORS list (`ALLOWED_ORIGINS`: both frontend origins).
- `ALLOW_ONLINE_PAYMENTS` unset, `SMS_PROVIDER` and `MAIL_PROVIDER` set to real providers when bought (console providers only log).
- Probe: `GET /api/v1/health`.

## After deploy (needs the live URL)
- Set the same `INTERNAL_PROXY_SECRET` on both Next hosts, and `INTERNAL_API_URL` to the service origin (no `/api/v1`).
- Storefront `CLIENT_IP_SOURCE`: read the `X-Forwarded-For` the storefront host really receives on staging, then pick `xff-hops:N` or `cf-connecting-ip`. Until then it is fail-closed (`none`) and per-IP limits see no IP.
- Cloudflare in front of both hosts (bot/DDoS, Turnstile keys for the checkout/OTP routes, cache public product/CMS GETs).
- Seed the first admin once from a trusted machine: `SEED_ADMIN_EMAIL=… SEED_ADMIN_PASSWORD=… yarn seed` (dev/staging only; do not leave the vars set).
- Smoke test: place a COD order, confirm it in admin; non-COD checkout returns 400; `/api/v1/docs` returns 404.

## Still open
Hosting for the two Next apps, a deploy workflow (CI only checks today), real SMTP, domain/HTTPS, `FRONTEND_URL` vs `FRONTEND_APP_URL` unification (B53).
