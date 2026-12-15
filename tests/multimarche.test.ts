// 13/12 (go de Ramos 13:20, choix A de 15:07) : multi-marché — un même réglage jugé sur 5 à 10 marchés liquides à la fois.
// Prix et marchés inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MULTI, affordable, candleWeight, cyclePlan, cycleWeight, fundingWeight, fundingPoints, basketCount, multiBlocked, multiMark, worthMulti, basketOf, dedupLog, evaluateMulti, multiAssets, multiKey, paperMulti, type MultiSet } from "../supabase/functions/pulse/engine/multimarche.ts";
import { candidateKey, evaluate, randomCandidate, seeded, type Candidate, type Market } from "../supabase/functions/pulse/engine/research.ts";
import { GATE } from "../supabase/functions/pulse/engine/selection.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000;
const mk = (sym: string, iv: "1h" | "15m" = "1h"): Market => ({ name: `Perps ${sym}`, product: `hl:${sym}`, symbol: sym, kind: "perps", interval: iv, feePct: 0.0012, hourlyCost: 0.00002, cap: 3 });
function series(seed: number, n: number, step = H): Candle[] {
  const rnd = seeded(seed), c: Candle[] = []; let p = 100;
  for (let i = 0; i < n; i++) { const x = p * Math.exp(Math.sin(i / 120) * 0.004 + (rnd() - 0.5) * 0.016);
    c.push({ t: i * step, o: p, h: Math.max(p, x) * 1.003, l: Math.min(p, x) * 0.997, c: x, v: 1 }); p = x; }
  return c;
}
const T = (side: "long" | "short", t0: number, pnlPct: number) => ({ side, entry: 1.02, exit: 0.99, pnlPct, reason: "x", t: t0 + 5 * H, t0 });

test("dédoublonnage : même heure et même côté sur deux marchés = un seul trade (gain moyen)", () => {
  const out = dedupLog([[T("long", 10 * H, 2), T("short", 30 * H, -1)], [T("long", 10 * H + 20 * 60_000, 4), T("short", 10 * H, 1)]]);
  assert.equal(out.length, 3, "long 10 h (×2 → 1), short 10 h, short 30 h");
  const lg = out.find((x) => x.side === "long")!;
  assert.equal(lg.pnlPct, 3);
  assert.deepEqual(out.map((x) => x.t), [...out.map((x) => x.t)].sort((a, b) => a - b), "trié par date");
});

test("panier : marché principal d'abord, distinct, 5 à 10 marchés ; trop peu de marchés → null", () => {
  const list = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG", "HHH", "III", "JJJ", "KKK", "LLL"].map((a) => ({ asset: a, candles: `hl:${a}` }));
  const b = basketOf(list, "DDD")!;
  assert.equal(b[0]!.asset, "DDD");
  assert.equal(b.length, MULTI.size);
  assert.equal(new Set(b.map((x) => x.asset)).size, b.length);
  assert.ok(MULTI.size >= MULTI.min && MULTI.size <= MULTI.max && MULTI.min >= 5 && MULTI.max <= 12); // 16/12 : panier relevé à 12 (choix B de Ramos, changement voulu)
  assert.equal(basketOf(list.slice(0, 4), "AAA"), null);
  assert.equal(basketOf(list, "ZZZ"), null, "marché principal absent de la liste");
});

test("6 copies du MÊME marché = le marché seul (le dédoublonnage n'ajoute aucun trade)", () => {
  const c0 = series(11, 2400), rnd = seeded(4);
  let compared = 0;
  for (let i = 0; i < 8; i++) {
    const cand = randomCandidate(rnd, mk("AAA"));
    const one = evaluate(cand, c0, mk("AAA"), { trials: 40 });
    const sets: MultiSet[] = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"].map((s) => ({ m: mk(s), candles: c0 }));
    const multi = evaluateMulti(cand, sets, 40)!;
    assert.equal(multi.test.trades, one.test.trades);
    assert.equal(multi.train.trades, one.train.trades);
    if (one.test.trades) { assert.ok(Math.abs(multi.test.profitFactor - one.test.profitFactor) < 1e-9); compared++; }
    assert.equal(multi.verdict, one.verdict);
  }
  assert.ok(compared > 0);
});

test("marchés indépendants : plus de trades de test qu'un marché seul, même porte (50 trades, PF, chance)", () => {
  const rnd = seeded(9); let more = 0, n = 0;
  const sets: MultiSet[] = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"].map((s, i) => ({ m: mk(s), candles: series(100 + i, 2400) }));
  for (let i = 0; i < 10; i++) {
    const cand = randomCandidate(rnd, mk("AAA"));
    const one = evaluate(cand, sets[0]!.candles, mk("AAA"), { trials: 40 });
    const multi = evaluateMulti(cand, sets, 40)!;
    if (one.test.trades > 0) { n++; if (multi.test.trades > one.test.trades) more++; }
    assert.equal(multi.test.multi?.markets.join(","), "AAA,BBB,CCC,DDD,EEE,FFF");
    assert.ok((multi.test.multi?.raw ?? 0) >= multi.test.trades, "brut ≥ dédoublonné");
    if (multi.verdict === "prometteuse") assert.ok(multi.test.trades >= GATE.minTestTrades && (multi.test.luck ?? 1) <= GATE.maxLuck && multi.test.profitFactor >= GATE.minTestPF);
    if (multi.test.trades < GATE.minTestTrades) assert.notEqual(multi.verdict, "prometteuse");
  }
  assert.ok(n > 0 && more / n >= 0.8, `${more}/${n}`);
});

test("multi-marché : chaque marché est simulé avec ses propres bougies (le réglage, pas le marché, est commun)", () => {
  const cand = randomCandidate(seeded(1), mk("AAA"));
  const a = evaluateMulti(cand, ["AAA", "BBB", "CCC", "DDD", "EEE"].map((s, i) => ({ m: mk(s), candles: series(200 + i, 2400) })), 10)!;
  const b = evaluateMulti(cand, ["AAA", "BBB", "CCC", "DDD", "EEE"].map((s) => ({ m: mk(s), candles: series(200, 2400) })), 10)!;
  assert.ok(a.test.multi!.raw !== b.test.multi!.raw || a.test.trades !== b.test.trades);
});

test("budget : arrêt entre deux marchés quand le temps manque → null (rien d'écrit)", () => {
  const cand = randomCandidate(seeded(2), mk("AAA"));
  let calls = 0;
  const r = evaluateMulti(cand, ["AAA", "BBB", "CCC", "DDD", "EEE"].map((s, i) => ({ m: mk(s), candles: series(300 + i, 1200) })), 10, () => ++calls < 3);
  assert.equal(r, null);
});

test("papier multi-marché : 15 trades après la découverte, tous marchés ensemble, frais ×2, même dédoublonnage", () => {
  const c0 = series(21, 2400), since = c0[1800]!.t;
  const cand = randomCandidate(seeded(6), mk("AAA"));
  const same = paperMulti(cand, ["AAA", "BBB", "CCC", "DDD", "EEE"].map((s) => ({ m: mk(s), candles: c0 })), since);
  const one = paperMulti(cand, [{ m: mk("AAA"), candles: c0 }], since);
  assert.equal(same.trades, one.trades, "copies identiques : aucun trade en plus");
  const many = paperMulti(cand, ["AAA", "BBB", "CCC", "DDD", "EEE"].map((s, i) => ({ m: mk(s), candles: series(400 + i, 2400) })), since);
  assert.equal(many.ok, many.trades >= GATE.paperTrades && many.meanPct > 0);
});

test("réel : un plan multi-marché trade sur ses marchés encore listés ; une ligne simple garde son marché", () => {
  const listed = ["AAA", "BBB", "DDD"].map((a) => ({ asset: a, candles: `hl:${a}` }));
  assert.deepEqual(multiAssets({ symbol: "AAA", test: { multi: { markets: ["AAA", "BBB", "CCC", "DDD"], raw: 1 } } }, listed), ["AAA", "BBB", "DDD"]);
  assert.deepEqual(multiAssets({ symbol: "AAA", test: {} }, listed), ["AAA"]);
});

test("clé multi-marché distincte de la clé d'un marché seul (pas de collision avec les anciennes lignes)", () => {
  const cand: Candidate = randomCandidate(seeded(3), mk("AAA"));
  assert.notEqual(multiKey(cand), candidateKey(cand));
  assert.ok(multiKey(cand).startsWith("multi|"));
});

test("15m redevient possible : sur 6 marchés indépendants, 3 fois plus de trades de test qu'un seul, et 50 atteignables", () => {
  const rnd = seeded(12), one: number[] = [], six: number[] = [];
  const sets: MultiSet[] = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"].map((s, i) => ({ m: mk(s, "15m"), candles: series(500 + i, 5000, 900_000) }));
  for (let i = 0; i < 16; i++) { const c = randomCandidate(rnd, mk("AAA", "15m"), true); one.push(evaluate(c, sets[0]!.candles, mk("AAA", "15m")).test.trades); six.push(evaluateMulti(c, sets, 40)!.test.trades); }
  const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
  console.log(`   15m : médiane ${med(one)} trades de test sur un marché, ${med(six)} sur 6 ; meilleur ${Math.max(...six)}`);
  assert.ok(med(six) >= 3 * Math.max(1, med(one)));
  assert.ok(Math.max(...six) >= GATE.minTestTrades);
});

test("temps de calcul : 6 marchés × 4 800 bougies 1h, cycle arrêté par le budget, sous la limite Supabase de 2 s", () => {
  const BUDGET = 1100, LIMIT = 2000;
  const sets: MultiSet[] = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"].map((s, i) => ({ m: mk(s), candles: series(600 + i, 4800) }));
  const r2 = seeded(5), t0 = performance.now(); let n = 0, worstMarket = 0, full = 0;
  const left = () => BUDGET - (performance.now() - t0);
  while (left() > 0) {
    const a = performance.now();
    const e = evaluateMulti(randomCandidate(r2, mk("AAA")), sets, 40, () => left() > 0, (ms) => { worstMarket = Math.max(worstMarket, ms); });
    if (e) full++; n++;
    if (performance.now() - a > 0 && !e) break;
  }
  const total = performance.now() - t0;
  console.log(`   multi : ${full} réglage(s) complet(s) en ${total.toFixed(0)} ms, pire marché ${worstMarket.toFixed(0)} ms`);
  assert.ok(total < LIMIT && BUDGET + worstMarket < LIMIT, "dépassement borné à un seul marché");
  assert.ok(full >= 1);
});

test("pré-filtre : un réglage qui perd déjà sur l'entraînement ou la validation du marché étudié n'est pas rejugé sur le panier", () => {
  const seg = (trades: number, profitFactor: number) => ({ trades, profitFactor, winRate: 0, returnPct: 0, maxDrawdownPct: 0 });
  assert.equal(worthMulti({ train: seg(10, 1.3), valid: seg(5, 1.1) }), true);
  assert.equal(worthMulti({ train: seg(10, 0.9), valid: seg(5, 1.1) }), false);
  assert.equal(worthMulti({ train: seg(10, 1.3), valid: seg(5, 0.8) }), false);
  assert.equal(worthMulti({ train: seg(2, 0.2), valid: seg(1, 0.1) }), true, "trop peu de trades sur un marché : le panier décide");
});

test("poids Hyperliquid : le panier tient dans le budget par cycle (1h 4 800 et 15m 5 000 bougies → 5 marchés en plus)", () => {
  assert.equal(candleWeight(4800), 100);
  assert.equal(candleWeight(5000), 104);
  const others = ["B", "C", "D", "E", "F", "G", "H"];
  assert.equal(affordable(others, 4800).length, 5);
  assert.equal(affordable(others, 5000).length, 5);
  assert.ok(affordable(others, 4800).length * candleWeight(4800) <= MULTI.weightPerCycle && MULTI.weightPerCycle <= 1200 / 2, "au plus la moitié de la limite par minute");
  assert.equal(affordable(others, 4800, 150).length, 1);
});

// 13/12 nuit (S1 du directeur) : fenêtre glissante d'1 h depuis le premier trade du groupe, pas l'heure d'horloge.
test("dédoublonnage : signaux à 10:45 et 11:00 sur deux marchés, même côté = un seul trade", () => {
  const out = dedupLog([[T("long", 10 * H + 45 * 60_000, 2)], [T("long", 11 * H, 4)]]);
  assert.equal(out.length, 1, "15 min d'écart, de part et d'autre de 11:00");
  assert.equal(out[0]!.pnlPct, 3);
  assert.equal(out[0]!.t0, 10 * H + 45 * 60_000, "le trade gardé est le premier du groupe");
});

test("dédoublonnage : la fenêtre part du premier trade du groupe (60 min pile = nouveau groupe, pas de chaîne)", () => {
  assert.equal(dedupLog([[T("long", 10 * H, 1)], [T("long", 11 * H, 1)]]).length, 2, "60 min pile : deux trades");
  // 10:00, 10:50, 11:40 sur trois marchés : le 3e est à 100 min du premier → nouveau groupe, même s'il est à 50 min du 2e.
  const out = dedupLog([[T("long", 10 * H, 1)], [T("long", 10 * H + 50 * 60_000, 1)], [T("long", 11 * H + 40 * 60_000, 1)]]);
  assert.equal(out.length, 2);
  assert.equal(dedupLog([[T("long", 10 * H + 45 * 60_000, 1)], [T("short", 11 * H, 1)]]).length, 2, "côtés opposés jamais regroupés");
  assert.equal(dedupLog([[T("long", 10 * H, 1), T("long", 10 * H + 30 * 60_000, 1)]]).length, 2, "même marché jamais fusionné");
});

// 13/12 tour 2 (correction 3 du directeur) : débit Hyperliquid d'un cycle perps complet.
test("débit : un cycle perps complet (bougies + financement + panier) pèse au plus 600, en 1h comme en 15m", () => {
  for (const iv of ["1h", "15m"] as const) {
    const count = iv === "1h" ? 4800 : 5760;
    for (let cycle = 0; cycle < 12; cycle++) {
      const p = cyclePlan(cycle, count);
      const loaded = affordable([...Array(MULTI.size + 1)], basketCount(count), p.basketBudget).length;
      const w = candleWeight(count) + (p.funding ? fundingWeight(fundingPoints(count, iv)) : 0) + loaded * candleWeight(basketCount(count));
      assert.equal(w, cycleWeight(cycle, count, iv));
      assert.ok(w <= 600, `${iv}, cycle ${cycle} : poids ${w}`);
      assert.ok(!(p.funding && loaded > 0), "jamais financement ET panier dans le même cycle");
      if (!p.funding) assert.ok(loaded + 1 >= MULTI.min, `${iv} : le panier tient toujours dans le budget (${loaded + 1} marchés)`);
    }
  }
  // ancien cycle (bougies + financement + panier à 550) : au-dessus de 600 → la correction est nécessaire
  assert.ok(candleWeight(4800) + fundingWeight(fundingPoints(4800, "1h")) + 5 * candleWeight(4800) > 600);
  assert.equal(candleWeight(5760), 40 + 84, "15m : 2 demandes (la 2e revient vide mais coûte 20)");
  assert.equal(candleWeight(basketCount(5760)), 104, "panier 15m : plus de demande vide");
  assert.ok(Array.from({ length: 8 }, (_, c) => cyclePlan(c, 4800).funding).filter(Boolean).length >= 2, "les familles funding gardent des cycles");
});

// 13/12 tour 2 (correction 2) : un plan multi n'ouvre pas 2 positions du même côté dans l'heure, quel que soit le marché.
test("plan multi : 3 signaux du même côté dans la même heure → 1 position ; plan simple inchangé", () => {
  const multi = { multi: 1 as const, source: "chercheur #7 · Perps AAA" }, simple = { source: "chercheur #8 · Perps AAA" };
  let log: Record<string, number> | undefined;
  const now = 10 * H;
  let opened = 0;
  for (const [i, dt] of [0, 0, 40 * 60_000].entries()) { // même passage (2 signaux), puis 40 min après, sur 3 marchés
    void i;
    if (multiBlocked(log, multi, "long", now + dt)) continue;
    opened++; log = multiMark(log, multi, "long", now + dt);
  }
  assert.equal(opened, 1);
  assert.equal(multiBlocked(log, multi, "short", now + 10 * 60_000), false, "l'autre côté reste libre");
  assert.equal(multiBlocked(log, multi, "long", now + 60 * 60_000), false, "60 min après : de nouveau permis");
  assert.equal(multiBlocked(log, { ...multi, source: "chercheur #9 · Perps BBB" }, "long", now), false, "un autre plan n'est pas bloqué");
  let n = 0, slog: Record<string, number> | undefined;
  for (let k = 0; k < 3; k++) { if (multiBlocked(slog, simple, "long", now)) continue; n++; slog = multiMark(slog, simple, "long", now); }
  assert.equal(n, 3, "plan simple : jamais bloqué");
  assert.equal(slog, undefined, "plan simple : rien noté");
  assert.deepEqual(Object.keys(multiMark({ "#7|long": now - 2 * H }, multi, "short", now)!), ["#7|short"], "vieilles traces retirées");
});

// 15/12 (spécification 3 du directeur, boucle données tour 1) : papier sur le panier, cohérent avec le réel.
import { adoptBasket, applyPlans, paperSetsOf } from "../supabase/functions/pulse/engine/multimarche.ts";
import { paperOf } from "../supabase/functions/pulse/engine/selection.ts";
const fakeSet = (symbol: string): MultiSet => ({ m: { symbol } as Market, candles: [] });
test("papier sur le panier : marchés retenus (plan seul : panier de son marché, au moins MULTI.min ; jamais s'il a déjà tradé en réel ou lit le financement)", () => {
  const sets = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"].map(fakeSet);
  assert.deepEqual(paperSetsOf(undefined, sets, "AAA")?.map((s) => s.m.symbol), ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"]);
  assert.equal(paperSetsOf(undefined, sets.slice(0, MULTI.min - 1), "AAA"), null, "panier incomplet");
  assert.equal(paperSetsOf(undefined, sets, "BBB"), null, "panier d'un autre marché");
  assert.equal(paperSetsOf(undefined, null, "AAA"), null);
  assert.equal(paperSetsOf(undefined, sets, "AAA", { liveTrades: 3 }), null, "plan déjà en réel sur son marché : inchangé");
  assert.equal(paperSetsOf(undefined, sets, "AAA", { funding: true }), null, "financement non chargé pour le panier");
  assert.deepEqual(paperSetsOf(["AAA", "CCC", "DDD", "EEE", "FFF"], sets, "AAA")?.map((s) => s.m.symbol), ["AAA", "CCC", "DDD", "EEE", "FFF"], "plan multi : inchangé");
  assert.equal(paperSetsOf(["AAA", "ZZZ", "YYY", "XXX", "CCC"], sets, "AAA"), null);
});
test("papier sur le panier : deux signaux du même côté à 20 min sur deux marchés = 1 trade ; à 90 min = 2 trades", () => {
  const t0 = Date.UTC(2026, 11, 1), tr = (t: number) => ({ t: t + 3_600_000, t0: t, side: "long", pnlPct: 0.01 } as never);
  assert.equal(paperOf(dedupLog([[tr(t0)], [tr(t0 + 20 * 60_000)]]), t0 - 1).trades, 1);
  assert.equal(paperOf(dedupLog([[tr(t0)], [tr(t0 + 90 * 60_000)]]), t0 - 1).trades, 2);
});
test("papier = réel : le panier n'est adopté que s'il passe la porte v2 ; adopté, le plan trade en réel les marchés de son papier (multi)", () => {
  assert.equal(adoptBasket(null), false);
  assert.equal(adoptBasket({ verdict: "à surveiller" }), false);
  assert.equal(adoptBasket({ verdict: "prometteuse" }), true);
  const gen = (s: number): Candle[] => { const r = seeded(s); let p = 1.02; return [...Array(600)].map((_, i) => { const o = p; p *= 1 + (r() - 0.5) * 0.02; return { t: Date.UTC(2026, 0, 1) + i * 3_600_000, o, h: Math.max(o, p) * 1.002, l: Math.min(o, p) * 0.998, c: p, v: 100 }; }); };
  const mk = (sym: string): Market => ({ name: `Perps ${sym}`, product: `${sym}-USD`, symbol: sym, kind: "perps", interval: "1h", feePct: 0.0012, hourlyCost: 0.00008, cap: 3 });
  const ps: MultiSet[] = ["AAA", "BBB", "CCC", "DDD", "EEE"].map((x, i) => ({ m: mk(x), candles: gen(i + 1) }));
  const c: Candidate = { market: "Perps AAA", product: "AAA-USD", symbol: "AAA", kind: "perps", interval: "1h", family: "tendance", params: { fast: 10, slow: 40 } as never };
  const e = evaluateMulti(c, ps, 10)!;
  assert.deepEqual(e.test.multi?.markets, ["AAA", "BBB", "CCC", "DDD", "EEE"]);
  assert.deepEqual(multiAssets({ symbol: "AAA", test: e.test as never }, ps.map((s) => ({ asset: s.m.symbol }))), ["AAA", "BBB", "CCC", "DDD", "EEE"], "marchés du réel = marchés du papier");
});
test("« Appliquer » un plan multi pose TOUS les marchés de son panier (avant : un seul)", () => {
  const cur = [{ asset: "BBB", id: 1 }, { asset: "ZZZ", id: 2 }];
  const news = ["AAA", "BBB", "CCC"].map((a) => ({ asset: a, id: 9, multi: 1 as const }));
  const out = applyPlans(news, cur as never[], 20);
  assert.deepEqual(out.map((p: { asset: string }) => p.asset), ["AAA", "BBB", "CCC", "ZZZ"]);
  assert.equal(applyPlans(news, cur as never[], 2).length, 2, "plafond PERPS_PLANS_MAX");
  assert.throws(() => applyPlans([], cur as never[], 20), /aucun marché/);
});
