// SSRF protection for URLs that come from the user or from the outside world (e.g. competitor stores).
// Only http(s) on standard ports, every resolved address must be public, redirects are re-checked.
import dns from "node:dns/promises";
import net from "node:net";

const allowPrivate = () => process.env.NEXORA_ALLOW_PRIVATE_FETCH === "1"; // tests only

function ipv4ToInt(ip) {
  return ip.split(".").reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
}
const V4_BLOCKED = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
].map(([base, bits]) => [ipv4ToInt(base), bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0]);

export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip);
    return V4_BLOCKED.some(([base, mask]) => (n & mask) === (base & mask));
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === "::" || x === "::1") return true;
    if (x.startsWith("::ffff:")) return isPrivateAddress(x.slice(7));
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x.replace(/^0+/, ""));
  }
  return true;
}

export async function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Невалиден адрес.");
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Позволени са само http и https адреси.");
  if (url.username || url.password) throw new Error("Адреси с потребител/парола не са позволени.");
  if (allowPrivate()) return url;
  if (url.port && !["80", "443"].includes(url.port)) throw new Error("Позволени са само стандартни портове (80/443).");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(host)) throw new Error("Локални адреси не са позволени.");
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error(`Домейнът ${host} не съществува.`);
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new Error("Адресът сочи към вътрешна мрежа — блокиран (SSRF защита).");
  return url;
}

/** fetch() for untrusted URLs: validates the target and every redirect hop. */
export async function safeFetch(raw, opts = {}, hops = 3) {
  const url = await assertPublicUrl(raw);
  const res = await fetch(url, { ...opts, redirect: "manual" });
  if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
    if (hops <= 0) throw new Error("Твърде много пренасочвания.");
    return safeFetch(new URL(res.headers.get("location"), url).toString(), opts, hops - 1);
  }
  return res;
}
