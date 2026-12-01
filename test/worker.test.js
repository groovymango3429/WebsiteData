import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";

const request = (path, init = {}) => new Request(`https://yagacircuits.com${path}`, init);

test("health reports service status without exposing configuration", async () => {
  const response = await worker.fetch(request("/api/health"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "ok", service: "yaga-circuits", database: "not_configured"
  });
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});

test("checkout fails clearly while D1 and Stripe are not configured", async () => {
  const response = await worker.fetch(request("/api/checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ items: [{ id: "yaga-pulse", quantity: 1 }] })
  }), {});
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /database is unavailable/i);
});

test("administration fails closed when Access authentication is not configured", async () => {
  const env = { PUBLIC_HOSTNAME: "yagacircuits.com" };
  for (const path of ["/admin", "/admin/products", "/api/admin/orders"]) {
    const response = await worker.fetch(request(path), env);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /authentication is not configured/i);
    assert.equal(response.headers.get("cache-control"), "no-store, private");
  }
});

test("Access accepts a full team domain and verifies the signed token", async () => {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  jwk.kid = "test-key";
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "RS256", kid: jwk.kid });
  const payload = encode({ iss: "https://silent-leaf-d968.cloudflareaccess.com", aud: ["test-audience"], exp: Math.floor(Date.now() / 1000) + 60, email: "admin@example.com" });
  const input = `${header}.${payload}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(input));
  const originalFetch = globalThis.fetch;
  let certUrl;
  globalThis.fetch = async url => { certUrl = String(url); return Response.json({ keys: [jwk] }); };
  try {
    const response = await worker.fetch(request("/admin", { headers: { "cf-access-jwt-assertion": `${input}.${Buffer.from(signature).toString("base64url")}` } }), {
      ACCESS_TEAM_DOMAIN: "https://silent-leaf-d968.cloudflareaccess.com/", ACCESS_AUD: "test-audience",
      PUBLIC_HOSTNAME: "yagacircuits.com", ADMIN_EMAILS: "admin@example.com"
    });
    assert.equal(response.status, 200);
    assert.equal(certUrl, "https://silent-leaf-d968.cloudflareaccess.com/cdn-cgi/access/certs");
    assert.match(await response.text(), /Administration/);
  } finally { globalThis.fetch = originalFetch; }
});

test("public assets continue to use the ASSETS binding", async () => {
  const env = { ASSETS: { fetch: async req => new Response(new URL(req.url).pathname) } };
  const response = await worker.fetch(request("/"), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "/");
});

test("the public catalog falls back to products.json until D1 is bound", async () => {
  const catalog = [{ id: "yaga-pulse", name: "Yaga Pulse", price: "$65.00" }];
  const env = { ASSETS: { fetch: async () => Response.json(catalog) } };
  const response = await worker.fetch(request("/api/products"), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { products: catalog, source: "catalog-fallback" });
});

test("checkout validates cart shape before opening a Stripe session", async () => {
  const env = {
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ value_json: "true" }) }) }) },
    STRIPE_SECRET_KEY: "sk_test_placeholder", STRIPE_WEBHOOK_SECRET: "whsec_placeholder"
  };
  const response = await worker.fetch(request("/api/checkout", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: [] })
  }), env);
  assert.equal(response.status, 400);
});

test("webhook rejects an invalid Stripe signature", async () => {
  const response = await worker.fetch(request("/api/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=invalid" },
    body: "{}"
  }), { DB: {}, STRIPE_SECRET_KEY: "sk_test_placeholder", STRIPE_WEBHOOK_SECRET: "whsec_placeholder" });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /invalid webhook signature/i);
});
