import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import worker from "../src/worker.js";
import { adminJs } from "../src/admin.js";

test("generated administrator browser script parses", () => {
  assert.doesNotThrow(() => new Script(adminJs));
});

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_store.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../migrations/0002_notifications.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../migrations/0003_notification_retry_clock.sql", import.meta.url), "utf8"));
  const prepare = sql => {
    let args = [];
    return { bind(...values) { args = values; return this; },
      async first() { return db.prepare(sql).get(...args) ?? null; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
      async run() { const result = db.prepare(sql).run(...args); return { meta: { changes: result.changes } }; } };
  };
  return { db, api: { prepare, async batch(statements) {
    db.exec("BEGIN");
    try { const results = []; for (const statement of statements) results.push(await statement.run()); db.exec("COMMIT"); return results; }
    catch (err) { db.exec("ROLLBACK"); throw err; }
  } } };
}

test("protected product editing updates storefront and preserves omitted images", async () => {
  const store = database();
  const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey); jwk.kid = "admin-test";
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${encode({ alg: "RS256", kid: jwk.kid })}.${encode({ iss: "https://test-admin.cloudflareaccess.com",
    aud: ["audience"], exp: Math.floor(Date.now() / 1000) + 300, email: "admin@example.com" })}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(input));
  const token = `${input}.${Buffer.from(signature).toString("base64url")}`;
  const env = { DB: store.api, ACCESS_TEAM_DOMAIN: "test-admin.cloudflareaccess.com", ACCESS_AUD: "audience",
    PUBLIC_HOSTNAME: "yagacircuits.com", ADMIN_EMAILS: "admin@example.com", STRIPE_SECRET_KEY: "sk_test_should_never_appear" };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ keys: [jwk] });
  const call = (path, method = "GET", body) => worker.fetch(new Request(`https://yagacircuits.com${path}`, { method,
    headers: { "cf-access-jwt-assertion": token, origin: "https://yagacircuits.com", "content-type": "application/json", "x-confirm-order": "yes" },
    ...(body ? { body: JSON.stringify(body) } : {}) }), env);
  try {
    const product = { id: "pulse", name: "Pulse", price_cents: 6500, currency: null, hardware_revision: "2.0", published: true, on_hand_quantity: 3,
      images: [{ src: "https://example.com/image.png", alt: "Pulse" }], compatibility: ["A"], whatsIncluded: ["Cable"] };
    assert.equal((await call("/api/admin/products", "POST", product)).status, 201);
    assert.equal((await call("/api/admin/settings", "PUT", { discordInvitation: "https://discord.gg/example" })).status, 200);
    const publicSettings = await (await worker.fetch(new Request("https://yagacircuits.com/api/public-settings"), env)).json();
    assert.deepEqual(publicSettings, { supportUrl: "https://discord.gg/example" });
    assert.equal((await call("/api/admin/settings", "PUT", { discordInvitation: "https://attacker.example/" })).status, 400);
    assert.equal((await call("/api/admin/products/pulse", "PUT", { id: "pulse", name: "Pulse updated", price_cents: 7000,
      published: true, compatibility: ["B"], whatsIncluded: ["Adapter"] })).status, 200);
    const catalog = await (await worker.fetch(new Request("https://yagacircuits.com/api/products"), env)).json();
    assert.equal(catalog.products[0].name, "Pulse updated");
    assert.equal(catalog.products[0].price, 70);
    assert.equal(catalog.products[0].hardwareRevision, "2.0");
    assert.deepEqual(catalog.products[0].compatibility, ["B"]);
    assert.deepEqual(catalog.products[0].whatsIncluded, ["Adapter"]);
    assert.equal(catalog.products[0].images[0].src, "https://example.com/image.png");
    store.db.exec("CREATE TRIGGER image_failure BEFORE INSERT ON product_images BEGIN SELECT RAISE(ABORT, 'injected image failure'); END");
    assert.equal((await call("/api/admin/products/pulse", "PUT", { name: "Should roll back", price_cents: 1,
      published: true, images: [{ src: "https://example.com/new.png", alt: "New" }] })).status, 500);
    const unchanged = store.db.prepare("SELECT name,price_cents FROM products WHERE id='pulse'").get();
    assert.deepEqual({ ...unchanged }, { name: "Pulse updated", price_cents: 7000 });
    assert.equal(store.db.prepare("SELECT url FROM product_images WHERE product_id='pulse'").get().url, "https://example.com/image.png");
    store.db.exec("DROP TRIGGER image_failure");
    assert.equal((await call("/api/admin/products/pulse", "PUT", { name: "Pulse updated", price_cents: 7000,
      published: true, images: [{ src: "/api/images/123e4567-e89b-12d3-a456-426614174000.png", alt: "Uploaded" }] })).status, 200);
    const updatedCatalog = await (await worker.fetch(new Request("https://yagacircuits.com/api/products"), env)).json();
    assert.equal(updatedCatalog.products[0].images[0].src, "/api/images/123e4567-e89b-12d3-a456-426614174000.png");
    assert.equal((await call("/api/admin/products/missing", "PUT", { name: "Missing", price_cents: 1 })).status, 404);
    assert.equal((await call("/api/admin/inventory/pulse", "POST", { quantity: -1, reason: "Correction" })).status, 200);
    assert.equal(store.db.prepare("SELECT on_hand_quantity FROM inventory WHERE product_id='pulse'").get().on_hand_quantity, 2);
    store.db.exec("UPDATE store_settings SET value_json='true' WHERE key='customerEmailsEnabled'; INSERT INTO orders(id,order_number,idempotency_key,payment_status,subtotal_cents,total_cents,customer_email) VALUES('paid-order','YC-PAID','paid-order-key','paid',7000,7599,'buyer@example.com')");
    const resend = type => worker.fetch(new Request("https://yagacircuits.com/api/admin/orders/paid-order/notifications", { method: "POST",
      headers: { "cf-access-jwt-assertion": token, origin: "https://yagacircuits.com", "content-type": "application/json", "x-confirm-notification": "yes" },
      body: JSON.stringify({ type }) }), env);
    assert.equal((await resend("shipped")).status, 409);
    assert.equal((await call("/api/admin/orders/paid-order", "PATCH", { fulfillment_status: "shipped" })).status, 400);
    assert.equal((await call("/api/admin/orders/paid-order", "PATCH", { fulfillment_status: "shipped", shipping_carrier: "USPS", tracking_number: "TRACK123" })).status, 200);
    const resendResult = await resend("shipped");
    assert.equal(resendResult.status, 200);
    assert.equal((await resendResult.json()).delivered, false);
    assert.equal((await call("/api/admin/orders/paid-order", "PATCH", { fulfillment_status: "processing" })).status, 409);
    const shipped = store.db.prepare("SELECT fulfillment_status,shipping_carrier,tracking_number FROM orders WHERE id='paid-order'").get();
    assert.deepEqual({ ...shipped }, { fulfillment_status: "shipped", shipping_carrier: "USPS", tracking_number: "TRACK123" });
    assert.equal((await call("/api/admin/orders/paid-order", "PATCH", { fulfillment_status: "shipped", shipping_carrier: "USPS", tracking_number: "TRACK123" })).status, 200);
    assert.equal(store.db.prepare("SELECT count(*) AS n FROM notification_outbox WHERE order_id='paid-order' AND notification_type='shipped' AND idempotency_key LIKE 'order:%'").get().n, 1);
    assert.equal((await call("/api/admin/orders/paid-order", "PATCH", { fulfillment_status: "shipped", shipping_carrier: "USPS", tracking_number: "TRACK456" })).status, 200);
    assert.equal(store.db.prepare("SELECT count(*) AS n FROM notification_outbox WHERE order_id='paid-order' AND notification_type='tracking_update'").get().n, 1);
    assert.equal((await call("/api/admin/overview?from=2026-01-01&to=2026-12-31")).status, 200);
    store.db.exec(`UPDATE inventory SET reserved_quantity=1 WHERE product_id='pulse';
      INSERT INTO orders(id,order_number,idempotency_key,subtotal_cents,total_cents) VALUES('orphan','YC-ORPHAN','orphan-key',7000,7599);
      INSERT INTO inventory_reservations(id,order_id,product_id,quantity,expires_at) VALUES('hold','orphan','pulse',1,'2020-01-01');`);
    assert.equal((await call("/api/admin/orders/orphan/notes", "PUT", { notes: "Awaiting reconciliation" })).status, 200);
    assert.equal(store.db.prepare("SELECT internal_notes FROM orders WHERE id='orphan'").get().internal_notes, "Awaiting reconciliation");
    assert.equal((await call("/api/admin/orders/missing/notes", "PUT", { notes: "No order" })).status, 404);
    assert.equal((await call("/api/admin/inventory/pulse", "POST", { quantity: -2, reason: "Would consume reserved stock" })).status, 409);
    assert.equal(store.db.prepare("SELECT on_hand_quantity FROM inventory WHERE product_id='pulse'").get().on_hand_quantity, 2);
    const crossOrigin = await worker.fetch(new Request("https://yagacircuits.com/api/admin/inventory/pulse", { method: "POST",
      headers: { "cf-access-jwt-assertion": token, origin: "https://attacker.example", "content-type": "application/json" },
      body: JSON.stringify({ quantity: 1, reason: "Cross-origin attempt" }) }), env);
    assert.equal(crossOrigin.status, 403);
    assert.equal(store.db.prepare("SELECT on_hand_quantity FROM inventory WHERE product_id='pulse'").get().on_hand_quantity, 2);
    const diagnostics = await (await call("/api/admin/diagnostics")).text();
    assert.ok(!diagnostics.includes("sk_test_should_never_appear"));
    assert.equal(JSON.parse(diagnostics).checks.stripeSecret, true);
    assert.deepEqual(JSON.parse(diagnostics).reservationWarnings, { missingSessionOrders: 1, pastExpiryOrders: 1 });
    const launch = JSON.parse(diagnostics);
    assert.ok(launch.blockers.some(item => item.includes("live secret key")));
    assert.ok(launch.blockers.some(item => item.includes("order-link secret")));
    assert.ok(launch.blockers.some(item => item.includes("outstanding reservations")));
    assert.equal(launch.livePaymentsEnabled, false);
    assert.equal(launch.emailRetriesEnabled, false);
    assert.ok(launch.manualChecks.some(item => item.includes("webhook")));
    const held = (await (await call("/api/admin/reservations")).json()).reservations;
    assert.equal(held[0].order_number, "YC-ORPHAN");
    assert.equal(held[0].has_session, 0);
    const filtered = await (await call("/api/admin/orders?payment=paid&fulfillment=shipped&q=PAID&limit=1")).json();
    assert.equal(filtered.orders.length, 1);
    assert.equal(filtered.orders[0].order_number, "YC-PAID");
    const firstPage = await (await call("/api/admin/orders?limit=1")).json();
    assert.equal(firstPage.orders.length, 1);
    assert.equal(firstPage.hasMore, true);
    const nextPage = await (await call("/api/admin/orders?limit=1&offset=1")).json();
    assert.notEqual(firstPage.orders[0].id, nextPage.orders[0].id);
    assert.ok((await (await call("/api/admin/audit")).json()).logs.length >= 3);
    const objects = new Map();
    env.PRODUCT_IMAGES = {
      async put(key, bytes, options) { objects.set(key, { bytes, httpMetadata: options.httpMetadata }); },
      async get(key) { const object = objects.get(key); return object ? { body: object.bytes, httpMetadata: object.httpMetadata } : null; }
    };
    const upload = (type, body, auth = true) => worker.fetch(new Request("https://yagacircuits.com/api/admin/images", { method: "POST", body,
      headers: { ...(auth ? { "cf-access-jwt-assertion": token } : {}), origin: "https://yagacircuits.com", "content-type": type } }), env);
    const png = Uint8Array.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0x00]);
    assert.equal((await upload("image/png", png, false)).status, 401);
    assert.equal((await upload("image/png", Uint8Array.from([0x89,0x50,0x4e,0x47]))).status, 415);
    const fakeAvif = Uint8Array.from([0,0,0,16,102,116,121,112,109,112,52,50,0,0,0,0]);
    assert.equal((await upload("image/avif", fakeAvif)).status, 415);
    const uploaded = await upload("image/png", png);
    assert.equal(uploaded.status, 201);
    const imageUrl = (await uploaded.json()).url;
    const served = await worker.fetch(new Request(`https://yagacircuits.com${imageUrl}`), env);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "image/png");
    assert.deepEqual(new Uint8Array(await served.arrayBuffer()), png);
    assert.equal((await worker.fetch(new Request("https://yagacircuits.com/api/admin/diagnostics"), env)).status, 401);
    const claims = { iss: "https://test-admin.cloudflareaccess.com", aud: ["audience"],
      exp: Math.floor(Date.now() / 1000) + 300, email: "admin@example.com" };
    for (const [change, expected] of [[{ iss: "https://wrong.cloudflareaccess.com" }, 401],
      [{ aud: ["wrong"] }, 401], [{ exp: 1 }, 401], [{ email: "other@example.com" }, 403]]) {
      const data = `${encode({ alg: "RS256", kid: jwk.kid })}.${encode({ ...claims, ...change })}`;
      const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(data));
      const invalidToken = `${data}.${Buffer.from(sig).toString("base64url")}`;
      const response = await worker.fetch(new Request("https://yagacircuits.com/api/admin/diagnostics",
        { headers: { "cf-access-jwt-assertion": invalidToken } }), env);
      assert.equal(response.status, expected);
    }
    const tampered = `${input}.${Buffer.from(new Uint8Array(signature.byteLength)).toString("base64url")}`;
    assert.equal((await worker.fetch(new Request("https://yagacircuits.com/api/admin/diagnostics",
      { headers: { "cf-access-jwt-assertion": tampered } }), env)).status, 401);
  } finally { globalThis.fetch = originalFetch; }
});
