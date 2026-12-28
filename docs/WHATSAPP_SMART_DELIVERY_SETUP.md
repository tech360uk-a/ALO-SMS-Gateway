# WhatsApp-First Smart Delivery & Paid SMS Cost Protection Setup

## Current Live Status: `BLOCKED`

Live Meta WhatsApp Business Platform / Cloud API delivery is currently **`BLOCKED`** until valid Meta production credentials, webhook signing secrets, and approved authentication/utility/marketing message templates are configured on the server and tested end-to-end against a real Meta WhatsApp Business Account (WABA).

The active routing engine (`platform/backend/src/delivery/`), consent & eligibility separation, cost-avoidance tracking, reconciliation service, raw-body HMAC-SHA256 webhook verification, WhatsApp template management with live Meta review status polling & interactive variable preview, customer/admin dashboards, and acceptance tests are implemented in code. No unofficial WhatsApp Web automation, scraping, or private APIs are used anywhere in this platform.

---

## 1. Architecture & Non-Negotiable Rules

Delivery priority order (configurable per organization via `OrganizationDeliveryPolicy`):

1. **WhatsApp First** (`WHATSAPP`) — Official Meta WhatsApp Cloud API, only when recipient is eligible, verified, and has given consent.
2. **ALO Own SIM Gateway** (`OWN_SIM`) — Organization's connected Android SIM gateway devices.
3. **Paid SMS Provider** (`PAID_SMS`) — **OFF by default**; runs only when explicitly enabled AND permitted by the recipient (`smsFallbackAllowed = true`).

Core invariants enforced server-side:

- **Zero duplicate paid SMS after WhatsApp delivery:** When Meta sends a `delivered`, `read`, or `played` webhook, the delivery record locks atomically and cancels any queued SMS fallback attempt (`deliveryBlocked = true`).
- **API accepted ≠ delivered:** A `200 OK` response returning a `wamid` moves the record to `WHATSAPP_ACCEPTED`, not `DELIVERED`. Fallback waits for confirmation or timeout.
- **Reconciliation before fallback:** Provider timeouts and `5xx`/`429` responses are stored as `UNKNOWN` and reconciled before any permitted fallback; `allowUnknownFallback` is **OFF by default**.
- **Duplicate OTP prevention & expiry:** Duplicate OTP requests with the same idempotency key send once; expired or consumed OTP challenges are rejected across every channel; plaintext OTP codes are never stored in message rows.
- **Separate consent attributes:** `whatsappEligible`, `whatsappVerifiedAt`, `whatsappOptIn`, `whatsappOptInAt`, `marketingOptIn`, `marketingOptInAt`, `preferredChannel`, `smsFallbackAllowed`, and `lastSuccessfulChannel` are stored independently in `RecipientChannel`. WhatsApp availability is **never** treated as marketing consent.

---

## 2. Official Meta Business Platform Setup

1. Create or open a **Meta Business Account** and add a **WhatsApp Business Account (WABA)** in Meta Business Manager.
2. Register and verify your business sender phone number and note:
   - **Phone Number ID**
   - **WhatsApp Business Account ID (WABA ID)**
3. Create a **System User** with a permanent token and grant only the required permissions:
   - `whatsapp_business_messaging`
   - `whatsapp_business_management`
4. Copy the Meta App **App Secret** for webhook HMAC-SHA256 signature verification.
5. Generate a high-entropy random **Webhook Verify Token**.
6. Configure encrypted credentials in **Admin → Delivery administration** (`/admin/delivery`, `PATCH /v1/admin/delivery/whatsapp`). Credentials are stored AES-256-GCM encrypted in `WhatsAppIntegration` and are write-only—the API returns only boolean configuration flags (`hasAccessToken`, `hasWebhookSecret`, `hasWebhookVerifyToken`).

---

## 3. Webhook Configuration

Configure the callback URL in your Meta App → **WhatsApp → Configuration**:

- **Callback URL:** `https://<your-domain>/api/communication/v1/webhooks/whatsapp`
- **Verify Token:** value matching the encrypted webhook verify token configured in `/admin/delivery`
- **Subscribed Webhook Field:** `messages` (covers delivery statuses `sent`, `delivered`, `read`, `played`, `failed`)

Security details:

- `GET` verification checks `hub.mode === "subscribe"` and compares `hub.verify_token` in constant time, returning `hub.challenge` as `text/plain`.
- `POST` delivery events validate `X-Hub-Signature-256` using HMAC-SHA256 over the exact raw request body with the encrypted webhook secret.
- Paid SMS fallback stays **OFF** by default in both organization policy and the unconfigured provider adapter.

---

## 4. Database Migrations & Services

Run migrations in chronological order inside PostgreSQL:

1. `20261225000000_init`
2. `20261226000000_org_low_battery_threshold`
3. `20261227000000_security_hardening`
4. `20261227010000_whatsapp_smart_delivery`
5. `20261227020000_whatsapp_templates`

```bash
cd platform
docker compose exec backend npx prisma migrate deploy
docker compose exec backend npx prisma generate
docker compose restart backend worker frontend
```

---

## 5. Active API Endpoints & Dashboard Routes

- **Customer Dashboard:** `/dashboard/delivery` (legacy `/dashboard/smart-delivery` redirects here)
  - `GET /v1/delivery/analytics` (includes `monthlySavingsByChannel` & `ownSimEstimatedAvoidedCents`)
  - `GET /v1/delivery/recipients`, `PATCH /v1/delivery/recipients/:id`
  - `GET /v1/delivery/policy`, `PATCH /v1/delivery/policy`
  - `POST /v1/delivery/send`
  - `POST /v1/delivery/simulate-otp`, `GET /v1/delivery/simulate-otp/logs` (dry-run Meta OTP dispatch simulator with automatic fallback trace & audit logs; never calls live providers or stores OTP codes)
  - `GET /v1/delivery/templates`, `POST /v1/delivery/templates`, `PATCH /v1/delivery/templates/:id`, `POST /v1/delivery/templates/:id/submit`, `POST /v1/delivery/templates/sync?quiet=1`, `DELETE /v1/delivery/templates/:id`
- **Super Admin Dashboard:** `/admin/delivery` (legacy `/admin/smart-delivery` redirects here)
  - `GET /v1/admin/delivery/policy/:organizationId`, `PATCH /v1/admin/delivery/policy/:organizationId`
  - `GET /v1/admin/delivery/analytics/:organizationId`
  - `GET /v1/admin/delivery/whatsapp`, `PATCH /v1/admin/delivery/whatsapp`
  - `GET /v1/admin/delivery/templates`, `POST /v1/admin/delivery/templates`, `PATCH /v1/admin/delivery/templates/:id`, `POST /v1/admin/delivery/templates/:id/submit`, `POST /v1/admin/delivery/templates/sync?quiet=1`, `POST /v1/admin/delivery/templates/:id/set-default-auth`, `DELETE /v1/admin/delivery/templates/:id`

---

## 6. WhatsApp Template Management & Live Status Polling

Administrators can create, preview with interactive variable substitution, submit to Meta, and auto-poll review statuses (`APPROVED`, `PENDING`, `REJECTED`) directly on `/dashboard/delivery` and `/admin/delivery`:

- **Live status badges:** Non-color-only badges with pulsing dot indicator on `PENDING` templates while auto-poll is active, plus clickable quick-filter chips (`All`, `APPROVED`, `PENDING`, `REJECTED`).
- **Automatic polling:** Configurable `15s` / `30s` / `60s` interval, pauses automatically when the browser tab is hidden (`visibilitychange`), prevents overlapping requests, passes `?quiet=1` so no-op background polls do not spam audit logs, and honestly pauses when Meta credentials are not configured.
- **Interactive preview modal:** Auto-detects body and dynamic `URL` button variables, provides sample reset / long-text stress test / clear controls, light/dark WhatsApp bubble preview, and a Meta pre-submission checklist with safe pure-React rendering.
- **Honest submission status:** If Meta `businessAccountId` or `accessToken` is missing, attempting submission sets `SUBMISSION_BLOCKED` (`BLOCKED_MISSING_CREDENTIALS`) instead of simulating approval.

---

## 7. Automated Tests

Active Jest test suites live under `platform/backend/src/delivery/`:

```bash
cd platform/backend
npm test -- smart-delivery-router.spec.ts whatsapp-template.spec.ts otp-delivery-simulator.spec.ts
```

`smart-delivery-router.spec.ts` covers all 15 mandatory Smart Delivery acceptance rules plus additional cancellation, sealed-OTP, unknown-status, and consent-recheck guards.

---

## 8. Live Verification Checklist (Required Before Marking Production-Ready)

- [ ] Meta WABA credentials and approved auth/utility/marketing templates configured in `/admin/delivery`
- [ ] Webhook URL verified by Meta and receiving signed `delivered` / `read` / `failed` events
- [ ] `prisma migrate deploy` and `prisma generate` applied cleanly on PostgreSQL
- [ ] `npm test -- smart-delivery-router.spec.ts whatsapp-template.spec.ts` passing in CI/Docker
- [ ] Real OTP test delivered via WhatsApp with zero paid SMS sent
- [ ] Real failed WhatsApp test falling back to Own SIM Gateway (and Paid SMS only when explicitly opted in)
- [ ] Live Meta template status transitions (`PENDING` → `APPROVED` / `REJECTED`) verified end-to-end
