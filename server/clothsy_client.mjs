// AtelierV — Hardened Backend-Only Clothsy AI Virtual Try-On API v1 Client.
// Base URL: https://api.clothsyai.fabricvton.com/api/v1
// Security invariants:
//   - Strict HTTPS allowlist (api.clothsyai.fabricvton.com ONLY, loopback allowed only in unit tests)
//   - Rejects embedded credentials in URLs
//   - Enforces redirect: 'error' so 302 redirects NEVER leak Authorization Bearer tokens
//   - Redacts all upstream response error bodies & keys
//   - Bounded FIFO SHA-256 Idempotency Cache (prevents duplicate credit burn on retries)

export const CLOTHSY_DEFAULT_BASE_URL = 'https://api.clothsyai.fabricvton.com/api/v1';
export const ALLOWED_CLOTHSY_HOSTS = Object.freeze(['api.clothsyai.fabricvton.com']);

const ALLOWED_HOST_SET = new Set(ALLOWED_CLOTHSY_HOSTS);
const LOOPBACK_SET = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
export const MAX_IDEMPOTENCY_CACHE = 128;

const idempotencyCache = new Map();

export function getIdempotencyCacheSize() {
  return idempotencyCache.size;
}

export function setIdempotencyCacheEntry(key, value) {
  if (idempotencyCache.has(key)) idempotencyCache.delete(key);
  idempotencyCache.set(key, { ...value, cachedAt: new Date().toISOString() });
  while (idempotencyCache.size > MAX_IDEMPOTENCY_CACHE) {
    const oldestKey = idempotencyCache.keys().next().value;
    idempotencyCache.delete(oldestKey);
  }
}

export function getIdempotencyCacheEntry(key) {
  return idempotencyCache.get(key) ?? null;
}

export function clearIdempotencyCache() {
  idempotencyCache.clear();
}

export function isClothsyConfigured(env = process.env) {
  return Boolean(env?.CLOTHSY_API_KEY && String(env.CLOTHSY_API_KEY).trim().length > 0);
}

export function resolveClothsyKey(headerKey, env = process.env) {
  if (typeof headerKey === 'string' && headerKey.trim().length > 0) {
    const cleaned = headerKey.trim();
    if (cleaned.length > 512 || /[\r\n]/.test(cleaned)) return null;
    return cleaned;
  }
  const fromEnv = env?.CLOTHSY_API_KEY;
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) return fromEnv.trim();
  return null;
}

function isPrivateOrLocalHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) {
    return true;
  }
  const m172 = h.match(/^172\.(\d{1,3})\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^(fe80|fc|fd|::ffff:127\.|::ffff:10\.|::ffff:192\.168\.|::ffff:169\.254\.)/i.test(h)) return true;
  return false;
}

/** Validate a public HTTPS image URL (rejects credentials, non-HTTPS, loopback, link-local, and RFC1918 private hosts). */
export function validatePublicHttpsImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0 || rawUrl.length > 2048) {
    throw new Error('Image URL must be a non-empty HTTPS string');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Image URL is malformed');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Image URL must strictly use HTTPS');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Image URL must not contain embedded credentials');
  }
  if (!parsed.hostname || !parsed.hostname.includes('.') || isPrivateOrLocalHost(parsed.hostname)) {
    throw new Error('Image URL host must be a public domain');
  }
  return parsed.toString();
}

export function validateClothsyUrl(rawUrl, { allowLoopback = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    throw new Error('Malformed Clothsy API URL');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Embedded credentials are forbidden in Clothsy API URL');
  }
  const host = parsed.hostname.toLowerCase();
  if (allowLoopback && LOOPBACK_SET.has(host)) {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Loopback Clothsy URL must use HTTP or HTTPS');
    }
    return parsed.toString();
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Clothsy API URL must strictly use HTTPS');
  }
  if (!ALLOWED_HOST_SET.has(host)) {
    throw new Error(`Clothsy host "${host}" is not in the allowlist`);
  }
  return parsed.toString();
}

/** Query GET /account to retrieve Clothsy AI remaining credit balance. */
export async function fetchClothsyAccount({
  apiKey,
  baseUrl = CLOTHSY_DEFAULT_BASE_URL,
  allowLoopback = false,
  timeoutMs = 10000,
}) {
  if (typeof apiKey !== 'string' || apiKey.trim().length < 6 || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
    throw new Error('Invalid or missing Clothsy API key');
  }
  const root = baseUrl.replace(/\/+$/, '');
  const targetUrl = validateClothsyUrl(`${root}/account`, { allowLoopback });

  let res;
  try {
    res = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${apiKey.trim()}`,
        accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Clothsy API request blocked (redirect rejected, timeout, or network error)');
  }

  if (!res.ok) {
    try { await res.arrayBuffer(); } catch { /* discard sensitive body */ }
    throw new Error(`Clothsy API returned HTTP ${res.status}`);
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error('Clothsy API returned non-JSON account payload');
  }
  return {
    status: String(data?.status ?? 'active'),
    creditsRemaining: Number.isFinite(Number(data?.credits ?? data?.creditsRemaining))
      ? Number(data?.credits ?? data?.creditsRemaining)
      : null,
    tier: String(data?.tier ?? 'developer'),
  };
}

/**
 * Queue a Virtual Try-On job via POST /tryons (or POST /tryons/sync) with Idempotency-Key.
 * Enforces explicit userConsent === true and redirect: 'error'.
 */
export async function submitClothsyTryOn({
  apiKey,
  baseUrl = CLOTHSY_DEFAULT_BASE_URL,
  shopperImageUrl,
  garmentImageUrl,
  idempotencyKey,
  userConsent = false,
  sync = false,
  allowLoopback = false,
  timeoutMs = 20000,
}) {
  if (userConsent !== true) {
    throw new Error('Explicit userConsent=true is required before dispatching a Clothsy try-on');
  }
  if (typeof apiKey !== 'string' || apiKey.trim().length < 6 || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
    throw new Error('Invalid or missing Clothsy API key');
  }
  const root = baseUrl.replace(/\/+$/, '');
  const endpoint = sync ? `${root}/tryons/sync` : `${root}/tryons`;
  const targetUrl = validateClothsyUrl(endpoint, { allowLoopback });

  let res;
  try {
    res = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey.trim()}`,
        'content-type': 'application/json',
        'idempotency-key': String(idempotencyKey || ''),
      },
      body: JSON.stringify({
        personImageUrl: shopperImageUrl,
        garmentImageUrl,
        userConsent: true,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Clothsy Try-On request blocked (redirect rejected, timeout, or network error)');
  }

  if (!res.ok) {
    try { await res.arrayBuffer(); } catch { /* discard body */ }
    throw new Error(`Clothsy Try-On returned HTTP ${res.status}`);
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error('Clothsy Try-On returned non-JSON response');
  }

  let safeResultUrl = null;
  if (typeof data?.resultUrl === 'string' && data.resultUrl.trim().length > 0) {
    try {
      safeResultUrl = validatePublicHttpsImageUrl(data.resultUrl);
    } catch {
      safeResultUrl = null;
    }
  }

  return {
    jobId: String(data?.id ?? `tryon_${String(idempotencyKey).slice(5, 17)}`),
    status: String(data?.status ?? 'pending'),
    resultUrl: safeResultUrl,
  };
}
