// AtelierV — Zero-Dependency Hardened HTTP Server (HackTheFashion Global'26).
// Enforces protocol-relative // rejection, POST Content-Type application/json (415),
// same-origin CSRF Origin check (403), 256 KiB payload cap (413), realpathSync containment,
// static stream error handling, and strict CSP/security headers.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAPSULE_GARMENTS, SIZES, STUDIO_LIGHTING } from '../public/engine/catalog.mjs';
import {
  FIT_PREFERENCES,
  buildStylingSpecMarkdown,
  computeReturnRoi,
  evaluateGarmentFit,
} from '../public/engine/fit_engine.mjs';
import {
  ALLOWED_CLOTHSY_HOSTS,
  CLOTHSY_DEFAULT_BASE_URL,
  fetchClothsyAccount,
  getIdempotencyCacheEntry,
  getIdempotencyCacheSize,
  isClothsyConfigured,
  resolveClothsyKey,
  setIdempotencyCacheEntry,
  submitClothsyTryOn,
  validatePublicHttpsImageUrl,
} from './clothsy_client.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const PUBLIC_DIR_REAL = fs.realpathSync(PUBLIC_DIR);

export const MAX_BODY_BYTES = 262_144; // 256 KiB

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.md': 'text/markdown; charset=utf-8',
});

const SECURITY_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: https://api.clothsyai.fabricvton.com",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '),
});

function writeJson(res, statusCode, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function guardApiPost(req, res) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.startsWith('application/json')) {
    writeJson(res, 415, { error: 'Content-Type must be application/json' });
    req.resume();
    return false;
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let originHost = '';
    try {
      originHost = new URL(String(origin)).host.toLowerCase();
    } catch {
      writeJson(res, 403, { error: 'Malformed Origin header rejected' });
      req.resume();
      return false;
    }
    const reqHost = String(req.headers.host || '').toLowerCase();
    if (!reqHost || originHost !== reqHost) {
      writeJson(res, 403, { error: 'Cross-origin POST rejected' });
      req.resume();
      return false;
    }
  }
  return true;
}

async function readJsonObjectBody(req, res) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let done = false;

    req.on('data', (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        done = true;
        writeJson(res, 413, { error: 'Request payload exceeds 256 KiB limit' }, { connection: 'close' });
        req.resume();
        resolve({ ok: false });
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({ ok: true, data: {} });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        writeJson(res, 400, { error: 'Malformed JSON body' });
        resolve({ ok: false });
        return;
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        writeJson(res, 400, { error: 'Request body must be a JSON object' });
        resolve({ ok: false });
        return;
      }
      resolve({ ok: true, data: parsed });
    });

    req.on('error', () => {
      if (done) return;
      done = true;
      if (!res.headersSent) writeJson(res, 400, { error: 'Stream interrupted' });
      resolve({ ok: false });
    });
  });
}

function validateFitBody(body) {
  const out = {};
  if (body.garmentId !== undefined) {
    if (typeof body.garmentId !== 'string' || body.garmentId.length > 64) {
      return { error: 'garmentId must be a string (<= 64 chars)' };
    }
    out.garmentId = body.garmentId;
  }
  if (body.swatchId !== undefined && body.swatchId !== null) {
    if (typeof body.swatchId !== 'string' || body.swatchId.length > 40) {
      return { error: 'swatchId must be a string (<= 40 chars)' };
    }
    out.swatchId = body.swatchId;
  }
  if (body.selectedSize !== undefined && body.selectedSize !== null) {
    if (typeof body.selectedSize !== 'string' || !SIZES.includes(body.selectedSize)) {
      return { error: `selectedSize must be one of: ${SIZES.join(', ')}` };
    }
    out.selectedSize = body.selectedSize;
  }
  if (body.profile !== undefined) {
    if (typeof body.profile !== 'object' || body.profile === null || Array.isArray(body.profile)) {
      return { error: 'profile must be an object' };
    }
    for (const field of ['heightCm', 'chestCm', 'waistCm', 'hipCm', 'shoulderCm']) {
      if (body.profile[field] !== undefined && (typeof body.profile[field] !== 'number' || !Number.isFinite(body.profile[field]))) {
        return { error: `profile.${field} must be a finite number` };
      }
    }
    if (body.profile.fitPreference !== undefined) {
      if (typeof body.profile.fitPreference !== 'string' || !Object.hasOwn(FIT_PREFERENCES, body.profile.fitPreference)) {
        return { error: `profile.fitPreference must be one of: ${Object.keys(FIT_PREFERENCES).join(', ')}` };
      }
    }
    out.profile = body.profile;
  }
  if (body.shopperRef !== undefined) {
    if (typeof body.shopperRef !== 'string' || body.shopperRef.length > 128) {
      return { error: 'shopperRef must be a string (<= 128 chars)' };
    }
    out.shopperRef = body.shopperRef;
  }
  return { value: out };
}

function resolveStaticFile(rawPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return { status: 400 };
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes('..') || decoded.includes('//')) {
    return { status: 400 };
  }
  const relPath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const candidate = path.resolve(PUBLIC_DIR_REAL, relPath);
  if (candidate !== PUBLIC_DIR_REAL && !candidate.startsWith(PUBLIC_DIR_REAL + path.sep)) {
    return { status: 403 };
  }
  let realFile;
  try {
    realFile = fs.realpathSync(candidate);
  } catch {
    return { status: 404 };
  }
  if (!realFile.startsWith(PUBLIC_DIR_REAL + path.sep)) return { status: 403 };
  let stat;
  try {
    stat = fs.lstatSync(realFile);
  } catch {
    return { status: 404 };
  }
  if (!stat.isFile()) return { status: 404 };
  return { status: 200, filePath: realFile, size: stat.size };
}

export function createAppServer({ env = process.env, clothsyBaseUrl = CLOTHSY_DEFAULT_BASE_URL, allowLoopback = false } = {}) {
  return http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const rawUrl = req.url || '/';
    if (rawUrl.startsWith('//') || rawUrl.includes('\0') || rawUrl.includes('\\')) {
      writeJson(res, 400, { error: 'Invalid request path' });
      return;
    }

    let urlObj;
    try {
      urlObj = new URL(rawUrl, 'http://127.0.0.1');
    } catch {
      writeJson(res, 400, { error: 'Malformed request URL' });
      return;
    }
    const pathname = urlObj.pathname;

    if (pathname === '/api/health' && method === 'GET') {
      writeJson(res, 200, {
        ok: true,
        service: 'atelier-clothsy-fit',
        version: '1.0.0',
        garments: CAPSULE_GARMENTS.length,
        clothsyConfigured: isClothsyConfigured(env),
        allowedClothsyHosts: ALLOWED_CLOTHSY_HOSTS,
        idempotencyCacheSize: getIdempotencyCacheSize(),
      });
      return;
    }

    if (pathname === '/api/catalog' && method === 'GET') {
      writeJson(res, 200, {
        garments: CAPSULE_GARMENTS,
        sizes: SIZES,
        lighting: STUDIO_LIGHTING,
      });
      return;
    }

    if (pathname === '/api/clothsy/account' && method === 'GET') {
      if (req.headers.origin !== undefined) {
        let originHost = '';
        try { originHost = new URL(String(req.headers.origin)).host.toLowerCase(); } catch { originHost = ''; }
        const reqHost = String(req.headers.host || '').toLowerCase();
        if (!originHost || !reqHost || originHost !== reqHost) {
          writeJson(res, 403, { error: 'Cross-origin account check rejected' });
          return;
        }
      }
      const headerKey = typeof req.headers['x-clothsy-key'] === 'string' ? req.headers['x-clothsy-key'] : null;
      const apiKey = resolveClothsyKey(headerKey, env);
      if (!apiKey) {
        writeJson(res, 200, {
          configured: false,
          mode: 'studio_preview',
          endpoint: `${CLOTHSY_DEFAULT_BASE_URL}/account`,
        });
        return;
      }
      try {
        const acct = await fetchClothsyAccount({ apiKey, baseUrl: clothsyBaseUrl, allowLoopback });
        writeJson(res, 200, { configured: true, mode: 'live_clothsy', ...acct });
      } catch (err) {
        writeJson(res, 200, {
          configured: true,
          mode: 'fallback',
          note: err instanceof Error ? err.message : 'Clothsy account check unavailable',
        });
      }
      return;
    }

    if (pathname === '/api/fit/evaluate' && method === 'POST') {
      if (!guardApiPost(req, res)) return;
      const parsed = await readJsonObjectBody(req, res);
      if (!parsed.ok) return;
      const check = validateFitBody(parsed.data);
      if (check.error) {
        writeJson(res, 400, { error: check.error });
        return;
      }
      const fit = await evaluateGarmentFit(check.value);
      const roi = computeReturnRoi({
        baselineReturnPct: fit.baselineReturnPct,
        predictedReturnPct: fit.predictedReturnPct,
      });
      writeJson(res, 200, { fit, roi });
      return;
    }

    if (pathname === '/api/tryon/preview' && method === 'POST') {
      if (!guardApiPost(req, res)) return;
      const parsed = await readJsonObjectBody(req, res);
      if (!parsed.ok) return;
      if (parsed.data.userConsent !== true) {
        writeJson(res, 400, { error: 'Explicit userConsent: true is required before generating a try-on preview' });
        return;
      }
      const check = validateFitBody(parsed.data);
      if (check.error) {
        writeJson(res, 400, { error: check.error });
        return;
      }
      let shopperImageUrl = null;
      let garmentImageUrl = null;
      if (parsed.data.shopperImageUrl !== undefined && parsed.data.shopperImageUrl !== null && parsed.data.shopperImageUrl !== '') {
        try {
          shopperImageUrl = validatePublicHttpsImageUrl(parsed.data.shopperImageUrl);
        } catch (err) {
          writeJson(res, 400, { error: `shopperImageUrl invalid: ${err.message}` });
          return;
        }
      }
      if (parsed.data.garmentImageUrl !== undefined && parsed.data.garmentImageUrl !== null && parsed.data.garmentImageUrl !== '') {
        try {
          garmentImageUrl = validatePublicHttpsImageUrl(parsed.data.garmentImageUrl);
        } catch (err) {
          writeJson(res, 400, { error: `garmentImageUrl invalid: ${err.message}` });
          return;
        }
      }

      const headerKey = typeof req.headers['x-clothsy-key'] === 'string' ? req.headers['x-clothsy-key'] : null;
      const apiKey = resolveClothsyKey(headerKey, env);
      const isLiveDispatch = Boolean(apiKey && shopperImageUrl && garmentImageUrl);

      const compositeRef = check.value.shopperRef
        || (shopperImageUrl || garmentImageUrl ? `${shopperImageUrl || ''}|${garmentImageUrl || ''}` : 'atelier-model-01');
      const fit = await evaluateGarmentFit({
        ...check.value,
        shopperRef: compositeRef,
      });

      // Namespace live vs studio preview cache keys so zero-key preview never masks a live Clothsy call!
      const cacheKey = `${isLiveDispatch ? 'live' : 'preview'}:${fit.idempotencyKey}`;
      const cached = getIdempotencyCacheEntry(cacheKey);
      if (cached) {
        writeJson(res, 200, {
          ...cached,
          cacheHit: true,
          creditsCharged: 0,
          fit,
        });
        return;
      }

      let jobPayload;
      let shouldCache = true;
      if (isLiveDispatch) {
        try {
          const liveJob = await submitClothsyTryOn({
            apiKey,
            baseUrl: clothsyBaseUrl,
            shopperImageUrl,
            garmentImageUrl,
            idempotencyKey: fit.idempotencyKey,
            userConsent: true,
            sync: parsed.data.sync === true,
            allowLoopback,
          });
          jobPayload = {
            mode: 'live_clothsy',
            idempotencyKey: fit.idempotencyKey,
            jobId: liveJob.jobId,
            status: liveJob.status,
            resultUrl: liveJob.resultUrl,
            creditsCharged: 1,
          };
        } catch (err) {
          // Never cache transient upstream failures so subsequent retries can succeed cleanly!
          shouldCache = false;
          jobPayload = {
            mode: 'studio_fallback',
            idempotencyKey: fit.idempotencyKey,
            jobId: `studio_${fit.idempotencyKey.slice(5, 17)}`,
            status: 'preview_ready',
            resultUrl: null,
            creditsCharged: 0,
            note: err instanceof Error ? err.message : 'Clothsy API unavailable; deterministic studio preview ready',
          };
        }
      } else {
        jobPayload = {
          mode: 'studio_preview',
          idempotencyKey: fit.idempotencyKey,
          jobId: `studio_${fit.idempotencyKey.slice(5, 17)}`,
          status: 'preview_ready',
          resultUrl: null,
          creditsCharged: 0,
          note: apiKey
            ? 'Provide public HTTPS shopperImageUrl + garmentImageUrl to dispatch live Clothsy v1 try-on.'
            : 'Zero-key AtelierV Studio Preview active. Set CLOTHSY_API_KEY in backend .env for live photoreal try-on.',
        };
      }

      if (shouldCache) setIdempotencyCacheEntry(cacheKey, jobPayload);
      writeJson(res, 200, { ...jobPayload, cacheHit: false, fit });
      return;
    }

    if (pathname === '/api/spec/export' && method === 'POST') {
      if (!guardApiPost(req, res)) return;
      const parsed = await readJsonObjectBody(req, res);
      if (!parsed.ok) return;
      const check = validateFitBody(parsed.data);
      if (check.error) {
        writeJson(res, 400, { error: check.error });
        return;
      }
      const fit = await evaluateGarmentFit(check.value);
      const mdBuf = Buffer.from(buildStylingSpecMarkdown(fit), 'utf8');
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'content-type': 'text/markdown; charset=utf-8',
        'content-length': String(mdBuf.length),
        'content-disposition': `attachment; filename="atelierv-${fit.garment.sku.toLowerCase()}-${fit.activeSize.toLowerCase()}.md"`,
        'cache-control': 'no-store',
      });
      res.end(mdBuf);
      return;
    }

    if (pathname.startsWith('/api/')) {
      writeJson(res, 404, { error: 'Unknown API endpoint' });
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      writeJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    const resolved = resolveStaticFile(pathname);
    if (resolved.status !== 200) {
      writeJson(res, resolved.status, { error: resolved.status === 404 ? 'Not found' : 'Forbidden path' });
      return;
    }

    const ext = path.extname(resolved.filePath).toLowerCase();
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': MIME_TYPES[ext] || 'application/octet-stream',
      'content-length': String(resolved.size),
      'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(resolved.filePath);
    stream.on('error', () => {
      if (!res.headersSent) writeJson(res, 500, { error: 'Failed to read static asset' });
      else res.destroy();
    });
    stream.pipe(res);
  });
}

export function resolveListenPort(rawPort = process.env.PORT) {
  if (rawPort === undefined || rawPort === null || String(rawPort).trim() === '') return 8080;
  const num = Number(rawPort);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error(`Invalid PORT "${rawPort}": must be integer 1..65535`);
  }
  return num;
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isEntrypoint) {
  const port = resolveListenPort(process.env.PORT);
  const host = process.env.HOST || '127.0.0.1';
  const server = createAppServer();
  server.listen(port, host, () => {
    console.log(`AtelierV Clothsy Fit Studio listening on http://${host}:${port}`);
  });
}
