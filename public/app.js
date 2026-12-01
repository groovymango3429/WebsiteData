const CART_KEY = "yaga-circuits-cart";
const CHECKOUT_URL = "";

const app = document.querySelector("#app");
let products = [];
let currentCategory = "All";
let currentQuery = "";

const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[character]);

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

const money = (price, currency = "USD") => new Intl.NumberFormat("en-US", {
  style: "currency", currency
}).format(price);

const route = () => {
  let path;
  try {
    path = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
  } catch {
    path = "";
  }
  const parts = path.split("/");
  return { page: parts[0] || "home", id: parts[1] || "" };
};

const stockLabel = (product) => {
  if (product.stock <= 0) return { text: "Out of stock", className: "stock-out" };
  if (product.stock <= 4) return { text: `Only ${product.stock} left`, className: "stock-low" };
  return { text: product.availability || "In stock", className: "stock-in" };
};

const productCard = (product) => {
  const stock = stockLabel(product);
  return `<article class="product-card">
    <a class="product-visual" href="#/product/${encodeURIComponent(product.id)}">
      <img src="${escapeHTML(product.image)}" alt="${escapeHTML(product.imageAlt)}" loading="lazy">
      <span class="visual-index">${escapeHTML(product.category)}</span>
    </a>
    <div class="product-card-info">
      <div><p class="product-category">${escapeHTML(product.category)}</p>
        <h3><a href="#/product/${encodeURIComponent(product.id)}">${escapeHTML(product.name)}</a></h3>
        <p class="product-short">${escapeHTML(product.shortDescription)}</p></div>
      <div class="product-card-bottom"><span class="price">${money(product.price, product.currency)}</span>
        <span class="stock ${stock.className}">${stock.text}</span></div>
    </div>
  </article>`;
};

const homePage = () => {
  const featured = products.slice(0, 3);
  return `<section class="hero">
    <div class="hero-copy"><span class="eyebrow"><span class="eyebrow-line"></span> INDEPENDENT ELECTRONICS</span>
      <h1>Built for the<br><em>curious.</em></h1>
      <p class="hero-lede">Thoughtfully engineered electronics for makers, engineers, and ideas still taking shape.</p>
      <div class="hero-actions"><a class="button button-blue" href="#/shop">Shop hardware <span aria-hidden="true">↗</span></a>
        <a class="text-link" href="#/about">Meet Yaga Circuits <span aria-hidden="true">→</span></a></div>
      <div class="hero-caption"><span class="status-dot"></span> SMALL-BATCH · PURPOSE-BUILT · INDEPENDENT</div>
    </div>
    <div class="hero-art" aria-label="Abstract circuit-board illustration">
      <div class="hero-grid"></div><div class="orbit orbit-one"></div><div class="orbit orbit-two"></div>
      <div class="hero-chip"><span>YC</span><small>ENGINEERED<br>TO EXPLORE</small></div>
      <span class="art-label label-one">SIGNAL / 001</span><span class="art-label label-two">3V3&nbsp; · &nbsp;GND</span>
      <span class="art-cross cross-one">+</span><span class="art-cross cross-two">+</span>
    </div>
  </section>
  <section class="section featured-section">
    <div class="section-heading"><div><span class="eyebrow">THE WORKBENCH</span><h2>Selected hardware</h2></div>
      <a class="text-link" href="#/shop">View all products <span aria-hidden="true">→</span></a></div>
    <div class="product-grid">${featured.map(productCard).join("")}</div>
  </section>
  <section class="intro-band"><div class="intro-mark" aria-hidden="true">Y<span>.</span>C</div>
    <div><span class="eyebrow">ENGINEERING, MADE TANGIBLE</span><h2>Good ideas deserve<br>good hardware.</h2></div>
    <div class="intro-copy"><p>Yaga Circuits is an independent electronics and embedded systems company. We make practical tools that bring ambitious ideas from the workbench into the world.</p>
      <a class="text-link" href="#/about">More about us <span aria-hidden="true">→</span></a></div>
  </section>
  <section class="closing-cta"><span class="eyebrow">YOUR NEXT PROJECT STARTS HERE</span><h2>Make something<br><em>matter.</em></h2>
    <a class="button button-light" href="#/shop">Explore the shop <span aria-hidden="true">↗</span></a></section>`;
};

const shopPage = () => {
  const categories = ["All", ...new Set(products.map((product) => product.category))];
  const filtered = products.filter((product) => (currentCategory === "All" || product.category === currentCategory)
    && `${product.name} ${product.category} ${product.shortDescription}`.toLowerCase().includes(currentQuery.toLowerCase()));
  return `<section class="page-hero page-hero-compact"><div class="page-hero-inner"><span class="eyebrow">THE YAGA CIRCUITS SHOP</span>
    <h1>Hardware for<br><em>what’s next.</em></h1><p>Considered components and tools for the people who make things work.</p></div></section>
    <section class="section shop-section"><div class="shop-toolbar">
      <div class="category-filters" aria-label="Product categories">${categories.map((category) => `<button class="filter-chip ${currentCategory === category ? "is-active" : ""}" type="button" data-category="${escapeHTML(category)}" aria-pressed="${currentCategory === category}">${escapeHTML(category)}</button>`).join("")}</div>
      <label class="search-field"><span class="sr-only">Search products</span><input id="product-search" type="search" placeholder="Find a product" value="${escapeHTML(currentQuery)}"><span aria-hidden="true">⌕</span></label>
    </div><p class="results-count">${filtered.length} ${filtered.length === 1 ? "product" : "products"}</p>
    ${filtered.length ? `<div class="product-grid">${filtered.map(productCard).join("")}</div>` : `<div class="empty-state"><h2>No matches just yet.</h2><p>Try a different search or category.</p></div>`}
    <p class="placeholder-note"><span class="status-dot"></span> Product details and imagery are placeholders pending final product information.</p></section>`;
};

const productPage = (id) => {
  const product = products.find((item) => item.id === id);
  if (!product) return `<section class="empty-state page-empty"><span class="eyebrow">PRODUCT NOT FOUND</span><h1>This circuit isn’t on the board.</h1><a class="button button-blue" href="#/shop">Back to the shop</a></section>`;
  const stock = stockLabel(product);
  const specs = product.specifications.map((spec) => `<div class="spec-row"><dt>${escapeHTML(spec.label)}</dt><dd>${escapeHTML(spec.value)}</dd></div>`).join("");
  return `<div class="breadcrumb"><a href="#/">Home</a><span>/</span><a href="#/shop">Shop</a><span>/</span><span>${escapeHTML(product.name)}</span></div>
    <section class="product-detail section">
      <div class="detail-visual"><img src="${escapeHTML(product.image)}" alt="${escapeHTML(product.imageAlt)}"><span class="detail-image-caption">YAGA CIRCUITS / PRODUCT STUDY</span></div>
      <div class="detail-info"><p class="product-category">${escapeHTML(product.category)}</p><h1>${escapeHTML(product.name)}</h1>
        <p class="detail-description">${escapeHTML(product.description)}</p><div class="detail-price">${money(product.price, product.currency)}</div>
        <p class="stock ${stock.className}"><span class="status-dot"></span>${stock.text} <span class="availability-note">· Ships when available</span></p>
        <div class="purchase-controls"><label for="product-quantity">Quantity</label><div class="quantity-control"><button type="button" data-quantity="-1" aria-label="Decrease quantity">−</button><input id="product-quantity" type="number" min="1" max="${Math.max(1, product.stock)}" value="1" aria-label="Quantity"><button type="button" data-quantity="1" aria-label="Increase quantity">+</button></div>
        <button class="button button-blue add-to-cart" type="button" data-add="${escapeHTML(product.id)}" ${product.stock <= 0 ? "disabled" : ""}>${product.stock > 0 ? "Add to cart" : "Out of stock"} <span aria-hidden="true">→</span></button>
        ${hostedCheckoutUrl(product.paymentLink) ? `<a class="button button-outline buy-now" href="${escapeHTML(hostedCheckoutUrl(product.paymentLink))}" target="_blank" rel="noopener noreferrer">Buy now securely ↗</a>` : `<p class="checkout-unavailable">Online checkout is not yet configured. Contact us for ordering information.</p>`}
        </div><div class="specifications"><h2>Technical details</h2><dl>${specs}</dl></div>
      </div>
    </section><section class="section related-section"><div class="section-heading"><div><span class="eyebrow">KEEP EXPLORING</span><h2>More from the workbench</h2></div><a class="text-link" href="#/shop">All products →</a></div>
      <div class="product-grid">${products.filter((item) => item.id !== product.id).slice(0, 3).map(productCard).join("")}</div></section>`;
};

const cartPage = () => {
  const cart = getCart();
  const entries = cart.map((item) => ({ ...item, product: products.find((product) => product.id === item.id) })).filter((item) => item.product);
  const total = entries.reduce((sum, item) => sum + item.product.price * item.quantity, 0);
  if (!entries.length) return `<section class="empty-state page-empty"><span class="eyebrow">YOUR CART</span><h1>A little room for an idea.</h1><p>Your cart is currently empty.</p><a class="button button-blue" href="#/shop">Explore the shop <span aria-hidden="true">→</span></a></section>`;
  return `<section class="section cart-section"><span class="eyebrow">YOUR SELECTION</span><h1>Your cart<span class="title-period">.</span></h1>
    <div class="cart-layout"><div class="cart-items">${entries.map(({ product, quantity }) => `<article class="cart-item">
      <a class="cart-thumb" href="#/product/${encodeURIComponent(product.id)}"><img src="${escapeHTML(product.image)}" alt=""></a>
      <div class="cart-product"><p class="product-category">${escapeHTML(product.category)}</p><h2><a href="#/product/${encodeURIComponent(product.id)}">${escapeHTML(product.name)}</a></h2><span>${money(product.price, product.currency)} each</span></div>
      <div class="cart-item-actions"><div class="quantity-control"><button type="button" data-cart-action="decrease" data-id="${escapeHTML(product.id)}" aria-label="Decrease ${escapeHTML(product.name)} quantity">−</button><span>${quantity}</span><button type="button" data-cart-action="increase" data-id="${escapeHTML(product.id)}" aria-label="Increase ${escapeHTML(product.name)} quantity" ${quantity >= product.stock ? "disabled" : ""}>+</button></div>
        <strong>${money(product.price * quantity, product.currency)}</strong><button class="remove-link" type="button" data-cart-action="remove" data-id="${escapeHTML(product.id)}">Remove</button></div>
    </article>`).join("")}</div>
    <aside class="cart-summary"><span class="eyebrow">ORDER SUMMARY</span><div class="summary-row"><span>Subtotal</span><strong>${money(total)}</strong></div><p>Shipping and any applicable taxes are calculated by the secure checkout provider.</p>
      ${hostedCheckoutUrl(CHECKOUT_URL) ? `<a class="button button-blue checkout-button" href="${escapeHTML(hostedCheckoutUrl(CHECKOUT_URL))}" target="_blank" rel="noopener noreferrer">Continue to secure checkout ↗</a>` : `<button class="button button-disabled checkout-button" type="button" disabled>Checkout unavailable</button><p class="checkout-unavailable">Secure checkout is not configured yet. No payment information is collected here.</p>`}
      <a class="text-link" href="#/shop">Continue shopping <span aria-hidden="true">→</span></a></aside></div>
    <p class="cart-notice">Your cart is saved on this device. Product availability may change before checkout.</p></section>`;
};

const contentPage = (title, eyebrow, content, extraClass = "") => `<section class="page-hero page-hero-compact"><div class="page-hero-inner"><span class="eyebrow">${eyebrow}</span><h1>${title}</h1></div></section><section class="section text-page ${extraClass}">${content}</section>`;

const pages = {
  about: () => contentPage("Independent by<br><em>design.</em>", "ABOUT YAGA CIRCUITS", `<p class="text-lead">Yaga Circuits is an independent electronics and embedded systems company built around a simple idea: thoughtful engineering should be accessible to the people putting it to work.</p><div class="text-columns"><div><h2>Made for makers</h2><p>From the first sketch to the final prototype, we believe useful hardware begins with curiosity. Our focus is practical electronics, embedded systems, and tools that make experimentation feel possible.</p></div><div><h2>Small, intentional, independent</h2><p>We are building Yaga Circuits one considered product at a time. This is a placeholder introduction—replace it with your company story, location, and team details before publication.</p></div></div><a class="button button-blue" href="#/shop">Explore our products <span aria-hidden="true">→</span></a>`, "text-page-about"),
  contact: () => contentPage("Let’s make<br><em>contact.</em>", "GET IN TOUCH", `<p class="text-lead">Questions about a product, a project, or working together? We’d be glad to hear from you.</p><div class="contact-grid"><a class="contact-card" href="mailto:hello@yagacircuits.com"><span class="eyebrow">BUSINESS EMAIL</span><strong>hello@yagacircuits.com</strong><span>For product and business enquiries →</span></a><div class="contact-card"><span class="eyebrow">DISCORD</span><strong>Community coming soon</strong><span>Discord invite link to be added.</span></div></div><p class="placeholder-note">Contact details are placeholders. Confirm that these addresses and links are active before publication.</p>`, "text-page-contact"),
  shipping: () => contentPage("Shipping &amp;<br><em>returns.</em>", "CUSTOMER INFORMATION", `<div class="policy-warning"><strong>Draft policy — review before publication.</strong> Update all delivery windows, regions, costs, and legal requirements to match your operations.</div><h2>Shipping</h2><p>Orders will be prepared and dispatched from [business location]. Estimated processing time: [insert timeframe]. Delivery estimates, available destinations, shipping methods, and rates will be confirmed at checkout.</p><h2>Returns and refunds</h2><p>Contact <a href="mailto:hello@yagacircuits.com">hello@yagacircuits.com</a> within [number] days of delivery to request a return. Items must meet the conditions described here: [insert return condition]. Approved refunds will be issued to the original payment method by the payment provider.</p><h2>Damaged or incorrect items</h2><p>Please contact us with your order details and photographs within [number] days so we can review the issue. Replace this draft with a complete policy that complies with the laws in every market where you sell.</p>`),
  privacy: () => contentPage("Privacy<br><em>policy.</em>", "LEGAL INFORMATION", `<div class="policy-warning"><strong>Placeholder — legal review required before publication.</strong> This page is not legal advice.</div><p>Last updated: [insert date]</p><h2>Information we collect</h2><p>Describe the personal information collected through this website, any order process, and customer support. This static site does not request or store card details. If an external payment provider is used, explain what information that provider processes and link to its privacy policy.</p><h2>How information is used</h2><p>Describe how customer information is used, the lawful basis where applicable, retention periods, and how users can exercise their privacy rights.</p><h2>Cookies and local storage</h2><p>This website uses browser local storage to remember shopping cart contents on the visitor’s device. Explain any additional analytics, cookies, or tracking used before enabling them.</p><h2>Contact</h2><p>For privacy enquiries, contact <a href="mailto:hello@yagacircuits.com">hello@yagacircuits.com</a>. Obtain jurisdiction-specific legal review and complete every placeholder before publishing.</p>`),
  terms: () => contentPage("Terms of<br><em>service.</em>", "LEGAL INFORMATION", `<div class="policy-warning"><strong>Placeholder — legal review required before publication.</strong> This page is not legal advice.</div><p>Last updated: [insert date]</p><h2>Using this website</h2><p>Set out the terms that apply to website visitors, including acceptable use, intellectual property, and any limits on product information.</p><h2>Products and orders</h2><p>Explain how product descriptions, availability, pricing, order acceptance, cancellations, and external payment processing work. Do not treat an order as accepted until your actual order flow supports that statement.</p><h2>Warranty and liability</h2><p>Insert accurate warranty, consumer rights, and limitation terms reviewed for the jurisdictions where you operate. Nothing here should limit rights that cannot legally be excluded.</p><h2>Contact</h2><p>For questions, contact <a href="mailto:hello@yagacircuits.com">hello@yagacircuits.com</a>. Have a qualified legal professional review and complete this page before publication.</p>`)
};

const render = () => {
  if (!app || !products.length) return;
  const { page, id } = route();
  let content = homePage();
  let title = "Thoughtfully engineered electronics";
  switch (page) {
    case "shop":
      content = shopPage();
      title = "Shop";
      break;
    case "product": {
      const product = products.find((item) => item.id === id);
      content = productPage(id);
      title = product?.name || "Product";
      break;
    }
    case "cart":
      content = cartPage();
      title = "Your Cart";
      break;
    case "about":
      content = pages.about();
      title = "About";
      break;
    case "contact":
      content = pages.contact();
      title = "Contact";
      break;
    case "shipping":
      content = pages.shipping();
      title = "Shipping & Returns";
      break;
    case "privacy":
      content = pages.privacy();
      title = "Privacy Policy";
      break;
    case "terms":
      content = pages.terms();
      title = "Terms of Service";
      break;
  }
  app.innerHTML = content;
  document.title = `${title} — Yaga Circuits`;
  updateCartCount();
  bindPageControls();
  document.querySelector("#primary-nav")?.classList.remove("nav-open");
  document.querySelector(".menu-toggle")?.setAttribute("aria-expanded", "false");
};

const addToCart = (id, quantity = 1) => {
  const product = products.find((item) => item.id === id);
  if (!product || product.stock <= 0) return;
  const cart = getCart();
  const existing = cart.find((item) => item.id === id);
  const nextQuantity = Math.min(product.stock, (existing?.quantity || 0) + quantity);
  if (existing) existing.quantity = nextQuantity;
  else cart.push({ id, quantity: nextQuantity });
  saveCart(cart);
};

const changeCart = (id, action) => {
  const product = products.find((item) => item.id === id);
  const cart = getCart();
  const item = cart.find((entry) => entry.id === id);
  if (!item) return;
  if (action === "remove" || (action === "decrease" && item.quantity <= 1) || product?.stock <= 0) {
    saveCart(cart.filter((entry) => entry.id !== id));
  } else {
    item.quantity = action === "increase" ? Math.min(product.stock, item.quantity + 1) : item.quantity - 1;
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
  document.querySelector("[data-add]")?.addEventListener("click", (event) => {
    const quantity = Math.max(1, Number(document.querySelector("#product-quantity")?.value) || 1);
    addToCart(event.currentTarget.dataset.add, quantity);
    event.currentTarget.innerHTML = "Added to cart <span aria-hidden=\"true\">✓</span>";
    event.currentTarget.setAttribute("aria-live", "polite");
  });
  document.querySelectorAll("[data-quantity]").forEach((button) => button.addEventListener("click", () => {
    const input = document.querySelector("#product-quantity");
    input.value = Math.max(1, Math.min(Number(input.max), Number(input.value) + Number(button.dataset.quantity)));
  }));
  document.querySelectorAll("[data-cart-action]").forEach((button) => button.addEventListener("click", () => changeCart(button.dataset.id, button.dataset.cartAction)));
};

document.querySelector(".menu-toggle")?.addEventListener("click", (event) => {
  const nav = document.querySelector("#primary-nav");
  const open = nav.classList.toggle("nav-open");
  event.currentTarget.setAttribute("aria-expanded", String(open));
});

document.querySelector("#year").textContent = String(new Date().getFullYear());
window.addEventListener("hashchange", render);

fetch("/products.json").then((response) => {
  if (!response.ok) throw new Error("Unable to load product data");
  return response.json();
}).then((data) => {
  if (!Array.isArray(data)) throw new Error("Product data must be a list");
  products = data;
  render();
}).catch(() => {
  app.innerHTML = `<section class="empty-state page-empty"><span class="eyebrow">YAGA CIRCUITS</span><h1>We’re making a few adjustments.</h1><p>Product information could not be loaded. Please try again shortly.</p></section>`;
});
