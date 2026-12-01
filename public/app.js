const CART_KEY = "yaga-circuits-cart";
let DISCORD_URL = "https://discord.gg/Nfr3SYRqF";
const CHECKOUT_ENDPOINT = "/api/checkout";

const app = document.querySelector("#app");
let products = [];
let currentCategory = "All";
let currentQuery = "";
let currentSort = "featured";
let inStockOnly = false;

const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[character]);

const hasValue = (value) => {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.some(hasValue);
  if (typeof value === "object") return Object.values(value).some(hasValue);
  return true;
};

const hostedCheckoutUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
};

const getCart = () => {
  try {
    const stored = JSON.parse(localStorage.getItem(CART_KEY) || "[]");
    if (!Array.isArray(stored)) return [];
    return stored.filter((item) => item && typeof item.id === "string" && Number.isInteger(item.quantity) && item.quantity > 0);
  } catch {
    return [];
  }
};

const saveCart = (cart) => {
  localStorage.setItem(CART_KEY, JSON.stringify(cart));
  updateCartCount();
};

const updateCartCount = () => {
  const count = getCart().reduce((sum, item) => sum + item.quantity, 0);
  document.querySelectorAll(".cart-count").forEach((element) => {
    element.textContent = String(count);
    element.setAttribute("aria-label", `${count} ${count === 1 ? "item" : "items"}`);
  });
};

const money = (price, currency) => {
  if (!Number.isFinite(price)) return "";
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: typeof currency === "string" ? currency : "USD"
    }).format(price);
  } catch {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(price);
  }
};

const effectivePrice = (product) => Number.isFinite(product.salePrice) ? product.salePrice : product.price;

const productPrice = (product) => {
  if (Number.isFinite(product.salePrice) && Number.isFinite(product.price)) {
    return `<del>${money(product.price, product.currency)}</del> <strong>${money(product.salePrice, product.currency)}</strong>`;
  }
  if (Number.isFinite(product.salePrice)) return money(product.salePrice, product.currency);
  if (!Number.isFinite(product.price)) return "";
  return money(product.price, product.currency);
};

const route = () => {
  try {
    const path = decodeURIComponent(location.hash.replace(/^#\/?/, "").split("?")[0]);
    const parts = path.split("/");
    return { page: parts[0] || "home", id: parts[1] || "", query: parts.slice(2).join("/") };
  } catch {
    return { page: "home", id: "" };
  }
};

const stockLimit = (product) => Number.isInteger(product.stockQuantity) && product.stockQuantity >= 0
  ? product.stockQuantity : null;

const isUnavailable = (product) => {
  const availability = typeof product.availability === "string" ? product.availability.toLowerCase() : "";
  return stockLimit(product) === 0 || /out of stock|unavailable|sold out/.test(availability);
};

const stockLabel = (product) => {
  if (stockLimit(product) === 0) return { text: "Out of stock", className: "stock-out" };
  if (isUnavailable(product)) return { text: product.availability || "Unavailable", className: "stock-out" };
  const quantity = stockLimit(product);
  if (quantity !== null && quantity <= 4) return { text: `${quantity} in stock`, className: "stock-low" };
  return {
    text: product.availability || (quantity === null ? "Availability unconfirmed" : "In stock"),
    className: "stock-in"
  };
};

const productImages = (product) => {
  const images = Array.isArray(product.images) ? product.images : [];
  const normalized = images.map((image) => typeof image === "string"
    ? { src: image, alt: product.imageAlt || product.name }
    : image && typeof image.src === "string" && image.src.trim()
      ? { src: image.src, alt: image.alt || product.imageAlt || product.name }
      : null).filter(Boolean);
  if (!normalized.length && typeof product.image === "string" && product.image.trim()) {
    normalized.push({ src: product.image, alt: product.imageAlt || product.name });
  }
  return normalized;
};

const renderValue = (value) => {
  if (!hasValue(value)) return "";
  if (Array.isArray(value)) return `<ul>${value.map((item) => `<li>${renderValue(item)}</li>`).join("")}</ul>`;
  if (typeof value === "object") {
    if (Object.hasOwn(value, "status") && value.status === "unconfirmed" && !hasValue(value.value)) {
      return `<span class="muted-copy">Unconfirmed</span>`;
    }
    if (Object.hasOwn(value, "value") && Object.keys(value).every((key) => ["value", "status"].includes(key))) {
      return `${escapeHTML(value.value)}${value.status === "unconfirmed" ? ` <span class="muted-copy">(unconfirmed)</span>` : ""}`;
    }
    return `<dl class="catalog-specs">${Object.entries(value).filter(([, item]) => hasValue(item))
      .map(([label, item]) => `<div class="spec-row"><dt>${escapeHTML(label)}</dt><dd>${renderValue(item)}</dd></div>`).join("")}</dl>`;
  }
  if (typeof value === "string" && value.includes("\n")) {
    return value.split(/\n+/).filter(Boolean).map((paragraph) => `<p>${escapeHTML(paragraph)}</p>`).join("");
  }
  return escapeHTML(value);
};

const contentSection = (heading, value) => hasValue(value)
  ? `<section class="tab-content-section"><h2>${escapeHTML(heading)}</h2>${renderValue(value)}</section>` : "";

const productCard = (product) => {
  const stock = stockLabel(product);
  const image = productImages(product)[0];
  return `<article class="product-card">
    <a class="product-visual" href="#/product/${encodeURIComponent(product.id)}">
      ${image ? `<img src="${escapeHTML(image.src)}" alt="${escapeHTML(image.alt)}" loading="lazy">` : ""}
    </a>
    <div class="product-card-info">
      ${hasValue(product.category) ? `<p class="product-category">${escapeHTML(product.category)}</p>` : ""}
      <h3><a href="#/product/${encodeURIComponent(product.id)}">${escapeHTML(product.name)}</a></h3>
      ${hasValue(product.shortDescription) ? `<p class="product-card-description">${escapeHTML(product.shortDescription)}</p>` : ""}
      <div class="product-card-bottom">${productPrice(product) ? `<span class="price">${productPrice(product)}</span>` : ""}
        <span class="stock ${stock.className}">${escapeHTML(stock.text)}</span></div>
    </div>
  </article>`;
};

const discordBlock = (heading = "Need a hand?") => `<section class="support-callout">
  <div><h2>${escapeHTML(heading)}</h2><p>Get product help and connect with the Yaga Circuits community.</p></div>
  <a class="button button-primary" href="${escapeHTML(DISCORD_URL)}" target="_blank" rel="noopener noreferrer">Visit our Discord</a>
</section>`;

const homePage = () => {
  const featured = products.filter((product) => product.featured === true);
  return `<section class="home-intro">
      <p class="eyebrow">YAGA CIRCUITS</p>
      <h1>Practical electronics for curious makers.</h1>
      <p>Independent electronics and embedded systems for projects, prototypes, and learning.</p>
      <a class="button button-primary" href="#/shop">Shop products</a>
    </section>
    <section class="section featured-section">
      <div class="section-heading"><div><p class="eyebrow">FROM OUR CATALOG</p><h2>${featured.length ? "Featured products" : "Our product"}</h2></div>
        <a class="text-link" href="#/shop">View all products →</a></div>
      <div class="product-grid">${(featured.length ? featured : products).slice(0, 3).map(productCard).join("")}</div>
    </section>
    <section class="company-intro section">
      <p class="eyebrow">ABOUT YAGA CIRCUITS</p>
      <h2>Useful tools for real projects.</h2>
      <p>We are an independent electronics and embedded systems company focused on practical hardware and thoughtful design.</p>
    </section>
    ${discordBlock("Support from people who build.")}`;
};

const shopPage = () => {
  const categories = ["All", ...new Set(products.map((product) => product.category).filter(hasValue))];
  let filtered = products.filter((product) => (currentCategory === "All" || product.category === currentCategory)
    && (!inStockOnly || !isUnavailable(product))
    && `${product.name} ${product.category || ""} ${product.shortDescription || ""}`.toLowerCase().includes(currentQuery.toLowerCase()));
  if (currentSort === "price-asc") filtered = filtered.slice().sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  if (currentSort === "price-desc") filtered = filtered.slice().sort((a, b) => (b.price ?? -Infinity) - (a.price ?? -Infinity));
  if (currentSort === "newest") filtered = filtered.slice().sort((a, b) => Date.parse(b.releaseDate || "") - Date.parse(a.releaseDate || ""));
  return `<section class="page-heading"><p class="eyebrow">YAGA CIRCUITS</p><h1>Shop</h1><p>Browse our current electronics and components.</p></section>
    <section class="section shop-section">
      <div class="shop-toolbar">
        <div class="category-filters" aria-label="Product categories">${categories.map((category) => `<button class="filter-chip ${currentCategory === category ? "is-active" : ""}" type="button" data-category="${escapeHTML(category)}" aria-pressed="${currentCategory === category}">${escapeHTML(category)}</button>`).join("")}</div>
        <label class="shop-search"><span class="sr-only">Search products</span><input id="product-search" type="search" placeholder="Search products" value="${escapeHTML(currentQuery)}"></label>
      </div>
      <div class="shop-options">
        <label class="stock-filter"><input type="checkbox" id="in-stock-only" ${inStockOnly ? "checked" : ""}> Hide out of stock</label>
        <label class="sort-control">Sort by <select id="product-sort">
          <option value="featured" ${currentSort === "featured" ? "selected" : ""}>Featured</option>
          <option value="newest" ${currentSort === "newest" ? "selected" : ""}>Release date</option>
          <option value="price-asc" ${currentSort === "price-asc" ? "selected" : ""}>Price: low to high</option>
          <option value="price-desc" ${currentSort === "price-desc" ? "selected" : ""}>Price: high to low</option>
        </select></label>
        <span class="results-count">${filtered.length} ${filtered.length === 1 ? "product" : "products"}</span>
      </div>
      ${filtered.length ? `<div class="product-grid">${filtered.map(productCard).join("")}</div>` : `<div class="empty-state"><h2>No products found</h2><p>Try another search or category.</p></div>`}
    </section>`;
};

const productPage = (id) => {
  const product = products.find((item) => item.id === id);
  if (!product) return `<section class="empty-state page-empty"><h1>Product not found</h1><a class="button button-primary" href="#/shop">Back to the shop</a></section>`;
  const stock = stockLabel(product);
  const images = productImages(product);
  const initialImage = images[0];
  const tabs = [
    { id: "description", label: "Description", content: [
      renderValue(product.fullDescription || product.shortDescription),
      contentSection("Capabilities", product.capabilities),
      contentSection("Features", product.features),
      contentSection("Operating instructions", product.operatingInstructions),
      contentSection("Warranty information", product.warrantyInformation),
      contentSection("Product support", product.supportInformation)
    ].filter(Boolean).join("") },
    { id: "technical", label: "Technical Specifications", content: [
      contentSection("Product identifiers", {
        "Model number": product.modelNumber,
        "SKU": product.sku,
        "Hardware revision": product.hardwareRevision
      }),
      contentSection("Materials and construction", product.materialsAndConstruction),
      contentSection("Hardware specifications", product.hardwareSpecifications),
      contentSection("Power requirements", product.powerRequirements),
      contentSection("Dimensions", product.dimensions),
      contentSection("Weight", product.weight)
    ].filter(Boolean).join("") },
    { id: "compatibility", label: "Compatibility", content: contentSection("Compatibility", product.compatibility) },
    { id: "included", label: "What's Included", content: [
      contentSection("What's included", product.whatsIncluded),
      contentSection("What's not included", product.whatsNotIncluded),
      contentSection("Required accessories", product.requiredAccessories)
    ].filter(Boolean).join("") },
    { id: "software", label: "Hardware/Software Requirements", content: contentSection("Hardware/Software Requirements", product.softwareRequirements) },
    { id: "reviews", label: "Reviews", content: Array.isArray(product.reviews) && product.reviews.length
      ? renderValue(product.reviews) : "" }
  ].filter((tab) => tab.content);
  const otherProducts = products.filter((item) => item.id !== product.id).slice(0, 3);
  const quantityLimit = stockLimit(product);
  return `<div class="breadcrumb"><a href="#/">Home</a><span>/</span><a href="#/shop">Shop</a><span>/</span><span>${escapeHTML(product.name)}</span></div>
    <section class="product-detail section ${images.length ? "" : "product-detail-no-image"}">
      ${images.length ? `<div class="detail-visual">
        <img class="main-product-image" src="${escapeHTML(initialImage.src)}" alt="${escapeHTML(initialImage.alt)}">
        ${images.length > 1 ? `<div class="image-thumbnails" aria-label="Product images">${images.map((image, index) => `<button type="button" class="image-thumbnail ${index === 0 ? "is-active" : ""}" data-gallery-index="${index}" aria-label="Show product image ${index + 1}" aria-pressed="${index === 0}"><img src="${escapeHTML(image.src)}" alt=""></button>`).join("")}</div>` : ""}
      </div>` : ""}
      <div class="detail-info">
        ${hasValue(product.category) ? `<p class="product-category">${escapeHTML(product.category)}</p>` : ""}
        <h1>${escapeHTML(product.name)}</h1>
        ${productPrice(product) ? `<p class="detail-price">${productPrice(product)}</p>` : ""}
        ${hasValue(product.shortDescription) ? `<p class="detail-description">${escapeHTML(product.shortDescription)}</p>` : ""}
        <p class="stock ${stock.className}">${escapeHTML(stock.text)}</p>
        <div class="purchase-controls">
          <label for="product-quantity">Quantity</label>
          <div class="quantity-control"><button type="button" data-quantity="-1" aria-label="Decrease quantity">−</button><input id="product-quantity" type="number" min="1" ${quantityLimit !== null ? `max="${Math.max(1, quantityLimit)}"` : ""} value="1" aria-label="Quantity"><button type="button" data-quantity="1" aria-label="Increase quantity">+</button></div>
          <button class="button button-primary add-to-cart" type="button" data-add="${escapeHTML(product.id)}" ${isUnavailable(product) ? "disabled" : ""}>${isUnavailable(product) ? "Unavailable" : "Add to cart"}</button>
          <p class="checkout-unavailable">Add items to your cart to check out securely.</p>
        </div>
      </div>
    </section>
    ${tabs.length ? `<section class="section product-tabs-section">
      <div class="product-tabs" role="tablist" aria-label="Product information">
        ${tabs.map((tab, index) => `<button type="button" role="tab" id="tab-${tab.id}" aria-controls="panel-${tab.id}" aria-selected="${index === 0}" ${index ? 'tabindex="-1"' : ""}>${tab.label}</button>`).join("")}
      </div>
      ${tabs.map((tab, index) => `<div class="tab-panel" role="tabpanel" id="panel-${tab.id}" aria-labelledby="tab-${tab.id}" ${index ? "hidden" : ""}>${tab.content}</div>`).join("")}
    </section>` : ""}
    ${otherProducts.length ? `<section class="section related-section"><div class="section-heading"><div><p class="eyebrow">YOU MAY ALSO LIKE</p><h2>Related products</h2></div><a class="text-link" href="#/shop">Shop all →</a></div><div class="product-grid">${otherProducts.map(productCard).join("")}</div></section>` : ""}
    ${discordBlock("Questions about this product?")}`;
};

const cartPage = () => {
  const cart = getCart();
  const entries = cart.map((item) => ({ ...item, product: products.find((product) => product.id === item.id) })).filter((item) => item.product);
  const currencies = new Set(entries.map((item) => item.product.currency || "USD"));
  const canCalculateSubtotal = entries.every((item) => Number.isFinite(effectivePrice(item.product))) && currencies.size === 1;
  const total = canCalculateSubtotal ? entries.reduce((sum, item) => sum + effectivePrice(item.product) * item.quantity, 0) : null;
  if (!entries.length) return `<section class="empty-state page-empty"><p class="eyebrow">YOUR CART</p><h1>Your cart is empty</h1><a class="button button-primary" href="#/shop">Continue shopping</a></section>`;
  return `<section class="section cart-section"><p class="eyebrow">YOUR CART</p><h1>Shopping cart</h1>
    <div class="cart-layout"><div class="cart-items">${entries.map(({ product, quantity }) => {
      const image = productImages(product)[0];
      const price = Number.isFinite(effectivePrice(product)) ? `${money(effectivePrice(product), product.currency)} each` : "Price not configured";
      const linePrice = Number.isFinite(effectivePrice(product)) ? money(effectivePrice(product) * quantity, product.currency) : "";
      const limit = stockLimit(product);
      return `<article class="cart-item">
        <a class="cart-thumb" href="#/product/${encodeURIComponent(product.id)}">${image ? `<img src="${escapeHTML(image.src)}" alt="">` : ""}</a>
        <div class="cart-product"><h2><a href="#/product/${encodeURIComponent(product.id)}">${escapeHTML(product.name)}</a></h2><span>${escapeHTML(price)}</span></div>
        <div class="cart-item-actions"><div class="quantity-control"><button type="button" data-cart-action="decrease" data-id="${escapeHTML(product.id)}" aria-label="Decrease ${escapeHTML(product.name)} quantity">−</button><span>${quantity}</span><button type="button" data-cart-action="increase" data-id="${escapeHTML(product.id)}" aria-label="Increase ${escapeHTML(product.name)} quantity" ${limit !== null && quantity >= limit ? "disabled" : ""}>+</button></div>
          ${linePrice ? `<strong>${linePrice}</strong>` : ""}<button class="remove-link" type="button" data-cart-action="remove" data-id="${escapeHTML(product.id)}">Remove</button></div>
      </article>`;
    }).join("")}</div>
    <aside class="cart-summary"><h2>Order summary</h2><div class="summary-row"><span>Subtotal</span><strong>${total === null ? (currencies.size > 1 ? "Multiple currencies" : "Price not configured") : money(total, entries[0].product.currency)}</strong></div><p>Shipping and taxes are not included.</p>
      <button class="button button-primary checkout-button" type="button">Continue to secure checkout</button><p class="checkout-unavailable" role="status">Prices and availability are confirmed securely at checkout.</p>
      <a class="text-link" href="#/shop">Continue shopping →</a></aside></div>
    <p class="cart-notice">Your cart is saved on this device. Product availability and prices may change.</p></section>`;
};

const pageHeading = (title, intro = "") => `<section class="page-heading"><p class="eyebrow">YAGA CIRCUITS</p><h1>${title}</h1>${intro ? `<p>${intro}</p>` : ""}</section>`;
const discordLink = () => `<a href="${escapeHTML(DISCORD_URL)}" target="_blank" rel="noopener noreferrer">Join the Yaga Circuits Discord</a>`;
const supportPage = () => `${pageHeading("Support", "For product questions, setup help, and customer support.")}<section class="section text-page contact-page"><p>Contact the Yaga Circuits team through ${discordLink()}.</p><a class="button button-primary" href="${escapeHTML(DISCORD_URL)}" target="_blank" rel="noopener noreferrer">Get support on Discord</a></section>`;
const shippingPage = () => `${pageHeading("Shipping &amp; returns")}<section class="section text-page"><div class="policy-warning"><strong>Draft information — confirm and replace before accepting orders.</strong> Update shipping, returns, and warranty details with accurate business policies.</div><h2>Shipping</h2><p>Shipping options, delivery estimates, and rates have not been confirmed.</p><h2>Returns and refunds</h2><p>Return and refund terms have not been confirmed. For support, ${discordLink()}.</p><h2>Warranty</h2><p>Warranty terms have not been confirmed. Update this page before enabling sales.</p></section>`;
const privacyPage = () => `${pageHeading("Privacy")}<section class="section text-page"><div class="policy-warning"><strong>Privacy policy pending review.</strong> Complete and publish an accurate privacy policy before accepting live orders.</div><p>Checkout collects order and shipping information to process purchases. Payment details are collected by Stripe. For questions, ${discordLink()}.</p></section>`;
const checkoutResultPage = (success) => `<section class="empty-state page-empty"><p class="eyebrow">SECURE CHECKOUT</p><h1>${success ? "Checking your order" : "Checkout cancelled"}</h1><p>${success ? "Payment confirmation is pending." : "No order was confirmed. Your cart is still available."}</p><a class="button button-primary" href="${success ? "#/shop" : "#/cart"}">${success ? "Continue shopping" : "Return to cart"}</a></section>`;

async function showOrderResult(confirmation, credential) {
  try {
    const response = await fetch(confirmation ? "/api/order/confirmation" : "/api/order/status", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(confirmation ? { sessionId: credential } : { token: credential })
    });
    const result = await response.json();
    if (!response.ok || !result.confirmed) throw new Error("Payment confirmation is pending. Please check again shortly.");
    if (confirmation && route().page !== "checkout" || !confirmation && route().page !== "order") return;
    const order = result.order;
    if (confirmation && !localStorage.getItem(`confirmed:${credential}`)) {
      const purchased = new Map(order.items.map(item => [item.product_id, item.quantity]));
      saveCart(getCart().map(item => ({ ...item, quantity: item.quantity - (purchased.get(item.id) || 0) })).filter(item => item.quantity > 0));
      localStorage.setItem(`confirmed:${credential}`, "1");
    }
    const itemRows = order.items.map(item => `<li>${escapeHTML(item.product_name)} × ${item.quantity} — ${money(item.line_total_cents / 100, "USD")}</li>`).join("");
    const tracking = order.trackingUrl ? `<p><a href="${escapeHTML(order.trackingUrl)}" target="_blank" rel="noopener noreferrer">Track shipment</a></p>` : "";
    const link = result.token ? `<p><a href="#/order/${encodeURIComponent(result.token)}">Save your private order-status link</a></p>` : "";
    app.innerHTML = `<section class="section text-page"><p class="eyebrow">YAGA CIRCUITS</p><h1>${confirmation ? "Payment confirmed" : "Order status"}</h1><p>Order ${escapeHTML(order.orderNumber)}</p><ul>${itemRows}</ul><p>Subtotal: ${money(order.subtotalCents / 100, "USD")}<br>Shipping: ${money(order.shippingCents / 100, "USD")}<br>Tax: ${money(order.taxCents / 100, "USD")}<br><strong>Total: ${money(order.totalCents / 100, "USD")}</strong></p><p>Payment: ${escapeHTML(order.paymentStatus)}<br>Fulfillment: ${escapeHTML(order.fulfillmentStatus)}</p>${order.carrier ? `<p>Carrier: ${escapeHTML(order.carrier)}<br>Tracking: ${escapeHTML(order.trackingNumber)}</p>` : ""}${tracking}${link}<p>Questions? ${discordLink()}.</p></section>`;
  } catch {
    if ((confirmation && route().page === "checkout") || (!confirmation && route().page === "order")) app.innerHTML = `<section class="empty-state page-empty"><h1>${confirmation ? "Confirmation pending" : "Order unavailable"}</h1><p>Please try again or ${discordLink()}.</p></section>`;
  }
}

const render = () => {
  if (!app) return;
  const { page, id } = route();
  let content = homePage();
  let title = "Home";
  switch (page) {
    case "shop": content = shopPage(); title = "Shop"; break;
    case "product": content = productPage(id); title = products.find((product) => product.id === id)?.name || "Product"; break;
    case "cart": content = cartPage(); title = "Cart"; break;
    case "support":
    case "contact": content = supportPage(); title = "Support"; break;
    case "shipping": content = shippingPage(); title = "Shipping & Returns"; break;
    case "privacy": content = privacyPage(); title = "Privacy"; break;
    case "checkout": content = checkoutResultPage(id === "success"); title = "Checkout"; break;
    case "order": content = checkoutResultPage(true); title = "Order status"; break;
  }
  app.innerHTML = content;
  document.title = `${title} — Yaga Circuits`;
  const headerSearch = document.querySelector("#header-search-input");
  if (headerSearch) headerSearch.value = currentQuery;
  updateCartCount();
  bindPageControls();
  if (page === "checkout" && id === "success") showOrderResult(true, new URLSearchParams(location.hash.split("?")[1] || "").get("session_id"));
  if (page === "order" && id) showOrderResult(false, id);
  document.querySelector("#primary-nav")?.classList.remove("nav-open");
  document.querySelector(".menu-toggle")?.setAttribute("aria-expanded", "false");
};

const addToCart = (id, quantity = 1) => {
  const product = products.find((item) => item.id === id);
  if (!product || isUnavailable(product)) return;
  const cart = getCart();
  const existing = cart.find((item) => item.id === id);
  const limit = stockLimit(product);
  const nextQuantity = limit === null ? (existing?.quantity || 0) + quantity : Math.min(limit, (existing?.quantity || 0) + quantity);
  if (existing) existing.quantity = nextQuantity;
  else cart.push({ id, quantity: nextQuantity });
  saveCart(cart);
};

const changeCart = (id, action) => {
  const product = products.find((item) => item.id === id);
  const cart = getCart();
  const item = cart.find((entry) => entry.id === id);
  if (!item) return;
  if (action === "remove" || !product || isUnavailable(product) || (action === "decrease" && item.quantity <= 1)) {
    saveCart(cart.filter((entry) => entry.id !== id));
  } else {
    const limit = stockLimit(product);
    item.quantity = action === "increase"
      ? (limit === null ? item.quantity + 1 : Math.min(limit, item.quantity + 1))
      : item.quantity - 1;
    saveCart(cart);
  }
  render();
};

const bindPageControls = () => {
  document.querySelectorAll("[data-category]").forEach((button) => button.addEventListener("click", () => {
    currentCategory = button.dataset.category;
    render();
  }));
  document.querySelector("#product-search")?.addEventListener("input", (event) => {
    const selection = event.target.selectionStart;
    currentQuery = event.target.value;
    render();
    const input = document.querySelector("#product-search");
    input.focus();
    input.setSelectionRange(selection, selection);
  });
  document.querySelector("#product-sort")?.addEventListener("change", (event) => {
    currentSort = event.target.value;
    render();
  });
  document.querySelector("#in-stock-only")?.addEventListener("change", (event) => {
    inStockOnly = event.target.checked;
    render();
  });
  document.querySelector("[data-add]")?.addEventListener("click", (event) => {
    const input = document.querySelector("#product-quantity");
    const max = input.max ? Number(input.max) : Infinity;
    const quantity = Math.min(max, Math.max(1, Number(input.value) || 1));
    input.value = String(quantity);
    addToCart(event.currentTarget.dataset.add, quantity);
    event.currentTarget.textContent = "Added to cart";
  });
  document.querySelectorAll("[data-quantity]").forEach((button) => button.addEventListener("click", () => {
    const input = document.querySelector("#product-quantity");
    const max = input.max ? Number(input.max) : Infinity;
    input.value = Math.max(1, Math.min(max, Number(input.value) + Number(button.dataset.quantity)));
  }));
  document.querySelectorAll("[data-cart-action]").forEach((button) => button.addEventListener("click", () => changeCart(button.dataset.id, button.dataset.cartAction)));
  document.querySelector(".checkout-button")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = "Connecting to secure checkout…";
    try {
      const response = await fetch(CHECKOUT_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ items: getCart().map(({ id, quantity }) => ({ id, quantity })) })
      });
      const result = await response.json();
      if (!response.ok || typeof result.url !== "string") throw new Error(result.error || "Checkout is unavailable.");
      const checkout = new URL(result.url);
      if (checkout.protocol !== "https:" || !(checkout.hostname === "stripe.com" || checkout.hostname.endsWith(".stripe.com"))) throw new Error("Checkout returned an invalid destination.");
      location.assign(checkout.href);
    } catch (error) {
      const notice = document.querySelector(".checkout-unavailable");
      if (notice) notice.textContent = error.message || "Checkout could not be started. Please try again.";
      button.disabled = false;
      button.textContent = "Continue to secure checkout";
    }
  });
  document.querySelectorAll("[data-gallery-index]").forEach((button) => button.addEventListener("click", () => {
    const image = productImages(products.find((item) => item.id === route().id))[Number(button.dataset.galleryIndex)];
    const mainImage = document.querySelector(".main-product-image");
    if (image && mainImage) {
      mainImage.src = image.src;
      mainImage.alt = image.alt;
      document.querySelectorAll("[data-gallery-index]").forEach((thumbnail) => {
        const active = thumbnail === button;
        thumbnail.classList.toggle("is-active", active);
        thumbnail.setAttribute("aria-pressed", String(active));
      });
    }
  }));
  document.querySelectorAll('[role="tab"]').forEach((tab) => tab.addEventListener("click", () => {
    document.querySelectorAll('[role="tab"]').forEach((item) => {
      const selected = item === tab;
      item.setAttribute("aria-selected", String(selected));
      item.tabIndex = selected ? 0 : -1;
      document.getElementById(item.getAttribute("aria-controls")).hidden = !selected;
    });
  }));
  document.querySelectorAll(".product-visual img, .detail-visual img, .cart-thumb img").forEach((image) => {
    image.addEventListener("error", () => { image.hidden = true; });
  });
};

document.querySelector(".menu-toggle")?.addEventListener("click", (event) => {
  const nav = document.querySelector("#primary-nav");
  const open = nav.classList.toggle("nav-open");
  event.currentTarget.setAttribute("aria-expanded", String(open));
});

document.querySelector("#header-search")?.addEventListener("submit", (event) => {
  event.preventDefault();
  currentQuery = document.querySelector("#header-search-input").value.trim();
  if (route().page === "shop") render();
  else location.hash = "#/shop";
});

document.querySelector("#year").textContent = String(new Date().getFullYear());
window.addEventListener("hashchange", render);

fetch("/api/public-settings", { cache: "no-store" }).then(response => response.ok ? response.json() : null).then(settings => {
  if (!settings?.supportUrl) return;
  try {
    const url = new URL(settings.supportUrl);
    if (url.protocol !== "https:" || !["discord.gg", "discord.com"].includes(url.hostname) || url.username || url.password) return;
    DISCORD_URL = url.href;
    document.querySelectorAll("[data-support-link]").forEach(link => { link.href = DISCORD_URL; });
    if (products.length) render();
  } catch { /* Keep the default support link. */ }
}).catch(() => {});

fetch("/api/products", { cache: "no-store" }).then((response) => {
  if (!response.ok) throw new Error(`Unable to load product data (${response.status})`);
  return response.json();
}).then((data) => {
  if (!data || !Array.isArray(data.products)) throw new Error("Product data must contain a product list");
  const identifiers = new Set();
  for (const product of data.products) {
    if (!product || typeof product !== "object" || typeof product.id !== "string" || !product.id.trim()
      || typeof product.name !== "string" || !product.name.trim() || identifiers.has(product.id)) {
      throw new Error("Each product must have a unique ID and a name");
    }
    identifiers.add(product.id);
  }
  products = data.products.map((product) => {
    if (typeof product.price === "string") {
      const match = product.price.trim().match(/^\$?(\d+)(?:\.(\d{1,2}))?$/);
      if (match) product.price = Number(match[1]) + Number((match[2] || "").padEnd(2, "0")) / 100;
    }
    if (!Number.isInteger(product.stockQuantity) && typeof product.availability === "string") {
      const stock = product.availability.match(/^(\d+)\s+(?:left|in stock)/i);
      if (stock) product.stockQuantity = Number(stock[1]);
    }
    return product;
  });
  render();
}).catch((error) => {
  console.error("Unable to render the storefront:", error);
  app.innerHTML = `<section class="empty-state page-empty"><h1>Product information is unavailable</h1><p>Please try again shortly.</p></section>`;
});
