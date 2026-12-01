# Yaga Circuits

Cloudflare Worker storefront with D1 catalog, inventory and orders, Stripe Checkout, and Cloudflare Access-protected administration. The existing production Worker is `websitedata`, serving `https://yagacircuits.com`; its D1 binding is `yaga-circuits-db`. The default `wrangler.toml` targets that existing Worker and database. Do not rename either resource or deploy without approval.

**Status:** The owner reports production administrator authentication works. Sandbox checkout is enabled, and a $70.99 test order has been verified in separate database `yaga-circuits-sandbox-db`. The sandbox at `https://websitedata-sandbox.pwrigh3.workers.dev` has Access and Stripe secret bindings; Resend remains unconfigured and both email settings are disabled. Real email delivery and full browser testing remain unverified. The production Worker has not been deployed as part of the sandbox setup. Never enter credentials in chat, source files or Git.

See [SETUP-CHECKLIST.md](SETUP-CHECKLIST.md) for the remaining account-specific actions, approval gates, and verification steps.

## Local development

Install dependencies with `npm install`, run `npm test` and `npm run check`, and use `npx wrangler dev` for the Worker. The local D1 database is separate from remote D1; initialize it with `npx wrangler d1 migrations apply yaga-circuits-db --local` and import products only into the intended local database. Static assets alone can be served with `python -m http.server 8000 --directory public`, but this does not exercise Worker APIs. On Windows PowerShell with script execution disabled, use `npm.cmd` and `npx.cmd`.

The tests include SQLite-backed Worker tests and jsdom interaction tests for the storefront and dashboard. They do not verify mobile layout, Cloudflare Access enforcement, or actual Stripe/network integration; those require a browser and isolated remote sandbox.

When D1 is bound, the storefront reads published, non-archived products from `/api/products`; changes in the admin dashboard appear without a Git deployment. `public/products.json` is only the fallback catalog when D1 is absent. Prices are integer cents in D1, while the public API exposes dollar amounts. The dashboard accepts compatibility, package contents and image data in the product editor's JSON field. It can upload JPEG, PNG, WebP or AVIF images only when a separately configured `PRODUCT_IMAGES` R2 binding exists; approved HTTPS image URLs and `/images/` paths can be used without R2.

## Access setup

Cloudflare's [Zero Trust dashboard](https://one.dash.cloudflare.com/) > **Access controls > Applications** is where a self-hosted application and policy must be configured. A read-only account query on 2026-12-01 returned no Access applications. Configure destinations covering `yagacircuits.com/admin`, `yagacircuits.com/admin/*`, `yagacircuits.com/api/admin`, and `yagacircuits.com/api/admin/*`, with an Allow policy for the authorized private email. Confirm matching semantics and use one application audience for the protected destinations. Do not protect `/`, `/api/products`, `/api/checkout`, or `/api/webhook`. The App Launcher is not needed. Creating or changing Access policy requires approval.

In [Workers & Pages](https://dash.cloudflare.com/) > the intended Worker > **Settings > Variables and Secrets**, configure these runtime bindings (dashboard changes require deployment). Configure Access on `websitedata` when approved; put the sandbox Stripe credentials on `websitedata-sandbox`, not the production Worker:

| Name | Value format | Sensitive |
| --- | --- | --- |
| `ACCESS_TEAM_DOMAIN` | `silent-leaf-d968.cloudflareaccess.com` | No |
| `ACCESS_AUD` | Audience tag of the actual Access application | Treat as private configuration |
| `PUBLIC_HOSTNAME` | `yagacircuits.com` (hostname only) | No |
| `ADMIN_EMAILS` | Authorized private email, or comma-separated authorized emails | Yes; use a secret |
| `STRIPE_SECRET_KEY` | Stripe sandbox secret key beginning `sk_test_` | Yes; use a secret |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the matching sandbox endpoint, beginning `whsec_` | Yes; use a secret |

The local configuration uses `keep_vars = true` to retain dashboard-managed non-secret variables during Wrangler deployment. Verify all bindings and secret names on the deployed version after any approved deployment; do not display their values. The Worker checks the Access JWT signature, issuer, audience, expiry, and allowed email. The protected Diagnostics page reports presence only, not validity.

## Stripe and inventory

Use [Stripe's sandbox dashboard](https://dashboard.stripe.com/test/dashboard): **Developers > API keys** provides the sandbox secret key. Under **Developers > Webhooks** (or **Developers > Event destinations**, depending on dashboard navigation), create a sandbox endpoint at `https://<sandbox-hostname>/api/webhook` and obtain its signing secret from that endpoint. Subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, and `charge.refunded`. Creating the endpoint is a remote change and requires approval. Do not point sandbox test traffic at the production database.

Create a sandbox one-time USD price of $65.00 for Yaga Pulse in **Product catalog**, and enter its `price_...` ID on the sandbox product in the dashboard. Checkout verifies the Stripe price against the D1 product price; shipping is created inline from `shippingRateCents` (default 599, US only), so no shipping-rate ID is needed. Enable `checkoutEnabled` only in the isolated sandbox after the endpoint, credentials, access and reconciliation are verified. `ENABLE_LIVE_PAYMENTS` must remain unset until a separately approved live launch.

Reservations are transactional. Webhooks and the scheduled handler retrieve Stripe session state before releasing stock; paid sessions convert reservations, expired unpaid sessions release them, and uncertain states remain reserved. Sandbox has a ten-minute reconciliation trigger; production has no cron trigger configured. If session creation is ambiguous and no session ID was recorded, a verified completed webhook can reconnect the session; otherwise stock remains reserved and requires investigation. Refunds do not restock automatically.

## Transactional email and private order links

Email is disabled by default. The sandbox outbox will send only to the exact `sandboxTestRecipient` configured in its protected Store settings. No real delivery has been verified yet. A sandbox-only `ORDER_LINK_SECRET` has been generated; do not rotate it casually because previously issued guest order links will stop working. Production needs its own independent random secret before approved launch. Order links are bearer credentials: anyone with one can see that order's limited status and items, so do not post or log them.

1. Create a free account at [Resend](https://resend.com/signup). In [Domains](https://resend.com/domains), add `yagacircuits.com` or a dedicated sending subdomain. Resend displays the exact SPF, DKIM and any required MX records for that domain. In [Cloudflare DNS](https://dash.cloudflare.com/) select `yagacircuits.com` > **DNS > Records** and add the displayed records exactly. A read-only DNS lookup found existing `mx00.ionos.com` and `mx01.ionos.com` mail-exchange records; preserve them unless their owner confirms a change. Check existing SPF, DKIM, MX and DMARC records and their purpose first; do not overwrite existing mail routing or create conflicting SPF records. Wait for DNS propagation and select **Verify** in Resend. Review DMARC policy for the domain with your email administrator.
2. In [Resend API Keys](https://resend.com/api-keys), create a domain-scoped **Sending access** key. Enter it directly into Wrangler's prompt, not into chat or source files:

   ```powershell
   cd D:\Github\WebsiteData
   npx.cmd wrangler secret put RESEND_API_KEY --config wrangler.sandbox.toml
   ```

   The `re_...` value is sensitive. Configure optional `ADMIN_NOTIFICATION_EMAIL` the same way if administrative alerts are desired. In sandbox it must match the authorized test recipient for delivery. `ORDER_LINK_SECRET` already exists in sandbox; configure an independent 32-byte-or-longer random secret on production only during the separately approved production release.
3. In [sandbox admin](https://websitedata-sandbox.pwrigh3.workers.dev/admin) > **Store settings**, set `emailSenderName`, `emailSenderAddress` (an address on the verified domain), optional `emailReplyTo`, and `sandboxTestRecipient`. Enable `customerEmailsEnabled` and/or `adminEmailsEnabled` only for the authorized recipient. The Store settings contain no API keys. The protected Diagnostics and Notifications pages show configuration presence and outbox history. A `sent` status means the provider accepted the message; it is not proof of inbox delivery.
4. Use a sandbox order paid with the authorized test recipient. In **Orders**, open the order and choose **Resend order confirmation**; for shipping, select a supported carrier and valid tracking number, confirm **shipped**, and inspect **Email history**. The Resend dashboard's **Emails** page and the recipient's inbox provide delivery evidence. Failed notifications can be retried from **Notifications** within the provider's idempotency window; after 23 hours they require manual investigation rather than an automatic retry. Never test with a real customer's address.

Order confirmation and guest status are obtained from backend-verified data; the browser redirect alone does not prove payment. The outbox stores a provider idempotency key and a snapshot of each attempted email so retries use the same payload. Scheduled email retries remain disabled by `ENABLE_EMAIL_RETRIES=false` in sandbox until real delivery and retry behavior are verified. No duplicate Stripe payment receipt is generated; the order confirmation also acknowledges payment.

## Live-launch gates

The current privacy and shipping/returns pages are clearly marked as unfinished. Before live checkout, publish reviewed, accurate privacy, shipping, refund and warranty terms; verify the product description and images; obtain the required Stripe merchant approval; and determine and configure applicable tax collection. Do not fabricate certifications or reviews. Keep Discord as the public support channel. After a separately approved production deployment and these checks, configure independent live Stripe credentials and webhook, production Resend credentials and order-link secret, and only then consider enabling live payments and checkout. Never reuse sandbox keys, database or order data in production.

## Sandbox and deployment

`wrangler.sandbox.toml` is an ignored local configuration for the deployed `websitedata-sandbox` Worker and its separate `yaga-circuits-sandbox-db` database (ID `11422ab2-dc30-4753-a9d9-04e68e2fd312`). Its schema and catalog were initialized separately. Always pass `--config wrangler.sandbox.toml` to sandbox Wrangler commands and configure separate Access, Stripe sandbox keys, price IDs and webhook secret. Never copy production records, database IDs or credentials into sandbox. The sandbox Access application and its administrator bindings must be configured before testing administration there.

Before any production deployment, inspect the current Worker version, custom domains, routes, D1 binding and variable/secret names; run the tests and `npx wrangler deploy --dry-run`; obtain approval for the concrete branch and deployment. On 2026-12-01, both `yagacircuits.com` and `www.yagacircuits.com` were custom domains of `websitedata`; both are declared in the production configuration. Verify the deployed Worker remains `websitedata` with those custom domains and the existing database. Push, PR creation, production deployment, remote database writes, account security changes and remote resource creation require approval.

The authenticated Wrangler token could list the Worker but the Workers Builds configuration and triggers APIs returned HTTP 403. In the Cloudflare dashboard, inspect **Workers & Pages > websitedata > Settings > Builds** with an account that can view Builds: confirm the GitHub repository, production branch, root directory, build command and deploy command before approving a push or deployment. A token with Workers CI read permission is another way to inspect this configuration; do not grant or change permissions without approval.
