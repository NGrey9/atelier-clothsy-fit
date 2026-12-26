# HackTheFashion Global'26 — Submission Dossier (`AtelierV`)

> **Action Reminder After Devpost Registration:** HackTheFashion Global'26 emails participants a form within **96 hours of registration** granting **100 free Clothsy AI API credits**. Once received, place your backend key in `.env` (`CLOTHSY_API_KEY=...`) to demo live photoreal Clothsy v1 try-on generation alongside AtelierV's biomimetic fit-telemetry studio!

---

## 1. Devpost Submission Copy-Paste Pack

- **Project Name:** `AtelierV — AI Virtual Try-On & Biomimetic Fit-Telemetry Studio`
- **Tagline (<= 140 chars):** `Editorial virtual try-on & biomimetic XS–XXL fabric-tension studio with Clothsy AI v1 credit-deduplicated backend & return-rate ROI telemetry.`
- **GitHub Repository:** `https://github.com/NGrey9/atelier-clothsy-fit`
- **Built With:** `node.js`, `javascript`, `clothsy-ai-api`, `svg`, `web-crypto-api`, `html5`, `css3`

### Inspiration
Size-and-fit uncertainty causes 25–42% return rates across luxury outerwear, structured tailoring, and silk eveningwear — destroying merchant margins and generating millions of unnecessary reverse-logistics parcels. Shoppers need BOTH visual try-on confidence (powered by **Clothsy AI API v1**) AND objective, fabric-aware fit telemetry explaining *why* a size fits across shoulders, chest, waist, and hips.

### What It Does
**AtelierV** pairs an editorial high-fashion runway fitting room with:
1. **Biomimetic 4-Zone Fit-Confidence & Tension Mapping:** Evaluates real XS–XXL garment grading charts against user measurements and fabric stretch elasticity (`1%` raw selvedge twill vs `18%` ribbed cashmere), rendering live anatomical strain rings (`OPTIMAL` / `SNUG` / `RELAXED` / `TIGHT`) and predicted return-rate reduction.
2. **Production-Hardened Clothsy AI v1 Backend (`server/clothsy_client.mjs`):** Integrates `https://api.clothsyai.fabricvton.com/api/v1` (`GET /account`, `POST /tryons`, `POST /tryons/sync`) with **SHA-256 Idempotency-Key deduplication** (so duplicate user clicks cost `0` extra Clothsy credits!) and an explicit **`userConsent: true`** biometric consent gate.
3. **Merchant Return-Rate & CO₂e ROI Calculator + 1-Click Styling Spec Export:** Translates improved fit confidence directly into annual dollar savings and avoided shipping carbon.

---

## 2. Under-3-Minute Demo Video Script (`2:30` target)

| Time | Screen / Action | Narration |
| :--- | :--- | :--- |
| `0:00 – 0:30` | **Fitting Atelier — Saint-Honoré Structured Trench** | "Meet **AtelierV**, an editorial AI virtual try-on and biomimetic fit-confidence studio built for HackTheFashion Global'26 and Clothsy AI API v1. On the center stage, we see our structured gabardine trench with live 4-zone fabric tension telemetry predicting 98% fit confidence in Size M — slashing return risk from 34.5% down to under 8%." |
| `0:30 – 1:10` | **Switch to `Vespera Blazer` → Click `XS` vs `M` → Adjust Chest Slider + Colorways + Lighting** | "Watch what happens when a shopper tests Size XS on a 2%-stretch virgin merino blazer: the biomimetic tension rings immediately flag crimson `TIGHT` strain across shoulders and chest and advise sizing up. Switching swatches or studio lighting (`Runway Noir`, `Parisian Daylight`, `Golden Hour`) updates fabric weave and SHA-256 idempotency keys in real time." |
| `1:10 – 1:55` | **Switch to `Clothsy AI Studio` → Click `Generate Try-On` TWICE** | "Our backend-only Clothsy AI v1 connector enforces explicit biometric consent and computes a deterministic SHA-256 `Idempotency-Key` over shopper, garment, colorway, and size. Click once to dispatch — click a second time and our bounded cache serves a `CACHE HIT` at **zero extra Clothsy credits**, protecting merchant API spend." |
| `1:55 – 2:30` | **Switch to `Return ROI & Security` → Click `Export Spec .md`** | "Finally, brands can model exact annual margin and CO₂e savings from reduced size returns, export 1-click Markdown styling specs, and deploy with zero runtime dependencies and full SSRF/CSRF security tests passing. Thank you!" |
