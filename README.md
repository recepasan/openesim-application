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

> Local tests cover checkout, signed notifications, fulfillment, usage,
> top-ups and refunds with simulated providers. Live carrier activation and
> the native Stripe Payment Sheet still require separate device testing.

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

Open **My eSIMs → My orders** to review a purchase. After 90 seconds of
waiting in checkout the app opens this screen automatically. Recent pending
orders refresh every 10 seconds while the screen is open, for up to 15 minutes
from order creation. Use the refresh action for older orders. Leaving the
payment sheet can leave a payment unconfirmed in the list.

Run `npm test -- --runInBand` in `backend/` after generating the Prisma client.
Run `flutter test` in `mobile/`. The Flutter checkout test substitutes the native
payment sheet and checks both themes through to the installation screen.

### Backend checkout integration test

Use Node 24.15+, PostgreSQL and a local `redis-server` executable. Create a
dedicated local database named `esim_e2e` with permission to create schemas.
Set `E2E_DATABASE_URL` to its PostgreSQL URL on `127.0.0.1` without query
parameters. From `backend/`, run `npm run test:e2e`. Each run migrates a new
temporary schema, starts a private Redis process, sends HTTP requests through
Nest and its queue workers, then removes its own schema and stops Redis.

By default the Stripe SDK talks to a local HTTP fixture. To use Stripe's test
API, install the Stripe CLI and supply a test-only key as `E2E_STRIPE_KEY` in
the process environment. Run `npm run test:e2e -- --stripe`. This creates
test-mode customers, four simulated payments and a refund. The runner waits
for Stripe CLI to forward signed events for these payment IDs. Missing test
credentials stop this mode. Both modes use local eSIM fixtures with synthetic
installation codes. Stripe test keys only permit checkout with loopback
reseller URLs to protect the provider balance.

## Architecture notes

- **Secret isolation** — `RT-AccessCode` (eSIM Access) and the esimcard token
  live only in backend env; never sent to the mobile client.
- **Idempotency** — eSIM Access retries reuse the order's `transactionId`.
  eSIMCard purchases use a persistent one-time claim. The worker only
  assigns an eSIM with a confirmed provider ID. If a purchase times out
  without an ID, review the supplier record before taking further action.
  Unresolved eSIMCard purchases are flagged for manual review after 24 hours.
  Never repeat a purchase solely because a profile is missing.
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
