# Yaga Circuits

Cloudflare Worker storefront with D1 catalog, inventory and orders, Stripe Checkout, and Cloudflare Access-protected administration. The existing production Worker is `websitedata`, serving `https://yagacircuits.com`; its D1 binding is `yaga-circuits-db`. The default `wrangler.toml` targets that existing Worker and database. Do not rename either resource or deploy without approval.

**Status:** Checkout is disabled in production. The Access and Stripe configuration, an isolated sandbox purchase, webhook delivery, deployed routes and full browser testing remain to be verified. Local changes have not been deployed. Never enter credentials in chat, source files or Git.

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

Reservations are transactional. Webhooks and the scheduled handler retrieve Stripe session state before releasing stock; paid sessions convert reservations, expired unpaid sessions release them, and uncertain states remain reserved. The current configuration deliberately has no cron trigger pending further validation. If session creation is ambiguous and no session ID was recorded, a verified completed webhook can reconnect the session; otherwise stock remains reserved and requires investigation. Refunds do not restock automatically.

## Sandbox and deployment

`wrangler.sandbox.toml.example` is a template for a separate `websitedata-sandbox` Worker and `yaga-circuits-sandbox-db`; it creates nothing. After approval, create separate free-tier resources, copy the template to ignored `wrangler.sandbox.toml`, fill in the new sandbox D1 ID, initialize its schema and seed its own catalog. Always pass `--config wrangler.sandbox.toml` to sandbox Wrangler commands and configure separate Access, Stripe sandbox keys, price IDs and webhook secret. Never copy production records, database IDs or credentials into sandbox. A sandbox hostname and Access application must be configured before testing administration there.

Before any production deployment, inspect the current Worker version, custom domains, routes, D1 binding and variable/secret names; run the tests and `npx wrangler deploy --dry-run`; obtain approval for the concrete branch and deployment. On 2026-12-01, both `yagacircuits.com` and `www.yagacircuits.com` were custom domains of `websitedata`; both are declared in the production configuration. Verify the deployed Worker remains `websitedata` with those custom domains and the existing database. Push, PR creation, production deployment, remote database writes, account security changes and remote resource creation require approval.

The authenticated Wrangler token could list the Worker but the Workers Builds configuration and triggers APIs returned HTTP 403. In the Cloudflare dashboard, inspect **Workers & Pages > websitedata > Settings > Builds** with an account that can view Builds: confirm the GitHub repository, production branch, root directory, build command and deploy command before approving a push or deployment. A token with Workers CI read permission is another way to inspect this configuration; do not grant or change permissions without approval.
