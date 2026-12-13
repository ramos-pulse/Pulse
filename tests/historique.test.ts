import { test } from "node:test";
import assert from "node:assert/strict";
import { HL_MAX_CANDLES, historyMin, historyOf } from "../supabase/functions/pulse/engine/selection.ts";
import { hlCandles } from "../supabase/functions/pulse/engine/hyperliquid.ts";
import { evaluate, randomCandidate, seeded, type Market } from "../supabase/functions/pulse/engine/research.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

// 13/12 (relecture du directeur, correction 1) : avec 2 160 bougies 1h, le test (dernier tiers) dure 30 jours et
// aucune ligne n'atteint les 50 trades exigés par la porte. Le 1h perps passe à 4 800 bougies (200 jours, sous la
// limite de 5 000 bougies servies par Hyperliquid) : environ 67 jours de test.

test("historique perps 1h : au moins 4 500 bougies, sous la limite Hyperliquid, test ≥ 60 jours", () => {
  const n = historyOf("perps", "1h");
  assert.ok(n >= 4500, `perps 1h : ${n} bougies`);
  assert.ok(n <= HL_MAX_CANDLES, "Hyperliquid ne sert que les 5 000 dernières bougies");
  assert.ok(n / 3 / 24 >= 60, `test de ${(n / 3 / 24).toFixed(0)} jours`);
});

test("historique : le spot et le 15m ne changent pas", () => {
  assert.equal(historyOf("spot", "1h"), 2160);
  assert.equal(historyOf("spot", "15m"), 5760);
  assert.equal(historyOf("perps", "15m"), 5760);
});

test("historique minimal inchangé : un marché récent (1 500 bougies 1h) reste étudié", () => {
  assert.equal(historyMin("1h"), 1296);
  assert.equal(historyMin("15m"), 3456);
  assert.ok(1500 >= historyMin("1h"), "un perp coté depuis 62 jours n'est pas écarté");
});

test("hlCandles : 4 800 bougies 1h en une seule demande, toutes clôturées", async () => {
  const step = 3_600_000, now = Date.UTC(2026, 11, 13, 14, 20), end = Math.floor(now / step) * step;
  const calls: { startTime: number; endTime: number }[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (async (_u: string, init: { body: string }) => {
    const req = JSON.parse(init.body).req as { startTime: number; endTime: number };
    calls.push(req);
    const first = Math.max(req.startTime, end - HL_MAX_CANDLES * step); // seules les 5 000 dernières existent
    const rows = [];
    for (let t = Math.ceil(first / step) * step; t <= Math.min(req.endTime, end); t += step) rows.push({ t, o: "1.02", h: "1.03", l: "0.99", c: "1.01", v: "1" });
    return new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const c = await hlCandles("TEST", "1h", historyOf("perps", "1h"), end);
    assert.equal(c.length, historyOf("perps", "1h"));
    assert.equal(calls.length, 1);
    assert.ok(c.every((x) => x.t + step <= end), "aucune bougie en cours");
  } finally { globalThis.fetch = orig; }
});

test("évaluation sur 4 800 bougies : temps de calcul compatible avec la limite Supabase", () => {
  const perps: Market = { name: "Perps T", product: "hl:T", symbol: "T", kind: "perps", interval: "1h", feePct: 0.0012, hourlyCost: 0.00002, cap: 3 };
  const rnd = seeded(3), c: Candle[] = []; let p = 100;
  for (let i = 0; i < historyOf("perps", "1h"); i++) { const n = p * Math.exp(Math.sin(i / 250) * 0.002 + (rnd() - 0.5) * 0.014);
    c.push({ t: i * 3_600_000, o: p, h: Math.max(p, n) * 1.003, l: Math.min(p, n) * 0.997, c: n, v: 1 }); p = n; }
  const r2 = seeded(2), t0 = performance.now();
  for (let i = 0; i < 12; i++) evaluate(randomCandidate(r2, perps), c, perps);
  const ms = (performance.now() - t0) / 12;
  console.log(`   ~${ms.toFixed(0)} ms par stratégie (200 jours)`);
  assert.ok(ms < 400);
});

test("cycle du chercheur sur 4 800 bougies : le pire calcul d'une stratégie laisse le cycle sous 2 s", () => {
  // Le cycle (index.ts) vérifie le budget RESEARCH_BUDGET_MS (1 100 ms) AVANT chaque stratégie : il ne dépasse que de la
  // durée d'une seule stratégie. Il faut donc 1 100 ms + pire stratégie < 2 000 ms (limite Supabase).
  const BUDGET = 1100, LIMIT = 2000;
  const perps: Market = { name: "Perps T", product: "hl:T", symbol: "T", kind: "perps", interval: "1h", feePct: 0.0012, hourlyCost: 0.00002, cap: 3 };
  const rnd = seeded(7), c: Candle[] = []; let p = 100;
  for (let i = 0; i < historyOf("perps", "1h"); i++) { const n = p * Math.exp(Math.sin(i / 250) * 0.002 + (rnd() - 0.5) * 0.014);
    c.push({ t: i * 3_600_000, o: p, h: Math.max(p, n) * 1.003, l: Math.min(p, n) * 0.997, c: n, v: 1 }); p = n; }
  const r2 = seeded(5); let worst = 0, n = 0; const t0 = performance.now();
  while (performance.now() - t0 < BUDGET) { const a = performance.now(); evaluate(randomCandidate(r2, perps), c, perps); worst = Math.max(worst, performance.now() - a); n++; }
  const total = performance.now() - t0;
  console.log(`   cycle : ${n} stratégies en ${total.toFixed(0)} ms, pire ${worst.toFixed(0)} ms`);
  assert.ok(n >= 5, "au moins 5 stratégies par cycle");
  assert.ok(total < LIMIT && BUDGET + worst < LIMIT, "sous la limite de 2 s");
});
