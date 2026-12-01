import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import worker from "../src/worker.js";

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_store.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../migrations/0002_notifications.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../migrations/0003_notification_retry_clock.sql", import.meta.url), "utf8"));
  db.exec(`INSERT INTO products(id,name,price_cents) VALUES('p','Pulse',6500);
    INSERT INTO inventory(product_id,on_hand_quantity,reserved_quantity) VALUES('p',2,1);
    INSERT INTO orders(id,order_number,idempotency_key,stripe_session_id,subtotal_cents,shipping_cents,total_cents)
      VALUES('o','YC-1','key-12345','cs_test_123',6500,599,7099);
    INSERT INTO inventory_reservations(id,order_id,product_id,quantity,expires_at) VALUES('r','o','p',1,'2020-01-01');`);
  const prepare = sql => {
    let args = [];
    return { bind(...values) { args = values; return this; },
      async first() { return db.prepare(sql).get(...args) ?? null; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
      async run() { const result = db.prepare(sql).run(...args); return { meta: { changes: result.changes } }; } };
  };
  let queue = Promise.resolve();
  return { db, api: { prepare, batch(statements) {
    const operation = queue.then(async () => {
      db.exec("BEGIN");
      try { for (const statement of statements) await statement.run(); db.exec("COMMIT"); }
      catch (err) { db.exec("ROLLBACK"); throw err; }
    });
    queue = operation.catch(() => {});
    return operation;
  } } };
}

const secret = "whsec_testsecret";
function webhook(eventId, type) {
  const body = JSON.stringify({ id: eventId, type, data: { object: { id: "cs_test_123" } } });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return new Request("https://yagacircuits.com/api/webhook", { method: "POST", body,
    headers: { "stripe-signature": `t=${timestamp},v1=${signature}` } });
}
const session = overrides => ({ id: "cs_test_123", object: "checkout.session", metadata: { order_id: "o" },
  client_reference_id: "o", status: "expired", payment_status: "unpaid", ...overrides });

async function runEvent(store, eventId, type, stripeResponse, extra = {}) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => stripeResponse instanceof Error ? Promise.reject(stripeResponse) : Response.json(stripeResponse);
  try { return await worker.fetch(webhook(eventId, type), { DB: store.api, STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_WEBHOOK_SECRET: secret, ...extra }); }
  finally { globalThis.fetch = originalFetch; }
}
function state(store) {
  return { ...store.db.prepare("SELECT on_hand_quantity, reserved_quantity FROM inventory WHERE product_id='p'").get(),
    ...store.db.prepare("SELECT payment_status FROM orders WHERE id='o'").get(),
    ...store.db.prepare("SELECT status FROM inventory_reservations WHERE id='r'").get() };
}

test("delayed expiry event converts a currently paid session once", async () => {
  const store = database();
  store.db.exec("UPDATE store_settings SET value_json='true' WHERE key='customerEmailsEnabled'");
  const paid = session({ status: "complete", payment_status: "paid", currency: "usd", amount_subtotal: 6500,
    amount_total: 7099, total_details: { amount_shipping: 599, amount_tax: 0 }, payment_intent: { id: "pi_123" },
    customer_details: { email: "buyer@example.com", name: "Billing name" },
    collected_information: { shipping_details: { name: "Recipient", address: { line1: "1 Test Street", country: "US" } } } });
  assert.equal((await runEvent(store, "evt_1", "checkout.session.expired", paid)).status, 200);
  assert.equal((await runEvent(store, "evt_2", "checkout.session.completed", paid)).status, 200);
  assert.deepEqual(state(store), { on_hand_quantity: 1, reserved_quantity: 0, payment_status: "paid", status: "converted" });
  const order = store.db.prepare("SELECT customer_name,customer_email,shipping_address_json FROM orders WHERE id='o'").get();
  assert.equal(order.customer_name, "Recipient");
  assert.equal(order.customer_email, "buyer@example.com");
  assert.deepEqual(JSON.parse(order.shipping_address_json), { line1: "1 Test Street", country: "US" });
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM notification_outbox WHERE notification_type='order_confirmation'").get().n, 1);
});

test("paid orders enqueue administrator and low-stock alerts only once", async () => {
  const store = database();
  store.db.exec("UPDATE store_settings SET value_json='true' WHERE key='adminEmailsEnabled'; INSERT INTO order_items(id,order_id,product_id,product_name,quantity,unit_price_cents,line_total_cents) VALUES('item','o','p','Pulse',1,6500,6500)");
  const paid = session({ status: "complete", payment_status: "paid", currency: "usd", amount_subtotal: 6500,
    amount_total: 7099, total_details: { amount_shipping: 599, amount_tax: 0 } });
  const extra = { ADMIN_NOTIFICATION_EMAIL: "admin@example.com" };
  assert.equal((await runEvent(store, "evt_admin_1", "checkout.session.completed", paid, extra)).status, 200);
  assert.equal((await runEvent(store, "evt_admin_2", "checkout.session.completed", paid, extra)).status, 200);
  const rows = store.db.prepare("SELECT notification_type FROM notification_outbox ORDER BY notification_type").all();
  assert.deepEqual(rows.map(row => row.notification_type), ["admin_low_stock", "admin_new_order"]);
});

test("expired unpaid session releases once across duplicate events", async () => {
  const store = database();
  assert.equal((await runEvent(store, "evt_1", "checkout.session.expired", session())).status, 200);
  assert.equal((await runEvent(store, "evt_1", "checkout.session.expired", session())).status, 200);
  assert.equal((await runEvent(store, "evt_2", "checkout.session.expired", session())).status, 200);
  assert.deepEqual(state(store), { on_hand_quantity: 2, reserved_quantity: 0, payment_status: "failed", status: "released" });
});

test("Stripe failures and nonterminal payment states retain the reservation", async () => {
  const store = database();
  assert.equal((await runEvent(store, "evt_1", "checkout.session.expired", new Error("network unavailable"))).status, 503);
  assert.equal((await runEvent(store, "evt_2", "checkout.session.expired", session({ status: "open" }))).status, 503);
  assert.deepEqual(state(store), { on_hand_quantity: 2, reserved_quantity: 1, payment_status: "pending", status: "reserved" });
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM processed_stripe_events").get().n, 0);
});

test("verified failed webhook queues one administrator alert without changing stock", async () => {
  const store = database();
  store.db.exec("UPDATE store_settings SET value_json='true' WHERE key='adminEmailsEnabled'");
  const extra = { ADMIN_NOTIFICATION_EMAIL: "admin@example.com" };
  assert.equal((await runEvent(store, "evt_failure", "checkout.session.expired", new Error("unavailable"), extra)).status, 503);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM notification_outbox WHERE notification_type='admin_webhook_failed'").get().n, 1);
  assert.deepEqual(state(store), { on_hand_quantity: 2, reserved_quantity: 1, payment_status: "pending", status: "reserved" });
});

test("failed asynchronous payment is held if its intent can still be retried", async () => {
  const store = database();
  const failed = session({ status: "complete", payment_status: "unpaid", payment_intent: { id: "pi_123", status: "requires_payment_method" } });
  assert.equal((await runEvent(store, "evt_async_failed", "checkout.session.async_payment_failed", failed)).status, 503);
  assert.deepEqual(state(store), { on_hand_quantity: 2, reserved_quantity: 1, payment_status: "pending", status: "reserved" });
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM processed_stripe_events").get().n, 0);
});

test("verified completed event reconnects an unrecorded session without releasing stock", async () => {
  const store = database();
  store.db.exec("UPDATE orders SET stripe_session_id=NULL WHERE id='o'");
  const pending = session({ status: "complete", payment_status: "unpaid", payment_intent: { id: "pi_123", status: "processing" } });
  assert.equal((await runEvent(store, "evt_recover", "checkout.session.completed", pending)).status, 200);
  assert.equal(store.db.prepare("SELECT stripe_session_id FROM orders WHERE id='o'").get().stripe_session_id, "cs_test_123");
  assert.deepEqual(state(store), { on_hand_quantity: 2, reserved_quantity: 1, payment_status: "pending", status: "reserved" });
  const paid = session({ status: "complete", payment_status: "paid", currency: "usd", amount_subtotal: 6500,
    amount_total: 7099, total_details: { amount_shipping: 599, amount_tax: 0 }, payment_intent: { id: "pi_123" } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json(paid);
  try { await worker.scheduled({}, { DB: store.api, STRIPE_SECRET_KEY: "sk_test_fake" }); }
  finally { globalThis.fetch = originalFetch; }
  assert.deepEqual(state(store), { on_hand_quantity: 1, reserved_quantity: 0, payment_status: "paid", status: "converted" });
});

test("scheduled reconciliation converts paid and releases expired sessions idempotently", async () => {
  for (const paid of [false, true]) {
    const store = database();
    const result = paid ? session({ status: "complete", payment_status: "paid", currency: "usd", amount_subtotal: 6500,
      amount_total: 7099, total_details: { amount_shipping: 599, amount_tax: 0 }, payment_intent: { id: "pi_123" } }) : session();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => Response.json(result);
    try {
      await worker.scheduled({}, { DB: store.api, STRIPE_SECRET_KEY: "sk_test_fake" });
      await worker.scheduled({}, { DB: store.api, STRIPE_SECRET_KEY: "sk_test_fake" });
    } finally { globalThis.fetch = originalFetch; }
    assert.deepEqual(state(store), paid
      ? { on_hand_quantity: 1, reserved_quantity: 0, payment_status: "paid", status: "converted" }
      : { on_hand_quantity: 2, reserved_quantity: 0, payment_status: "failed", status: "released" });
  }
});

test("scheduled reconciliation preserves unknown or nonterminal sessions", async () => {
  const store = database();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json(session({ status: "complete", payment_status: "unpaid", payment_intent: { status: "processing" } }));
  try {
    await worker.scheduled({}, { DB: store.api, STRIPE_SECRET_KEY: "sk_test_fake" });
    store.db.exec("UPDATE orders SET stripe_session_id=NULL WHERE id='o'");
    globalThis.fetch = async () => { throw new Error("No Stripe call should occur for an unidentified session"); };
    await worker.scheduled({}, { DB: store.api, STRIPE_SECRET_KEY: "sk_test_fake" });
  } finally { globalThis.fetch = originalFetch; }
  assert.deepEqual(state(store), { on_hand_quantity: 2, reserved_quantity: 1, payment_status: "pending", status: "reserved" });
});

test("a session associated with a different order cannot release stock", async () => {
  const store = database();
  assert.equal((await runEvent(store, "evt_mismatch", "checkout.session.expired", session({ id: "cs_test_other" }))).status, 409);
  assert.deepEqual(state(store), { on_hand_quantity: 2, reserved_quantity: 1, payment_status: "pending", status: "reserved" });
});

test("refund events update payment status without restocking", async () => {
  const store = database();
  store.db.exec("UPDATE store_settings SET value_json='true' WHERE key='customerEmailsEnabled'; UPDATE orders SET payment_status='paid',stripe_payment_intent_id='pi_123',customer_email='test@example.com' WHERE id='o'; UPDATE inventory SET on_hand_quantity=1,reserved_quantity=0 WHERE product_id='p'; UPDATE inventory_reservations SET status='converted' WHERE id='r'");
  const body = JSON.stringify({ id: "evt_refund", type: "charge.refunded", data: { object: { payment_intent: "pi_123", amount_refunded: 7099 } } });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  const response = await worker.fetch(new Request("https://yagacircuits.com/api/webhook", { method: "POST", body,
    headers: { "stripe-signature": `t=${timestamp},v1=${signature}` } }),
    { DB: store.api, STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_WEBHOOK_SECRET: secret });
  assert.equal(response.status, 200);
  assert.deepEqual(state(store), { on_hand_quantity: 1, reserved_quantity: 0, payment_status: "refunded", status: "converted" });
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM notification_outbox WHERE notification_type='refund'").get().n, 1);
});

test("checkout uses the server price and reserves the last available unit", async () => {
  const store = database();
  store.db.exec("UPDATE products SET published=1,stripe_price_id='price_123' WHERE id='p'; UPDATE store_settings SET value_json='true' WHERE key='checkoutEnabled'");
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), body: String(options?.body || "") });
    if (String(url).includes("/v1/prices/")) return Response.json({ id: "price_123", active: true, currency: "usd", unit_amount: 6500, recurring: null });
    return Response.json({ id: "cs_test_new", url: "https://checkout.stripe.com/test" });
  };
  const env = { DB: store.api, STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_WEBHOOK_SECRET: secret, PUBLIC_HOSTNAME: "yagacircuits.com" };
  const checkout = key => worker.fetch(new Request("https://yagacircuits.com/api/checkout", { method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify({ items: [{ id: "p", quantity: 1, price: 1 }] }) }), env);
  try {
    assert.equal((await checkout("request-0001")).status, 200);
    assert.equal((await checkout("request-0002")).status, 409);
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(store.db.prepare("SELECT reserved_quantity FROM inventory WHERE product_id='p'").get().reserved_quantity, 2);
  assert.equal(store.db.prepare("SELECT subtotal_cents FROM orders WHERE stripe_session_id='cs_test_new'").get().subtotal_cents, 6500);
  assert.equal(calls.filter(call => call.url.includes("/v1/checkout/sessions")).length, 1);
  assert.match(calls.at(-1).body, /price_123/);
});

test("overlapping checkouts cannot both reserve the last unit", async () => {
  const store = database();
  store.db.exec("UPDATE products SET published=1,stripe_price_id='price_123' WHERE id='p'; UPDATE store_settings SET value_json='true' WHERE key='checkoutEnabled'");
  let priceCalls = 0;
  let releasePrices;
  const bothPrices = new Promise(resolve => { releasePrices = resolve; });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes("/v1/prices/")) {
      if (++priceCalls === 2) releasePrices();
      await bothPrices;
      return Response.json({ id: "price_123", active: true, currency: "usd", unit_amount: 6500, recurring: null });
    }
    return Response.json({ id: "cs_test_concurrent", url: "https://checkout.stripe.com/test" });
  };
  const env = { DB: store.api, STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_WEBHOOK_SECRET: secret, PUBLIC_HOSTNAME: "yagacircuits.com" };
  const checkout = key => worker.fetch(new Request("https://yagacircuits.com/api/checkout", { method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key, "cf-connecting-ip": "192.0.2.15" },
    body: JSON.stringify({ items: [{ id: "p", quantity: 1 }] }) }), env);
  try {
    const responses = await Promise.all([checkout("concurrent-01"), checkout("concurrent-02")]);
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(store.db.prepare("SELECT reserved_quantity FROM inventory WHERE product_id='p'").get().reserved_quantity, 2);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM orders WHERE id<>'o'").get().n, 1);
});

test("checkout rejects a Stripe price that differs from the stored price", async () => {
  const store = database();
  store.db.exec("UPDATE products SET published=1,stripe_price_id='price_123' WHERE id='p'; UPDATE store_settings SET value_json='true' WHERE key='checkoutEnabled'");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ id: "price_123", active: true, currency: "usd", unit_amount: 1, recurring: null });
  try {
    const response = await worker.fetch(new Request("https://yagacircuits.com/api/checkout", { method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.16" },
      body: JSON.stringify({ items: [{ id: "p", quantity: 1 }] }) }),
      { DB: store.api, STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_WEBHOOK_SECRET: secret });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /not synchronized/i);
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(store.db.prepare("SELECT reserved_quantity FROM inventory WHERE product_id='p'").get().reserved_quantity, 1);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM orders").get().n, 1);
});
