# FINP / Cookie restaurant connector

This is the first operator-only connector lane inside the existing Cookie PWA and Worker. It is NOT another POS, KDS, payment service, or delivery marketplace. The FINP Cook Free demo remains sample-only. The actual restaurant POS remains the menu, availability, tax, sale and payment authority.

## Operator workflow (before provider onboarding)

Open the existing signed-in owner account at /cookie (or Cookie's own hostname), choose FINP. Import the restaurant-owned, manager-reviewed USD menu snapshot. This feature is initially restricted to configured OWNER_USER_IDS, and records remain scoped to the signed-in owner. A later multi-location restaurant rollout needs tenant/role provisioning, not blanket Finux owner privileges.

Menu import contract (also intended for the separate FINP store-local read-only adapter):
~~~json
{
  "locationId": "store-1",
  "locationName": "Restaurant",
  "items": [
    {"id":"POS-ITEM-42","name":"Classic burger","aliases":["classic burgers"],"priceCents":850,"active":true,"requiresModifiers":false}
  ]
}
~~~
This example is synthetic only. Supply true restaurant item IDs and current prices; no built-in menu, no credentials in this JSON, no more than 100 items. Mark unavailable items inactive. Mark any item requiring a choice (size, toppings, doneness, etc.) as requiresModifiers:true; Cookie refuses it. Unknown modifier data must NOT default to false. No allergy assurance: use a human for allergies and custom instructions. Labels / aliases are exact, with case and whitespace normalization; explicitly list plural forms. Snapshot expires after 24 hours, and modifying it invalidates pending drafts.

Tap Dictate order (browser SpeechRecognition, possibly browser-vendor network processing) or type. A captured transcript only prefills an editable text field; then Review order creates the local draft. Cookie doesn't store transcript/recording or send the order through its normal AI chat. Exact menu-bound parsing rejects all of an unknown/ambiguous/unavailable order, customizations and unsupported quantities instead of partial acceptance. Verify line items, IDs, quantities and imported-price subtotal before confirming locally. Editing invalidates the visible review. Drafts expire in 10 minutes. Confirmation is atomic/idempotent and produces only a durable local reviewed order, no dispatch, no order submission, no charge and no delivery quote. Subtotal is not POS-repriced, excludes taxes, discounts, tips, and fees. Export finp.reviewed-order.v1 JSON, state reviewed_not_submitted, for the next integration stage.

## Inbound sandbox courier observations

Apply D1 migration db/0090_finp_restaurant.sql through the normal owner-reviewed deployment process. No manual live credential provisioning is included here. Configure:
- FINP_SANDBOX_WEBHOOKS=yes (explicit opt-in).
- FINP_WEBHOOK_OWNER: exact configured operator user ID.
- FINP_DD_BASIC_AUTH (secret): the entire Authorization header value configured for **DoorDash Drive sandbox** (Basic plus base64 credentials). Generate a unique high-entropy credential. Do not reuse production. Drive sends Basic or OAuth; this implementation supports Basic only.
- FINP_UBER_SIGNING_KEY (secret): the **Uber Direct sandbox** dedicated webhook signing key. Raw body HMAC-SHA256, x-uber-signature only. Live mode explicitly rejected.

Configure HTTPS provider sandbox endpoints /api/finp/webhooks/doordash and /api/finp/webhooks/uber only after review. DoorDash's documented body has no reliable sandbox flag, so correct sandbox Portal environment and credential segregation are mandatory. Both webhook endpoints fail closed when disabled/unconfigured, reject unauthenticated or oversized input, resolve only a pre-linked known sandbox delivery ID belonging to that configured owner, and ignore unknown IDs. The operator can manually link an already-existing sandbox delivery to a confirmed local ticket; this does not create one. Events are normalized to known status and provider timestamp, deduplicated, at most 100/delivery and 100 returned across the owner, listed in chronological order as observations, not authoritative delivery state. No addresses, driver name, phone, GPS, raw payload or tracking URL is persisted. Return-to-sender events are retained as history. Duplicate/reordered events cannot dispatch orders. No server-side courier creation, quote, charge, or status-enrichment call exists.

Official provider contracts:
- [PAR POS Cloud APIs](https://developers.partech.com/docs/parpos-cloud-apis/)
- [PAR Orbit local in-store API](https://developers.partech.com/docs/parpos-cloud-apis/instore)
- [DoorDash Drive building for restaurants](https://developer.doordash.com/en-US/docs/drive/how_to/build_for_restaurants/)
- [DoorDash Drive webhook authentication](https://developer.doordash.com/en-US/docs/drive/how_to/webhooks/)
- [DoorDash Drive delivery event fields](https://developer.doordash.com/en-US/docs/drive/reference/webhooks/)
- [Uber Direct webhook authentication](https://developer.uber.com/docs/deliveries/guides/webhooks)
- [Uber Direct delivery status](https://developer.uber.com/docs/deliveries/daas/references/api/webhooks/delivery-status-webhook)

## Next safe integration milestone
Use a user-authorized restaurant-local Orbit bridge (not direct cloud access to an arbitrary LAN terminal), provisioned menu/availability and canonical POS IDs. A commercial PAR cloud connector requires approved credentials and documented location scope. Ask POS to calculate the actual order before customer confirmation. Orbit POST /register/v1/Order/calculateOrder with CalculateOrderOptions.CalculatePriceByPos=true is the documented calculation step; current code does not perform it. Only after POS-repriced explicit review, existing payment flow and restaurant authorization may a separate submission adapter invoke POST /register/v1/Order. PAR RequestId is tracing, not idempotency; do not blindly retry unknown submit outcomes. Reconcile before proceeding. Keep human confirmation of allergens and mandatory modifiers.

Drive/Uber Direct are merchant-owned order delivery fulfillment, not Marketplace order intake. Marketplace requires a separately approved integration. Quotes and dispatch must be separate; compare provider quote, expiration, ETA, fees and customer/merchant policy, preserve pickup and merchant-owned runner options. A quote does not authorize dispatch. After one provider is selected and payment is handled through the restaurant's existing process, explicit final selection + idempotent reservation; on ambiguous results reconcile, don't retry or dispatch twice. No guaranteed provider availability, pricing or claimed exclusive voice features.

## Tests
Run npm ci, npm run typecheck, npm test, npm run build. The dedicated FINP hosted workflow additionally installs Chromium and tests the actual bundled /cookie UI with simulated browser SpeechRecognition; all network calls intercepted using the real Worker and in-memory D1. No live POS, courier sandbox, real microphone or physical-device test is represented by those checks. Production readiness remains blocked on provider approval, credentials, store-local bridge and true restaurant acceptance; no live deployment is authorized by this PR.
