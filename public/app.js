const CART_KEY = "yaga-circuits-cart";
const CHECKOUT_URL = "";
const DISCORD_URL = "https://discord.gg/Nfr3SYRqF";

const app = document.querySelector("#app");
let products = [];
let currentCategory = "All";
let currentQuery = "";
let currentSort = "featured";
let inStockOnly = false;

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

const productImages = (product) => {
  const images = Array.isArray(product.images) ? product.images : [];
  const normalized = images.map((image) => typeof image === "string"
    ? { src: image, alt: product.imageAlt || product.name }
    : image && image.src ? { src: image.src, alt: image.alt || product.imageAlt || product.name } : null).filter(Boolean);
  return normalized.length ? normalized : [{ src: product.image, alt: product.imageAlt || product.name }];
};

const productCard = (product) => {
  const stock = stockLabel(product);
  const image = productImages(product)[0];
  return `<article class="product-card">
    <a class="product-visual" href="#/product/${encodeURIComponent(product.id)}">
      <img src="${escapeHTML(image.src)}" alt="${escapeHTML(image.alt)}" loading="lazy">
    </a>
    <div class="product-card-info">
      <p class="product-category">${escapeHTML(product.category)}</p>
      <h3><a href="#/product/${encodeURIComponent(product.id)}">${escapeHTML(product.name)}</a></h3>
      <div class="product-card-bottom"><span class="price">${money(product.price, product.currency)}</span>
        <span class="stock ${stock.className}">${stock.text}</span></div>
    </div>
  </article>`;
};

const discordBlock = (heading = "Need a hand?") => `<section class="support-callout">
  <div><h2>${heading}</h2><p>Get product help and connect with the Yaga Circuits community.</p></div>
  <a class="button button-primary" href="${DISCORD_URL}" target="_blank" rel="noopener noreferrer">Visit our Discord</a>
</section>`;

const homePage = () => `<section class="home-intro">
    <p class="eyebrow">YAGA CIRCUITS</p>
    <h1>Practical electronics for curious makers.</h1>
    <p>Independent electronics and embedded systems for projects, prototypes, and learning.</p>
    <a class="button button-primary" href="#/shop">Shop products</a>
  </section>
  <section class="section featured-section">
    <div class="section-heading"><div><p class="eyebrow">FROM OUR CATALOG</p><h2>Featured products</h2></div>
      <a class="text-link" href="#/shop">View all products →</a></div>
    <div class="product-grid">${products.slice(0, 3).map(productCard).join("")}</div>
  </section>
  <section class="company-intro section">
    <p class="eyebrow">ABOUT YAGA CIRCUITS</p>
    <h2>Useful tools for real projects.</h2>
    <p>We are an independent electronics and embedded systems company focused on practical hardware and thoughtful design.</p>
    <a class="text-link" href="#/documentation">Browse documentation →</a>
  </section>
  ${discordBlock("Support from people who build.")}`;

const shopPage = () => {
  const categories = ["All", ...new Set(products.map((product) => product.category))];
  let filtered = products.filter((product) => (currentCategory === "All" || product.category === currentCategory)
    && (!inStockOnly || product.stock > 0)
    && `${product.name} ${product.category} ${product.shortDescription}`.toLowerCase().includes(currentQuery.toLowerCase()));
  if (currentSort === "price-asc") filtered = filtered.slice().sort((a, b) => a.price - b.price);
  if (currentSort === "price-desc") filtered = filtered.slice().sort((a, b) => b.price - a.price);
  if (currentSort === "newest") filtered = filtered.slice().sort((a, b) => {
    const dateA = Date.parse(a.dateAdded || "");
    const dateB = Date.parse(b.dateAdded || "");
    return (Number.isNaN(dateB) ? 0 : dateB) - (Number.isNaN(dateA) ? 0 : dateA);
  });
  return `<section class="page-heading"><p class="eyebrow">YAGA CIRCUITS</p><h1>Shop</h1><p>Browse our current electronics and components.</p></section>
    <section class="section shop-section">
      <div class="shop-toolbar">
        <div class="category-filters" aria-label="Product categories">${categories.map((category) => `<button class="filter-chip ${currentCategory === category ? "is-active" : ""}" type="button" data-category="${escapeHTML(category)}" aria-pressed="${currentCategory === category}">${escapeHTML(category)}</button>`).join("")}</div>
        <label class="shop-search"><span class="sr-only">Search products</span><input id="product-search" type="search" placeholder="Search products" value="${escapeHTML(currentQuery)}"></label>
      </div>
      <div class="shop-options">
        <label class="stock-filter"><input type="checkbox" id="in-stock-only" ${inStockOnly ? "checked" : ""}> In stock</label>
        <label class="sort-control">Sort by <select id="product-sort">
          <option value="featured" ${currentSort === "featured" ? "selected" : ""}>Featured</option>
          <option value="newest" ${currentSort === "newest" ? "selected" : ""}>Newest</option>
          <option value="price-asc" ${currentSort === "price-asc" ? "selected" : ""}>Price: low to high</option>
          <option value="price-desc" ${currentSort === "price-desc" ? "selected" : ""}>Price: high to low</option>
        </select></label>
        <span class="results-count">${filtered.length} ${filtered.length === 1 ? "product" : "products"}</span>
      </div>
      ${filtered.length ? `<div class="product-grid">${filtered.map(productCard).join("")}</div>` : `<div class="empty-state"><h2>No products found</h2><p>Try another search or category.</p></div>`}
    </section>`;
};

const specRows = (specifications = []) => specifications.length
  ? specifications.map((spec) => `<div class="spec-row"><dt>${escapeHTML(spec.label)}</dt><dd>${escapeHTML(spec.value)}</dd></div>`).join("")
  : `<div class="spec-row"><dt>Technical specifications</dt><dd>Not provided</dd></div>`;

const productPage = (id) => {
  const product = products.find((item) => item.id === id);
  if (!product) return `<section class="empty-state page-empty"><h1>Product not found</h1><a class="button button-primary" href="#/shop">Back to the shop</a></section>`;
  const stock = stockLabel(product);
  const images = productImages(product);
  const initialImage = images[0];
  const documentationLinks = Array.isArray(product.documentation) ? product.documentation : [];
  const tutorials = Array.isArray(product.tutorials) ? product.tutorials : [];
  const otherProducts = products.filter((item) => item.id !== product.id).slice(0, 3);
  return `<div class="breadcrumb"><a href="#/">Home</a><span>/</span><a href="#/shop">Shop</a><span>/</span><span>${escapeHTML(product.name)}</span></div>
    <section class="product-detail section">
      <div class="detail-visual">
        <img class="main-product-image" src="${escapeHTML(initialImage.src)}" alt="${escapeHTML(initialImage.alt)}">
        ${images.length > 1 ? `<div class="image-thumbnails" aria-label="Product images">${images.map((image, index) => `<button type="button" class="image-thumbnail ${index === 0 ? "is-active" : ""}" data-gallery-index="${index}" aria-label="Show product image ${index + 1}" aria-pressed="${index === 0}"><img src="${escapeHTML(image.src)}" alt=""></button>`).join("")}</div>` : ""}
      </div>
      <div class="detail-info">
        <p class="product-category">${escapeHTML(product.category)}</p><h1>${escapeHTML(product.name)}</h1>
        <p class="detail-price">${money(product.price, product.currency)}</p>
        <p class="detail-description">${escapeHTML(product.description)}</p>
        <p class="stock ${stock.className}">${stock.text}</p>
        <div class="purchase-controls">
          <label for="product-quantity">Quantity</label>
          <div class="quantity-control"><button type="button" data-quantity="-1" aria-label="Decrease quantity">−</button><input id="product-quantity" type="number" min="1" max="${Math.max(1, product.stock)}" value="1" aria-label="Quantity"><button type="button" data-quantity="1" aria-label="Increase quantity">+</button></div>
          <button class="button button-primary add-to-cart" type="button" data-add="${escapeHTML(product.id)}" ${product.stock <= 0 ? "disabled" : ""}>${product.stock > 0 ? "Add to cart" : "Out of stock"}</button>
          ${hostedCheckoutUrl(product.paymentLink) ? `<a class="button button-outline buy-now" href="${escapeHTML(hostedCheckoutUrl(product.paymentLink))}" target="_blank" rel="noopener noreferrer">Buy now securely</a>` : `<p class="checkout-unavailable">Online checkout is not configured. No payment information is collected here.</p>`}
        </div>
        <dl class="product-meta">
          <div class="spec-row"><dt>SKU</dt><dd>${escapeHTML(product.sku || "Not provided")}</dd></div>
          <div class="spec-row"><dt>Category</dt><dd>${escapeHTML(product.category)}</dd></div>
        </dl>
      </div>
    </section>
    <section class="section product-tabs-section">
      <div class="product-tabs" role="tablist" aria-label="Product information">
        <button type="button" role="tab" id="tab-description" aria-controls="panel-description" aria-selected="true">Description</button>
        <button type="button" role="tab" id="tab-information" aria-controls="panel-information" aria-selected="false" tabindex="-1">Additional information</button>
        <button type="button" role="tab" id="tab-reviews" aria-controls="panel-reviews" aria-selected="false" tabindex="-1">Reviews</button>
      </div>
      <div class="tab-panel" role="tabpanel" id="panel-description" aria-labelledby="tab-description">
        <p>${escapeHTML(product.description)}</p>
        <h2>Compatibility</h2><p>${escapeHTML(product.compatibility || "Compatibility information has not been provided.")}</p>
        <div class="components-grid"><div><h2>Included</h2><p>${escapeHTML((product.included || []).join(", ") || "Included components have not been specified.")}</p></div>
          <div><h2>Not included</h2><p>${escapeHTML((product.excluded || []).join(", ") || "Excluded components have not been specified.")}</p></div></div>
        <h2>Documentation &amp; tutorials</h2>
        ${documentationLinks.length || tutorials.length ? `<ul>${[...documentationLinks, ...tutorials].map((link) => `<li><a href="${escapeHTML(link.url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(link.label)}</a></li>`).join("")}</ul>` : `<p>Product documentation and tutorials have not been provided.</p>`}
        <p><a href="${DISCORD_URL}" target="_blank" rel="noopener noreferrer">Get product support on Discord</a></p>
      </div>
      <div class="tab-panel" role="tabpanel" id="panel-information" aria-labelledby="tab-information" hidden>
        <dl>${specRows(product.specifications || [])}</dl>
      </div>
      <div class="tab-panel" role="tabpanel" id="panel-reviews" aria-labelledby="tab-reviews" hidden>
        <p>No customer reviews have been published for this product.</p>
      </div>
    </section>
    ${otherProducts.length ? `<section class="section related-section"><div class="section-heading"><div><p class="eyebrow">YOU MAY ALSO LIKE</p><h2>Related products</h2></div><a class="text-link" href="#/shop">Shop all →</a></div><div class="product-grid">${otherProducts.map(productCard).join("")}</div></section>` : ""}
    ${discordBlock("Questions about this product?")}`;
};

const cartPage = () => {
  const cart = getCart();
  const entries = cart.map((item) => ({ ...item, product: products.find((product) => product.id === item.id) })).filter((item) => item.product);
  const total = entries.reduce((sum, item) => sum + item.product.price * item.quantity, 0);
  if (!entries.length) return `<section class="empty-state page-empty"><p class="eyebrow">YOUR CART</p><h1>Your cart is empty</h1><a class="button button-primary" href="#/shop">Continue shopping</a></section>`;
  return `<section class="section cart-section"><p class="eyebrow">YOUR CART</p><h1>Shopping cart</h1>
    <div class="cart-layout"><div class="cart-items">${entries.map(({ product, quantity }) => {
      const image = productImages(product)[0];
      return `<article class="cart-item">
        <a class="cart-thumb" href="#/product/${encodeURIComponent(product.id)}"><img src="${escapeHTML(image.src)}" alt=""></a>
        <div class="cart-product"><p class="product-category">${escapeHTML(product.category)}</p><h2><a href="#/product/${encodeURIComponent(product.id)}">${escapeHTML(product.name)}</a></h2><span>${money(product.price, product.currency)} each</span></div>
        <div class="cart-item-actions"><div class="quantity-control"><button type="button" data-cart-action="decrease" data-id="${escapeHTML(product.id)}" aria-label="Decrease ${escapeHTML(product.name)} quantity">−</button><span>${quantity}</span><button type="button" data-cart-action="increase" data-id="${escapeHTML(product.id)}" aria-label="Increase ${escapeHTML(product.name)} quantity" ${quantity >= product.stock ? "disabled" : ""}>+</button></div>
          <strong>${money(product.price * quantity, product.currency)}</strong><button class="remove-link" type="button" data-cart-action="remove" data-id="${escapeHTML(product.id)}">Remove</button></div>
      </article>`;
    }).join("")}</div>
    <aside class="cart-summary"><h2>Order summary</h2><div class="summary-row"><span>Subtotal</span><strong>${money(total)}</strong></div><p>Shipping and taxes are not included.</p>
      ${hostedCheckoutUrl(CHECKOUT_URL) ? `<a class="button button-primary checkout-button" href="${escapeHTML(hostedCheckoutUrl(CHECKOUT_URL))}" target="_blank" rel="noopener noreferrer">Continue to checkout</a>` : `<button class="button button-disabled checkout-button" type="button" disabled>Checkout unavailable</button><p class="checkout-unavailable">Secure checkout is not configured. No payment information is collected here.</p>`}
      <a class="text-link" href="#/shop">Continue shopping →</a></aside></div>
    <p class="cart-notice">Your cart is saved on this device. Product availability may change.</p></section>`;
};

const pageHeading = (title, intro = "") => `<section class="page-heading"><p class="eyebrow">YAGA CIRCUITS</p><h1>${title}</h1>${intro ? `<p>${intro}</p>` : ""}</section>`;
const discordLink = `<a href="${DISCORD_URL}" target="_blank" rel="noopener noreferrer">Join the Yaga Circuits Discord</a>`;

const pages = {
  about: () => `${pageHeading("About")}<section class="section text-page"><p class="text-lead">Yaga Circuits is an independent electronics and embedded systems company focused on practical hardware and thoughtful design.</p><p>Explore the <a href="#/shop">current product catalog</a> or find community support in ${discordLink}.</p></section>`,
  contact: () => `${pageHeading("Contact", "Questions about a product or project? Get in touch.")}<section class="section text-page contact-page"><p><a href="mailto:hello@yagacircuits.com">hello@yagacircuits.com</a></p><p>For customer support and product questions, ${discordLink}.</p></section>`,
  documentation: () => `${pageHeading("Documentation", "Product guides and technical resources.")}<section class="section text-page"><p>Documentation links are listed on individual product pages when available. Product documentation has not been provided for every item yet.</p><p>For help, ${discordLink}.</p></section>`,
  shipping: () => `${pageHeading("Shipping &amp; returns")}<section class="section text-page"><div class="policy-warning"><strong>Draft policy — review before publication.</strong> Update all delivery windows, regions, costs, and legal requirements.</div><h2>Shipping</h2><p>Shipping options, delivery estimates, and rates will be confirmed at checkout when available.</p><h2>Returns and refunds</h2><p>For return enquiries, contact <a href="mailto:hello@yagacircuits.com">hello@yagacircuits.com</a> or ${discordLink}. Replace this draft with your complete policy before accepting orders.</p></section>`,
  privacy: () => `${pageHeading("Privacy policy")}<section class="section text-page"><div class="policy-warning"><strong>Placeholder — legal review required before publication.</strong></div><p>This static website does not request or store card details. The shopping cart is saved in browser local storage. Complete this policy with accurate information before publication.</p><p>Privacy enquiries: <a href="mailto:hello@yagacircuits.com">hello@yagacircuits.com</a>.</p></section>`,
  terms: () => `${pageHeading("Terms of service")}<section class="section text-page"><div class="policy-warning"><strong>Placeholder — legal review required before publication.</strong></div><p>Complete this page with terms reviewed for the jurisdictions where you operate.</p><p>Questions? ${discordLink}.</p></section>`
};

const render = () => {
  if (!app || !products.length) return;
  const { page, id } = route();
  let content = homePage();
  let title = "Home";
  switch (page) {
    case "shop": content = shopPage(); title = "Shop"; break;
    case "product": content = productPage(id); title = products.find((product) => product.id === id)?.name || "Product"; break;
    case "cart": content = cartPage(); title = "Cart"; break;
    case "about": content = pages.about(); title = "About"; break;
    case "contact": content = pages.contact(); title = "Contact"; break;
    case "documentation": content = pages.documentation(); title = "Documentation"; break;
    case "shipping": content = pages.shipping(); title = "Shipping & Returns"; break;
    case "privacy": content = pages.privacy(); title = "Privacy Policy"; break;
    case "terms": content = pages.terms(); title = "Terms of Service"; break;
  }
  app.innerHTML = content;
  document.title = `${title} — Yaga Circuits`;
  const headerSearch = document.querySelector("#header-search-input");
  if (headerSearch) headerSearch.value = currentQuery;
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
    const max = Number(input.max);
    const quantity = Math.min(max, Math.max(1, Number(input.value) || 1));
    input.value = String(quantity);
    addToCart(event.currentTarget.dataset.add, quantity);
    event.currentTarget.textContent = "Added to cart";
  });
  document.querySelectorAll("[data-quantity]").forEach((button) => button.addEventListener("click", () => {
    const input = document.querySelector("#product-quantity");
    input.value = Math.max(1, Math.min(Number(input.max), Number(input.value) + Number(button.dataset.quantity)));
  }));
  document.querySelectorAll("[data-cart-action]").forEach((button) => button.addEventListener("click", () => changeCart(button.dataset.id, button.dataset.cartAction)));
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
};

document.querySelector(".menu-toggle")?.addEventListener("click", (event) => {
  const nav = document.querySelector("#primary-nav");
  const open = nav.classList.toggle("nav-open");
  event.currentTarget.setAttribute("aria-expanded", String(open));
});

document.querySelectorAll("#primary-nav a").forEach((link) => link.addEventListener("click", () => {
  document.querySelector("#primary-nav")?.classList.remove("nav-open");
  document.querySelector(".menu-toggle")?.setAttribute("aria-expanded", "false");
}));

document.querySelector("#header-search")?.addEventListener("submit", (event) => {
  event.preventDefault();
  currentQuery = document.querySelector("#header-search-input").value.trim();
  if (route().page === "shop") render();
  else location.hash = "#/shop";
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
}).catch((error) => {
  console.error("Unable to render the storefront:", error);
  app.innerHTML = `<section class="empty-state page-empty"><h1>Product information is unavailable</h1><p>Please try again shortly.</p></section>`;
});
