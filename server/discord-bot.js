import {
  Client,
  GatewayIntentBits,
  Partials,
  Events,
  ChannelType,
  EmbedBuilder,
  SlashCommandBuilder,
} from "discord.js";
import { config } from "./config.js";
import { bus, log } from "./bus.js";
import { addLead, listLeads, pipelineSummary } from "./store.js";
import { kvGet, kvSet } from "./core/db.js";

const BOT_PERMISSIONS = 84992; // View Channels, Send Messages, Embed Links, Read Message History
const BRAND_COLOR = 0x6366f1;

let client = null;
let askHandler = null; // set by index.js: async (question, meta) => answer text
const feed = [];

const state = {
  status: config.discord.token ? "connecting" : "not_configured",
  error: null,
  warning: null,
  botTag: null,
  botAvatar: null,
  applicationId: null,
  inviteUrl: null,
  targetId: config.discord.targetId || null,
  targetKind: null, // guild | channel | user | application | unknown
  guild: null,
  channels: [],
  defaultChannelId: null,
  dmUserId: null,
  messageContent: true,
};

function emitState() {
  bus.emit("discord.state", getDiscordState());
}

export function getDiscordState() {
  return { ...state, feed: feed.slice(-40) };
}

export function setAskHandler(fn) {
  askHandler = fn;
}

// ---------- startup ----------

export async function startDiscord() {
  if (!config.discord.token) {
    log("warn", "discord", "DISCORD_BOT_TOKEN липсва в .env — Discord модулът е изключен.");
    emitState();
    return;
  }
  try {
    await login(true);
  } catch (err) {
    // 4014 = privileged intent (Message Content) not enabled in the Developer Portal
    if (err?.code === 4014 || /disallowed intents/i.test(String(err?.message))) {
      state.messageContent = false;
      state.warning =
        "Message Content Intent не е включен в Developer Portal → Bot. Ботът работи, но не вижда текста на съобщенията.";
      log("warn", "discord", state.warning);
      try {
        await login(false);
      } catch (err2) {
        fail(err2);
      }
    } else {
      fail(err);
    }
  }
}

function fail(err) {
  state.status = "error";
  state.error =
    err?.code === "TokenInvalid" || /invalid token/i.test(String(err?.message))
      ? "Невалиден DISCORD_BOT_TOKEN. Копирай нов от Developer Portal → Bot → Reset Token."
      : String(err?.message || err);
  log("error", "discord", state.error);
  emitState();
  // no internet at start-up (a computer that just woke up) must not switch Discord off until the next restart
  if (!/DISCORD_BOT_TOKEN/.test(state.error)) {
    const t = setTimeout(startDiscord, retryMs);
    t.unref?.();
    retryMs = Math.min(10 * 60_000, retryMs * 2);
  }
}
let retryMs = 30_000, refreshTimer = null;

async function login(withMessageContent) {
  if (client) client.destroy();
  const intents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.DirectMessages,
  ];
  if (withMessageContent) intents.push(GatewayIntentBits.MessageContent);

  client = new Client({ intents, partials: [Partials.Channel] });
  client.once(Events.ClientReady, onReady);
  client.on(Events.MessageCreate, onMessage);
  client.on(Events.InteractionCreate, onInteraction);
  client.on(Events.GuildCreate, () => resolveTarget().then(emitState));
  client.on(Events.Error, (e) => log("error", "discord", e.message));
  state.status = "connecting";
  emitState();
  await client.login(config.discord.token);
}

async function onReady(c) {
  state.status = "online";
  retryMs = 30_000;
  state.error = null;
  state.botTag = c.user.tag;
  state.botAvatar = c.user.displayAvatarURL({ size: 128 });
  state.applicationId = c.application?.id ?? c.user.id;
  state.inviteUrl = `https://discord.com/oauth2/authorize?client_id=${state.applicationId}&scope=bot%20applications.commands&permissions=${BOT_PERMISSIONS}`;
  log("ok", "discord", `Свързан като ${c.user.tag} · сървъри: ${c.guilds.cache.size}`);
  await resolveTarget();
  emitState();
  clearInterval(refreshTimer);
  refreshTimer = setInterval(() => refreshGuild().then(emitState).catch(() => {}), 60_000);
}

/** The ID from .env can be a server, a channel, a user or the bot's own application. Work out which. */
async function resolveTarget() {
  const id = config.discord.targetId;
  state.targetKind = null;
  let guild = null;

  if (id) {
    if (client.guilds.cache.has(id)) {
      state.targetKind = "guild";
      guild = client.guilds.cache.get(id);
    } else if (id === state.applicationId || id === client.user.id) {
      state.targetKind = "application";
    } else {
      const channel = await client.channels.fetch(id).catch(() => null);
      if (channel?.guild) {
        state.targetKind = "channel";
        guild = channel.guild;
        state.defaultChannelId = channel.id;
      } else {
        const user = await client.users.fetch(id).catch(() => null);
        if (user) {
          state.targetKind = "user";
          state.dmUserId = user.id;
        } else {
          state.targetKind = "unknown";
        }
      }
    }
  }

  if (!guild && client.guilds.cache.size > 0) guild = client.guilds.cache.first();

  if (!guild) {
    state.guild = null;
    state.channels = [];
    state.warning =
      state.targetKind === "application"
        ? "ID-то е на самия бот (Application ID). Покани бота в сървъра си с бутона INVITE и сложи ID-то на сървъра в DISCORD_TARGET_ID."
        : "Ботът още не е в никой сървър. Натисни INVITE в панела DISCORD, за да го добавиш.";
    log("warn", "discord", state.warning);
    return;
  }

  if (state.targetKind === "unknown") {
    log("warn", "discord", `ID ${id} не е сървър, канал или потребител, видим за бота. Използвам сървъра „${guild.name}“.`);
  }

  state.guild = { id: guild.id, name: guild.name };
  await refreshGuild();
  await registerCommands(guild);
}

async function refreshGuild() {
  if (!state.guild) return;
  const guild = await client.guilds.fetch({ guild: state.guild.id, withCounts: true, force: true });
  const channels = await guild.channels.fetch();
  state.guild = {
    id: guild.id,
    name: guild.name,
    icon: guild.iconURL({ size: 128 }),
    memberCount: guild.approximateMemberCount ?? guild.memberCount,
    onlineCount: guild.approximatePresenceCount ?? null,
    createdAt: guild.createdTimestamp,
  };
  state.channels = [...channels.values()]
    .filter((ch) => ch && (ch.type === ChannelType.GuildText || ch.type === ChannelType.GuildAnnouncement))
    .filter((ch) => ch.permissionsFor(guild.members.me)?.has(["ViewChannel", "SendMessages"]))
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((ch) => ({ id: ch.id, name: ch.name }));
  if (!state.defaultChannelId || !state.channels.some((c) => c.id === state.defaultChannelId)) {
    state.defaultChannelId = config.discord.notifyChannelId || state.channels[0]?.id || null;
  }
}

async function registerCommands(guild) {
  const commands = [
    new SlashCommandBuilder()
      .setName("nexora")
      .setDescription("Задай въпрос на NEXORA AI")
      .addStringOption((o) => o.setName("question").setDescription("Въпросът ти").setRequired(true)),
    new SlashCommandBuilder().setName("status").setDescription("Live статус: връзки, какво работи сега, какво чака"),
    new SlashCommandBuilder()
      .setName("lead")
      .setDescription("Добави потенциален клиент в NEXORA CRM")
      .addStringOption((o) => o.setName("company").setDescription("Фирма").setRequired(true))
      .addStringOption((o) => o.setName("service").setDescription("Каква услуга иска"))
      .addNumberOption((o) => o.setName("value").setDescription("Стойност в евро"))
      .addStringOption((o) => o.setName("contact").setDescription("Контакт (име/телефон/имейл)")),
    new SlashCommandBuilder().setName("pipeline").setDescription("Обобщение на клиентите в CRM"),
  ].map((c) => c.toJSON());
  try {
    await guild.commands.set(commands);
    log("ok", "discord", `Slash командите са регистрирани в „${guild.name}“: /nexora /status /lead /pipeline`);
  } catch (err) {
    log("warn", "discord", `Не успях да регистрирам slash командите: ${err.message}`);
  }
}

// ---------- incoming ----------

function pushFeed(item) {
  feed.push(item);
  if (feed.length > 100) feed.shift();
  bus.emit("discord.message", item);
}

async function onMessage(message) {
  if (state.guild && message.guildId && message.guildId !== state.guild.id) return;
  pushFeed({
    id: message.id,
    ts: message.createdTimestamp,
    channelId: message.channelId,
    channel: message.channel?.name ?? "DM",
    author: message.member?.displayName ?? message.author.username,
    avatar: message.author.displayAvatarURL({ size: 64 }),
    bot: message.author.bot,
    content: message.content || (message.embeds[0]?.title ?? (state.messageContent ? "" : "[съдържанието е скрито — включи Message Content Intent]")),
  });

  if (message.author.bot || !askHandler) return;
  const mentioned = message.mentions.has(client.user) || !message.guildId;
  if (!mentioned) return;

  const question = message.content.replace(/<@!?\d+>/g, "").trim();
  if (!question) return;
  log("discord", "discord", `${message.author.username} пита: ${question.slice(0, 80)}`);
  try {
    await message.channel.sendTyping();
    const answer = await askHandler(question, { user: message.author.username, channel: message.channel?.name });
    for (const chunk of splitMessage(answer)) await message.reply({ content: chunk, allowedMentions: { repliedUser: false } });
  } catch (err) {
    log("error", "discord", err.message);
  }
}

async function onInteraction(interaction) {
  if (!interaction.isChatInputCommand()) return;
  // DISCORD_OWNER_ID may list several IDs (comma-separated), e.g. your main and second account
  const owners = String(config.discord.ownerId || "").split(/[,\s]+/).filter(Boolean);
  const isOwner = !owners.length || owners.includes(interaction.user.id);
  try {
    if (interaction.commandName === "nexora") {
      await interaction.deferReply();
      const q = interaction.options.getString("question", true);
      log("discord", "discord", `/nexora от ${interaction.user.username}: ${q.slice(0, 80)}`);
      const answer = askHandler ? await askHandler(q, { user: interaction.user.username }) : "AI модулът не е конфигуриран.";
      const [first, ...rest] = splitMessage(answer);
      await interaction.editReply(first);
      for (const chunk of rest) await interaction.followUp(chunk);
    } else if (interaction.commandName === "status") {
      // the full live status (connections, what runs now, what waits for the owner) — private details only for owners
      await interaction.deferReply({ ephemeral: !isOwner });
      const { liveStatus } = await import("./status/live.js");
      await interaction.editReply({ embeds: [statusEmbed(await liveStatus(), { full: isOwner })] });
    } else if (interaction.commandName === "lead") {
      if (!isOwner) return interaction.reply({ content: "Само собственикът може да добавя клиенти.", ephemeral: true });
      const lead = addLead({
        company: interaction.options.getString("company", true),
        service: interaction.options.getString("service") ?? "",
        value: interaction.options.getNumber("value") ?? 0,
        contact: interaction.options.getString("contact") ?? "",
        source: `discord:${interaction.user.username}`,
      });
      log("ok", "crm", `Нов клиент от Discord: ${lead.company}`);
      await interaction.reply({ embeds: [leadEmbed(lead, "Нов клиент добавен")] });
    } else if (interaction.commandName === "pipeline") {
      // unlike the other commands, this one shows clients and sums → closed until NEXORA knows who the owner is
      if (!owners.length || !isOwner) return interaction.reply({ content: owners.length ? "Само собственикът вижда клиентите и сумите." : "Попълни DISCORD_OWNER_ID в .env, за да виждаш клиентите и сумите тук.", ephemeral: true });
      const p = pipelineSummary();
      const lines = Object.entries(p.byStage).map(([s, n]) => `\`${s.padEnd(9)}\` ${"█".repeat(n)} ${n}`);
      const embed = new EmbedBuilder()
        .setColor(BRAND_COLOR)
        .setTitle("NEXORA · PIPELINE")
        .setDescription(lines.join("\n") || "Няма клиенти.")
        .addFields(
          { name: "Отворени", value: `€${p.openValue}`, inline: true },
          { name: "Спечелени", value: `€${p.wonValue}`, inline: true },
        );
      await interaction.reply({ embeds: [embed] });
    }
  } catch (err) {
    log("error", "discord", err.message);
    const reply = { content: `Грешка: ${err.message}`, ephemeral: true };
    if (interaction.deferred || interaction.replied) await interaction.followUp(reply).catch(() => {});
    else await interaction.reply(reply).catch(() => {});
  }
}

// ---------- outgoing (used by the HUD and the AI tools) ----------

function requireOnline() {
  if (!client || state.status !== "online") throw new Error("Discord ботът не е свързан.");
  if (!state.guild) throw new Error("Ботът не е в сървър. Покани го с INVITE линка.");
}

export function resolveChannel(ref) {
  const r = String(ref ?? "").trim().replace(/^#/, "").toLowerCase();
  if (!r) return state.channels.find((c) => c.id === state.defaultChannelId) ?? null;
  return state.channels.find((c) => c.id === r || c.name.toLowerCase() === r) ?? null;
}

export async function sendDiscordMessage(channelRef, content, { embedTitle } = {}) {
  requireOnline();
  const target = resolveChannel(channelRef);
  if (!target) throw new Error(`Няма канал „${channelRef}“. Налични: ${state.channels.map((c) => "#" + c.name).join(", ")}`);
  const channel = await client.channels.fetch(target.id);
  const payload = embedTitle
    ? { embeds: [new EmbedBuilder().setColor(BRAND_COLOR).setTitle(embedTitle).setDescription(content.slice(0, 4000))] }
    : { content: content.slice(0, 2000) };
  const sent = await channel.send(payload);
  log("discord", "discord", `→ #${target.name}: ${content.slice(0, 80)}`);
  return { id: sent.id, channel: target.name, url: sent.url };
}

export async function readDiscordChannel(channelRef, limit = 15) {
  requireOnline();
  const target = resolveChannel(channelRef);
  if (!target) throw new Error(`Няма канал „${channelRef}“.`);
  const channel = await client.channels.fetch(target.id);
  const messages = await channel.messages.fetch({ limit: Math.min(50, Math.max(1, limit)) });
  return [...messages.values()].reverse().map((m) => ({
    author: m.member?.displayName ?? m.author.username,
    bot: m.author.bot,
    at: new Date(m.createdTimestamp).toISOString(),
    content: m.content || m.embeds[0]?.description || "",
  }));
}

export function discordOverview() {
  return {
    status: state.status,
    bot: state.botTag,
    server: state.guild,
    channels: state.channels.map((c) => "#" + c.name),
    defaultChannel: resolveChannel()?.name ?? null,
    recentActivity: feed.slice(-10).map((m) => `[#${m.channel}] ${m.author}: ${m.content.slice(0, 120)}`),
  };
}

/** Post a notification to the notify channel (or DM the target user). Never throws. */
export async function notify(title, description) {
  try {
    if (state.status !== "online") return;
    if (state.dmUserId && !config.discord.notifyChannelId) {
      const user = await client.users.fetch(state.dmUserId);
      await user.send({ embeds: [new EmbedBuilder().setColor(BRAND_COLOR).setTitle(title).setDescription(description)] });
      return;
    }
    const channelId = config.discord.notifyChannelId || state.defaultChannelId;
    if (channelId) await sendDiscordMessage(channelId, description, { embedTitle: title });
  } catch (err) {
    log("warn", "discord", `Известието не беше изпратено: ${err.message}`);
  }
}

// ── live status ──────────────────────────────────────────────
const cut = (s, n = 1000) => (s.length > n ? s.slice(0, n - 1) + "…" : s) || "—";
/** The live status as an embed. full=false (not an owner): connections and counts only, no names or money. */
export function statusEmbed(s, { full = true } = {}) {
  const e = new EmbedBuilder()
    .setColor(s.system.emergency || s.connections.some((c) => c.level === "error") ? 0xef4444 : s.connections.some((c) => ["ai", "discord", "search"].includes(c.key) && c.level !== "connected") ? 0xf59e0b : 0x22c55e)
    .setTitle(`NEXORA · LIVE STATUS${s.system.emergency ? " · 🛑 EMERGENCY STOP" : ""}`)
    .setDescription(`Работи от **${s.system.uptime}** · CPU ${s.system.cpu}% · RAM ${s.system.ram}% · Autopilot: **${s.system.mode}** · ${s.schedules} графика`)
    .addFields({ name: "Връзки", value: cut(s.connections.map((c) => `${({ connected: "🟢", limited: "🟡", simulated: "🧪", error: "🔴", off: "⚪" })[c.level] || "⚪"} **${c.name}** — ${full ? c.detail : ({ connected: "свързано", limited: "ограничено", simulated: "симулация", error: "грешка", off: "изключено" })[c.level] || "?"}`).join("\n")) });
  if (full) {
    e.addFields(
      { name: `Сега работи (${s.running.length})`, value: cut(s.running.slice(0, 15).join("\n") || "нищо в момента") },
      { name: "Чака теб", value: cut(`❓ решения **${s.waiting.decisions}** · ✋ одобрения **${s.waiting.approvals}** · ✉ LeadPilot **${s.waiting.leadpilot}**${s.waiting.top.length ? `\n${s.waiting.top.join("\n")}` : ""}`) },
    );
    if (s.trading) e.addFields({ name: "Трейдинг", value: `${s.trading.venue} · equity **${s.trading.equity}** · позиции **${s.trading.positions}**${s.trading.halted ? " · ⛔ спрян" : ""}`, inline: true });
    if (s.businesses.length) e.addFields({ name: "Бизнеси (реално този месец)", value: cut(s.businesses.map((b) => `${b.name}: ${b.net >= 0 ? "+" : ""}${b.net} €`).join("\n")), inline: true });
    if (s.problems.length) e.addFields({ name: "Последни проблеми", value: cut(s.problems.map((p) => `• <t:${Math.floor(p.at / 1000)}:R> [${p.source}] ${p.text}`).join("\n")) });
  } else e.addFields({ name: "Сега работи", value: `${s.running.length} задачи` });
  return e.setFooter({ text: "обновява се автоматично · /status" }).setTimestamp(new Date(s.at));
}
/**
 * Keep ONE status message up to date in the status channel (DISCORD_STATUS_CHANNEL_ID, else the notify channel):
 * edit it in place; if it was deleted, post a new one (and try to pin it). Never throws.
 */
export async function upsertLiveStatus(s) {
  try {
    if (state.status !== "online" || !client) return { skipped: "offline" };
    const channelId = process.env.DISCORD_STATUS_CHANNEL_ID || config.discord.notifyChannelId || state.defaultChannelId;
    if (!channelId) return { skipped: "няма канал" };
    const channel = await client.channels.fetch(channelId);
    const saved = kvGet("discord.liveStatus", null);
    const payload = { embeds: [statusEmbed(s, { full: true })] };
    if (saved?.channelId === channelId && saved.messageId) {
      try {
        const msg = await channel.messages.fetch(saved.messageId);
        await msg.edit(payload);
        return { edited: msg.id };
      } catch {}
    }
    const msg = await channel.send(payload);
    kvSet("discord.liveStatus", { channelId, messageId: msg.id });
    await msg.pin().catch(() => {});
    log("info", "discord", `Live status съобщение в #${channel.name}`);
    return { posted: msg.id };
  } catch (err) {
    log("warn", "discord", `Live status: ${err.message}`);
    return { error: err.message };
  }
}

export function leadEmbed(lead, title) {
  return new EmbedBuilder()
    .setColor(BRAND_COLOR)
    .setTitle(`${title}: ${lead.company}`)
    .addFields(
      { name: "Услуга", value: lead.service || "—", inline: true },
      { name: "Стойност", value: `€${lead.value}`, inline: true },
      { name: "Етап", value: lead.stage, inline: true },
      { name: "Контакт", value: lead.contact || "—", inline: false },
    )
    .setFooter({ text: `NEXORA CRM · #${lead.id} · общо ${listLeads().length}` });
}

function splitMessage(text, max = 1900) {
  const out = [];
  let rest = String(text || "…");
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  out.push(rest);
  return out.filter((x) => x.trim()).length ? out.filter((x) => x.trim()) : ["…"]; // Discord refuses empty messages
}
