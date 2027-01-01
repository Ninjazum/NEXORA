// Client-side state shared by all views. WebSocket pushes keep it live.
import { api, on, emit } from "./ui.js";

export const store = {
  trading: null, // account, signals, trades, stats, equityHistory, config, presets, symbols, strategies, templates, datasets
  products: [],
  weights: {},
  ai: null,
  discord: null,
  system: null,
  events: [], // trading events for notifications
  activity: [],
  unread: 0,
};

export async function loadAll() {
  const [trading, commerce] = await Promise.all([api("/trading"), api("/commerce/products")]);
  store.trading = trading;
  store.products = commerce.products;
  store.weights = commerce.weights;
  emit("change:trading");
  emit("change:products");
}

export async function reloadTrading() {
  store.trading = await api("/trading");
  emit("change:trading");
}

on("ws:trading", (state) => {
  if (!store.trading) return;
  Object.assign(store.trading, state);
  emit("change:trading");
});
on("ws:trading.config", (config) => {
  if (!store.trading) return;
  store.trading.config = config;
  emit("change:trading");
});
on("ws:strategies", (strategies) => {
  if (!store.trading) return;
  store.trading.strategies = strategies;
  emit("change:trading");
});
on("ws:products", (products) => {
  store.products = products;
  emit("change:products");
});
on("ws:trading.event", (ev) => {
  // also used for commerce events (orders, suppliers, competitors)
  store.events.unshift({ ...ev, ts: Date.now() });
  store.events.length = Math.min(store.events.length, 200);
  store.unread++;
  emit("change:events");
});
