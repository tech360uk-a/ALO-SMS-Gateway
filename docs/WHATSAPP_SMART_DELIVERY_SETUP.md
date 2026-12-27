# WhatsApp-First Smart Delivery & Paid SMS Cost Protection Setup

## Current Live Status: `BLOCKED`

Live Meta WhatsApp Business Platform / Cloud API delivery is currently **`BLOCKED`** until valid Meta production credentials, webhook signing secrets, and approved authentication/utility/marketing message templates are configured on the server and tested end-to-end against a real Meta WhatsApp Business Account (WABA).

The routing engine, consent & eligibility separation, cost-avoidance tracking, reconciliation worker, webhook signature verification, customer/admin dashboards, and acceptance tests are implemented in code. No unofficial WhatsApp Web automation, scraping, or private APIs are used anywhere in this platform.

---

## 1. Architecture & Non-Negotiable Rules

Delivery priority order (configurable per organization):

1. **WhatsApp First** (`WHATSAPP`) — Official Meta WhatsApp Cloud API, only when recipient is eligible and has given consent.
2. **ALO Own SIM Gateway** (`SIM_GATEWAY`) — Organization's connected Android SIM gateway devices.
3. **Paid SMS Provider** (`PAID_SMS`) — **OFF by default**; runs only when explicitly enabled at **both** server and organization policy levels AND permitted by the recipient (`smsFallbackAllowed = true`).

Core invariants enforced server-side:

- **Zero duplicate paid SMS after WhatsApp delivery:** When Meta sends a `delivered` or `read` webhook, the delivery record locks `finalChannel = WHATSAPP` atomically, cancels the delayed fallback job in BullMQ, and cancels any queued Own SIM fallback messages.
- **API accepted ≠ delivered:** A `200 OK` response from Meta returning a `wamid` moves the record to `ACCEPTED`, not `DELIVERED`. Fallback waits for the configured timeout (`whatsappFallbackTimeoutSec`, default 60s).
- **Reconciliation before fallback:** Provider timeouts and `5xx`/`429` responses are stored as `UNKNOWN` (`reconciliationRequired = true`) and checked via `DeliveryStatusReconciliationService` before any fallback channel is claimed.
- **Concurrency safety:** Initial dispatch and fallback workers use optimistic compare-and-swap (`claimVersion`) updates so parallel workers cannot send duplicates.
- **Strict OTP expiry & privacy:** Expired or consumed OTPs are rejected across every channel. Plaintext OTP codes are never persisted in `SmartDelivery.bodyPreview`, and delayed fallback workers refuse to replay redacted OTP placeholders.
- **Separate consent attributes:** `whatsappEligible`, `whatsappVerifiedAt`, `whatsappOptIn`, `whatsappOptInAt`, `marketingOptIn`, `preferredChannel`, `smsFallbackAllowed`, and `lastSuccessfulChannel` are stored independently. WhatsApp availability is **never** treated as marketing consent.

---

## 2. Official Meta Business Platform Setup

1. Create or open a **Meta Business Account** and add a **WhatsApp Business Account (WABA)** in Meta Business Manager.
2. Register and verify your business sender phone number and note:
   - **Phone Number ID** (`WHATSAPP_PHONE_NUMBER_ID`)
   - **WhatsApp Business Account ID** (`WHATSAPP_BUSINESS_ACCOUNT_ID`)
3. Create a **System User** with a permanent token and grant only the required permissions:
   - `whatsapp_business_messaging`
   - `whatsapp_business_management`
4. Copy the Meta App **App Secret** (`WHATSAPP_APP_SECRET`) for webhook signature verification.
5. Generate a high-entropy random string for `WHATSAPP_WEBHOOK_VERIFY_TOKEN`.
6. Create and get Meta approval for required message templates:
   - **Authentication (OTP)** template (e.g., `alo_otp_auth`, language `en_US`)
   - **Utility** templates for transactional/notification alerts outside the 24-hour customer service window
   - **Marketing** templates (sent **only** when `marketingOptIn = true`)

---

## 3. Environment Variables & Encrypted Server Settings

Add placeholders in `platform/.env` (never commit real secrets to Git, frontend code, logs, or the Android APK):

```env
WHATSAPP_GRAPH_API_VERSION=v21.0
WHATSAPP_PHONE_NUMBER_ID=
WHATSAPP_BUSINESS_ACCOUNT_ID=
WHATSAPP_ACCESS_TOKEN=
WHATSAPP_APP_SECRET=
WHATSAPP_WEBHOOK_VERIFY_TOKEN=
WHATSAPP_AUTH_TEMPLATE_NAME=
WHATSAPP_AUTH_TEMPLATE_LANG=en_US

# Paid SMS fallback stays OFF by default
PAID_SMS_ENABLED=false
PAID_SMS_PROVIDER_URL=
PAID_SMS_API_KEY=
PAID_SMS_SENDER_ID=
```

Super Admins can also save encrypted credentials via **Admin → Smart delivery** (`PATCH /v1/admin/smart-delivery/providers`). Credentials are stored encrypted in `IntegrationSettings` and are write-only—the API only returns boolean flags (`hasAccessToken`, `hasAppSecret`, etc.).

---

## 4. Webhook Configuration

Configure the callback URL in your Meta App → **WhatsApp → Configuration**:

- **Callback URL:** `https://<your-domain>/api/communication/v1/webhooks/whatsapp`
- **Verify Token:** value matching `WHATSAPP_WEBHOOK_VERIFY_TOKEN`
- **Subscribed Webhook Field:** `messages` (covers delivery statuses `sent`, `delivered`, `read`, `failed`, and inbound opt-out messages such as `STOP` / `UNSUBSCRIBE`)

Security details:

- `GET` verification checks `hub.mode === "subscribe"` and compares `hub.verify_token` in constant time, returning `hub.challenge` as `text/plain`.
- `POST` delivery events validate `X-Hub-Signature-256` using HMAC-SHA256 over the exact raw request body (`NestFactory.create(AppModule, { rawBody: true })`) with `WHATSAPP_APP_SECRET`.
- Meta error code `131026` (undeliverable) marks the recipient ineligible for future WhatsApp attempts (`META_131026_UNDELIVERABLE`).
- Inbound `STOP` / `UNSUBSCRIBE` / `QUIT` / `OPT OUT` messages revoke WhatsApp and marketing consent immediately.

---

## 5. Database Migration & Worker Processes

When running in Docker / production:

```bash
cd platform
docker compose exec backend npx prisma migrate deploy
docker compose exec backend npx prisma generate
docker compose restart backend worker frontend
```

Confirm the background worker logs show the smart fallback queue worker (`QUEUE_SMART_DELIVERY_FALLBACK`) running alongside the standard assignment worker.

---

## 6. Cost-Avoidance Calculation

All monetary calculations use integer **micro-USD** (`1_000_000` = `$1.00`) to avoid floating-point drift:

| Channel / Category | Default Rate (micro-USD) | Default USD |
| --- | ---: | ---: |
| Paid SMS (per segment) | `35000` | `$0.0350` |
| WhatsApp Authentication | `15000` | `$0.0150` |
| WhatsApp Utility | `8000` | `$0.0080` |
| WhatsApp Marketing | `30000` | `$0.0300` |
| Own SIM Gateway (per segment) | `0` | `$0.0000` |

When a message is delivered by WhatsApp or Own SIM instead of Paid SMS, `avoidedSmsCostMicroUsd = max(0, paidSmsCost - actualChannelCost)`.

---

## 7. Running the 15 Mandatory Acceptance Tests

The Jest suite lives at `platform/backend/src/smart-delivery/smart-delivery.spec.ts` and tests all 15 rules:

```bash
cd platform/backend
npm test -- smart-delivery.spec.ts
```

1. Eligible recipient delivered via WA only; zero paid SMS.
2. WA API accepted (`ACCEPTED`) without `DELIVERED` does not prematurely trigger SMS fallback.
3. WA delivery failure triggers configured fallback.
4. WA unavailable follows configured fallback policy.
5. WA consent absent blocks unauthorized WA message.
6. Marketing consent absent blocks promotional WA and SMS.
7. Paid SMS fallback disabled prevents paid SMS under all automatic fallback conditions.
8. WA delivered while SIM job queued cancels SMS job and BullMQ timer atomically.
9. Simultaneous workers race safely via `claimVersion` CAS locks with zero duplicates.
10. Duplicate OTP requests enforce idempotency.
11. Expired OTP is rejected across every channel.
12. Provider timeout (`UNKNOWN`) reconciles before fallback.
13. Organization-specific channel settings preserve strict tenant isolation.
14. Super Admin channel policy updates record audit log entries.
15. Failed WA followed by successful Own SIM delivery records `SIM_GATEWAY` as `finalChannel`.

---

## 8. Live Verification Checklist (Required Before Marking Production-Ready)

- [ ] Meta WABA credentials and approved auth/utility/marketing templates configured
- [ ] Webhook URL verified by Meta and receiving signed `delivered` / `read` / `failed` events
- [ ] `prisma migrate deploy` applied cleanly on PostgreSQL
- [ ] `npm test -- smart-delivery.spec.ts` passing in CI/Docker (`15/15`)
- [ ] Real OTP test delivered via WhatsApp with zero paid SMS sent
- [ ] Real failed WhatsApp test falling back to Own SIM Gateway (and Paid SMS only when explicitly opted in)
- [ ] Inbound `STOP` opt-out verified against a test recipient
