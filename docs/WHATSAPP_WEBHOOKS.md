# WhatsApp Cloud API Webhooks — Signature Verification, Event Payloads & Retry Policies

## Current Live Status: `BLOCKED`

The webhook verification endpoint, raw-body HMAC-SHA256 validator, status reconciliation engine, and outbound customer webhook fan-out are implemented in `platform/backend/src/delivery/` and `platform/backend/src/webhooks/`. Live end-to-end Meta webhook traffic remains **`BLOCKED`** until valid Meta Business Platform credentials (`accessToken`, `phoneNumberId`, `webhookSecret`, and `webhookVerifyToken`) are configured and activated in **Admin → Delivery administration** (`/admin/delivery`).

> **Scope note:** This platform uses **only** the official Meta WhatsApp Business Platform / Cloud API. No unofficial WhatsApp Web automation, scraping, or private APIs are used.

---

## 1. Endpoints & Network Routing

All inbound Meta webhook requests are handled by `WhatsAppWebhookController` (`platform/backend/src/delivery/delivery.controller.ts`):

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/communication/v1/webhooks/whatsapp` | `@Public()` (verify-token check) | Meta webhook subscription handshake |
| `POST` | `/api/communication/v1/webhooks/whatsapp` | `@Public()` (HMAC-SHA256 signature) | Inbound Meta delivery status events |

Reverse-proxy routing in `platform/nginx/templates/default.conf.template`:

- Requests matching `location /api/` (excluding `^~ /api/v1/`, which goes to the Next.js frontend proxy) are forwarded directly to **`http://backend:3000`** with `proxy_read_timeout 30s` and `client_max_body_size 10m`.
- The backend receives the exact unmodified request bytes because `main.ts` initializes NestJS with `rawBody: true`:
  ```ts
  const app = await NestFactory.create(AppModule, { rawBody: true });
  ```
- **Do not** insert middleware or proxy transforms that re-serialize, minify, or trim JSON bodies before `POST /api/communication/v1/webhooks/whatsapp`, or HMAC verification will fail.

---

## 2. Subscription Verification (`GET`)

When you register the callback URL in **Meta App → WhatsApp → Configuration**, Meta sends a `GET` request with three query parameters:

```http
GET /api/communication/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=<token>&hub.challenge=<random-string>
```

### Verification Logic

Implemented in `WhatsAppWebhookController.verifySubscription` and `WhatsAppIntegrationService.verifyWebhookToken`:

1. Confirms `hub.mode === "subscribe"`.
2. Confirms `hub.challenge` is present and non-empty.
3. Loads the `WhatsAppIntegration` singleton row (`id = "singleton"`), requires `isActive === true` and `webhookVerifyTokenEnc` to be present.
4. Decrypts `webhookVerifyTokenEnc` using `EncryptionVault` (AES-256-GCM keyed by `ENCRYPTION_KEY`) and compares it with `hub.verify_token` using **`constantTimeEqual()`** (`crypto.timingSafeEqual` with length pre-check).
5. On success, responds **`200 OK`** with `Content-Type: text/plain` and the exact `hub.challenge` value as the body.
6. On any mismatch, missing token, inactive integration, or decryption error, responds **`401 Unauthorized`** (`Invalid WhatsApp webhook verification`).

---

## 3. Webhook Signature Verification (`POST`)

Every inbound `POST` must carry Meta's `X-Hub-Signature-256` header computed over the **exact raw UTF-8 request body** using the Meta App Secret stored as `webhookSecretEnc`.

### Header Format

```http
X-Hub-Signature-256: sha256=<64-lowercase-hex-chars>
```

### Server Implementation

Implemented in `WhatsAppDeliveryService.verifyWebhookSignature(rawBody, signature)` (`platform/backend/src/delivery/whatsapp-delivery.service.ts`):

```ts
async verifyWebhookSignature(rawBody: Buffer, signature: string): Promise<boolean> {
  const row = await this.prisma.whatsAppIntegration.findUnique({ where: { id: 'singleton' } });
  if (!row?.isActive || !row.webhookSecretEnc || !signature) return false;
  let secret: string;
  try {
    secret = this.vault.decrypt(row.webhookSecretEnc);
  } catch {
    return false;
  }
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  return constantTimeEqual(expected, signature.toLowerCase());
}
```

### Verification Guarantees & Failure Modes

- **Constant-time comparison:** Prevents timing side-channel leaks (`constantTimeEqual` checks byte length first so `crypto.timingSafeEqual` never throws).
- **Case-insensitive header hex:** Compares against `signature.toLowerCase()`.
- **Fail-closed:** Returns `false` (`401 Unauthorized`) if `request.rawBody` is missing, `X-Hub-Signature-256` is empty, `WhatsAppIntegration.isActive` is `false`, `webhookSecretEnc` is unset, or `ENCRYPTION_KEY` fails AES-256-GCM authentication.
- **No secret leakage:** Neither the decrypted secret nor the computed expected digest is logged or returned in error responses.

### Reference Verification Check (for External Consumers / Debugging)

```bash
SECRET="your-meta-app-secret"
BODY='{"object":"whatsapp_business_account","entry":[]}'
SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $NF}')"

curl -i -X POST "https://<your-domain>/api/communication/v1/webhooks/whatsapp" \
  -H "Content-Type: application/json" \
  -H "X-Hub-Signature-256: ${SIG}" \
  --data-raw "$BODY"
```

---

## 4. Event Payloads & Status Mapping

### Required Envelope Validation

`WhatsAppWebhookController.receive` validates the request strictly after signature verification:

1. `payload.object === "whatsapp_business_account"` and `Array.isArray(payload.entry)` — otherwise `400 Bad Request` (`Invalid WhatsApp webhook payload`).
2. Each `entry` must be an object with `Array.isArray(entry.changes)` — otherwise `400 Bad Request` (`Invalid WhatsApp webhook entry`).
3. Each `change` must be an object.
   - If `change.value?.statuses === undefined`, the change is **skipped** (returns `200 OK` with `processed: 0` if no other status entries exist). This allows Meta to deliver other subscribed fields or non-status events safely without triggering spurious retries.
   - If `change.value.statuses` is defined, `change.field` **must** equal `"messages"` and `change.value.statuses` **must** be an array — otherwise `400 Bad Request` (`Invalid WhatsApp message status payload`).
4. Each item in `change.value.statuses` must have non-empty string `id` (`wamid.*`) and string `status` — otherwise `400 Bad Request` (`Invalid WhatsApp message status`).

### Supported `statuses[].status` Values

| Meta Status | Controller Handling | Internal State (`SmartDeliveryRouter.handleWhatsAppStatus`) | Side Effects |
|---|---|---|---|
| `sent` | Processed | `ACCEPTED` | Marks attempt `ACCEPTED` (does **not** confirm delivery; does **not** trigger fallback). |
| `delivered` | Processed | `DELIVERED` | Atomically marks delivery `DELIVERED`, sets `deliveryBlocked = true`, cancels queued SMS fallback, emits outbound `message.delivered` webhook, writes `AuditLog` (`delivery.whatsapp.delivered`). |
| `read` | Processed | `DELIVERED` | Same terminal lock and cancellation as `delivered`. |
| `played` | Processed | `DELIVERED` | Voice-message receipt treated as `DELIVERED`. |
| `failed` | Processed | `FAILED` | Marks attempt `FAILED` (`WHATSAPP_PROVIDER_REPORTED_FAILURE`) and triggers configured fallback policy (`OWN_SIM` → `PAID_SMS` only if enabled & consented). |
| `deleted` | Ignored | *(skipped)* | Not a delivery failure; never triggers paid-SMS fallback. |
| `warning` | Ignored | *(skipped)* | Not a delivery failure; never triggers paid-SMS fallback. |
| *(any other string)* | Rejected | `400 Bad Request` | Rejects unrecognized status values. |

> **Cost capture rule:** Optional `costCents` or `cost_cents` fields on a status object are persisted **only** when they are finite, non-negative numbers (`typeof rawCost === 'number' && Number.isFinite(rawCost) && rawCost >= 0`). Strings, negative numbers, `NaN`, or `Infinity` are ignored and stored as `null`. Planning unit prices from `OrganizationDeliveryPolicy.paidSmsUnitCostCents` are never recorded as provider receipts.

### Example Payloads

#### 1. Message Sent (`ACCEPTED`)

```json
{
  "object": "whatsapp_business_account",
  "entry": [
    {
      "id": "123456789012345",
      "changes": [
        {
          "field": "messages",
          "value": {
            "messaging_product": "whatsapp",
            "metadata": {
              "display_phone_number": "15550001234",
              "phone_number_id": "987654321098765"
            },
            "statuses": [
              {
                "id": "wamid.HBgMODgwMTcxMTAwMDEwMRUCABEYEjA=",
                "status": "sent",
                "timestamp": "1735375440",
                "recipient_id": "8801711000101"
              }
            ]
          }
        }
      ]
    }
  ]
}
```

#### 2. Message Delivered / Read (`DELIVERED` — Locks Out Paid SMS)

```json
{
  "object": "whatsapp_business_account",
  "entry": [
    {
      "id": "123456789012345",
      "changes": [
        {
          "field": "messages",
          "value": {
            "messaging_product": "whatsapp",
            "metadata": {
              "display_phone_number": "15550001234",
              "phone_number_id": "987654321098765"
            },
            "statuses": [
              {
                "id": "wamid.HBgMODgwMTcxMTAwMDEwMRUCABEYEjA=",
                "status": "delivered",
                "timestamp": "1735375444",
                "recipient_id": "8801711000101"
              }
            ]
          }
        }
      ]
    }
  ]
}
```

#### 3. Message Failed (`FAILED` — Eligible for Fallback)

```json
{
  "object": "whatsapp_business_account",
  "entry": [
    {
      "id": "123456789012345",
      "changes": [
        {
          "field": "messages",
          "value": {
            "messaging_product": "whatsapp",
            "metadata": {
              "display_phone_number": "15550001234",
              "phone_number_id": "987654321098765"
            },
            "statuses": [
              {
                "id": "wamid.HBgMODgwMTcxMTAwMDEwMRUCABEYEjA=",
                "status": "failed",
                "timestamp": "1735375449",
                "recipient_id": "8801711000101",
                "errors": [
                  {
                    "code": 131026,
                    "title": "Message undeliverable"
                  }
                ]
              }
            ]
          }
        }
      ]
    }
  ]
}
```

#### 4. Voice `played`, `warning`, or `deleted`

- `status: "played"` is mapped to `DELIVERED` (same JSON envelope).
- `status: "warning"` and `status: "deleted"` are acknowledged with **`200 OK`** (`{ "ok": true, "processed": 0 }`) and perform no state transitions.

#### 5. Success & Error Responses

| HTTP Status | Response Body | Meaning |
|---|---|---|
| `200 OK` | `{ "ok": true, "processed": 1 }` | Signature valid, payload valid, statuses reconciled. Unknown `providerMessageId` values safely return `null` from reconciliation without crashing. |
| `400 Bad Request` | `{ "message": "Invalid WhatsApp ..." }` | Valid signature, malformed envelope or unrecognized status value. |
| `401 Unauthorized` | `{ "message": "Invalid WhatsApp webhook signature" }` | Missing/invalid HMAC signature, missing raw body, or inactive/misconfigured integration. |

---

## 5. Retry, Reconciliation & Fallback Policies

There are **four distinct retry/timeout layers** in the platform. Do not conflate them:

### A. Inbound Meta Webhook Retries (Meta → ALO Backend)

- Meta expects a fast **`2xx`** response for accepted webhook deliveries and retries failed deliveries (timeouts, `5xx`, or non-`2xx` responses) with exponential backoff on Meta's side.
- The controller processes status updates synchronously inside `receive()` before returning `{ ok: true, processed }`.
- **Idempotency & duplicate-delivery safety:**
  - `DeliveryStatusReconciliationService.handleProviderStatus` looks up the most recent `DeliveryAttempt` matching `{ providerMessageId, channel: WHATSAPP }`.
  - If a delivery is already `DELIVERED`, subsequent `sent`, `delivered`, `read`, `played`, or late `failed` webhooks **cannot** revert it or trigger a paid-SMS fallback.
  - Because `deleted` and `warning` return `200 OK` without updating state, Meta will not endlessly retry non-failure notifications.

### B. Outbound Meta Graph API Calls (ALO Backend → Meta)

Implemented in `WhatsAppDeliveryService.send`:

- **Request timeout:** `10,000 ms` (`AbortController`).
- **Response classification:**
  - `2xx` with string `messages[0].id` → `ACCEPTED` (never `DELIVERED`).
  - `2xx` without `messages[0].id` → `UNKNOWN` (`WHATSAPP_RESPONSE_WITHOUT_MESSAGE_ID`).
  - `429` or `5xx` → `UNKNOWN` (`WHATSAPP_PROVIDER_UNAVAILABLE`).
  - Other `4xx` → `FAILED` (`WHATSAPP_PROVIDER_REJECTED`).
  - `AbortError` → `UNKNOWN` (`WHATSAPP_REQUEST_TIMEOUT`).
  - Network exception → `UNKNOWN` (`WHATSAPP_NETWORK_UNKNOWN`).
- **Privacy rule:** Raw Meta response bodies are deliberately **not** logged or persisted (only numeric `error.code` or HTTP status string is captured).

### C. Timeout Reconciliation & Smart Delivery Fallback (`worker.ts` + BullMQ)

When a message remains in `WHATSAPP_ACCEPTED` or `WHATSAPP_UNKNOWN`:

- **Periodic reconciliation tick:** `worker.ts` calls `deliveryReconciliation.reconcileDue(50)` every **`30 seconds`**.
- **Eligibility window:** Candidates are WhatsApp attempts older than `30s` whose status is `ACCEPTED` or `UNKNOWN`.
- **Timeout threshold:** `DeliveryStatusReconciliationService.reconcile` waits until `Date.now() - (acceptedAt ?? createdAt) >= policy.fallbackTimeoutSeconds * 1000`.
- **Reconciliation outcome:** Marks the delivery `WHATSAPP_UNKNOWN` with reason `WHATSAPP_STATUS_RECONCILED_UNKNOWN_AFTER_TIMEOUT`. **A timeout alone never triggers paid SMS** while `OrganizationDeliveryPolicy.allowUnknownFallback` is `false` (the default).
- **Fallback guardrails (`SmartDeliveryRouter.fallback`):**
  1. Checks delivery is not already `DELIVERED` or `deliveryBlocked`.
  2. Re-verifies marketing consent (`MARKETING_CONSENT_REVOKED`).
  3. Re-verifies org-level and recipient-level `smsFallbackAllowed` (`SMS_FALLBACK_DISABLED`).
  4. For `OTP` messages, confirms the challenge is still active, unexpired, and sealed payload is recoverable (`OTP_DELIVERY_PAYLOAD_UNAVAILABLE`).
  5. Enforces `maxDeliveryAttempts` across non-WhatsApp fallback channels.
  6. Attempts `OWN_SIM` before `PAID_SMS` via atomic `store.claimFallback(...)` (preventing concurrent workers from double-sending).
  7. An `UNKNOWN` outcome from any channel stops further channel fallbacks.

- Delayed `QUEUE_SMART_DELIVERY_FALLBACK` jobs invoke `deliveryRouter.reconcileAndMaybeFallback(smartDeliveryId)` in `platform/backend/src/worker.ts` (matching the `30s` `tick()` reconciliation loop).

### D. Outbound Customer Webhooks (ALO Worker → Tenant HTTPS Endpoints)

After WhatsApp status reconciliation triggers `message.delivered` (or fallback emits `message.sent` / `message.delivered`), `WebhooksService.deliverAttempt` (`platform/backend/src/webhooks/webhooks.service.ts`) delivers signed events via the `webhook-delivery` BullMQ queue:

- **Signing headers (v2):**
  - `x-alo-event`: event type (e.g. `message.delivered`, `message.sent`)
  - `x-alo-signature-version`: `2`
  - `x-alo-timestamp`: Unix epoch seconds
  - `x-alo-signature`: `sha256=<HMAC-SHA256(secret, "${timestamp}.${payload}")>`
  - `x-alo-attempt`: `1`, `2`, or `3`
- **Timeout:** Configurable per organization via `OrganizationWebhookPolicy.timeoutMs` (**default `10,000 ms`**, valid range `1,000`–`30,000 ms`).
- **Retry policy (configurable in `/dashboard/webhooks` or `PATCH /v1/webhooks/settings` by `OWNER`/`ADMIN`):**
  - **Retryable:** Transport failures (`httpStatus === null`) or `5xx` (`httpStatus >= 500`).
  - **Non-retryable:** `2xx` (success) and `4xx` client errors.
  - **Max attempts:** `maxAttempts` (**default `3`**, valid range `1`–`10`).
  - **Exponential backoff delay:** `min(maxBackoffMs, max(baseBackoffMs, round(baseBackoffMs * backoffMultiplier^(attempt - 1))))`
    - `baseBackoffMs`: **default `2,000 ms`** (`500`–`60,000 ms`).
    - `backoffMultiplier`: **default `2.0`** (`1.0`–`5.0`).
    - `maxBackoffMs`: **default `60,000 ms`** (`baseBackoffMs`–`300,000 ms`).
    - Default schedule: `2s` after attempt 1, `4s` after attempt 2.
- **Audit trail:** Every attempt persists a `WebhookDelivery` row with `httpStatus`, `success`, `attempt`, and `responseNote`, and every policy change writes an `AuditLog` entry (`webhook.settings.update`).
- **SSRF protection:** Enforces HTTPS-only URLs without embedded credentials and public-IP resolution via `assertPublicWebhookUrl` before every attempt.

---

## 6. Required Credentials & Encryption

Configured via **Admin → Delivery administration** (`/admin/delivery`, `PATCH /v1/admin/delivery/whatsapp`):

| Field | Required to Activate | Storage | Notes |
|---|---|---|---|
| `accessToken` | Yes | AES-256-GCM (`accessTokenEnc`) | Meta System User permanent token (`whatsapp_business_messaging`, `whatsapp_business_management`). |
| `phoneNumberId` | Yes | Plain digits (`phoneNumberId`) | Digits only; validated by `/^\d+$/`. |
| `businessAccountId` | Required for template API | Plain string (`businessAccountId`) | WABA ID used by template submission/sync. |
| `apiVersion` | Defaults to `v21.0` | Plain string | Must match `/^v\d+\.\d+$/`. |
| `webhookSecret` | Yes | AES-256-GCM (`webhookSecretEnc`) | Meta App Secret used for `X-Hub-Signature-256`. |
| `webhookVerifyToken` | Yes | AES-256-GCM (`webhookVerifyTokenEnc`) | High-entropy random token used for `GET` handshake. |
| `isActive` | Explicit opt-in | Boolean | Activation is rejected (`400`) if any of the 4 required fields above are missing. |

The master key comes exclusively from `ENCRYPTION_KEY` (must decode to exactly **32 bytes**, 64 hex chars or base64). `GET /v1/admin/delivery/whatsapp` returns only boolean flags (`hasAccessToken`, `hasWebhookSecret`, `hasWebhookVerifyToken`, `webhookReady`), never decrypted secrets.

---

## 7. Automated Tests & Troubleshooting

### Relevant Jest Suites

```bash
cd platform/backend
npm test -- whatsapp-delivery.service.spec.ts smart-delivery-router.spec.ts
```

- `whatsapp-delivery.service.spec.ts` verifies raw-body HMAC verification (valid vs bad signature), incomplete config fail-closed behavior, OTP/marketing template requirements, service-window rules, and numeric cost parsing.
- `smart-delivery-router.spec.ts` verifies delivery locking, duplicate-SMS prevention, unknown-status handling, consent re-checks, and fallback rules.

### Common Issues

| Symptom | Likely Cause | Fix |
|---|---|---|
| `GET` verification returns `401` | `isActive` is `false`, `hub.mode !== "subscribe"`, token mismatch, or `ENCRYPTION_KEY` rotated | Re-save `webhookVerifyToken` in `/admin/delivery` and confirm `isActive = true`. |
| `POST` returns `401 Invalid WhatsApp webhook signature` | Wrong Meta App Secret, missing `X-Hub-Signature-256`, or body altered by proxy | Confirm `webhookSecret` matches Meta App **App Secret** and ensure proxy forwards raw bytes untouched. |
| `POST` returns `400 Invalid WhatsApp message status` | Unexpected `field` value or unsupported status string | Confirm Meta App is subscribed to the `messages` field and payload matches Section 4. |
| `POST` returns `200` with `processed: 0` | Non-status change (`statuses` absent) or `warning`/`deleted` event | Expected behavior for non-delivery notifications. |
| Paid SMS fallback never runs | `paidSmsEnabled` is `false` (default), recipient opted out, `allowUnknownFallback` is `false`, or `UnconfiguredPaidSmsProvider` is still bound | Check org policy, recipient consent, and bind a real `PAID_SMS_PROVIDER` adapter in `DeliveryModule`. |
| Delayed fallback queue fails in worker | Redis unavailable or worker process not running | Check `docker compose ps worker` and `docker compose logs worker`. |
