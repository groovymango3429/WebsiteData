import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

test("storefront product and cart interactions send only IDs and quantities", async () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const script = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const products = JSON.parse(readFileSync(new URL("../public/products.json", import.meta.url), "utf8"));
  const dom = new JSDOM(html, { url: "https://yagacircuits.com/#/product/yaga-pulse", runScripts: "outside-only" });
  const { window } = dom;
  let checkoutBody;
  window.crypto.randomUUID = () => "00000000-0000-4000-8000-000000000000";
  window.fetch = async (path, options) => {
    if (path === "/api/products") return { ok: true, json: async () => ({ products }) };
    if (path === "/api/public-settings") return { ok: true, json: async () => ({ supportUrl: "https://discord.gg/test-invite" }) };
    if (path === "/api/checkout") {
      checkoutBody = JSON.parse(options.body);
      return { ok: false, json: async () => ({ error: "Checkout is disabled for this test." }) };
    }
    throw new Error(`Unexpected request ${path}`);
  };
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  try {
    window.eval(script);
    await settle();
    assert.equal(window.document.querySelector("[data-support-link]").href, "https://discord.gg/test-invite");
    assert.match(window.document.querySelector("#app").textContent, /Yaga Pulse/);
    window.document.querySelector("[data-add]").click();
    assert.equal(JSON.parse(window.localStorage.getItem("yaga-circuits-cart"))[0].quantity, 1);
    window.location.hash = "#/cart";
    window.dispatchEvent(new window.HashChangeEvent("hashchange"));
    await settle();
    window.document.querySelector('[data-cart-action="increase"]').click();
    assert.match(window.document.querySelector(".cart-summary").textContent, /\$130\.00/);
    window.document.querySelector(".checkout-button").click();
    await settle();
    assert.deepEqual(checkoutBody, { items: [{ id: "yaga-pulse", quantity: 2 }] });
    assert.match(window.document.querySelector(".checkout-unavailable").textContent, /disabled for this test/);
    window.document.querySelector('[data-cart-action="remove"]').click();
    assert.match(window.document.querySelector("#app").textContent, /cart is empty/i);
  } finally { window.close(); }
});

test("confirmation clears purchased cart items only after verified payment", async () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const script = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const products = JSON.parse(readFileSync(new URL("../public/products.json", import.meta.url), "utf8"));
  const dom = new JSDOM(html, { url: "https://yagacircuits.com/#/checkout/success?session_id=cs_test_123", runScripts: "outside-only" });
  const { window } = dom;
  window.localStorage.setItem("yaga-circuits-cart", JSON.stringify([{ id: "yaga-pulse", quantity: 2 }]));
  let confirmed = false;
  window.fetch = async path => path === "/api/products" ? { ok: true, json: async () => ({ products }) } : {
    ok: true, json: async () => confirmed ? { confirmed: true, token: "private", order: { orderNumber: "YC-1", paymentStatus: "paid", fulfillmentStatus: "processing",
      subtotalCents: 6500, shippingCents: 599, taxCents: 0, totalCents: 7099,
      items: [{ product_id: "yaga-pulse", product_name: "Pulse", quantity: 1, line_total_cents: 6500 }] } } : { confirmed: false }
  };
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  try {
    window.eval(script); await settle();
    assert.match(window.document.querySelector("#app").textContent, /confirmation pending/i);
    assert.equal(JSON.parse(window.localStorage.getItem("yaga-circuits-cart"))[0].quantity, 2);
    confirmed = true;
    window.dispatchEvent(new window.HashChangeEvent("hashchange")); await settle();
    assert.match(window.document.querySelector("#app").textContent, /payment confirmed/i);
    assert.equal(JSON.parse(window.localStorage.getItem("yaga-circuits-cart"))[0].quantity, 1);
    window.dispatchEvent(new window.HashChangeEvent("hashchange")); await settle();
    assert.equal(JSON.parse(window.localStorage.getItem("yaga-circuits-cart"))[0].quantity, 1);
  } finally { window.close(); }
});
