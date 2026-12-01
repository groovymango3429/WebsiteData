import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { adminPage, adminJs } from "../src/admin.js";

test("administrator dashboard renders its sections and opens the product editor", async () => {
  const dom = new JSDOM(adminPage, { url: "https://yagacircuits.com/admin", runScripts: "outside-only" });
  const { window } = dom;
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.confirm = () => true;
  window.alert = () => {};
  const fixtures = {
    "/identity": { email: "admin@example.com" },
    "/overview": { metrics: { revenueCents: 7099, netRevenueCents: 7099, orders: 1, unitsSold: 1 }, sales: [], recentOrders: [] },
    "/products": { products: [{ id: "pulse", name: "Pulse", sku: "P", price_cents: 6500, available_quantity: 2, published: true }] },
    "/reservations": { reservations: [] },
    "/orders": { orders: [{ id: "order1", order_number: "YC-1", payment_status: "paid", fulfillment_status: "processing", total_cents: 7099 },
      { id: "order2", order_number: "YC-2", payment_status: "pending", fulfillment_status: "awaiting_fulfillment", total_cents: 7099 }], hasMore: true },
    "/orders/order1": { order: { id: "order1", order_number: "YC-1", payment_status: "paid", fulfillment_status: "processing" }, items: [] },
    "/orders/order2": { order: { id: "order2", order_number: "YC-2", payment_status: "pending", fulfillment_status: "awaiting_fulfillment" }, items: [] },
    "/settings": { settings: { checkoutEnabled: false, shippingRateCents: 599 } },
    "/notifications": { notifications: [{ id: "n1", notification_type: "order_confirmation", status: "failed", attempts: 1 }] },
    "/diagnostics": { checks: { database: true }, reservationWarnings: { missingSessionOrders: 1, pastExpiryOrders: 2 } },
    "/audit": { logs: [{ admin_email: "admin@example.com", action: "product.update", entity_type: "product", entity_id: "pulse", created_at: "2026-01-01" }] }
  };
  let shipment, productUpdate, orderQuery, notesUpdate;
  window.fetch = async (path, options = {}) => {
    const key = String(path).replace(/^\/api\/admin/, "").split("?")[0];
    if (key === "/orders") orderQuery = new URLSearchParams(String(path).split("?")[1] || "");
    if (key === "/orders/order1" && options.method === "PATCH") { shipment = JSON.parse(options.body); return { ok: true, json: async () => ({ updated: true }) }; }
    if (key === "/orders/order1/notes" && options.method === "PUT") { notesUpdate = JSON.parse(options.body); return { ok: true, json: async () => ({ updated: true }) }; }
    if (key === "/products/pulse" && options.method === "PUT") { productUpdate = JSON.parse(options.body); return { ok: true, json: async () => ({ updated: true }) }; }
    if (!(key in fixtures)) throw new Error(`Unexpected API call: ${key}`);
    return { ok: true, json: async () => fixtures[key] };
  };
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  try {
    window.eval(adminJs);
    await settle();
    assert.match(window.document.querySelector("#content").textContent, /\$70\.99/);
    for (const [page, expected] of [["products", "Pulse"], ["inventory", "Stock adjustments"], ["orders", "YC-1"],
      ["settings", "shippingRateCents"], ["notifications", "order_confirmation"], ["diagnostics", "Pending orders without a recorded session: 1"], ["audit", "product.update"]]) {
      window.location.hash = page;
      window.dispatchEvent(new window.HashChangeEvent("hashchange"));
      await settle();
      assert.match(window.document.querySelector("#content").textContent, new RegExp(expected));
    }
    window.location.hash = "orders";
    window.dispatchEvent(new window.HashChangeEvent("hashchange"));
    await settle();
    window.document.querySelector("#search").value = "YC-1";
    window.document.querySelector("#search-orders").click();
    await settle();
    assert.equal(orderQuery.get("q"), "YC-1");
    window.document.querySelector("#next").click();
    await settle();
    assert.equal(orderQuery.get("offset"), "100");
    window.document.querySelector(".order-details").click();
    await settle();
    const shipmentForm = window.document.querySelector("dialog[open] .shipment");
    assert.ok(shipmentForm);
    const notesForm = window.document.querySelector("dialog[open] .order-notes");
    notesForm.elements.namedItem("notes").value = "Pack carefully";
    notesForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    assert.deepEqual(notesUpdate, { notes: "Pack carefully" });
    assert.equal(shipmentForm.elements.namedItem("status").value, "processing");
    shipmentForm.elements.namedItem("status").value = "shipped";
    shipmentForm.elements.namedItem("carrier").value = "USPS";
    shipmentForm.elements.namedItem("tracking").value = "TRACK123";
    shipmentForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    assert.deepEqual(shipment, { fulfillment_status: "shipped", shipping_carrier: "USPS", tracking_number: "TRACK123" });
    window.document.querySelector('.order-details[data-id="order2"]').click();
    await settle();
    assert.ok(window.document.querySelector("dialog[open] .order-notes"));
    assert.equal(window.document.querySelector("dialog[open] .shipment"), null);
    window.document.querySelector("dialog[open] .close").click();
    window.location.hash = "products";
    window.dispatchEvent(new window.HashChangeEvent("hashchange"));
    await settle();
    window.document.querySelector(".edit").click();
    let editor = window.document.querySelector("dialog[open] form");
    editor.elements.namedItem("price_cents").value = "7100";
    const details = JSON.parse(editor.elements.namedItem("details").value);
    details.compatibility = ["Test device"];
    details.whatsIncluded = ["Cable"];
    editor.elements.namedItem("details").value = JSON.stringify(details);
    editor.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(productUpdate.price_cents, 7100);
    assert.deepEqual(productUpdate.compatibility, ["Test device"]);
    assert.deepEqual(productUpdate.whatsIncluded, ["Cable"]);
    window.document.querySelector("#create").click();
    assert.ok(window.document.querySelector("dialog[open] input[name=id]"));
    assert.ok(window.document.querySelector("dialog[open] #upload-image"));
  } finally { window.close(); }
});
