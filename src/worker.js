import Stripe from "stripe";
import { adminCss, adminJs, adminPage } from "./admin.js";
import { orderAccessToken, verifyOrderAccessToken, trackingUrl, deliverNotification } from "./notifications.js";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const MAX_BODY_BYTES = 16_384;
const MAX_CART_LINES = 30;
const MAX_ITEM_QUANTITY = 10;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 8;
const rateBuckets = new Map();
const jwksCache = new Map();
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/;

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { ...JSON_HEADERS, ...headers }
});
const error = (message, status = 400) => json({ error: message }, status);
const noCache = { "cache-control": "no-store, private", pragma: "no-cache" };
const secureHeaders = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy": "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; upgrade-insecure-requests"
};
const withHeaders = (response, headers = {}) => {
  const result = new Response(response.body, response);
  for (const [key, value] of Object.entries({ ...secureHeaders, ...headers })) result.headers.set(key, value);
  return result;
};
const id = () => crypto.randomUUID();
const parseJson = (value, fallback = null) => {
  try { return value == null ? fallback : JSON.parse(value); } catch { return fallback; }
};
const bool = (value) => value === true || value === 1;
const safeString = (value, max = 5000) => typeof value === "string" && value.length <= max ? value : null;
const asList = (value) => Array.isArray(value) ? value : value == null ? [] : [value];
const discordUrl = value => {
  try { const url = new URL(value); return url.protocol === "https:" && ["discord.gg", "discord.com"].includes(url.hostname) && !url.username && !url.password ? url.href : null; }
  catch { return null; }
};
const centsFromLegacy = (value) => {
  if (Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^\$?(\d{1,8})(?:\.(\d{1,2}))?$/);
  return match ? Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0")) : null;
};

function mapProduct(row) {
  return {
    id: row.id, name: row.name, modelNumber: row.model, sku: row.sku,
    hardwareRevision: row.hardware_revision, category: row.category,
    price: row.price_cents / 100, salePrice: row.sale_price_cents == null ? undefined : row.sale_price_cents / 100,
    currency: row.currency, stockQuantity: row.available_quantity, availability: row.availability,
    shortDescription: row.short_description, fullDescription: row.full_description,
    images: parseJson(row.images_json, []), capabilities: parseJson(row.capabilities_json, []),
    features: parseJson(row.features_json, []), materialsAndConstruction: parseJson(row.materials_json, []),
    hardwareSpecifications: parseJson(row.specifications_json, {}),
    softwareRequirements: parseJson(row.software_requirements_json, []),
    compatibility: parseJson(row.compatibility_json, []), whatsIncluded: parseJson(row.included_json, []),
    whatsNotIncluded: parseJson(row.excluded_json, []), requiredAccessories: parseJson(row.accessories_json, []),
    powerRequirements: parseJson(row.power_requirements_json), dimensions: parseJson(row.dimensions_json),
    weight: parseJson(row.weight_json), warrantyInformation: parseJson(row.warranty_information_json),
    stripePriceId: row.stripe_price_id, paymentLink: row.stripe_payment_link,
    featured: bool(row.featured), published: bool(row.published), releaseDate: row.release_date,
    on_hand_quantity: row.on_hand_quantity, reserved_quantity: row.reserved_quantity,
    available_quantity: row.available_quantity, low_stock_threshold: row.low_stock_threshold,
    archived: bool(row.archived)
  };
}

const PUBLIC_PRODUCTS_SQL = `SELECT p.*, i.on_hand_quantity, i.reserved_quantity,
  (i.on_hand_quantity-i.reserved_quantity) AS available_quantity, i.low_stock_threshold,
  COALESCE((SELECT json_group_array(json_object('src',url,'alt',alt_text))
    FROM (SELECT url,alt_text FROM product_images WHERE product_id=p.id ORDER BY position)), '[]') AS images_json
  FROM products p JOIN inventory i ON i.product_id=p.id
  WHERE p.published=1 AND p.archived=0 ORDER BY p.featured DESC, p.name`;

async function publicProducts(env) {
  if (env.DB) {
    const result = await env.DB.prepare(PUBLIC_PRODUCTS_SQL).all();
    return { products: result.results.map(mapProduct), source: "database" };
  }
  const response = await env.ASSETS.fetch(new Request("https://assets.local/products.json"));
  if (!response.ok) throw new Error("Catalog configuration is unavailable");
  const catalog = await response.json();
  if (!Array.isArray(catalog)) throw new Error("Catalog data is invalid");
  return { products: catalog, source: "catalog-fallback" };
}

async function requestJson(request, maxBytes = MAX_BODY_BYTES) {
  const length = Number(request.headers.get("content-length"));
  if (Number.isFinite(length) && length > maxBytes) throw new RangeError("Request body is too large");
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw new RangeError("Request body is too large");
  try { return JSON.parse(text); } catch { throw new TypeError("Request body must be valid JSON"); }
}

function checkoutRateLimited(request) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const now = Date.now();
  const current = rateBuckets.get(ip);
  if (!current || current.until <= now) {
    rateBuckets.set(ip, { count: 1, until: now + RATE_LIMIT_WINDOW });
    if (rateBuckets.size > 2000) {
      for (const [key, bucket] of rateBuckets) if (bucket.until <= now) rateBuckets.delete(key);
    }
    return false;
  }
  current.count += 1;
  return current.count > RATE_LIMIT_MAX;
}

async function setting(env, key, fallback) {
  const row = await env.DB.prepare("SELECT value_json FROM store_settings WHERE key=?").bind(key).first();
  return row ? parseJson(row.value_json, fallback) : fallback;
}

async function catalogFallback(env) {
  const response = await env.ASSETS.fetch(new Request("https://assets.local/products.json"));
  if (!response.ok) throw new Error("Catalog is unavailable");
  const data = await response.json();
  return Array.isArray(data) ? data : [];
}

async function publicOrder(order, env) {
  const items = await env.DB.prepare("SELECT product_id,product_name,quantity,line_total_cents FROM order_items WHERE order_id=?").bind(order.id).all();
  return { orderNumber: order.order_number, paymentStatus: order.payment_status, fulfillmentStatus: order.fulfillment_status,
    subtotalCents: order.subtotal_cents, shippingCents: order.shipping_cents, taxCents: order.tax_cents, totalCents: order.total_cents,
    carrier: order.shipping_carrier, trackingNumber: order.tracking_number,
    trackingUrl: trackingUrl(order.shipping_carrier, order.tracking_number), items: items.results };
}

async function orderLookup(request, env, confirmation) {
  if (!env.DB) return error("Order lookup is unavailable.", 503);
  let body;
  try { body = await requestJson(request); } catch { return error("Invalid order lookup.", 400); }
  let order;
  if (confirmation) {
    if (typeof body?.sessionId !== "string" || !/^cs_(?:test|live)_[A-Za-z0-9]+$/.test(body.sessionId)) return error("Order not found.", 404);
    if (!env.STRIPE_SECRET_KEY) return error("Order confirmation is unavailable.", 503);
    const stripe = new Stripe(env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient() });
    let session;
    try { session = await stripe.checkout.sessions.retrieve(body.sessionId); } catch { return error("Order confirmation is temporarily unavailable.", 503); }
    order = await env.DB.prepare("SELECT * FROM orders WHERE stripe_session_id=?").bind(body.sessionId).first();
    if (!order) return error("Order confirmation is pending.", 404);
    if (session.payment_status !== "paid" || !["paid", "partially_refunded", "refunded"].includes(order.payment_status)) return json({ confirmed: false }, 200, noCache);
  } else {
    if (!env.ORDER_LINK_SECRET) return error("Order lookup is unavailable.", 503);
    let orderId;
    try { orderId = await verifyOrderAccessToken(body?.token, env.ORDER_LINK_SECRET); } catch { return error("Order lookup is unavailable.", 503); }
    if (!orderId) return error("Order not found.", 404);
    order = await env.DB.prepare("SELECT * FROM orders WHERE id=?").bind(orderId).first();
    if (!order || !["paid", "partially_refunded", "refunded"].includes(order.payment_status)) return error("Order not found.", 404);
  }
  const details = await publicOrder(order, env);
  const token = confirmation && env.ORDER_LINK_SECRET ? await orderAccessToken(order.id, env.ORDER_LINK_SECRET) : undefined;
  return json({ confirmed: true, order: details, ...(token ? { token } : {}) }, 200, { ...noCache, "referrer-policy": "no-referrer" });
}

async function createCheckout(request, env) {
  if (checkoutRateLimited(request)) return error("Too many checkout attempts. Please wait and try again.", 429);
  if (!env.DB) return error("Checkout is not configured: the store database is unavailable.", 503);
  if (!env.STRIPE_SECRET_KEY) return error("Checkout is not configured: payment credentials are unavailable.", 503);
  if (!env.STRIPE_WEBHOOK_SECRET) return error("Checkout is not configured: payment notifications are unavailable.", 503);
  if (!env.STRIPE_SECRET_KEY.startsWith("sk_test_") && env.ENABLE_LIVE_PAYMENTS !== "true") {
    return error("Live payments are disabled until the store launch checks are complete.", 503);
  }
  if (!(await setting(env, "checkoutEnabled", false))) return error("Checkout is currently unavailable.", 503);

  let payload;
  try { payload = await requestJson(request); }
  catch (e) { return error(e.message, e instanceof RangeError ? 413 : 400); }
  if (!payload || !Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > MAX_CART_LINES) {
    return error("Provide between 1 and 30 cart items.");
  }
  const items = new Map();
  for (const item of payload.items) {
    if (!item || typeof item.id !== "string" || !ID_RE.test(item.id)
      || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_ITEM_QUANTITY) {
      return error("Each item must contain a valid product ID and quantity from 1 to 10.");
    }
    items.set(item.id, (items.get(item.id) || 0) + item.quantity);
  }
  if ([...items.values()].some(quantity => quantity > MAX_ITEM_QUANTITY)) return error("Item quantity exceeds the limit.");

  const products = [];
  for (const [productId, quantity] of items) {
    const product = await env.DB.prepare(`SELECT p.id,p.name,p.sku,p.price_cents,p.sale_price_cents,p.currency,p.stripe_price_id,
      p.published,p.archived,p.availability,i.on_hand_quantity,i.reserved_quantity
      FROM products p JOIN inventory i ON i.product_id=p.id WHERE p.id=?`).bind(productId).first();
    if (!product || !product.published || product.archived || /out of stock|unavailable|sold out/i.test(product.availability || "")) {
      return error("One or more products are unavailable.", 409);
    }
    if (product.currency !== "USD" || !product.stripe_price_id || !/^price_[A-Za-z0-9]+$/.test(product.stripe_price_id)) {
      return error("A product is not configured for secure checkout.", 503);
    }
    if (product.on_hand_quantity - product.reserved_quantity < quantity) return error("There is not enough stock to fulfill this cart.", 409);
    products.push({ ...product, quantity, unitPrice: product.sale_price_cents ?? product.price_cents });
  }
  const stripe = new Stripe(env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient() });
  for (const product of products) {
    let price;
    try { price = await stripe.prices.retrieve(product.stripe_price_id); }
    catch { return error("A product price could not be verified with the payment provider.", 503); }
    if (!price.active || price.currency !== "usd" || price.unit_amount !== product.unitPrice || price.recurring) {
      return error("A product price is not synchronized with its secure checkout price.", 503);
    }
  }

  const dbIdempotencyKey = request.headers.get("Idempotency-Key") || id();
  if (!/^[\w.-]{8,200}$/.test(dbIdempotencyKey)) return error("Invalid checkout idempotency key.");
  const prior = await env.DB.prepare("SELECT stripe_session_id FROM orders WHERE idempotency_key=?")
    .bind(dbIdempotencyKey).first();
  if (prior?.stripe_session_id) {
    const session = await stripe.checkout.sessions.retrieve(prior.stripe_session_id);
    return json({ url: session.url }, 200, noCache);
  }
  if (prior) return error("This checkout request is already being processed.", 409);

  const orderId = id();
  const orderNumber = `YC-${crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
  const orderItems = products.map(product => ({ ...product, itemId: id() }));
  const subtotalCents = orderItems.reduce((sum, product) => sum + product.unitPrice * product.quantity, 0);
  const shippingCents = await setting(env, "shippingRateCents", 599);
  if (!Number.isSafeInteger(shippingCents) || shippingCents < 0) return error("Shipping configuration is invalid.", 503);
  // Stripe requires an expiry at least 30 minutes in the future; allow for request latency.
  const expiresAt = Math.floor(Date.now() / 1000) + 31 * 60;
  const expiry = new Date(expiresAt * 1000).toISOString();
  const statements = [
    env.DB.prepare(`INSERT INTO orders(id,order_number,idempotency_key,currency,subtotal_cents,shipping_cents,total_cents)
      VALUES(?,?,?,'USD',?,?,?)`).bind(orderId, orderNumber, dbIdempotencyKey, subtotalCents, shippingCents, subtotalCents + shippingCents)
  ];
  for (const product of orderItems) {
    statements.push(env.DB.prepare(`INSERT INTO order_items(id,order_id,product_id,product_name,sku,quantity,unit_price_cents,line_total_cents)
      VALUES(?,?,?,?,?,?,?,?)`).bind(product.itemId, orderId, product.id, product.name, product.sku,
      product.quantity, product.unitPrice, product.quantity * product.unitPrice));
    statements.push(env.DB.prepare(`UPDATE inventory SET reserved_quantity=CASE
      WHEN on_hand_quantity-reserved_quantity>=? THEN reserved_quantity+? ELSE -1 END,
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE product_id=?`)
      .bind(product.quantity, product.quantity, product.id));
    statements.push(env.DB.prepare(`INSERT INTO inventory_reservations(id,order_id,product_id,quantity,expires_at)
      VALUES(?,?,?,?,?)`).bind(id(), orderId, product.id, product.quantity, expiry));
  }
  try { await env.DB.batch(statements); }
  catch (e) {
    if (String(e).includes("CHECK constraint failed")) return error("Stock changed while checkout was starting. Review your cart.", 409);
    throw e;
  }

  try {
    const countries = await setting(env, "shippingCountries", ["US"]);
    const allowedCountries = Array.isArray(countries) ? countries.filter(x => /^[A-Z]{2}$/.test(x)) : ["US"];
    const origin = `https://${env.PUBLIC_HOSTNAME || new URL(request.url).hostname}`;
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: orderItems.map(product => ({ price: product.stripe_price_id, quantity: product.quantity })),
      shipping_address_collection: { allowed_countries: allowedCountries.length ? allowedCountries : ["US"] },
      billing_address_collection: "auto",
      phone_number_collection: { enabled: false },
      shipping_options: [{
        shipping_rate_data: {
          type: "fixed_amount",
          fixed_amount: { amount: shippingCents, currency: "usd" },
          display_name: "Standard shipping"
        }
      }],
      automatic_tax: { enabled: Boolean(await setting(env, "taxEnabled", false)) },
      success_url: `${origin}/#/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/#/cart`,
      client_reference_id: orderId,
      metadata: { order_id: orderId, order_number: orderNumber },
      expires_at: expiresAt,
      allow_promotion_codes: false
    }, { idempotencyKey: `checkout-${orderId}` });
    const saved = await env.DB.prepare("UPDATE orders SET stripe_session_id=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND (stripe_session_id IS NULL OR stripe_session_id=?)")
      .bind(session.id, orderId, session.id).run();
    if (!saved.meta?.changes) throw new Error("Checkout session association failed");
    return json({ url: session.url }, 200, noCache);
  } catch (e) {
    // A timeout or a database error can occur after Stripe created the session.
    // Retain stock until the session can be identified and reconciled safely.
    return error("Secure checkout could not be started. Please try again later.", 502);
  }
}

async function handleWebhook(request, env) {
  if (!env.DB) return error("Webhook processing is not configured: the store database is unavailable.", 503);
  if (!env.STRIPE_WEBHOOK_SECRET || !env.STRIPE_SECRET_KEY) return error("Webhook processing is not configured.", 503);
  const signature = request.headers.get("stripe-signature");
  if (!signature) return error("Invalid webhook signature.", 400);
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > 1_000_000) return error("Webhook body is too large.", 413);
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > 1_000_000) return error("Webhook body is too large.", 413);
  const stripe = new Stripe(env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient() });
  let event;
  try {
    event = await stripe.webhooks.constructEventAsync(body, signature, env.STRIPE_WEBHOOK_SECRET,
      undefined, Stripe.createSubtleCryptoProvider());
  } catch {
    return error("Invalid webhook signature.", 400);
  }
  let result;
  try { result = await processStripeEvent(event, env, stripe); }
  catch { result = error("Webhook processing failed; retry later.", 503); }
  if (!result.ok) {
    const target = event.data?.object?.metadata?.order_id || event.data?.object?.client_reference_id;
    await queueAdminAlert(env, target || null, "admin_webhook_failed", `admin-webhook:${event.id}`);
  }
  return result;
}

async function queueAdminAlert(env, orderId, type, key) {
  if (!env.ADMIN_NOTIFICATION_EMAIL) return;
  try {
    const noticeId = id();
    await env.DB.prepare(`INSERT OR IGNORE INTO notification_outbox(id,order_id,notification_type,recipient,idempotency_key)
      SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM orders WHERE id=?) THEN ? ELSE NULL END,?,?,?
      WHERE (SELECT value_json FROM store_settings WHERE key='adminEmailsEnabled')='true'`)
      .bind(noticeId, orderId, orderId, type, env.ADMIN_NOTIFICATION_EMAIL, key).run();
    await deliverNotification(env, noticeId);
  } catch { console.error("Administrative notification deferred"); }
}

async function processStripeEvent(event, env, stripe) {
  if (await env.DB.prepare("SELECT event_id FROM processed_stripe_events WHERE event_id=?").bind(event.id).first()) {
    return json({ received: true, duplicate: true });
  }

  let object = event.data.object;
  if (["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "checkout.session.expired"].includes(event.type)) {
    try {
      // Event delivery can lag behind payment state. Always retrieve the session
      // before deciding whether its reservation can be released.
      object = await stripe.checkout.sessions.retrieve(object.id, { expand: ["payment_intent"] });
    } catch {
      return error("Payment state is temporarily unavailable; retry the webhook.", 503);
    }
  }
  const orderId = object.metadata?.order_id || object.client_reference_id;
  const notificationKeys = [];
  const statements = [env.DB.prepare("INSERT INTO processed_stripe_events(event_id,event_type) VALUES(?,?)").bind(event.id, event.type)];
  const releaseReservations = (targetOrderId, paymentStatus, sessionId) => [
    env.DB.prepare(`UPDATE inventory SET reserved_quantity=reserved_quantity-(
      SELECT quantity FROM inventory_reservations WHERE order_id=? AND product_id=inventory.product_id AND status='reserved'
      ),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE product_id IN
      (SELECT product_id FROM inventory_reservations WHERE order_id=? AND status='reserved')
      AND EXISTS (SELECT 1 FROM orders WHERE id=? AND payment_status='pending' AND stripe_session_id=?)`).bind(targetOrderId, targetOrderId, targetOrderId, sessionId),
    env.DB.prepare("UPDATE inventory_reservations SET status='released' WHERE order_id=? AND status='reserved' AND EXISTS (SELECT 1 FROM orders WHERE id=? AND payment_status='pending' AND stripe_session_id=?)").bind(targetOrderId, targetOrderId, sessionId),
    env.DB.prepare("UPDATE orders SET payment_status=?,fulfillment_status=CASE WHEN ?='failed' THEN 'cancelled' ELSE fulfillment_status END,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND payment_status='pending' AND stripe_session_id=?")
      .bind(paymentStatus, paymentStatus, targetOrderId, sessionId)
  ];

  if (["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "checkout.session.expired"].includes(event.type)) {
    if (!orderId || !object.id) return error("Payment requires order reconciliation.", 409);
    const order = await env.DB.prepare("SELECT subtotal_cents,shipping_cents,stripe_session_id,payment_status FROM orders WHERE id=?").bind(orderId).first();
    if (!order || (order.stripe_session_id && order.stripe_session_id !== object.id)
      || (object.client_reference_id && object.client_reference_id !== orderId)) {
      return error("Payment requires order reconciliation.", 409);
    }
    statements.push(env.DB.prepare(`UPDATE orders SET stripe_session_id=?
      WHERE id=? AND payment_status='pending' AND (stripe_session_id IS NULL OR stripe_session_id=?)`).bind(object.id, orderId, object.id));
    if (object.payment_status === "paid" && orderId) {
      if (order.payment_status === "failed") return error("Payment requires order reconciliation.", 409);
      const shippingDetails = object.collected_information?.shipping_details || object.shipping_details;
      const subtotal = object.amount_subtotal;
      const total = object.amount_total;
      const tax = object.total_details?.amount_tax || 0;
      const shipping = object.total_details?.amount_shipping ?? total - subtotal - tax;
      if (!order || object.currency !== "usd" || subtotal !== order.subtotal_cents || shipping !== order.shipping_cents
        || !Number.isSafeInteger(total) || !Number.isSafeInteger(tax) || !Number.isSafeInteger(shipping)
        || tax < 0 || shipping < 0 || total !== subtotal + tax + shipping) {
        return error("Payment requires order reconciliation.", 409);
      }
      statements.push(env.DB.prepare(`UPDATE inventory SET on_hand_quantity=on_hand_quantity-(
        SELECT quantity FROM inventory_reservations WHERE order_id=? AND product_id=inventory.product_id AND status='reserved'
        ),reserved_quantity=reserved_quantity-(
        SELECT quantity FROM inventory_reservations WHERE order_id=? AND product_id=inventory.product_id AND status='reserved'
        ),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE product_id IN
        (SELECT product_id FROM inventory_reservations WHERE order_id=? AND status='reserved')
        AND EXISTS (SELECT 1 FROM orders WHERE id=? AND payment_status='pending' AND stripe_session_id=?)`).bind(orderId, orderId, orderId, orderId, object.id));
      statements.push(env.DB.prepare("UPDATE inventory_reservations SET status='converted' WHERE order_id=? AND status='reserved' AND EXISTS (SELECT 1 FROM orders WHERE id=? AND payment_status='pending' AND stripe_session_id=?)").bind(orderId, orderId, object.id));
      statements.push(env.DB.prepare(`UPDATE orders SET payment_status='paid',subtotal_cents=?,shipping_cents=?,tax_cents=?,total_cents=?,
        paid_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),stripe_session_id=?,stripe_payment_intent_id=?,customer_email=?,customer_name=?,
        shipping_address_json=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND payment_status='pending' AND stripe_session_id=?`).bind(
        subtotal, shipping, tax, total, object.id,
        typeof object.payment_intent === "string" ? object.payment_intent : object.payment_intent?.id || null,
        object.customer_details?.email || null, shippingDetails?.name || object.customer_details?.name || null,
        shippingDetails?.address ? JSON.stringify(shippingDetails.address) : null, orderId, object.id));
      statements.push(env.DB.prepare(`INSERT OR IGNORE INTO notification_outbox(id,order_id,notification_type,recipient,idempotency_key)
        SELECT ?,id,'order_confirmation',customer_email,? FROM orders
        WHERE id=? AND stripe_session_id=? AND payment_status='paid' AND customer_email IS NOT NULL
        AND (SELECT value_json FROM store_settings WHERE key='customerEmailsEnabled')='true'`)
        .bind(id(), `order-confirmation:${orderId}`, orderId, object.id));
      notificationKeys.push(`order-confirmation:${orderId}`);
      if (env.ADMIN_NOTIFICATION_EMAIL) {
        for (const [type, suffix, stockCondition] of [["admin_new_order", "new-order", ""],
          ["admin_low_stock", "low-stock", "AND EXISTS (SELECT 1 FROM order_items oi JOIN inventory i ON i.product_id=oi.product_id WHERE oi.order_id=orders.id AND i.on_hand_quantity-i.reserved_quantity<=i.low_stock_threshold)"]]) {
          const key = `admin-${suffix}:${orderId}`;
          statements.push(env.DB.prepare(`INSERT OR IGNORE INTO notification_outbox(id,order_id,notification_type,recipient,idempotency_key)
            SELECT ?,id,?,?,? FROM orders WHERE id=? AND stripe_session_id=? AND payment_status='paid' ${stockCondition}
            AND (SELECT value_json FROM store_settings WHERE key='adminEmailsEnabled')='true'`)
            .bind(id(), type, env.ADMIN_NOTIFICATION_EMAIL, key, orderId, object.id));
          notificationKeys.push(key);
        }
      }
    } else if (object.payment_status === "unpaid" && (object.status === "expired"
      || (event.type === "checkout.session.async_payment_failed" && object.payment_intent?.status === "canceled"))) {
      statements.push(...releaseReservations(orderId, "failed", object.id));
    } else if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
      // Keep the event retryable if Stripe has not reached a terminal state.
      return error("Payment state is not terminal; retry the webhook.", 503);
    }
  } else if (event.type === "charge.refunded") {
    const paymentIntent = typeof object.payment_intent === "string" ? object.payment_intent : null;
    if (paymentIntent) {
      const order = await env.DB.prepare("SELECT id,total_cents,payment_status FROM orders WHERE stripe_payment_intent_id=?").bind(paymentIntent).first();
      if (!order || !["paid", "partially_refunded", "refunded"].includes(order.payment_status)) {
        return error("Refund is awaiting payment reconciliation; retry the webhook.", 503);
      }
      const refunded = object.amount_refunded;
      if (!Number.isSafeInteger(refunded) || refunded < 0 || refunded > order.total_cents) return error("Refund requires order reconciliation.", 409);
      statements.push(env.DB.prepare(`UPDATE orders SET refunded_amount_cents=MAX(refunded_amount_cents,?),payment_status=CASE
        WHEN MAX(refunded_amount_cents,?) >= total_cents THEN 'refunded' ELSE 'partially_refunded' END,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE stripe_payment_intent_id=?`)
        .bind(refunded, refunded, paymentIntent));
      const notificationKey = `refund:${order.id}:${refunded}`;
      statements.push(env.DB.prepare(`INSERT OR IGNORE INTO notification_outbox(id,order_id,notification_type,recipient,idempotency_key)
        SELECT ?,id,'refund',customer_email,? FROM orders WHERE id=? AND refunded_amount_cents=? AND customer_email IS NOT NULL
        AND (SELECT value_json FROM store_settings WHERE key='customerEmailsEnabled')='true'`)
        .bind(id(), notificationKey, order.id, refunded));
      notificationKeys.push(notificationKey);
    }
  }
  try { await env.DB.batch(statements); }
  catch (e) {
    if (String(e).includes("UNIQUE constraint failed: processed_stripe_events.event_id")) return json({ received: true, duplicate: true });
    throw e;
  }
  for (const notificationKey of notificationKeys) {
    try {
      const notice = await env.DB.prepare("SELECT id FROM notification_outbox WHERE idempotency_key=?").bind(notificationKey).first();
      if (notice) await deliverNotification(env, notice.id);
    } catch { console.error("Order notification deferred"); }
  }
  return json({ received: true });
}

async function fetchAccessKeys(team) {
  const cached = jwksCache.get(team);
  if (cached && cached.until > Date.now()) return cached.keys;
  const response = await fetch(`https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`, {
    headers: { accept: "application/json" }, cf: { cacheTtl: 300, cacheEverything: true }
  });
  if (!response.ok) throw new Error("Access signing keys unavailable");
  const body = await response.json();
  if (!Array.isArray(body.keys)) throw new Error("Access signing keys invalid");
  jwksCache.set(team, { keys: body.keys, until: Date.now() + 5 * 60_000 });
  return body.keys;
}

async function verifyAccess(request, env) {
  const team = String(env.ACCESS_TEAM_DOMAIN || "").trim().toLowerCase().replace(/^https:\/\//, "").replace(/\/$/, "").replace(/\.cloudflareaccess\.com$/, "");
  const audience = env.ACCESS_AUD;
  const expectedHost = String(env.PUBLIC_HOSTNAME || "").toLowerCase();
  const host = new URL(request.url).hostname.toLowerCase();
  const allowlist = String(env.ADMIN_EMAILS || "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(team) || !audience || !expectedHost || !allowlist.length) return { response: error("Administrative authentication is not configured.", 503) };
  if (host !== expectedHost) return { response: error("Administrative access is forbidden on this hostname.", 403) };
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return { response: error("Cloudflare Access authentication is required.", 401) };
  try {
    const parts = token.split(".");
    if (parts.length !== 3) throw new Error("Invalid JWT");
    const decode = (part) => JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    const header = decode(parts[0]), claims = decode(parts[1]);
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("Invalid JWT algorithm");
    const issuer = `https://${team}.cloudflareaccess.com`;
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== issuer || !aud.includes(audience) || !Number.isFinite(claims.exp) || claims.exp <= now
      || (claims.nbf && claims.nbf > now) || typeof claims.email !== "string") throw new Error("JWT claims rejected");
    const jwk = (await fetchAccessKeys(team)).find(key => key.kid === header.kid && key.kty === "RSA");
    if (!jwk) throw new Error("JWT key not found");
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key,
      Uint8Array.from(atob(parts[2].replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0)),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!valid) throw new Error("JWT signature rejected");
    if (!allowlist.includes(claims.email.toLowerCase())) return { response: error("Administrator access is forbidden.", 403) };
    return { email: claims.email.toLowerCase() };
  } catch {
    return { response: error("Cloudflare Access authentication is required.", 401) };
  }
}

function validAdminOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
}

function auditStatement(env, email, action, entityType, entityId, details = {}) {
  return env.DB.prepare("INSERT INTO admin_audit_logs(id,admin_email,action,entity_type,entity_id,details_json) VALUES(?,?,?,?,?,?)")
    .bind(id(), email, action, entityType, entityId || null, JSON.stringify(details));
}
async function audit(env, email, action, entityType, entityId, details = {}) {
  await auditStatement(env, email, action, entityType, entityId, details).run();
}

const PRODUCT_COLUMNS = {
  model: "model", modelNumber: "model", sku: "sku", hardwareRevision: "hardware_revision", hardware_revision: "hardware_revision",
  category: "category", price_cents: "price_cents", sale_price_cents: "sale_price_cents",
  currency: "currency", availability: "availability", short_description: "short_description",
  shortDescription: "short_description", full_description: "full_description", fullDescription: "full_description",
  capabilities: "capabilities_json", features: "features_json", materialsAndConstruction: "materials_json",
  hardwareSpecifications: "specifications_json", softwareRequirements: "software_requirements_json",
  compatibility: "compatibility_json", whatsIncluded: "included_json", whatsNotIncluded: "excluded_json",
  requiredAccessories: "accessories_json", powerRequirements: "power_requirements_json",
  dimensions: "dimensions_json", weight: "weight_json", warrantyInformation: "warranty_information_json",
  stripe_price_id: "stripe_price_id", stripePriceId: "stripe_price_id", stripe_payment_link: "stripe_payment_link",
  stripePaymentLink: "stripe_payment_link", featured: "featured", published: "published",
  archived: "archived", release_date: "release_date", releaseDate: "release_date"
};
const JSON_PRODUCT_COLUMNS = new Set(["capabilities_json", "features_json", "materials_json", "specifications_json",
  "software_requirements_json", "compatibility_json", "included_json", "excluded_json", "accessories_json",
  "power_requirements_json", "dimensions_json", "weight_json", "warranty_information_json"]);
const BOOLEAN_PRODUCT_COLUMNS = new Set(["featured", "published", "archived"]);

function normalizeProductInput(data) {
  if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.name !== "string"
    || !data.name.trim() || data.name.length > 200) throw new TypeError("Product name is required and must be under 200 characters.");
  if (typeof data.id !== "string" || !ID_RE.test(data.id)) throw new TypeError("Product ID must use letters, numbers, underscores, or hyphens.");
  const price = data.price_cents ?? centsFromLegacy(data.price);
  const sale = data.sale_price_cents ?? (data.salePrice == null || data.salePrice === "" ? null : centsFromLegacy(data.salePrice));
  if (!Number.isSafeInteger(price) || price < 0 || (sale !== null && (!Number.isSafeInteger(sale) || sale < 0 || sale > price))) {
    throw new TypeError("Product prices must be valid integer cents; a sale price cannot exceed the regular price.");
  }
  const input = { id: data.id, name: data.name.trim(), price_cents: price, sale_price_cents: sale };
  for (const [key, column] of Object.entries(PRODUCT_COLUMNS)) {
    if (!(key in data)) continue;
    let value = data[key];
    if (JSON_PRODUCT_COLUMNS.has(column)) value = value == null ? null : JSON.stringify(value);
    if (BOOLEAN_PRODUCT_COLUMNS.has(column)) value = value ? 1 : 0;
    if (key === "currency") {
      value ||= "USD";
      if (value !== "USD") throw new TypeError("Only USD products are currently supported.");
    }
    if (["price_cents", "sale_price_cents"].includes(key) && value != null && !Number.isSafeInteger(value)) throw new TypeError("Prices must be integer cents.");
    if (value !== undefined) input[column] = value;
  }
  input.currency ||= "USD";
  if ("images" in data) {
    if (!Array.isArray(data.images) || data.images.length > 20) throw new TypeError("Products may contain up to 20 images.");
    if (data.images.some(image => !image || typeof image.src !== "string" || image.src.length > 2000
      || !(image.src.startsWith("https://") && (() => { try { const u = new URL(image.src); return !u.username && !u.password; } catch { return false; } })())
        && !(image.src.startsWith("/images/") && !image.src.includes("..") && !/[?#]/.test(image.src))
        && !/^\/api\/images\/[a-f0-9-]+\.(?:jpg|png|webp|avif)$/i.test(image.src)
      || image.alt != null && (typeof image.alt !== "string" || image.alt.length > 500))) {
      throw new TypeError("Images must use approved HTTPS URLs or local /images paths with safe alt text.");
    }
    input.images = data.images;
  }
  return input;
}

function productWrite(env, product, create) {
  const columns = Object.keys(product).filter(key => key !== "images");
  const values = columns.map(key => product[key]);
  if (create) {
    return env.DB.prepare(`INSERT INTO products(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`)
      .bind(...values);
  }
  const updates = columns.filter(key => key !== "id").map(key => `${key}=excluded.${key}`);
  updates.push("updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  return env.DB.prepare(`INSERT INTO products(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})
    ON CONFLICT(id) DO UPDATE SET ${updates.join(",")}`).bind(...values);
}

async function adminProducts(env) {
  const rows = await env.DB.prepare(`SELECT p.*,i.on_hand_quantity,i.reserved_quantity,
    i.on_hand_quantity-i.reserved_quantity AS available_quantity,i.low_stock_threshold,
    COALESCE((SELECT json_group_array(json_object('src',url,'alt',alt_text))
      FROM (SELECT url,alt_text FROM product_images WHERE product_id=p.id ORDER BY position)), '[]') AS images_json
    FROM products p JOIN inventory i ON i.product_id=p.id ORDER BY p.created_at DESC`).all();
  return rows.results.map(row => ({
    ...mapProduct(row),
    model: row.model,
    hardware_revision: row.hardware_revision,
    price_cents: row.price_cents,
    sale_price_cents: row.sale_price_cents,
    stripe_price_id: row.stripe_price_id,
    stripe_payment_link: row.stripe_payment_link,
    short_description: row.short_description,
    full_description: row.full_description,
    release_date: row.release_date
  }));
}

async function adminApi(request, env, path, identity) {
  if (!env.DB) return error("Administration is not configured: the store database is unavailable.", 503, noCache);
  const method = request.method;
  if (method !== "GET" && !validAdminOrigin(request)) return error("Invalid request origin.", 403, noCache);
  if (path === "/identity" && method === "GET") return json({ email: identity.email }, 200, noCache);
  if (path === "/diagnostics" && method === "GET") {
    const missingPrices = await env.DB.prepare("SELECT COUNT(*) AS count FROM products WHERE published=1 AND archived=0 AND (stripe_price_id IS NULL OR stripe_price_id='')").first();
    const catalog = await env.DB.prepare(`SELECT COUNT(*) AS products,
      SUM(CASE WHEN i.product_id IS NULL OR i.on_hand_quantity-i.reserved_quantity<=0 THEN 1 ELSE 0 END) unavailable
      FROM products p LEFT JOIN inventory i ON i.product_id=p.id WHERE p.published=1 AND p.archived=0`).first();
    const reservations = await env.DB.prepare(`SELECT COUNT(DISTINCT CASE WHEN o.stripe_session_id IS NULL THEN o.id END) missing_session,
      COUNT(DISTINCT CASE WHEN r.expires_at<=? THEN o.id END) past_expiry
      FROM orders o JOIN inventory_reservations r ON r.order_id=o.id
      WHERE o.payment_status='pending' AND r.status='reserved'`).bind(new Date().toISOString()).first();
    const checkoutEnabled = Boolean(await setting(env, "checkoutEnabled", false));
    const sender = await setting(env, "emailSenderAddress", "");
    const customerEmail = Boolean(await setting(env, "customerEmailsEnabled", false));
    const blockers = [];
    if (!env.STRIPE_SECRET_KEY || !env.STRIPE_SECRET_KEY.startsWith("sk_live_")) blockers.push("Verify a production Stripe live secret key is configured.");
    if (!env.STRIPE_WEBHOOK_SECRET) blockers.push("Configure the production Stripe webhook signing secret.");
    if (!catalog.products) blockers.push("Publish at least one product.");
    if (missingPrices.count) blockers.push("Add a Stripe price ID to every published product.");
    if (catalog.unavailable) blockers.push("Review published products with no available inventory.");
    if (!env.ORDER_LINK_SECRET || env.ORDER_LINK_SECRET.length < 32) blockers.push("Configure a strong, independent order-link secret of at least 32 characters.");
    if (!customerEmail || !env.RESEND_API_KEY || sender !== "orders@mail.yagacircuits.com") blockers.push("Configure and verify customer email and the production sender.");
    if (env.PUBLIC_HOSTNAME !== "yagacircuits.com" || env.DEPLOYMENT_ENV !== "production") blockers.push("Verify the production environment and public hostname.");
    if (reservations.missing_session || reservations.past_expiry) blockers.push("Investigate outstanding reservations before launch.");
    return json({ blockers, manualChecks: [
      "Verify Stripe merchant approval, live credentials, prices and webhook event delivery.",
      "Verify email delivery, Access policies, order privacy and deployed release.",
      "Review inventory reconciliation and notification retry schedules.",
      "Review product disclosures, policies and applicable tax registration and settings."
    ], livePaymentsEnabled: env.ENABLE_LIVE_PAYMENTS === "true", emailRetriesEnabled: env.ENABLE_EMAIL_RETRIES === "true", checks: {
      database: true, assets: Boolean(env.ASSETS), imageStorage: Boolean(env.PRODUCT_IMAGES),
      stripeSecret: Boolean(env.STRIPE_SECRET_KEY), stripeWebhookSecret: Boolean(env.STRIPE_WEBHOOK_SECRET),
      resendApiKey: Boolean(env.RESEND_API_KEY), orderLinkSecret: Boolean(env.ORDER_LINK_SECRET),
      adminNotificationEmail: Boolean(env.ADMIN_NOTIFICATION_EMAIL),
      sandboxTestRecipient: env.DEPLOYMENT_ENV !== "sandbox" || Boolean(await setting(env, "sandboxTestRecipient", "")),
      accessTeamDomain: Boolean(env.ACCESS_TEAM_DOMAIN), accessAudience: Boolean(env.ACCESS_AUD),
      publicHostname: Boolean(env.PUBLIC_HOSTNAME), adminEmails: Boolean(env.ADMIN_EMAILS),
      publishedProductsHavePriceIds: missingPrices.count === 0,
      checkoutEnabled
    }, reservationWarnings: { missingSessionOrders: reservations.missing_session, pastExpiryOrders: reservations.past_expiry } }, 200, noCache);
  }
  if (path === "/audit" && method === "GET") {
    const rows = await env.DB.prepare("SELECT admin_email,action,entity_type,entity_id,created_at FROM admin_audit_logs ORDER BY created_at DESC LIMIT 200").all();
    return json({ logs: rows.results }, 200, noCache);
  }
  if (path === "/notifications" && method === "GET") {
    const rows = await env.DB.prepare("SELECT id,order_id,notification_type,status,attempts,created_at,last_attempt_at,error_code FROM notification_outbox ORDER BY created_at DESC LIMIT 200").all();
    return json({ notifications: rows.results }, 200, noCache);
  }
  if (path === "/overview" && method === "GET") {
    const from = new URL(request.url).searchParams.get("from");
    const to = new URL(request.url).searchParams.get("to");
    const dateFilter = `${from ? " AND created_at>=?" : ""}${to ? " AND created_at<=?" : ""}`;
    const binds = [ ...(from ? [from] : []), ...(to ? [`${to}T23:59:59.999Z`] : []) ];
    const orderStats = await env.DB.prepare(`SELECT COUNT(*) orders,
      COALESCE(SUM(CASE WHEN payment_status IN ('paid','partially_refunded','refunded') THEN total_cents ELSE 0 END),0) revenue,
      COALESCE(SUM(refunded_amount_cents),0) refunds,
      SUM(CASE WHEN fulfillment_status='awaiting_fulfillment' AND payment_status='paid' THEN 1 ELSE 0 END) awaiting,
      SUM(CASE WHEN fulfillment_status='shipped' THEN 1 ELSE 0 END) shipped,
      SUM(CASE WHEN payment_status='refunded' THEN 1 ELSE 0 END) refunded
      FROM orders WHERE 1=1${dateFilter}`).bind(...binds).first();
    const unitsDateFilter = `${from ? " AND o.created_at>=?" : ""}${to ? " AND o.created_at<=?" : ""}`;
    const units = await env.DB.prepare(`SELECT COALESCE(SUM(oi.quantity),0) units FROM order_items oi JOIN orders o ON o.id=oi.order_id
      WHERE o.payment_status IN ('paid','partially_refunded','refunded')${unitsDateFilter}`).bind(...binds).first();
    const inventory = await env.DB.prepare(`SELECT COALESCE(SUM(on_hand_quantity-reserved_quantity),0) available,
      COALESCE(SUM(reserved_quantity),0) reserved,SUM(CASE WHEN on_hand_quantity-reserved_quantity<=low_stock_threshold THEN 1 ELSE 0 END) low
      FROM inventory`).first();
    const sales = await env.DB.prepare(`SELECT substr(created_at,1,10) day,SUM(total_cents-refunded_amount_cents) revenue_cents
      FROM orders WHERE payment_status IN ('paid','partially_refunded','refunded')${dateFilter}
      GROUP BY substr(created_at,1,10) ORDER BY day DESC LIMIT 30`).bind(...binds).all();
    const recent = await env.DB.prepare("SELECT order_number,created_at,payment_status,fulfillment_status,total_cents FROM orders ORDER BY created_at DESC LIMIT 10").all();
    const revenue = orderStats.revenue || 0, refunds = orderStats.refunds || 0;
    const resultSales = sales.results.reverse();
    return json({ metrics: { revenueCents: revenue, netRevenueCents: Math.max(0, revenue - refunds),
      orders: orderStats.orders || 0, unitsSold: units.units || 0, awaitingFulfillment: orderStats.awaiting || 0,
      shipped: orderStats.shipped || 0, refunded: orderStats.refunded || 0, availableInventory: inventory.available || 0,
      reservedInventory: inventory.reserved || 0, lowStockProducts: inventory.low || 0 },
      sales: resultSales, maxSales: Math.max(1, ...resultSales.map(x => x.revenue_cents || 0)), recentOrders: recent.results }, 200, noCache);
  }
  if (path === "/products" && method === "GET") return json({ products: await adminProducts(env) }, 200, noCache);
  if (path === "/products" && method === "POST") {
    let data;
    let raw;
    try { raw = await requestJson(request); data = normalizeProductInput(raw); }
    catch (e) { return error(e.message, e instanceof RangeError ? 413 : 400, noCache); }
    const stock = Number.isSafeInteger(raw.on_hand_quantity) ? raw.on_hand_quantity : 0;
    const threshold = Number.isSafeInteger(raw.low_stock_threshold) ? raw.low_stock_threshold : 3;
    if (stock < 0 || stock > 1_000_000 || threshold < 0 || threshold > 1_000_000) return error("Inventory quantities are invalid.", 400, noCache);
    try {
      await env.DB.batch([productWrite(env, data, true),
        env.DB.prepare("INSERT INTO inventory(product_id,on_hand_quantity,low_stock_threshold) VALUES(?,?,?)")
          .bind(data.id, stock, threshold),
        ...productImageStatements(env, data.id, data.images || []),
        auditStatement(env, identity.email, "product.create", "product", data.id)]);
    } catch (e) { if (String(e).includes("UNIQUE")) return error("A product with this ID or SKU already exists.", 409, noCache); throw e; }
    return json({ id: data.id }, 201, noCache);
  }
  const productMatch = path.match(/^\/products\/([A-Za-z0-9_-]+)$/);
  if (productMatch && method === "PUT") {
    let data;
    try { data = normalizeProductInput({ ...(await requestJson(request)), id: productMatch[1] }); }
    catch (e) { return error(e.message, e instanceof RangeError ? 413 : 400, noCache); }
    if (!await env.DB.prepare("SELECT id FROM products WHERE id=?").bind(productMatch[1]).first()) return error("Product not found.", 404, noCache);
    try { await env.DB.batch([productWrite(env, data, false),
      ...(Object.hasOwn(data, "images") ? productImageStatements(env, productMatch[1], data.images) : []),
      auditStatement(env, identity.email, "product.update", "product", productMatch[1])]); }
    catch (e) { if (String(e).includes("UNIQUE")) return error("A product with this SKU already exists.", 409, noCache); throw e; }
    return json({ updated: true }, 200, noCache);
  }
  if (productMatch && method === "DELETE") {
    if (request.headers.get("x-confirm-destructive") !== "yes") return error("Explicit confirmation is required to archive a product.", 400, noCache);
    await env.DB.prepare("UPDATE products SET archived=1,published=0,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(productMatch[1]).run();
    await audit(env, identity.email, "product.archive", "product", productMatch[1]);
    return json({ archived: true }, 200, noCache);
  }
  const inventoryMatch = path.match(/^\/inventory\/([A-Za-z0-9_-]+)$/);
  if (inventoryMatch && method === "POST") {
    let body;
    try { body = await requestJson(request); } catch (e) { return error(e.message, 400, noCache); }
    if (!Number.isSafeInteger(body.quantity) || body.quantity === 0 || Math.abs(body.quantity) > 100_000
      || typeof body.reason !== "string" || !body.reason.trim() || body.reason.length > 300) return error("Provide a non-zero adjustment and a reason.", 400, noCache);
    const productId = inventoryMatch[1];
    const statements = [
      env.DB.prepare(`UPDATE inventory SET on_hand_quantity=CASE WHEN on_hand_quantity+?>=reserved_quantity
        THEN on_hand_quantity+? ELSE -1 END,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE product_id=?`)
        .bind(body.quantity, body.quantity, productId),
      env.DB.prepare(`INSERT INTO admin_audit_logs(id,admin_email,action,entity_type,entity_id,details_json)
        SELECT ?,?,'inventory.adjust','product',?,? WHERE EXISTS(SELECT 1 FROM inventory WHERE product_id=?)`)
        .bind(id(), identity.email, productId, JSON.stringify({ quantity: body.quantity, reason: body.reason.trim() }), productId)
    ];
    let result;
    try { result = await env.DB.batch(statements); }
    catch (e) { if (String(e).includes("CHECK constraint failed")) return error("Adjustment would reduce stock below reserved inventory.", 409, noCache); throw e; }
    if (!result[0].meta.changes) return error("Product not found.", 404, noCache);
    if (body.quantity < 0 && env.ADMIN_NOTIFICATION_EMAIL) {
      try {
        const inventory = await env.DB.prepare("SELECT on_hand_quantity,reserved_quantity,low_stock_threshold FROM inventory WHERE product_id=?").bind(productId).first();
        if (inventory && inventory.on_hand_quantity - inventory.reserved_quantity <= inventory.low_stock_threshold) {
          await queueAdminAlert(env, null, "admin_low_stock", `admin-stock-adjustment:${id()}`);
        }
      } catch { console.error("Low-stock notification deferred"); }
    }
    return json({ adjusted: true }, 200, noCache);
  }
  if (inventoryMatch && method === "PUT") {
    let body;
    try { body = await requestJson(request); } catch (e) { return error(e.message, 400, noCache); }
    if (!Number.isSafeInteger(body.low_stock_threshold) || body.low_stock_threshold < 0 || body.low_stock_threshold > 100_000) {
      return error("Low-stock threshold must be a non-negative integer.", 400, noCache);
    }
    const result = await env.DB.prepare("UPDATE inventory SET low_stock_threshold=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE product_id=?")
      .bind(body.low_stock_threshold, inventoryMatch[1]).run();
    if (!result.meta.changes) return error("Product not found.", 404, noCache);
    await audit(env, identity.email, "inventory.threshold", "product", inventoryMatch[1], { threshold: body.low_stock_threshold });
    return json({ updated: true }, 200, noCache);
  }
  if (inventoryMatch && method === "GET") {
    const rows = await env.DB.prepare(`SELECT id,admin_email,action,entity_id,details_json,created_at FROM admin_audit_logs
      WHERE entity_type='product' AND entity_id=? AND action LIKE 'inventory.%' ORDER BY created_at DESC LIMIT 100`)
      .bind(inventoryMatch[1]).all();
    return json({ history: rows.results.map(row => ({ ...row, details: parseJson(row.details_json, {}) })) }, 200, noCache);
  }
  if (path === "/reservations" && method === "GET") {
    const rows = await env.DB.prepare(`SELECT r.id,r.order_id,o.order_number,(o.stripe_session_id IS NOT NULL) AS has_session,
      r.product_id,p.name AS product_name,r.quantity,r.status,r.expires_at
      FROM inventory_reservations r JOIN products p ON p.id=r.product_id JOIN orders o ON o.id=r.order_id
      WHERE r.status='reserved' ORDER BY r.expires_at LIMIT 500`).all();
    return json({ reservations: rows.results }, 200, noCache);
  }
  if (path === "/settings" && method === "GET") {
    const rows = await env.DB.prepare("SELECT key,value_json FROM store_settings ORDER BY key").all();
    return json({ settings: Object.fromEntries(rows.results.map(row => [row.key, parseJson(row.value_json)])) }, 200, noCache);
  }
  if (path === "/settings" && method === "PUT") {
    let body;
    try { body = await requestJson(request); } catch (e) { return error(e.message, 400, noCache); }
    const allowed = new Set(["storeName","discordInvitation","shippingRateCents","shippingCountries","estimatedDelivery",
      "lowStockThreshold","maintenanceMode","checkoutEnabled","shippingReturnsInformation","warrantyInformation","taxEnabled",
      "emailSenderName","emailSenderAddress","emailReplyTo","customerEmailsEnabled","adminEmailsEnabled","sandboxTestRecipient"]);
    const statements = [];
    for (const [key, value] of Object.entries(body || {})) {
      if (!allowed.has(key)) return error("Unsupported store setting.", 400, noCache);
      if (key === "shippingRateCents" && (!Number.isSafeInteger(value) || value < 0 || value > 100_000)
        || key === "lowStockThreshold" && (!Number.isSafeInteger(value) || value < 0 || value > 100_000)
        || ["maintenanceMode","checkoutEnabled","taxEnabled","customerEmailsEnabled","adminEmailsEnabled"].includes(key) && typeof value !== "boolean"
        || ["emailSenderAddress","emailReplyTo","sandboxTestRecipient"].includes(key) && (typeof value !== "string" || value.length > 254 || (value !== "" && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)))
        || key === "emailSenderName" && (typeof value !== "string" || !value.trim() || value.length > 100 || /[\r\n<>]/.test(value))
        || key === "discordInvitation" && (typeof value !== "string" || value.length > 2048 || !discordUrl(value))
        || key === "shippingCountries" && (!Array.isArray(value) || value.some(x => !/^[A-Z]{2}$/.test(x)))) {
        return error(`Invalid value for ${key}.`, 400, noCache);
      }
      statements.push(env.DB.prepare(`INSERT INTO store_settings(key,value_json,updated_at) VALUES(?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`).bind(key, JSON.stringify(value)));
    }
    if (statements.length) await env.DB.batch(statements);
    await audit(env, identity.email, "settings.update", "store", null, { keys: Object.keys(body || {}) });
    return json({ updated: true }, 200, noCache);
  }
  if (path === "/orders" && method === "GET") {
    const params = new URL(request.url).searchParams;
    const offset = Number(params.get("offset") || 0), limit = Number(params.get("limit") || 100);
    const query = (params.get("q") || "").trim(), payment = params.get("payment") || "", fulfillment = params.get("fulfillment") || "";
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || query.length > 100
      || (payment && !["pending","paid","failed","refunded","partially_refunded"].includes(payment))
      || (fulfillment && !["awaiting_fulfillment","processing","shipped","delivered","cancelled"].includes(fulfillment))) return error("Invalid order filter.", 400, noCache);
    const conditions = [], bindings = [];
    if (query) { conditions.push("instr(lower(order_number),lower(?))>0"); bindings.push(query); }
    if (payment) { conditions.push("payment_status=?"); bindings.push(payment); }
    if (fulfillment) { conditions.push("fulfillment_status=?"); bindings.push(fulfillment); }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = await env.DB.prepare(`SELECT id,order_number,created_at,payment_status,fulfillment_status,total_cents,customer_name,customer_email,refunded_amount_cents
      FROM orders ${where} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`).bind(...bindings, limit + 1, offset).all();
    return json({ orders: rows.results.slice(0, limit), hasMore: rows.results.length > limit, offset }, 200, noCache);
  }
  if (path === "/orders.csv" && method === "GET") {
    const orders = [];
    let offset = 0;
    for (;;) {
      const page = await env.DB.prepare("SELECT order_number,created_at,payment_status,fulfillment_status,total_cents,customer_name,customer_email,tracking_number FROM orders ORDER BY created_at DESC,id DESC LIMIT 500 OFFSET ?").bind(offset).all();
      orders.push(...page.results);
      if (page.results.length < 500) break;
      offset += page.results.length;
    }
    const cell = value => {
      let text = String(value ?? "");
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return `"${text.replace(/"/g, '""')}"`;
    };
    const csv = [["Order","Created","Payment","Fulfillment","Total cents","Customer name","Customer email","Tracking"], ...orders.map(row =>
      [row.order_number,row.created_at,row.payment_status,row.fulfillment_status,row.total_cents,row.customer_name,row.customer_email,row.tracking_number])]
      .map(row => row.map(cell).join(",")).join("\r\n");
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="orders.csv"', ...noCache } });
  }
  const orderMatch = path.match(/^\/orders\/([A-Za-z0-9_-]+)$/);
  if (orderMatch && method === "GET") {
    const order = await env.DB.prepare("SELECT * FROM orders WHERE id=?").bind(orderMatch[1]).first();
    if (!order) return error("Order not found.", 404, noCache);
    const items = await env.DB.prepare("SELECT product_name,sku,quantity,unit_price_cents,line_total_cents FROM order_items WHERE order_id=?")
      .bind(orderMatch[1]).all();
    const notifications = await env.DB.prepare("SELECT id,notification_type,status,provider_message_id,attempts,created_at,last_attempt_at,error_code FROM notification_outbox WHERE order_id=? ORDER BY created_at DESC LIMIT 100").bind(orderMatch[1]).all();
    return json({ order: { ...order, shipping_address: parseJson(order.shipping_address_json) }, items: items.results, notifications: notifications.results }, 200, noCache);
  }
  if (orderMatch && method === "PATCH") {
    let body;
    try { body = await requestJson(request); } catch (e) { return error(e.message, 400, noCache); }
    const allowed = new Set(["awaiting_fulfillment","processing","shipped","delivered","cancelled"]);
    if (!allowed.has(body.fulfillment_status)) return error("Select a valid fulfillment status.", 400, noCache);
    if (request.headers.get("x-confirm-order") !== "yes") return error("Confirm the order update.", 400, noCache);
    const order = await env.DB.prepare("SELECT payment_status,fulfillment_status,shipping_carrier,tracking_number,customer_email FROM orders WHERE id=?").bind(orderMatch[1]).first();
    if (!order) return error("Order not found.", 404, noCache);
    if (order.payment_status !== "paid") return error("Only paid orders can enter fulfillment.", 409, noCache);
    const tracking = typeof body.tracking_number === "string" ? body.tracking_number.trim() : order.tracking_number;
    const carrier = typeof body.shipping_carrier === "string" ? body.shipping_carrier.trim().toUpperCase() : order.shipping_carrier;
    if ((tracking || carrier) && !trackingUrl(carrier, tracking)) return error("Select USPS, UPS, FedEx, or DHL and provide a valid tracking number.", 400, noCache);
    if (body.fulfillment_status === "shipped" && !trackingUrl(carrier, tracking)) return error("Add a supported carrier and tracking number before marking the order shipped.", 400, noCache);
    const transitions = { awaiting_fulfillment: ["awaiting_fulfillment","processing","shipped","cancelled"], processing: ["processing","shipped","cancelled"], shipped: ["shipped","delivered"], delivered: ["delivered"], cancelled: ["cancelled"] };
    if (!transitions[order.fulfillment_status]?.includes(body.fulfillment_status)) return error("This fulfillment status change is not allowed.", 409, noCache);
    const notes = typeof body.internal_notes === "string" && body.internal_notes.length <= 5000 ? body.internal_notes : null;
    if (body.internal_notes != null && notes === null) return error("Internal notes are too long.", 400, noCache);
    const statusChanged = body.fulfillment_status !== order.fulfillment_status;
    const trackingChanged = tracking !== order.tracking_number || carrier !== order.shipping_carrier;
    const noticeType = statusChanged ? ({ processing: "processing", shipped: "shipped", delivered: "delivered", cancelled: "cancelled" })[body.fulfillment_status]
      : trackingChanged && order.fulfillment_status === "shipped" ? "tracking_update" : null;
    const notificationId = id();
    const statements = [env.DB.prepare(`UPDATE orders SET fulfillment_status=?,tracking_number=?,shipping_carrier=?,internal_notes=COALESCE(?,internal_notes),
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND payment_status='paid' AND fulfillment_status=?
      AND COALESCE(tracking_number,'')=? AND COALESCE(shipping_carrier,'')=?`)
      .bind(body.fulfillment_status, tracking || null, carrier || null, notes, orderMatch[1], order.fulfillment_status, order.tracking_number || "", order.shipping_carrier || ""),
      env.DB.prepare(`INSERT INTO admin_audit_logs(id,admin_email,action,entity_type,entity_id,details_json)
        SELECT ?,?,'order.fulfillment','order',?,? WHERE changes()>0`)
        .bind(id(), identity.email, orderMatch[1], JSON.stringify({ status: body.fulfillment_status }))];
    if (noticeType) statements.push(env.DB.prepare(`INSERT OR IGNORE INTO notification_outbox(id,order_id,notification_type,recipient,idempotency_key)
      SELECT ?,id,?,customer_email,? FROM orders WHERE id=? AND payment_status='paid' AND customer_email IS NOT NULL AND changes()>0
      AND (SELECT value_json FROM store_settings WHERE key='customerEmailsEnabled')='true'`)
      .bind(notificationId, noticeType, `order:${orderMatch[1]}:${noticeType}:${carrier || ''}:${tracking || ''}`, orderMatch[1]));
    const updated = await env.DB.batch(statements);
    if (!updated[0].meta?.changes) return error("The order changed; refresh and try again.", 409, noCache);
    if (noticeType) try { await deliverNotification(env, notificationId); } catch { console.error("Order notification deferred"); }
    return json({ updated: true }, 200, noCache);
  }
  const notesMatch = path.match(/^\/orders\/([A-Za-z0-9_-]+)\/notes$/);
  if (notesMatch && method === "PUT") {
    let body;
    try { body = await requestJson(request); } catch { return error("Invalid notes.", 400, noCache); }
    if (typeof body?.notes !== "string" || body.notes.length > 5000) return error("Notes must be text of at most 5000 characters.", 400, noCache);
    if (!await env.DB.prepare("SELECT id FROM orders WHERE id=?").bind(notesMatch[1]).first()) return error("Order not found.", 404, noCache);
    await env.DB.batch([
      env.DB.prepare("UPDATE orders SET internal_notes=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(body.notes, notesMatch[1]),
      auditStatement(env, identity.email, "order.notes", "order", notesMatch[1])
    ]);
    return json({ updated: true }, 200, noCache);
  }
  const notificationMatch = path.match(/^\/orders\/([A-Za-z0-9_-]+)\/notifications$/);
  if (notificationMatch && method === "POST") {
    if (request.headers.get("x-confirm-notification") !== "yes") return error("Confirm the notification.", 400, noCache);
    let body; try { body = await requestJson(request); } catch { return error("Invalid request.", 400, noCache); }
    if (!["order_confirmation", "shipped"].includes(body?.type)) return error("Unsupported notification.", 400, noCache);
    const order = await env.DB.prepare("SELECT payment_status,fulfillment_status,customer_email,shipping_carrier,tracking_number FROM orders WHERE id=?").bind(notificationMatch[1]).first();
    if (!order || !order.customer_email || order.payment_status !== "paid" || (body.type === "shipped" && !["shipped","delivered"].includes(order.fulfillment_status))) return error("This notification is unavailable for the order.", 409, noCache);
    if (body.type === "shipped" && !trackingUrl(order.shipping_carrier, order.tracking_number)) return error("Add a supported carrier and tracking number before resending shipping confirmation.", 409, noCache);
    const notificationId = id();
    await env.DB.batch([env.DB.prepare("INSERT INTO notification_outbox(id,order_id,notification_type,recipient,idempotency_key) VALUES(?,?,?,?,?)")
      .bind(notificationId, notificationMatch[1], body.type, order.customer_email, `resend:${notificationId}`),
      auditStatement(env, identity.email, "notification.resend", "order", notificationMatch[1], { type: body.type })]);
    let delivery; try { delivery = await deliverNotification(env, notificationId); } catch { delivery = { ok: false, code: "deferred" }; }
    return json({ queued: true, delivered: delivery.ok, reason: delivery.ok ? undefined : delivery.code }, 200, noCache);
  }
  const retryMatch = path.match(/^\/notifications\/([A-Za-z0-9_-]+)\/retry$/);
  if (retryMatch && method === "POST") {
    if (request.headers.get("x-confirm-notification") !== "yes") return error("Confirm the retry.", 400, noCache);
    const result = await deliverNotification(env, retryMatch[1]);
    await audit(env, identity.email, "notification.retry", "notification", retryMatch[1], { result: result.code || "accepted" });
    return json({ delivered: result.ok, reason: result.ok ? undefined : result.code }, 200, noCache);
  }
  return error("Administrative endpoint not found.", 404, noCache);
}

function productImageStatements(env, productId, images) {
  return [env.DB.prepare("DELETE FROM product_images WHERE product_id=?").bind(productId),
    ...images.map((image,index) => env.DB.prepare(
      "INSERT INTO product_images(id,product_id,url,alt_text,position) VALUES(?,?,?,?,?)")
      .bind(id(),productId,image.src,typeof image.alt==="string"?image.alt.slice(0,500):"",index))];
}

async function uploadProductImage(request, env, identity) {
  if (!env.PRODUCT_IMAGES) return error("Image uploads are unavailable; add an approved image URL instead.", 503, noCache);
  const contentLength = request.headers.get("content-length");
  const length = contentLength === null ? null : Number(contentLength);
  if (length !== null && (!Number.isFinite(length) || length < 1 || length > IMAGE_MAX_BYTES)) return error("Image size must be under 5 MB.", 413, noCache);
  const type = request.headers.get("content-type")?.split(";")[0].toLowerCase();
  const ext = { "image/jpeg":"jpg","image/png":"png","image/webp":"webp","image/avif":"avif" }[type];
  if (!ext) return error("Only JPEG, PNG, WebP, or AVIF images are accepted.", 415, noCache);
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > IMAGE_MAX_BYTES) return error("Image size must be under 5 MB.", 413, noCache);
  const data = new Uint8Array(bytes);
  const boxSize = data.length >= 4 ? new DataView(bytes).getUint32(0) : 0;
  const avifBrands = [];
  if (boxSize >= 16 && boxSize <= data.length) {
    avifBrands.push(String.fromCharCode(...data.slice(8, 12)));
    for (let offset = 16; offset + 4 <= Math.min(boxSize, 256); offset += 4) {
      avifBrands.push(String.fromCharCode(...data.slice(offset, offset + 4)));
    }
  }
  const signatures = {
    "image/jpeg": data[0]===0xff&&data[1]===0xd8&&data[2]===0xff,
    "image/png": [0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a].every((value,index) => data[index] === value),
    "image/webp": String.fromCharCode(...data.slice(0,4))==="RIFF"&&String.fromCharCode(...data.slice(8,12))==="WEBP",
    "image/avif": String.fromCharCode(...data.slice(4,8))==="ftyp" && avifBrands.some(brand => brand === "avif" || brand === "avis")
  };
  if (!signatures[type]) return error("Image content does not match its declared type.", 415, noCache);
  const key = `${crypto.randomUUID()}.${ext}`;
  await env.PRODUCT_IMAGES.put(key, bytes, { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
  await audit(env, identity.email, "image.upload", "image", key, { contentType: type, bytes: bytes.byteLength });
  return json({ url: `/api/images/${key}` }, 201, noCache);
}

async function routeRequest(request, env) {
  const url = new URL(request.url), path = url.pathname;
  if (path === "/api/health" && request.method === "GET") {
    return json({ status: "ok", service: "yaga-circuits", database: Boolean(env.DB) ? "configured" : "not_configured" });
  }
  if (path === "/api/products" && request.method === "GET") {
    try {
      const data = await publicProducts(env);
      return json({ products: data.products, source: data.source }, 200, { "cache-control": "public, max-age=60" });
    } catch {
      return error("Product catalog is temporarily unavailable.", 503);
    }
  }
  if (path === "/api/public-settings" && request.method === "GET") {
    const supportUrl = env.DB ? discordUrl(await setting(env, "discordInvitation", "")) : null;
    return json({ supportUrl: supportUrl || "https://discord.gg/Nfr3SYRqF" }, 200, { "cache-control": "public, max-age=60" });
  }
  if (path === "/api/checkout" && request.method === "POST") return createCheckout(request, env);
  if (path === "/api/order/confirmation" && request.method === "POST") return orderLookup(request, env, true);
  if (path === "/api/order/status" && request.method === "POST") return orderLookup(request, env, false);
  if (path === "/api/webhook" && request.method === "POST") return handleWebhook(request, env);
  const imageMatch = path.match(/^\/api\/images\/([a-f0-9-]+\.(?:jpg|png|webp|avif))$/i);
  if (imageMatch && request.method === "GET") {
    if (!env.PRODUCT_IMAGES) return error("Image not found.", 404);
    const object = await env.PRODUCT_IMAGES.get(imageMatch[1]);
    if (!object) return error("Image not found.", 404);
    return new Response(object.body, { headers: { "content-type": object.httpMetadata?.contentType || "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" } });
  }
  if (path === "/admin" || path === "/admin/") {
    const auth = await verifyAccess(request, env);
    if (auth.response) return withHeaders(auth.response, noCache);
    return withHeaders(new Response(adminPage, { headers: { "content-type": "text/html; charset=utf-8", ...noCache } }));
  }
  if (path === "/admin/assets.css" || path === "/admin/assets.js") {
    const auth = await verifyAccess(request, env);
    if (auth.response) return withHeaders(auth.response, noCache);
    const content = path.endsWith(".css") ? adminCss : adminJs;
    return withHeaders(new Response(content, { headers: { "content-type": path.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8", ...noCache } }));
  }
  if (path.startsWith("/admin/")) {
    const auth = await verifyAccess(request, env);
    if (auth.response) return withHeaders(auth.response, noCache);
    return withHeaders(error("Administrative page not found.", 404), noCache);
  }
  if (path === "/api/admin" || path.startsWith("/api/admin/")) {
    const auth = await verifyAccess(request, env);
    if (auth.response) return withHeaders(auth.response, noCache);
    if (request.method !== "GET" && !validAdminOrigin(request)) return withHeaders(error("Invalid request origin.", 403), noCache);
    if (path === "/api/admin/images" && request.method === "POST") return withHeaders(await uploadProductImage(request, env, auth), noCache);
    const result = await adminApi(request, env, path.slice("/api/admin".length) || "/", auth);
    return withHeaders(result, noCache);
  }
  return withHeaders(await env.ASSETS.fetch(request));
}

export default {
  async fetch(request, env) {
    try { return withHeaders(await routeRequest(request, env)); }
    catch (err) {
      console.error("Request failed", { path: new URL(request.url).pathname });
      return withHeaders(error("The service could not complete this request.", 500), noCache);
    }
  },
  async scheduled(_controller, env) {
    if (!env.DB) return;
    if (env.STRIPE_SECRET_KEY) {
      const stripe = new Stripe(env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient() });
      const rows = await env.DB.prepare(`SELECT DISTINCT o.id,o.stripe_session_id FROM orders o
      JOIN inventory_reservations r ON r.order_id=o.id
      WHERE o.payment_status='pending' AND o.stripe_session_id IS NOT NULL
      AND r.status='reserved' AND r.expires_at<=?`).bind(new Date().toISOString()).all();
      for (const row of rows.results) {
      try {
        // Reuse the webhook state transition, including its fresh Stripe lookup.
        // A synthetic unique event keeps transient or nonterminal cases retryable.
        const result = await processStripeEvent({ id: `reconcile-${id()}`, type: "checkout.session.expired",
          data: { object: { id: row.stripe_session_id } } }, env, stripe);
        if (!result.ok) {
          console.error("Reservation reconciliation deferred", { orderId: row.id, status: result.status });
          await queueAdminAlert(env, row.id, "admin_reconciliation", `admin-reconciliation:${row.id}`);
        }
      } catch {
        console.error("Reservation reconciliation failed", { orderId: row.id });
        await queueAdminAlert(env, row.id, "admin_reconciliation", `admin-reconciliation:${row.id}`);
      }
      }
    }
    if (env.ENABLE_EMAIL_RETRIES === "true" && env.RESEND_API_KEY && env.ORDER_LINK_SECRET && ["sandbox","production"].includes(env.DEPLOYMENT_ENV)) {
      const retryBefore = new Date(Date.now() - 5 * 60_000).toISOString();
      const safeWindow = new Date(Date.now() - 23 * 60 * 60_000).toISOString();
      const testRecipient = env.DEPLOYMENT_ENV === "sandbox" ? await setting(env, "sandboxTestRecipient", "") : "";
      const customerEnabled = await setting(env, "customerEmailsEnabled", false) ? 1 : 0;
      const adminEnabled = await setting(env, "adminEmailsEnabled", false) ? 1 : 0;
      const rows = await env.DB.prepare(`SELECT id FROM notification_outbox WHERE status IN ('pending','failed','sending')
        AND (last_attempt_at IS NULL OR last_attempt_at<?) AND (attempts=0 OR first_attempt_at>=?)
        AND (?='production' OR (?<>'' AND lower(recipient)=lower(?)))
        AND ((notification_type LIKE 'admin_%' AND ?=1) OR (notification_type NOT LIKE 'admin_%' AND ?=1))
        ORDER BY created_at LIMIT 25`).bind(retryBefore, safeWindow, env.DEPLOYMENT_ENV, testRecipient, testRecipient, adminEnabled, customerEnabled).all();
      for (const row of rows.results) {
        try { await deliverNotification(env, row.id); } catch { console.error("Notification retry deferred"); }
      }
    }
  }
};
