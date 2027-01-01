export const PRIVACY = ["strict-offline", "free-only", "hybrid", "paid"];
export const PROVIDERS = ["anthropic", "gemini", "ollama"];
export function isLocalUrl(u) {
  try {
    const h = new URL(u).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return h === "localhost" || h === "::1" || /^127\.\d+\.\d+\.\d+$/.test(h);
  } catch {
    return false;
  }
}
export function selectProviders(s, {pii=false, configured={}, down={}, budgetLeft=()=>0, allowPII=false}={}) {
  if (!PRIVACY.includes(s.privacy)) throw new TypeError("Invalid privacy mode");
  const isPaid = p => p === "anthropic" || (p === "gemini" && s.geminiTier === "paid");
  let base = { auto: ["anthropic", "gemini", "ollama"], "gemini-first": ["gemini", "ollama", "anthropic"], "gemini-only": ["gemini"], "claude-only": ["anthropic"], "ollama-only": ["ollama"] }[s.mode];
  if (s.privacy === "strict-offline") base = ["ollama"]; // only the local model, whatever the provider order says
  if (s.privacy === "hybrid") base = [...base.filter((p) => !isPaid(p)), ...base.filter((p) => isPaid(p))]; // free first, paid only as a fallback
  if (s.pin && base.includes(s.pin.provider)) base = [s.pin.provider, ...base.filter((p) => p !== s.pin.provider)];
  return base.filter((p) => {
    if (!configured[p]?.()) return false;
    if (s.privacy === "strict-offline" && (p !== "ollama" || !isLocalUrl(s.ollamaUrl))) return false;
    if (s.privacy === "free-only" && isPaid(p)) return false;
    if (down[p] > Date.now()) return false;
    if (isPaid(p) && (!s.allowPaid || budgetLeft("ai_usd") <= 0.05)) return false;
    // customer personal data never goes to a free-tier cloud model unless you allow it
    if (pii && p === "gemini" && s.geminiTier === "free" && !allowPII) return false;
    return true;
  });
}
