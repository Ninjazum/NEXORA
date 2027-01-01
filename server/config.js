import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

function clean(value) {
  const v = (value ?? "").trim();
  // Treat the placeholders from .env.example as "not set"
  return v === "" || v.startsWith("PASTE_") ? "" : v;
}

export const ROOT_DIR = path.resolve(here, "..");
export const DATA_DIR = process.env.NEXORA_DATA_DIR || path.join(ROOT_DIR, "data");
export const PUBLIC_DIR = path.join(ROOT_DIR, "public");

// Remote mode (VPS): set NEXORA_PUBLIC_URL=https://your.domain behind an HTTPS reverse proxy (Caddy).
const publicUrl = clean(process.env.NEXORA_PUBLIC_URL).replace(/\/+$/, "");
let publicHost = "";
try {
  publicHost = publicUrl ? new URL(publicUrl).host.toLowerCase() : "";
} catch {
  publicHost = "";
}

export const config = {
  port: Number(process.env.PORT || 7777),
  // Bind to localhost only: the HUD has full control of the bot and the AI. (Docker sets HOST=0.0.0.0 behind Caddy.)
  host: process.env.HOST || "127.0.0.1",

  remote: {
    enabled: Boolean(publicHost),
    publicUrl,
    publicHost,
    // which proxies may set X-Forwarded-* (Caddy on the same host or in the same Docker network)
    trustProxy: clean(process.env.NEXORA_TRUST_PROXY) || (publicHost ? "loopback, uniquelocal" : "loopback"),
    // optional: only these client IPs / prefixes may open the dashboard remotely (webhooks stay open)
    allowIps: clean(process.env.NEXORA_ALLOW_IPS).split(/[\s,]+/).filter(Boolean),
    setupToken: clean(process.env.NEXORA_SETUP_TOKEN),
  },
  backup: {
    dir: clean(process.env.NEXORA_BACKUP_DIR),
    keep: Math.max(1, Number(process.env.NEXORA_BACKUP_KEEP) || 14),
  },
  heartbeatUrl: clean(process.env.NEXORA_HEARTBEAT_URL),

  ai: {
    apiKey: clean(process.env.ANTHROPIC_API_KEY),
    model: clean(process.env.NEXORA_MODEL) || "claude-opus-5-5",
    effort: clean(process.env.NEXORA_EFFORT) || "medium",
    language: clean(process.env.NEXORA_LANGUAGE) || "bg",
  },

  discord: {
    token: clean(process.env.DISCORD_BOT_TOKEN),
    // The ID you gave can be a server, channel or user. The bot works out which on start.
    targetId: clean(process.env.DISCORD_TARGET_ID),
    // Optional: a channel where NEXORA posts notifications (new leads, alerts).
    notifyChannelId: clean(process.env.DISCORD_NOTIFY_CHANNEL_ID),
    // Optional: only this Discord user may use write actions from Discord (/lead).
    ownerId: clean(process.env.DISCORD_OWNER_ID),
  },
};

/** Claude (Anthropic) configured. */
export function anthropicEnabled() {
  return Boolean(config.ai.apiKey) || Boolean(process.env.ANTHROPIC_AUTH_TOKEN);
}
/** Any AI provider configured: Claude, or Gemini as the fallback. */
export function aiEnabled() {
  return anthropicEnabled() || String(process.env.GEMINI_API_KEY || "").trim().length > 10;
}
