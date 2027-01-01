// Local cache of ad accounts, campaigns, ad sets, ads and daily ad-level stats (both platforms, one shape),
// plus campaign → product links. Credentials live separately in data/ads-secrets.json (encrypted).
import { jsonFile, secureJsonFile } from "../jsonfile.js";

export const adsDb = jsonFile("ads.json", { accounts: {}, campaigns: [], adsets: [], ads: [], daily: [], links: {}, lastSync: {}, errors: {} });
export const adsSecrets = secureJsonFile("ads-secrets.json", { meta: null, tiktok: null });

export const PLATFORMS = { meta: "Meta (Facebook/Instagram)", tiktok: "TikTok" };
export const key = (platform, id) => `${platform}:${id}`;

/** Replace everything a platform reported in one sync (keeps other platforms untouched). */
export function replacePlatform(platform, { account, campaigns, adsets, ads, daily }) {
  const st = adsDb.get();
  st.accounts[platform] = account;
  st.campaigns = [...st.campaigns.filter((x) => x.platform !== platform), ...campaigns];
  st.adsets = [...st.adsets.filter((x) => x.platform !== platform), ...adsets];
  st.ads = [...st.ads.filter((x) => x.platform !== platform), ...ads];
  const days = new Set(daily.map((d) => d.date));
  st.daily = [...st.daily.filter((d) => d.platform !== platform || !days.has(d.date)), ...daily].filter((d) => Date.parse(d.date) > Date.now() - 95 * 86400_000);
  st.lastSync[platform] = Date.now();
  delete st.errors[platform];
  adsDb.save();
}

export function setSyncError(platform, message) {
  adsDb.get().errors[platform] = { at: Date.now(), message };
  adsDb.save();
}

export function patchEntity(level, platform, id, patch) {
  const list = adsDb.get()[{ campaign: "campaigns", adset: "adsets", ad: "ads" }[level]];
  const e = list.find((x) => x.platform === platform && x.id === id);
  if (e) {
    Object.assign(e, patch);
    adsDb.save();
  }
  return e;
}

export function setLink(campaignKey, productId) {
  const st = adsDb.get();
  if (productId) st.links[campaignKey] = productId;
  else delete st.links[campaignKey];
  adsDb.save();
}

export const getEntity = (level, platform, id) => adsDb.get()[{ campaign: "campaigns", adset: "adsets", ad: "ads" }[level]].find((x) => x.platform === platform && x.id === id) || null;
