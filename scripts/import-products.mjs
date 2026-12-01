#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";

const [inputPath, outputPath] = process.argv.slice(2);
if (!inputPath || !outputPath) {
  console.error("Usage: node scripts/import-products.mjs <products.json> <output.sql>");
  process.exitCode = 2;
} else {
  const products = JSON.parse(await readFile(inputPath, "utf8"));
  if (!Array.isArray(products)) throw new TypeError("Catalog must be a JSON array.");
  const sqlString = (value) => value == null ? "NULL" : `'${String(value).replaceAll("'", "''")}'`;
  const sqlJson = (value, fallback) => sqlString(JSON.stringify(value ?? fallback));
  const priceInCents = (value) => {
    if (Number.isSafeInteger(value) && value >= 0) return value;
    if (typeof value !== "string") throw new TypeError("Product price must be an amount or a dollar string.");
    const match = value.trim().match(/^\$?(\d{1,8})(?:\.(\d{1,2}))?$/);
    if (!match) throw new TypeError(`Invalid product price: ${value}`);
    return Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  };
  const values = [];
  const statements = [];
  const seen = new Set();
  for (const product of products) {
    if (!product || typeof product.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(product.id)
      || typeof product.name !== "string" || !product.name.trim() || seen.has(product.id)) {
      throw new TypeError("Each product must have a unique URL-safe ID and a non-empty name.");
    }
    seen.add(product.id);
    const price = priceInCents(product.price);
    const sale = product.salePrice == null || product.salePrice === "" ? null : priceInCents(product.salePrice);
    if (sale !== null && sale > price) throw new TypeError(`Sale price exceeds regular price for ${product.id}.`);
    const availabilityStock = typeof product.availability === "string" ? product.availability.match(/^(\d+)\s+(?:left|in stock)/i) : null;
    const stock = Number.isSafeInteger(product.stockQuantity) ? product.stockQuantity : availabilityStock ? Number(availabilityStock[1]) : 0;
    if (stock < 0) throw new TypeError(`Invalid inventory quantity for ${product.id}.`);
    const columnValues = [
      product.id, product.name.trim(), product.modelNumber, product.sku, product.hardwareRevision,
      product.category, price, sale, product.currency || "USD", product.availability,
      product.shortDescription, product.fullDescription,
      JSON.stringify(product.capabilities || []), JSON.stringify(product.features || []),
      JSON.stringify(product.materialsAndConstruction || []), JSON.stringify(product.hardwareSpecifications || {}),
      JSON.stringify(product.softwareRequirements || []), JSON.stringify(product.compatibility || []),
      JSON.stringify(product.whatsIncluded == null ? [] : Array.isArray(product.whatsIncluded) ? product.whatsIncluded : [product.whatsIncluded]),
      JSON.stringify(product.whatsNotIncluded == null ? [] : Array.isArray(product.whatsNotIncluded) ? product.whatsNotIncluded : [product.whatsNotIncluded]),
      JSON.stringify(product.requiredAccessories || []),
      product.powerRequirements == null ? null : JSON.stringify(product.powerRequirements),
      product.dimensions == null ? null : JSON.stringify(product.dimensions),
      product.weight == null ? null : JSON.stringify(product.weight),
      product.warrantyInformation == null ? null : JSON.stringify(product.warrantyInformation),
      null, null, product.featured === true ? 1 : 0, 1, product.releaseDate
    ];
    const columns = ["id","name","model","sku","hardware_revision","category","price_cents","sale_price_cents","currency",
      "availability","short_description","full_description","capabilities_json","features_json","materials_json",
      "specifications_json","software_requirements_json","compatibility_json","included_json","excluded_json","accessories_json",
      "power_requirements_json","dimensions_json","weight_json","warranty_information_json","stripe_price_id",
      "stripe_payment_link","featured","published","release_date"];
    values.push(`(${columnValues.map(value => value == null ? "NULL" :
      typeof value === "number" ? String(value) : sqlString(value)).join(",")})`);
    statements.push(`INSERT INTO inventory(product_id,on_hand_quantity,low_stock_threshold) VALUES(${sqlString(product.id)},${stock},3) ON CONFLICT(product_id) DO NOTHING;`);
    const images = Array.isArray(product.images) ? product.images : product.image ? [product.image] : [];
    images.forEach((image, index) => {
      const source = typeof image === "string" ? image : image?.src;
      const alt = typeof image === "object" ? image.alt : product.imageAlt || product.name;
      if (typeof source !== "string" || !source.trim()) return;
      statements.push(`INSERT INTO product_images(id,product_id,url,alt_text,position) VALUES(lower(hex(randomblob(16))),${sqlString(product.id)},${sqlString(source)},${sqlString(alt || "")},${index});`);
    });
  }
  if (values.length) {
    const columns = ["id","name","model","sku","hardware_revision","category","price_cents","sale_price_cents","currency",
      "availability","short_description","full_description","capabilities_json","features_json","materials_json",
      "specifications_json","software_requirements_json","compatibility_json","included_json","excluded_json","accessories_json",
      "power_requirements_json","dimensions_json","weight_json","warranty_information_json","stripe_price_id",
      "stripe_payment_link","featured","published","release_date"];
    statements.unshift(`INSERT INTO products(${columns.join(",")}) VALUES\n${values.join(",\n")} ON CONFLICT(id) DO NOTHING;`);
  }
  await writeFile(outputPath, `${statements.join("\n")}\n`, { flag: "wx" });
}
