# AtelierV — AI Virtual Try-On & Biomimetic Fit-Telemetry Studio

> **Built for HackTheFashion Global'26** · **Powered by Clothsy AI API v1 (`api.clothsyai.fabricvton.com`)** · **Zero External Dependencies** · **MIT Open Source**

**AtelierV** combines an editorial Parisian couture try-on studio with a deterministic **biomimetic garment fit-confidence & fabric-tension engine** and a hardened backend-only **Clothsy AI Virtual Try-On API v1** connector — solving fashion e-commerce's #1 margin killer: **size-related returns (25–42% across luxury outerwear, tailoring, and silk eveningwear)**.

---

## Key Capabilities

1. **Curated 6-Piece Designer Capsule & Editorial Runway Visualizer (`public/js/visuals.mjs`):**
   - 6 architectural silhouettes (*Saint-Honoré Structured Trench*, *Vespera Double-Breasted Blazer*, *Lumen 12-Gauge Ribbed Cashmere*, *Solstice Bias-Cut Mulberry Silk Gown*, *Kyoto 14oz Raw Selvedge Jacket*, *Aéro Technical Silk-Organza Bomber*) with real fabric weave patterns (`twill`, `herringbone`, `rib`, `silk`), 18 colorway swatches, and 3 studio lighting presets (`Runway Noir`, `Parisian Daylight`, `Golden Hour`).
2. **Biomimetic 4-Zone Fabric Tension & Size-Confidence Engine (`public/engine/fit_engine.mjs`):**
   - Evaluates **XS–XXL** real pattern-grading charts against shopper measurements (`Height`, `Chest/Bust`, `Waist`, `Hip`, `Shoulder Width`, `Tailored / Regular / Relaxed` preference) and fabric stretch modulus (`1%` raw selvedge vs `18%` ribbed cashmere).
   - Overlays live 4-zone anatomical strain callouts (`OPTIMAL`, `SNUG`, `RELAXED`, `TIGHT`) and predicts exact e-commerce return-rate reduction (`e.g. 34.5% → 7.2%`).
3. **Hardened Backend-Only Clothsy AI v1 Integration (`server/clothsy_client.mjs`):**
   - Integrates official Clothsy AI API v1 (`https://api.clothsyai.fabricvton.com/api/v1` — `GET /account`, `POST /tryons`, `POST /tryons/sync`) with **SHA-256 Content-Hash Idempotency Caching** (`idem_<sha256>`) preventing duplicate credit charges on repeat clicks, plus an explicit **`userConsent: true`** biometric consent gate.
   - **Zero-Key Studio Preview Mode:** Runs 100% live and interactively on both localhost and static GitHub Pages with zero API keys required.
4. **Merchant Return-Rate & CO₂e ROI Simulator + 1-Click Spec Export:**
   - Quantifies annual margin saved, avoided reverse-logistics parcels, and CO₂e emissions saved per year, plus exports a clean Markdown Styling & Fit Spec sheet.

---

## Quick Start (Zero Dependencies · Node >= 20)

```bash
git clone https://github.com/NGrey9/atelier-clothsy-fit.git
cd atelier-clothsy-fit
npm test       # Runs fit/return-risk math, SHA-256 idempotency, 302-redirect-guard, CSRF 415/403 & hygiene tests
npm start      # Starts live studio at http://127.0.0.1:8080
```

### Connecting Live Clothsy AI Credits (Optional)
1. Copy `.env.example` to `.env` and set `CLOTHSY_API_KEY=clothsy_live_...` (backend-only; NEVER exposed in browser bundles).
2. Restart `npm start` — AtelierV automatically unlocks live `GET /api/v1/account` credit checks and `POST /api/v1/tryons` dispatch with SHA-256 credit deduplication!

## Security Invariants Tested (`tests/atelierv.test.mjs`)

- Strict HTTPS allowlist (`api.clothsyai.fabricvton.com` only) + embedded-credential rejection.
- `redirect: 'error'` verified against a live local 302 redirect sink (Bearer key never forwards).
- Explicit `userConsent: true` enforcement (`HTTP 400` without consent) & bounded FIFO SHA-256 idempotency cache (`MAX=128`).
- Same-origin `Origin` CSRF guard (`403`), JSON-only POST (`415`), protocol-relative `// -> 400`, `256 KiB` body cap (`413`), `realpathSync` traversal guard, stream error handler, and strict CSP/framing headers.

## License

MIT © 2026 Thanh Nhan Nguyen (`NhanNT Studio`)
