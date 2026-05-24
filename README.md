# eSIM B2C Platform

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](./LICENSE)

A self-hostable eSIM storefront: browse data plans by country/region, pay with
Stripe, and get an installable eSIM (QR + LPA) in seconds. Monorepo with a
NestJS backend and a Flutter app (Android + iOS).

Plans are sourced from two providers and merged transparently:
[eSIM Access](https://docs.esimaccess.com) (country/regional fixed-data plans)
and [esimcard.com](https://esimcard.com) (unlimited tiers).

> 🇹🇷 Türkçe kurulum/dağıtım rehberleri: **[SETUP.md](./SETUP.md)** ve
> **[DEPLOY.md](./DEPLOY.md)**.

> ⚠️ **Status:** browsing, theming and catalog aggregation work end-to-end.
> The **purchase → provisioning flow (Stripe checkout → eSIM allocation) has
> not been tested end-to-end yet** — treat it as work-in-progress and verify
> with Stripe test mode before relying on it.

## Screenshots

| Discover | Plans | Package detail |
|:---:|:---:|:---:|
| ![Discover](docs/screenshots/home.PNG) | ![Plans](docs/screenshots/country.PNG) | ![Package detail](docs/screenshots/package_info.PNG) |

<sub>Midnight + light themes (system-aware) · filter/sort sheets · iOS-style frosted-glass nav.</sub>

## Layout

```
backend/   NestJS API (TypeScript, Prisma, PostgreSQL, Redis/BullMQ)
mobile/    Flutter app (Android + iOS)
docs/      api-postman.json — eSIM Access Postman collection
```

## Quick start (local)

```bash
cp .env.example .env        # fill JWT_*, ESIMACCESS_ACCESS_CODE, STRIPE_*
docker compose up -d        # Postgres + Redis

cd backend
npm install
npm run prisma:migrate -- --name init
npm run start:dev           # http://localhost:3000/health  ·  docs at /docs

cd ../mobile
flutter create --platforms=android,ios --org com.example.esim .
flutter pub get
flutter run \
  --dart-define=API_BASE_URL=http://10.0.2.2:3000 \
  --dart-define=STRIPE_PUBLISHABLE_KEY=pk_test_...
```

Full walkthroughs: **[SETUP.md](./SETUP.md)** (local dev, ngrok, iOS/Android,
end-to-end test) and **[DEPLOY.md](./DEPLOY.md)** (Linux VPS via Docker + Caddy
with automatic HTTPS — `cp Caddyfile.example Caddyfile` first).

## Architecture notes

- **Secret isolation** — `RT-AccessCode` (eSIM Access) and the esimcard token
  live only in backend env; never sent to the mobile client.
- **Idempotency** — each order gets a server-generated `transactionId` (UUIDv4)
  persisted before payment; a replayed Stripe webhook re-uses it so the
  provider treats retries as the same request.
- **Webhook dedup** — `webhook_events.notifyId UNIQUE` drops duplicate
  deliveries from both Stripe and the provider.
- **Rate limiting** — eSIM Access caps at 8 req/sec; a token-bucket guard in
  `EsimAccessService` enforces it. Catalog responses are cached in Redis.
- **Dual provider catalog** — `/packages?country=XX` merges eSIM Access plans
  (FUP-throttled SKUs filtered out) with esimcard unlimited plans, normalized
  to one wire shape.
- **Theming** — Flutter app ships dark + light themes (system-aware) with an
  iOS-style frosted-glass nav bar.

## Configuration

All runtime config is environment-driven. See [`.env.example`](./.env.example)
for the full annotated list. Production requires, at minimum:
`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `ESIMACCESS_ACCESS_CODE`,
`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and
`ESIMACCESS_WEBHOOK_IP_ALLOWLIST` (fail-closed when empty).

## Security

No real credentials are committed. See [SECURITY.md](./SECURITY.md) for the
disclosure process and the secret-handling boundaries enforced in code.

## License

[GNU AGPL-3.0](./LICENSE) © contributors. Network use is distribution: if you
run a modified version as a service, you must offer its source to users.
