// Credentials for Shopify stores and suppliers: encrypted at rest (AES-256-GCM), never sent to the browser.
import { secureJsonFile } from "../jsonfile.js";

export const secrets = secureJsonFile("commerce-secrets.json", { stores: {}, cj: null });

export const mask = (s) => (s ? `${String(s).slice(0, 6)}…${String(s).slice(-4)}` : null);
