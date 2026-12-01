import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { orderAccessToken, verifyOrderAccessToken, renderNotification, trackingUrl, deliverNotification } from "../src/notifications.js";
import worker from "../src/worker.js";

test("order links require the correct secret and reject tampering", async () => {
  const id = "123e4567-e89b-12d3-a456-426614174000", secret = "a".repeat(40);
  const token = await orderAccessToken(id, secret);
  assert.equal(await verifyOrderAccessToken(token, secret), id);
  assert.equal(await verifyOrderAccessToken(token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"), secret), null);
  assert.equal(await verifyOrderAccessToken(token, "b".repeat(40)), null);
  await assert.rejects(orderAccessToken(id, "short"));
});

test("email content escapes product text and tracks only known carriers", () => {
  const order = { order_number: "YC-1", created_at: "2026-12-01", subtotal_cents: 6500, shipping_cents: 599,
    tax_cents: 0, total_cents: 7099, payment_status: "paid", fulfillment_status: "shipped", shipping_carrier: "USPS", tracking_number: "1234567890" };
  const email = renderNotification("shipped", order, [{ product_name: "<script>bad</script>", quantity: 1, line_total_cents: 6500 }], "https://example.com/#/order/token");
  assert.match(email.html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.match(email.text, /\$70\.99/);
  assert.match(email.html, /https:\/\/tools\.usps\.com/);
  assert.equal(trackingUrl("USPS", "javascript:alert(1)"), null);
  assert.equal(trackingUrl("unknown", "1234567890"), null);
});

test("customer notification templates include order details without invented estimates", () => {
  const order = { id: "order", order_number: "YC-100", created_at: "2026-12-01", subtotal_cents: 6500, shipping_cents: 599,
    tax_cents: 0, total_cents: 7099, payment_status: "paid", fulfillment_status: "processing",
    customer_name: "Recipient", shipping_address_json: JSON.stringify({ line1: "1 Test Street", country: "US" }) };
  const items = [{ product_name: "Yaga Pulse", quantity: 1, line_total_cents: 6500 }];
  for (const type of ["order_confirmation", "processing", "shipped", "tracking_update", "delivered", "cancelled", "refund"]) {
    const email = renderNotification(type, order, items, "https://example.com/#/order/private");
    assert.match(email.text, /YC-100/);
    assert.match(email.text, /Yaga Pulse/);
    assert.match(email.text, /\$70\.99/);
    assert.match(email.html, /discord\.gg/);
    assert.doesNotMatch(email.text, /Estimated delivery:/);
  }
  assert.match(renderNotification("order_confirmation", order, items, null).text, /1 Test Street/);
});

test("sandbox delivery fails closed and retries with the same provider idempotency key", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_store.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../migrations/0002_notifications.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../migrations/0003_notification_retry_clock.sql", import.meta.url), "utf8"));
  db.exec(`INSERT INTO orders(id,order_number,idempotency_key,payment_status,subtotal_cents,total_cents,customer_email)
    VALUES('123e4567-e89b-12d3-a456-426614174000','YC-1','checkout-key','paid',6500,7099,'test@example.com');
    INSERT INTO notification_outbox(id,order_id,notification_type,recipient,idempotency_key)
    VALUES('n1','123e4567-e89b-12d3-a456-426614174000','order_confirmation','test@example.com','notice-key');
    UPDATE notification_outbox SET created_at='2020-01-01T00:00:00.000Z' WHERE id='n1';
    UPDATE store_settings SET value_json='true' WHERE key='customerEmailsEnabled';`);
  const env = { DEPLOYMENT_ENV: "sandbox", ENABLE_EMAIL_RETRIES: "true", PUBLIC_HOSTNAME: "websitedata-sandbox.pwrigh3.workers.dev", RESEND_API_KEY: "fake", ORDER_LINK_SECRET: "s".repeat(40),
    DB: { prepare(sql) { let args = []; return { bind(...values) { args = values; return this; },
      async first() { return db.prepare(sql).get(...args) ?? null; }, async all() { return { results: db.prepare(sql).all(...args) }; },
      async run() { return { meta: { changes: db.prepare(sql).run(...args).changes } }; } }; } } };
  let calls = 0; const keys = [], payloads = []; const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => { keys.push(options.headers["Idempotency-Key"]); payloads.push(options.body); calls++;
    return calls === 1 ? new Response("", { status: 503 }) : Response.json({ id: "provider-123" }); };
  try {
    assert.equal((await deliverNotification({ ...env, DEPLOYMENT_ENV: "production" }, "n1")).code, "environment_mismatch");
    assert.equal((await deliverNotification(env, "n1")).code, "sandbox_recipient_blocked");
    assert.equal(calls, 0);
    db.prepare("UPDATE store_settings SET value_json=? WHERE key='sandboxTestRecipient'").run(JSON.stringify("test@example.com"));
    assert.equal((await deliverNotification(env, "n1")).code, "delivery_failed");
    db.exec("UPDATE orders SET fulfillment_status='processing' WHERE order_number='YC-1'");
    assert.equal((await deliverNotification(env, "n1")).ok, true);
    assert.deepEqual(keys, ["notice-key", "notice-key"]);
    assert.equal(payloads[0], payloads[1]);
    const saved = db.prepare("SELECT status,attempts,provider_message_id,error_code FROM notification_outbox WHERE id='n1'").get();
    assert.deepEqual({ ...saved }, { status: "sent", attempts: 2, provider_message_id: "provider-123", error_code: null });
    assert.equal((await deliverNotification(env, "n1")).code, "not_pending");
    db.exec("INSERT INTO notification_outbox(id,order_id,notification_type,recipient,idempotency_key) VALUES('n2','123e4567-e89b-12d3-a456-426614174000','processing','test@example.com','notice-2')");
    await worker.scheduled({}, { ...env, ENABLE_EMAIL_RETRIES: "false" });
    assert.equal(db.prepare("SELECT status FROM notification_outbox WHERE id='n2'").get().status, "pending");
    await worker.scheduled({}, env);
    assert.equal(db.prepare("SELECT status FROM notification_outbox WHERE id='n2'").get().status, "sent");
    db.exec("INSERT INTO notification_outbox(id,order_id,notification_type,recipient,idempotency_key,status,attempts,first_attempt_at) VALUES('old','123e4567-e89b-12d3-a456-426614174000','processing','test@example.com','old-key','failed',1,'2020-01-01T00:00:00.000Z')");
    assert.equal((await deliverNotification(env, "old")).code, "manual_review_required");
  } finally { globalThis.fetch = originalFetch; db.close(); }
});

test("guest order status requires an unguessable token and confirmation verifies Stripe", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_store.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../migrations/0002_notifications.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../migrations/0003_notification_retry_clock.sql", import.meta.url), "utf8"));
  const orderId = "123e4567-e89b-12d3-a456-426614174000";
  db.exec(`INSERT INTO orders(id,order_number,idempotency_key,stripe_session_id,payment_status,subtotal_cents,total_cents,customer_email)
    VALUES('${orderId}','YC-1','checkout-key','cs_test_123','paid',6500,7099,'private@example.com');
    INSERT INTO order_items(id,order_id,product_name,quantity,unit_price_cents,line_total_cents)
    VALUES('item','${orderId}','Pulse',1,6500,6500);`);
  const env = { ORDER_LINK_SECRET: "s".repeat(40), STRIPE_SECRET_KEY: "sk_test_fake", DB: { prepare(sql) { let args = []; return {
    bind(...values) { args = values; return this; }, async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args) }; } }; } } };
  const request = (path, body) => new Request(`https://example.com${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const token = await orderAccessToken(orderId, env.ORDER_LINK_SECRET);
  const originalFetch = globalThis.fetch;
  try {
    assert.equal((await worker.fetch(request("/api/order/status", { token: orderId }), env)).status, 404);
    const status = await worker.fetch(request("/api/order/status", { token }), env);
    assert.equal(status.status, 200);
    const statusText = await status.text();
    assert.ok(!statusText.includes("private@example.com"));
    assert.equal(JSON.parse(statusText).order.orderNumber, "YC-1");
    globalThis.fetch = async () => Response.json({ id: "cs_test_123", payment_status: "unpaid" });
    assert.deepEqual(await (await worker.fetch(request("/api/order/confirmation", { sessionId: "cs_test_123" }), env)).json(), { confirmed: false });
    globalThis.fetch = async () => Response.json({ id: "cs_test_123", payment_status: "paid" });
    const confirmed = await (await worker.fetch(request("/api/order/confirmation", { sessionId: "cs_test_123" }), env)).json();
    assert.equal(confirmed.confirmed, true);
    assert.equal(confirmed.token, token);
  } finally { globalThis.fetch = originalFetch; db.close(); }
});
