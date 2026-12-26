import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAPSULE_GARMENTS, SIZES } from '../public/engine/catalog.mjs';
import {
  buildStylingSpecMarkdown,
  computeIdempotencyKey,
  computeReturnRoi,
  evaluateGarmentFit,
} from '../public/engine/fit_engine.mjs';
import {
  MAX_IDEMPOTENCY_CACHE,
  clearIdempotencyCache,
  fetchClothsyAccount,
  getIdempotencyCacheSize,
  setIdempotencyCacheEntry,
  submitClothsyTryOn,
  validateClothsyUrl,
  validatePublicHttpsImageUrl,
} from '../server/clothsy_client.mjs';
import {
  MAX_BODY_BYTES,
  createAppServer,
  resolveListenPort,
} from '../server/http_server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

test('all 6 capsule garments compute valid XS–XXL confidence, tension zones, return-rate delta, and spec markdown', async () => {
  assert.equal(CAPSULE_GARMENTS.length, 6);
  for (const g of CAPSULE_GARMENTS) {
    const res = await evaluateGarmentFit({
      garmentId: g.id,
      profile: { heightCm: 174, chestCm: 96, waistCm: 80, hipCm: 98, shoulderCm: 43, fitPreference: 'regular' },
    });
    assert.ok(SIZES.includes(res.recommendedSize));
    assert.equal(res.sizeMatrix.length, 6);
    assert.equal(res.activeEval.zones.length, 4);
    assert.ok(res.activeEval.confidencePct >= 75, `Expected confident recommendation for ${g.id}, got ${res.activeEval.confidencePct}`);
    assert.ok(res.predictedReturnPct < res.baselineReturnPct, `Expected return-rate reduction for ${g.id}`);
    assert.match(res.idempotencyKey, /^idem_[0-9a-f]{24}$/);

    const md = buildStylingSpecMarkdown(res);
    assert.ok(md.includes(g.sku));
    assert.ok(md.includes(res.idempotencyKey));
  }

  // Sizing down sharply should trigger TIGHT zone warning and higher return risk
  const tightEval = await evaluateGarmentFit({
    garmentId: 'blazer-sculpt-02',
    selectedSize: 'XS',
    profile: { heightCm: 184, chestCm: 112, waistCm: 98, hipCm: 110, shoulderCm: 48 },
  });
  assert.ok(tightEval.activeEval.tightZones >= 2);
  assert.equal(tightEval.verdict, 'SIZE UP ADVISED');

  const roi = computeReturnRoi({ monthlyOrders: 5000, avgOrderUsd: 300, returnHandlingUsd: 25, baselineReturnPct: 35, predictedReturnPct: 10 });
  assert.equal(roi.avoidedReturnsYr, 15000);
  assert.ok(roi.annualSavingsUsd > 1_000_000);
});

test('SHA-256 idempotency key is deterministic and FIFO cache stays strictly bounded at MAX=128', async () => {
  const k1 = await computeIdempotencyKey({ shopperRef: 'user-a', garmentId: 'trench-atelier-01', swatchId: 'camel', size: 'M' });
  const k2 = await computeIdempotencyKey({ shopperRef: 'user-a', garmentId: 'trench-atelier-01', swatchId: 'camel', size: 'M' });
  const k3 = await computeIdempotencyKey({ shopperRef: 'user-a', garmentId: 'trench-atelier-01', swatchId: 'obsidian', size: 'M' });
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);

  clearIdempotencyCache();
  for (let i = 0; i < MAX_IDEMPOTENCY_CACHE + 35; i += 1) {
    setIdempotencyCacheEntry(`idem_test_${i}`, { jobId: `j_${i}` });
  }
  assert.equal(getIdempotencyCacheSize(), MAX_IDEMPOTENCY_CACHE);
  clearIdempotencyCache();
});

test('Clothsy AI client enforces HTTPS allowlist, consent gate, 302 redirect block, and error redaction', async () => {
  assert.throws(() => validateClothsyUrl('http://api.clothsyai.fabricvton.com/api/v1/account'), /HTTPS/);
  assert.throws(() => validateClothsyUrl('https://evil.example/api/v1/tryons'), /allowlist/);
  assert.throws(() => validateClothsyUrl('https://u:p@api.clothsyai.fabricvton.com/api/v1/account'), /credentials/);
  assert.equal(
    validateClothsyUrl('https://api.clothsyai.fabricvton.com/api/v1/tryons'),
    'https://api.clothsyai.fabricvton.com/api/v1/tryons',
  );

  await assert.rejects(
    () => submitClothsyTryOn({ apiKey: 'clothsy_demo_123456', userConsent: false, allowLoopback: true }),
    /userConsent=true/,
  );

  // Live 302 redirect sink proving Bearer token never forwards
  let sinkHit = false;
  const sink = http.createServer((req, res) => { sinkHit = true; res.writeHead(200); res.end('{}'); });
  await new Promise((r) => sink.listen(0, '127.0.0.1', r));
  const sinkPort = sink.address().port;

  const mockClothsy = http.createServer((req, res) => {
    if (req.url === '/api/v1/account' && req.headers.authorization === 'Bearer mock-secret-key-999') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'active', credits: 94, tier: 'hackathon' }));
      return;
    }
    if (req.url === '/api/v1/tryons') {
      res.writeHead(302, { location: `http://127.0.0.1:${sinkPort}/steal` });
      res.end();
      return;
    }
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ internal: 'SECRET_UPSTREAM_DIAGNOSTIC_DO_NOT_ECHO' }));
  });
  await new Promise((r) => mockClothsy.listen(0, '127.0.0.1', r));
  const mockPort = mockClothsy.address().port;

  try {
    const acct = await fetchClothsyAccount({
      apiKey: 'mock-secret-key-999',
      baseUrl: `http://127.0.0.1:${mockPort}/api/v1`,
      allowLoopback: true,
    });
    assert.equal(acct.creditsRemaining, 94);

    await assert.rejects(
      () => submitClothsyTryOn({
        apiKey: 'mock-secret-key-999',
        baseUrl: `http://127.0.0.1:${mockPort}/api/v1`,
        shopperImageUrl: 'https://cdn.example/s.jpg',
        garmentImageUrl: 'https://cdn.example/g.jpg',
        idempotencyKey: 'idem_123456',
        userConsent: true,
        allowLoopback: true,
      }),
      (err) => {
        assert.match(err.message, /redirect rejected|blocked/i);
        assert.ok(!err.message.includes('mock-secret-key-999'));
        return true;
      },
    );
    assert.equal(sinkHit, false, '302 redirect sink must NEVER be hit');
  } finally {
    mockClothsy.close();
    sink.close();
  }
});

test('HTTP server E2E: catalog, fit eval, tryon consent & idempotency cache hit, CSRF 415/403, //->400, 400, 413, traversal', async () => {
  assert.equal(resolveListenPort(undefined), 8080);
  assert.throws(() => resolveListenPort('0'), /Invalid PORT/);
  assert.throws(() => resolveListenPort('99999'), /Invalid PORT/);

  clearIdempotencyCache();
  const server = createAppServer({ env: {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const hRes = await fetch(`${base}/api/health`);
    assert.equal(hRes.status, 200);
    assert.equal(hRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(hRes.headers.get('x-content-type-options'), 'nosniff');
    const hJson = await hRes.json();
    assert.equal(hJson.garments, 6);

    // Try-on without consent -> 400
    const noConsent = await fetch(`${base}/api/tryon/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ garmentId: 'trench-atelier-01', userConsent: false }),
    });
    assert.equal(noConsent.status, 400);

    // First try-on with consent -> cacheHit: false; second identical call -> cacheHit: true (0 credits)
    const first = await (await fetch(`${base}/api/tryon/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ garmentId: 'trench-atelier-01', swatchId: 'camel', selectedSize: 'M', userConsent: true }),
    })).json();
    assert.equal(first.cacheHit, false);

    const second = await (await fetch(`${base}/api/tryon/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ garmentId: 'trench-atelier-01', swatchId: 'camel', selectedSize: 'M', userConsent: true }),
    })).json();
    assert.equal(second.cacheHit, true);
    assert.equal(second.creditsCharged, 0);

    // Spec Markdown export
    const specRes = await fetch(`${base}/api/spec/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ garmentId: 'silk-slip-04' }),
    });
    assert.equal(specRes.status, 200);
    assert.ok(specRes.headers.get('content-type').includes('text/markdown'));

    // CSRF 415 & 403
    const plainRes = await fetch(`${base}/api/fit/evaluate`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ garmentId: 'trench-atelier-01' }),
    });
    assert.equal(plainRes.status, 415);

    const evilOrigin = await fetch(`${base}/api/fit/evaluate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ garmentId: 'trench-atelier-01' }),
    });
    assert.equal(evilOrigin.status, 403);

    // Malformed / invalid JSON -> 400
    for (const bad of ['null', '[]', '"str"', '{broken', JSON.stringify({ selectedSize: 'XXXL' })]) {
      const bRes = await fetch(`${base}/api/fit/evaluate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: bad,
      });
      assert.equal(bRes.status, 400, `Expected 400 for ${bad}, got ${bRes.status}`);
    }

    // Oversized payload -> clean 413
    const bigRes = await fetch(`${base}/api/fit/evaluate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'A'.repeat(MAX_BODY_BYTES + 2048) }),
    });
    assert.equal(bigRes.status, 413);

    // Protocol-relative // & traversal probes -> 400/403/404
    for (const badPath of ['//package.json', '/%2e%2e/package.json', '/..%5cserver/http_server.mjs', '/%00index.html']) {
      const pRes = await fetch(`${base}${badPath}`);
      assert.ok([400, 403, 404].includes(pRes.status), `Expected 400/403/404 for ${badPath}, got ${pRes.status}`);
    }

    // Static assets -> 200
    for (const okPath of ['/', '/styles.css', '/js/app.mjs', '/js/visuals.mjs', '/engine/fit_engine.mjs']) {
      const sRes = await fetch(`${base}${okPath}`);
      assert.equal(sRes.status, 200, `Expected 200 for ${okPath}`);
    }
  } finally {
    server.close();
  }
});

test('regression: prototype fitPreference guard, public HTTPS image URL validation, and live/fallback cache isolation', async () => {
  // 1. Prototype property fitPreference: "constructor" never poisons telemetry with NaN
  const safeFit = await evaluateGarmentFit({
    garmentId: 'trench-atelier-01',
    profile: { fitPreference: 'constructor' },
  });
  assert.equal(safeFit.profile.fitPreference, 'regular');
  for (const z of safeFit.activeEval.zones) {
    assert.ok(Number.isFinite(z.targetEaseCm) && Number.isFinite(z.deltaCm));
  }

  // 2. Public HTTPS image URL validator rejects private, loopback, link-local, creds, and bare schemes
  for (const badUrl of [
    'https://',
    'http://cdn.example.com/a.jpg',
    'https://user:pass@cdn.example.com/a.jpg',
    'https://127.0.0.1/a.jpg',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/internal.jpg',
    'https://192.168.1.10/local.jpg',
    'https://localhost/test.jpg',
  ]) {
    assert.throws(() => validatePublicHttpsImageUrl(badUrl), `Expected rejection for ${badUrl}`);
  }
  assert.equal(validatePublicHttpsImageUrl('https://cdn.example.com/look.jpg'), 'https://cdn.example.com/look.jpg');

  // 3. Preview cache never masks live Clothsy call, and transient fallback errors are NOT cached
  let failOnce = true;
  let liveCalls = 0;
  const mockClothsy = http.createServer((req, res) => {
    if (req.url === '/api/v1/tryons') {
      liveCalls += 1;
      if (failOnce) {
        failOnce = false;
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'temporary outage' }));
        return;
      }
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'tryon_live_ok', status: 'pending', resultUrl: 'https://cdn.example.com/out.png' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => mockClothsy.listen(0, '127.0.0.1', r));
  const mockPort = mockClothsy.address().port;

  clearIdempotencyCache();
  const appServer = createAppServer({
    env: {},
    clothsyBaseUrl: `http://127.0.0.1:${mockPort}/api/v1`,
    allowLoopback: true,
  });
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  const port = appServer.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // Reject prototype fitPreference & bad image URLs via HTTP 400
    const badPrefRes = await fetch(`${base}/api/fit/evaluate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ garmentId: 'trench-atelier-01', profile: { fitPreference: 'constructor' } }),
    });
    assert.equal(badPrefRes.status, 400);

    const badImgRes = await fetch(`${base}/api/tryon/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        garmentId: 'trench-atelier-01',
        userConsent: true,
        shopperImageUrl: 'https://169.254.169.254/latest',
      }),
    });
    assert.equal(badImgRes.status, 400);

    // Cross-origin GET /api/clothsy/account -> 403
    const crossAcct = await fetch(`${base}/api/clothsy/account`, {
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(crossAcct.status, 403);

    const payload = {
      garmentId: 'trench-atelier-01',
      swatchId: 'camel',
      selectedSize: 'M',
      userConsent: true,
      shopperImageUrl: 'https://cdn.example.com/shopper.jpg',
      garmentImageUrl: 'https://cdn.example.com/trench.jpg',
    };

    // Call A: zero-key preview -> studio_preview cached under preview:*
    const p1 = await (await fetch(`${base}/api/tryon/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })).json();
    assert.equal(p1.mode, 'studio_preview');
    assert.equal(liveCalls, 0);

    // Call B: live key with same payload -> NOT masked by preview cache, hits 503 -> studio_fallback (NOT cached!)
    const l1 = await (await fetch(`${base}/api/tryon/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-clothsy-key': 'live-test-key-12345' },
      body: JSON.stringify(payload),
    })).json();
    assert.equal(l1.mode, 'studio_fallback');
    assert.equal(l1.cacheHit, false);
    assert.equal(liveCalls, 1);

    // Call C: retry with live key -> succeeds with live_clothsy (proving transient 503 wasn't cached!)
    const l2 = await (await fetch(`${base}/api/tryon/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-clothsy-key': 'live-test-key-12345' },
      body: JSON.stringify(payload),
    })).json();
    assert.equal(l2.mode, 'live_clothsy');
    assert.equal(l2.cacheHit, false);
    assert.equal(l2.jobId, 'tryon_live_ok');
    assert.equal(liveCalls, 2);

    // Call D: duplicate live call -> cacheHit: true (0 extra credits, liveCalls stays 2!)
    const l3 = await (await fetch(`${base}/api/tryon/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-clothsy-key': 'live-test-key-12345' },
      body: JSON.stringify(payload),
    })).json();
    assert.equal(l3.mode, 'live_clothsy');
    assert.equal(l3.cacheHit, true);
    assert.equal(l3.creditsCharged, 0);
    assert.equal(liveCalls, 2);
  } finally {
    appServer.close();
    mockClothsy.close();
  }
});

test('repository hygiene: zero secret prefixes or local paths committed', () => {
  const dirs = [path.join(REPO_ROOT, 'server'), path.join(REPO_ROOT, 'public')];
  const forbidden = [/clothsy_live_[A-Za-z0-9]{12,}/, /sk-proj-[A-Za-z0-9]{20,}/, /ghp_[A-Za-z0-9]{20,}/, /C:\\Users\\/i];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else {
        const text = fs.readFileSync(full, 'utf8');
        for (const re of forbidden) assert.equal(re.test(text), false, `Forbidden pattern ${re} in ${full}`);
      }
    }
  };
  for (const d of dirs) walk(d);
});
