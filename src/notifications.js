const SUPPORT = "https://discord.gg/Nfr3SYRqF";
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);
const money = cents => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format((cents || 0) / 100);

export function trackingUrl(carrier, tracking) {
  if (typeof tracking !== "string" || !/^[A-Za-z0-9]{6,40}$/.test(tracking)) return null;
  const urls = {
    USPS: `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(tracking)}`,
    UPS: `https://www.ups.com/track?tracknum=${encodeURIComponent(tracking)}`,
    FEDEX: `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(tracking)}`,
    DHL: `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${encodeURIComponent(tracking)}`
  };
  return urls[String(carrier || "").toUpperCase()] || null;
}

const titles = { order_confirmation: "Order confirmed", processing: "Your order is being prepared",
  shipped: "Your order has shipped", tracking_update: "Your tracking information has changed",
  delivered: "Your order has been delivered", cancelled: "Your order was cancelled", refund: "Refund update",
  admin_new_order: "New paid order", admin_low_stock: "Low inventory alert", admin_delivery_failed: "Email delivery needs attention",
  admin_webhook_failed: "Payment webhook needs attention", admin_reconciliation: "Inventory reconciliation needs attention" };

export function renderNotification(type, order, items, orderUrl, supportUrl = SUPPORT) {
  if (!titles[type]) throw new Error("Unsupported notification type");
  try { const parsed = new URL(supportUrl); if (parsed.protocol !== "https:" || !["discord.gg", "discord.com"].includes(parsed.hostname) || parsed.username || parsed.password) supportUrl = SUPPORT; }
  catch { supportUrl = SUPPORT; }
  const lines = items.map(item => `${item.product_name} × ${item.quantity} — ${money(item.line_total_cents)}`);
  const tracking = trackingUrl(order.shipping_carrier, order.tracking_number);
  const details = order.id === null ? [`Date: ${order.created_at}`, "Please review the administrator dashboard."] : [ `Order: ${order.order_number}`, `Date: ${order.created_at}`, ...lines,
    `Subtotal: ${money(order.subtotal_cents)}`, `Shipping: ${money(order.shipping_cents)}`,
    `Tax: ${money(order.tax_cents)}`, `Total: ${money(order.total_cents)}`,
    `Payment: ${order.payment_status}`, `Fulfillment: ${order.fulfillment_status}` ];
  if (type === "order_confirmation" && order.shipping_address_json) {
    try {
      const address = JSON.parse(order.shipping_address_json);
      const parts = [order.customer_name, address.line1, address.line2, address.city, address.state, address.postal_code, address.country].filter(Boolean);
      if (parts.length) details.push(`Ship to: ${parts.join(", ")}`);
    } catch { /* Omit malformed legacy addresses. */ }
  }
  if (type === "refund") details.push(`Refunded: ${money(order.refunded_amount_cents)}`);
  if (["shipped", "tracking_update", "delivered"].includes(type)) {
    if (order.shipping_carrier) details.push(`Carrier: ${order.shipping_carrier}`);
    if (order.tracking_number) details.push(`Tracking: ${order.tracking_number}`);
    if (tracking) details.push(`Track shipment: ${tracking}`);
    if (typeof order.estimated_delivery === "string" && order.estimated_delivery.trim()) details.push(`Estimated delivery: ${order.estimated_delivery.trim()}`);
  }
  if (orderUrl) details.push(`View order: ${orderUrl}`);
  details.push(`Support: ${supportUrl}`);
  const text = `${titles[type]}\n\n${details.join("\n")}`;
  const rows = details.map(line => `<p style="margin:8px 0;color:#333">${escapeHtml(line)}</p>`).join("");
  const link = orderUrl ? `<p><a href="${escapeHtml(orderUrl)}" style="color:#111">View your order</a></p>` : "";
  const track = tracking ? `<p><a href="${escapeHtml(tracking)}" style="color:#111">Track your shipment</a></p>` : "";
  return { subject: `${titles[type]} — ${order.order_number}`, text,
    html: `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#fff;color:#171717;font-family:Arial,sans-serif"><main style="max-width:600px;margin:auto;padding:24px"><h1 style="font-size:18px;letter-spacing:.12em">YAGA CIRCUITS</h1><hr style="border:0;border-top:1px solid #ddd"><h2>${escapeHtml(titles[type])}</h2>${rows}${link}${track}<hr style="border:0;border-top:1px solid #ddd"><p><a href="${escapeHtml(supportUrl)}" style="color:#111">Contact us on Discord</a></p></main></body></html>` };
}

export async function orderAccessToken(orderId, secret) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("Order access is not configured");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`order:${orderId}`)));
  const encoded = btoa(String.fromCharCode(...signature)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return `${orderId}.${encoded}`;
}

export async function verifyOrderAccessToken(token, secret) {
  if (typeof token !== "string" || !/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/i.test(token)) return null;
  const [orderId, signature] = token.split(".");
  const expected = await orderAccessToken(orderId, secret);
  const actualBytes = new TextEncoder().encode(signature);
  const expectedBytes = new TextEncoder().encode(expected.split(".")[1]);
  let difference = actualBytes.length ^ expectedBytes.length;
  for (let i = 0; i < expectedBytes.length; i++) difference |= actualBytes[i] ^ expectedBytes[i];
  return difference === 0 ? orderId : null;
}

async function readSetting(env, name, fallback) {
  const row = await env.DB.prepare("SELECT value_json FROM store_settings WHERE key=?").bind(name).first();
  if (!row) return fallback;
  try { return JSON.parse(row.value_json); } catch { return fallback; }
}

export async function deliverNotification(env, notificationId) {
  if (!env.RESEND_API_KEY || !env.ORDER_LINK_SECRET || !["sandbox", "production"].includes(env.DEPLOYMENT_ENV)) return { ok: false, code: "not_configured" };
  const expectedHost = env.DEPLOYMENT_ENV === "sandbox" ? "websitedata-sandbox.pwrigh3.workers.dev" : "yagacircuits.com";
  if (env.PUBLIC_HOSTNAME !== expectedHost) return { ok: false, code: "environment_mismatch" };
  const notification = await env.DB.prepare("SELECT * FROM notification_outbox WHERE id=?").bind(notificationId).first();
  const adminNotice = notification?.notification_type?.startsWith("admin_");
  if (!await readSetting(env, adminNotice ? "adminEmailsEnabled" : "customerEmailsEnabled", false)) return { ok: false, code: "disabled" };
  if (!notification || notification.status === "sent") return { ok: false, code: "not_pending" };
  if (notification.attempts > 0 && (!notification.first_attempt_at || Date.now() - Date.parse(notification.first_attempt_at) > 23 * 60 * 60 * 1000)) return { ok: false, code: "manual_review_required" };
  if (notification.status === "sending" && (!notification.last_attempt_at || Date.now() - Date.parse(notification.last_attempt_at) < 10 * 60 * 1000)) return { ok: false, code: "not_pending" };
  if (env.DEPLOYMENT_ENV === "sandbox") {
    const recipient = await readSetting(env, "sandboxTestRecipient", "");
    if (!recipient || recipient.toLowerCase() !== notification.recipient.toLowerCase()) return { ok: false, code: "sandbox_recipient_blocked" };
  }
  const sender = await readSetting(env, "emailSenderAddress", "");
  const name = await readSetting(env, "emailSenderName", "Yaga Circuits");
  const replyTo = await readSetting(env, "emailReplyTo", "");
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(sender) || typeof name !== "string" || /[\r\n<>]/.test(name)) return { ok: false, code: "sender_invalid" };
  const order = notification.order_id ? await env.DB.prepare("SELECT * FROM orders WHERE id=?").bind(notification.order_id).first()
    : adminNotice ? { id: null, order_number: "System alert", created_at: notification.created_at, payment_status: "unknown", fulfillment_status: "unknown" } : null;
  if (!order || (!adminNotice && !["paid", "partially_refunded", "refunded"].includes(order.payment_status))) return { ok: false, code: "order_unpaid" };
  if (["shipped", "tracking_update"].includes(notification.notification_type) && !trackingUrl(order.shipping_carrier, order.tracking_number)) return { ok: false, code: "tracking_unavailable" };
  const estimate = await readSetting(env, "estimatedDelivery", "");
  if (typeof estimate === "string" && estimate.length <= 200) order.estimated_delivery = estimate;
  const items = order.id ? (await env.DB.prepare("SELECT product_name,quantity,line_total_cents FROM order_items WHERE order_id=?").bind(order.id).all()).results : [];
  const token = order.id ? await orderAccessToken(order.id, env.ORDER_LINK_SECRET) : null;
  const url = token ? `https://${env.PUBLIC_HOSTNAME}/#/order/${token}` : null;
  const message = renderNotification(notification.notification_type, order, items, url, await readSetting(env, "discordInvitation", SUPPORT));
  const prepared = { from: `${name} <${sender}>`, to: [notification.recipient], subject: message.subject, html: message.html, text: message.text };
  if (replyTo) prepared.reply_to = replyTo;
  const staleBefore = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const claimed = await env.DB.prepare(`UPDATE notification_outbox SET status='sending',attempts=attempts+1,
    first_attempt_at=COALESCE(first_attempt_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_attempt_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),error_code=NULL,payload_json=COALESCE(payload_json,?) WHERE id=? AND
    (status IN ('pending','failed') OR (status='sending' AND last_attempt_at<?))`).bind(JSON.stringify(prepared), notificationId, staleBefore).run();
  if (!claimed.meta?.changes) return { ok: false, code: "not_pending" };
  try {
    const stored = await env.DB.prepare("SELECT payload_json FROM notification_outbox WHERE id=?").bind(notificationId).first();
    const payload = JSON.parse(stored.payload_json);
    const response = await fetch("https://api.resend.com/emails", { method: "POST", headers: { authorization: `Bearer ${env.RESEND_API_KEY}`,
      "content-type": "application/json", "Idempotency-Key": notification.idempotency_key }, body: JSON.stringify(payload) });
    const result = response.ok ? await response.json() : null;
    if (!response.ok || typeof result?.id !== "string") throw new Error("provider_error");
    await env.DB.prepare("UPDATE notification_outbox SET status='sent',provider_message_id=?,error_code=NULL WHERE id=? AND status='sending'").bind(result.id, notificationId).run();
    return { ok: true };
  } catch {
    await env.DB.prepare("UPDATE notification_outbox SET status='failed',error_code='delivery_failed' WHERE id=? AND status='sending'").bind(notificationId).run();
    if (!adminNotice && env.ADMIN_NOTIFICATION_EMAIL && await readSetting(env, "adminEmailsEnabled", false)) {
      const alertId = crypto.randomUUID();
      try {
        await env.DB.prepare(`INSERT OR IGNORE INTO notification_outbox(id,order_id,notification_type,recipient,idempotency_key)
          VALUES(?,?,'admin_delivery_failed',?,?)`).bind(alertId, order.id, env.ADMIN_NOTIFICATION_EMAIL, `admin-delivery-failed:${notificationId}`).run();
        await deliverNotification(env, alertId);
      } catch { /* Preserve the failed notification even if alerting is unavailable. */ }
    }
    return { ok: false, code: "delivery_failed" };
  }
}
