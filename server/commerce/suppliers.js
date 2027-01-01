// CJ Dropshipping connector (API v2). Docs: https://developers.cjdropshipping.cn/en/api/api2/
// Auth: API key → access token (≈180 days) sent as CJ-Access-Token. Each account has daily API points; searches cost the most.
// Orders are created UNPAID (you pay them in the CJ dashboard) and only after you confirm each one in NEXORA.
import { bus, log } from "../bus.js";
import { secrets, mask } from "./secrets.js";
import { audit } from "../audit.js";

const BASE = () => process.env.NEXORA_CJ_MOCK || "https://developers.cjdropshipping.com";
let lastAuthCall = 0;

export function cjStatus() {
  const c = secrets.get().cj;
  return c ? { connected: Boolean(c.accessToken), key: mask(c.apiKey), expires: c.accessTokenExpiryDate ?? null, error: c.error ?? null } : { connected: false };
}

async function authenticate(apiKey) {
  const wait = 1100 - (Date.now() - lastAuthCall); // CJ allows 1 auth call per second
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastAuthCall = Date.now();
  const res = await fetch(`${BASE()}/api2.0/v1/authentication/getAccessToken`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ apiKey }),
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.result && body.code !== 200) throw new Error(`CJ: ${body.message || `HTTP ${res.status}`}`);
  return body.data;
}

export async function connectCj(apiKey) {
  apiKey = String(apiKey || "").trim();
  if (apiKey.length < 10) throw new Error("Въведи CJ API Key (CJ → My CJ → Authorization → API).");
  const d = await authenticate(apiKey);
  secrets.get().cj = { apiKey, accessToken: d.accessToken, accessTokenExpiryDate: d.accessTokenExpiryDate, refreshToken: d.refreshToken, error: null };
  secrets.save();
  log("ok", "suppliers", "CJ Dropshipping е свързан");
  audit("info", "credentials", "CJ Dropshipping API ключ е записан");
  return cjStatus();
}

export function disconnectCj() {
  secrets.get().cj = null;
  secrets.save();
}

async function token() {
  const c = secrets.get().cj;
  if (!c?.apiKey) throw new Error("CJ Dropshipping не е свързан (Suppliers → API Key).");
  const exp = c.accessTokenExpiryDate ? Date.parse(c.accessTokenExpiryDate) : 0;
  if (c.accessToken && exp > Date.now() + 86400_000) return c.accessToken;
  const d = await authenticate(c.apiKey);
  Object.assign(c, { accessToken: d.accessToken, accessTokenExpiryDate: d.accessTokenExpiryDate, refreshToken: d.refreshToken });
  secrets.save();
  return c.accessToken;
}

async function cj(path, { method = "GET", query, body } = {}) {
  const url = new URL(`${BASE()}/api2.0/v1${path}`);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { "CJ-Access-Token": await token(), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (data.code === 1600001 || res.status === 401) {
    secrets.get().cj.accessToken = null; // force re-auth next time
    secrets.save();
  }
  if (!(data.result || data.code === 200)) throw new Error(`CJ: ${data.message || `HTTP ${res.status}`}`);
  return data.data;
}

const num = (v) => (v == null || v === "" ? null : Number(String(v).split(/[-~]/)[0]));

/** Keyword search (product listV2). */
export async function searchProducts(keyword, page = 1) {
  const d = await cj("/product/listV2", { query: { keyWord: keyword, page, size: 24, features: "enable_category" } });
  const list = d?.content?.[0]?.productList ?? [];
  return {
    total: d?.totalRecords ?? list.length,
    page,
    items: list.map((p) => ({
      pid: p.id,
      name: p.nameEn,
      sku: p.sku,
      image: p.bigImage,
      price: num(p.nowPrice ?? p.sellPrice),
      priceRange: p.sellPrice,
      category: [p.oneCategoryName, p.twoCategoryName, p.threeCategoryName].filter(Boolean).join(" › "),
      inventory: p.warehouseInventoryNum ?? null,
    })),
  };
}

export async function productVariants(pid) {
  const list = await cj("/product/variant/query", { query: { pid } });
  return (Array.isArray(list) ? list : []).map((v) => ({
    vid: v.vid,
    sku: v.variantSku,
    name: v.variantNameEn || v.variantKey || v.variantSku,
    price: num(v.variantSellPrice),
    weight: v.variantWeight ?? null,
    image: v.variantImage ?? null,
  }));
}

/** Stock of one variant across CJ warehouses (CJ API: product/stock/queryByVid). null = CJ did not say. */
export async function variantStock(vid) {
  const list = await cj("/product/stock/queryByVid", { query: { vid } });
  if (!Array.isArray(list)) return null;
  const total = list.reduce((s, w) => s + Number(w.totalInventoryNum ?? (Number(w.cjInventoryNum || 0) + Number(w.factoryInventoryNum || 0)) ?? 0), 0);
  return { total, warehouses: list.map((w) => ({ area: w.areaEn || w.countryCode || "?", qty: Number(w.totalInventoryNum ?? w.storageNum ?? 0) })) };
}

/** Shipping options for one unit to a country, cheapest first. */
export async function freightOptions(vid, countryCode = "BG", quantity = 1) {
  const list = await cj("/logistic/freightCalculate", { method: "POST", body: { startCountryCode: "CN", endCountryCode: countryCode, products: [{ quantity, vid }] } });
  return (Array.isArray(list) ? list : [])
    .map((o) => {
      const days = String(o.logisticAging || "").match(/\d+/g)?.map(Number) ?? [];
      return { name: o.logisticName, price: Number(o.logisticPrice ?? o.totalPostageFee ?? 0), aging: o.logisticAging, maxDays: days.length ? Math.max(...days) : null };
    })
    .sort((a, b) => a.price - b.price);
}

/**
 * Creates an UNPAID CJ order for one Shopify order. Called only after the user confirms it in NEXORA.
 * lines: [{ vid, quantity }], address: Shopify shippingAddress.
 */
export async function createSupplierOrder({ orderNumber, address, lines, logisticName, email, phone }) {
  if (!address) throw new Error("Липсва адрес за доставка.");
  if (!lines.length) throw new Error("Няма артикули със свързан CJ вариант.");
  const body = {
    orderNumber,
    shippingCountryCode: address.countryCodeV2,
    shippingCountry: address.country,
    shippingProvince: address.province || address.provinceCode || "",
    shippingCity: address.city,
    shippingAddress: address.address1,
    shippingAddress2: address.address2 || "",
    shippingZip: address.zip || "",
    shippingCustomerName: address.name || `${address.firstName ?? ""} ${address.lastName ?? ""}`.trim(),
    shippingPhone: address.phone || phone || "",
    email: email || "",
    logisticName,
    fromCountryCode: "CN",
    payType: 3, // create only — payment happens in the CJ dashboard
    products: lines.map((l) => ({ vid: l.vid, quantity: l.quantity })),
  };
  const d = await cj("/shopping/order/createOrderV2", { method: "POST", body });
  const orderId = d?.orderId ?? d?.cjOrderId ?? d?.id ?? null;
  log("ok", "suppliers", `CJ поръчка за ${orderNumber}: ${orderId ?? "създадена"} (неплатена)`);
  bus.emit("commerce.event", { kind: "supplier", title: `📦 CJ поръчка за ${orderNumber}`, text: `Създадена неплатена · ${lines.length} артикула · ${logisticName}. Плати я в CJ.` });
  return { orderId, status: d?.orderStatus ?? "CREATED", raw: d };
}

/** Status and tracking of a CJ order. */
export async function supplierOrderStatus(orderId) {
  const d = await cj("/shopping/order/getOrderDetail", { query: { orderId } });
  return {
    status: d?.orderStatus ?? null,
    trackNumber: d?.trackNumber || null,
    logisticName: d?.logisticName || null,
    trackUrl: d?.trackNumber ? `https://www.17track.net/en/track?nums=${encodeURIComponent(d.trackNumber)}` : null,
    amount: d?.orderAmount ?? null,
  };
}
