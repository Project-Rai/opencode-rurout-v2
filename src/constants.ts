export { API_KEY_ENV, BASE_URL_ENV, DEFAULT_BASE_URLS, PROVIDER_ID, PROVIDER_NAME } from "./branding.js";
export const DISCOVERY_TIMEOUT_MS = 15000;
export const PROVIDER_PACKAGE = "@opencode/ai/providers/openai-compatible";
export const FALLBACK_CONTEXT = 200000;
export const FALLBACK_OUTPUT = 32000;
// Mid-session domain monitor. OpenCode 2.x gives the provider only serializable
// settings, so a dead domain can only be fixed by republishing `baseURL`.
// 30 s keeps the worst-case window of failed requests short while costing one
// tiny GET /models per 30 s per running client (thousands of clients stay
// negligible next to normal traffic); 5 s is enough for a healthy connect+TLS.
export const DOMAIN_PROBE_INTERVAL_MS = 30_000;
export const DOMAIN_PROBE_TIMEOUT_MS = 5_000;
// A higher-priority domain must answer this many consecutive probes before the
// plugin moves back to it, so a flapping domain cannot make the address bounce.
export const DOMAIN_FAILBACK_CONFIRMATIONS = 2;
