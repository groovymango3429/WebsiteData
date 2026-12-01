# Yaga Circuits

A lightweight, responsive storefront for Yaga Circuits, built with HTML, CSS, vanilla JavaScript, and a product catalog in JSON. It runs as a static site on Cloudflare Workers Static Assets; it does not collect card details or simulate payment processing.

## Run locally

From the project directory, start any static file server, for example:

```sh
python3 -m http.server 8000 --directory public
```

Open [http://localhost:8000](http://localhost:8000). Loading the catalog with `fetch()` requires serving the files over HTTP rather than opening `index.html` directly.

## Add or edit products

Edit [`public/products.json`](public/products.json). Each product has:

- `id`: unique URL-safe identifier.
- `name`, `category`, `price`, `currency`, `availability`, and `stock`.
- `image`: a path to an image in the site, and `imageAlt`: its accessible description.
- `images`: an optional array of `{ "src", "alt" }` objects for a product gallery. When omitted, the primary `image` is used.
- `shortDescription`, `description`, and `specifications`.
- Optional `sku`, `compatibility`, `included`, `excluded`, `documentation`, and `tutorials` fields. Leave facts out of the catalog until they have been verified.
- Optional `dateAdded` in an ISO date format, used to sort newest products first.
- `paymentLink`: an optional HTTPS URL to that product’s externally hosted Stripe Payment Link or other legitimate hosted checkout.

Prices are numeric major currency units (for example, `29.00` USD). Stock is a non-negative integer and drives availability, quantity limits, and add-to-cart behavior. The cart is stored in the visitor’s browser using localStorage.

## Add product images

Put optimized product images in `public/images/`, preferably WebP or AVIF for photographs, then update the product’s `image`, `imageAlt`, and optional `images` values in `public/products.json`. The included SVGs are original illustrative placeholders, not photographs or final product representations. Replace them with accurate product imagery before launch. Keep files reasonably small and provide a meaningful alt description.

## Configure secure checkout

Checkout is deliberately disabled by default. No payment data is accepted by this site.

1. Create a real hosted checkout with a payment provider such as Stripe. Use Stripe’s dashboard to create Payment Links; never add secret keys or credentials to this repository.
2. To enable **Buy now** for a particular product, add its public hosted Payment Link URL to that product’s `paymentLink` property in `public/products.json`. Confirm the link’s currency, price, shipping, tax, inventory, and success/cancel behavior with the provider.
3. The cart’s checkout button can be enabled by setting `CHECKOUT_URL` near the top of `app.js` to a legitimate provider-hosted checkout URL that supports the exact cart/order being submitted. A static Payment Link for one product does not automatically represent a multi-item cart. Do not enable this unless your hosted checkout correctly handles the cart and order details. For dynamic carts, use a secure server-side checkout integration rather than placing secrets or payment logic in frontend code.
4. Test with the provider’s test mode and then confirm live configuration before accepting orders.

## Edit policies and business information

Update the About, Contact, and Documentation copy in `app.js`. Shipping and returns, Privacy Policy, and Terms of Service contain explicit draft placeholders; replace them with accurate company policies and obtain legal review before publishing. The Discord invitation is shared in the contact page, documentation, product details, and footer.

## Deploy to Cloudflare Workers

The included [`wrangler.toml`](wrangler.toml) serves the repository as static assets. Install Wrangler or use the Cloudflare dashboard, authenticate with your Cloudflare account, and from this project directory run:

```sh
npx wrangler deploy
```

If Wrangler is not installed locally, `npx` can invoke it without adding a project dependency. Review Cloudflare’s current Workers Static Assets setup and your account limits before deployment. No paid services are required for the static site itself.

## Connect `yagacircuits.com`

1. Add `yagacircuits.com` as a Cloudflare zone and update the domain registrar’s nameservers if prompted.
2. In the Cloudflare dashboard, open **Workers & Pages**, select the deployed `yaga-circuits` Worker, and add `yagacircuits.com` and `www.yagacircuits.com` as custom domains as desired.
3. Choose the canonical hostname and configure a redirect from the alternate hostname. The canonical metadata and sitemap currently use `https://yagacircuits.com/`.
4. Verify HTTPS, domain routing, and the sitemap and robots files after DNS has propagated.

## Before launch

- Replace all placeholder product details, prices, stock counts, and illustrative art with accurate approved information.
- Complete and review the shipping, returns, privacy, and terms pages.
- Confirm business email and Discord invitation details.
- Configure and verify hosted payment links or a secure cart checkout before enabling purchase links.
- Check the deployed site on mobile and desktop, and test navigation, filters, cart persistence, stock limits, and all external payment links.
