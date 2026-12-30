# eSIM B2C Platform

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](./LICENSE)

Rova is a self-hosted eSIM storefront for Android and iOS. Travelers can
compare plans, estimate data needs for a trip, pay with Stripe and install
their eSIM using a QR code or manual activation details. The Flutter app
connects to a NestJS API.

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

These screens come from the [Flutter app](./mobile/README.md) in Turkish.
Prices, plans and usage are sample data. Expand **Dark theme** to compare.

| Discover | Choose a plan | My eSIMs |
|:---:|:---:|:---:|
| ![Discover](docs/screenshots/home.PNG) | ![Choose a plan](docs/screenshots/country.PNG) | ![My eSIMs](docs/screenshots/esim.PNG) |

[Data estimator](docs/screenshots/estimate.PNG) · [Plan details](docs/screenshots/package_info.PNG)

<details>
<summary>Dark theme</summary>

| Discover | Choose a plan | My eSIMs |
|:---:|:---:|:---:|
| ![Discover](docs/screenshots/home-dark.PNG) | ![Choose a plan](docs/screenshots/country-dark.PNG) | ![My eSIMs](docs/screenshots/esim-dark.PNG) |

[Data estimator](docs/screenshots/estimate-dark.PNG) · [Plan details](docs/screenshots/package_info-dark.PNG)

</details>

## Using Rova

- **Discover** — Search by country, region or supported city. Filter plans by data allowance or duration and sort by price, data or validity.
- **How much data?** — Choose a trip length and usage level. The app estimates consumption and suggests the lowest-priced eligible plan from the destination’s catalog.
- **My eSIMs** — Check remaining data and validity, open installation instructions, review orders or add data to an eligible eSIM.
- **Profile** — Switch between Turkish and English or choose a light, dark or system theme.

## Layout

```
backend/   NestJS API (TypeScript, Prisma, PostgreSQL, Redis/BullMQ)
mobile/    Flutter app (Android + iOS)
docs/      Flutter screenshots and the eSIM Access Postman collection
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
flutter pub get
flutter run \
  --dart-define=API_BASE_URL=http://10.0.2.2:3000 \
  --dart-define=STRIPE_PUBLISHABLE_KEY=pk_test_...
```

Full walkthroughs: **[SETUP.md](./SETUP.md)** (local dev, ngrok, iOS/Android,
end-to-end test) and **[DEPLOY.md](./DEPLOY.md)** (Linux VPS via Docker + Caddy
with automatic HTTPS — `cp Caddyfile.example Caddyfile` first).

## Order tracking and testing

Open **My eSIMs → My orders** to review a purchase.

Run `flutter test` in `mobile/` to check the Flutter app with local fixtures.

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
- **Mobile navigation** — Discover, My eSIMs and Profile each keep their own
  navigation stack when users switch tabs.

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
