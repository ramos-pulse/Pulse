import { test } from "node:test";
import assert from "node:assert/strict";
import { backtestSetup, expectedMove, sanitizeSetup, setupExit, setupSignal, type RebondParams } from "../supabase/functions/pulse/engine/setups.ts";
import { cooldownMs, REBOND_COOLDOWN_MS, SPOT_COOLDOWN_MS, type Candle } from "../supabase/functions/pulse/engine/strategy.ts";
import { FAMILIES, simulate, type Market } from "../supabase/functions/pulse/engine/research.ts";

// marché calme qui oscille (bougies de 15 min), avec des chutes anormales régulières suivies d'un rebond
function series(n: number, shockEvery = 40, rebound = true): Candle[] {
  const out: Candle[] = []; let p = 100;
  for (let i = 0; i < n; i++) {
    const o = p, shock = i > 60 && i % shockEvery === 0, after = i > 60 && i % shockEvery === 1;
    const c = shock ? o * 0.97 : after && rebound ? o * 1.02 : o * (1 + 0.002 * Math.sin(i));
    out.push({ t: 1_790_000_000_000 + i * 900_000, o, h: Math.max(o, c) * 1.001, l: Math.min(o, c) * 0.999, c, v: 1000 });
    p = c;
  }
  return out;
}
const P: RebondParams = { drop: 3, target: 0.5, stopAtr: 2, hold: 4 };

test("rebond : une chute anormale donne un achat avec objectif de retour partiel ; une bougie normale rien", () => {
  const c = series(241); // la dernière bougie (i = 240) est une chute de 3 %
  const sig = setupSignal("rebond", c, false, P);
  assert.equal(sig.side, "long", sig.reason);
  assert.ok(sig.target! > sig.price && sig.stop < sig.price);
  assert.ok(Math.abs(sig.target! - (sig.price + 0.5 * (c.at(-1)!.o - c.at(-1)!.c))) < 1e-9);
  assert.equal(setupSignal("rebond", c.slice(0, -2), false, P).side, null);
  assert.equal(setupExit("rebond", c, "long", P, 4, 0), "rebond_temps");
  assert.equal(setupExit("rebond", c, "long", P, 3, 0), null);
});

test("rebond : réglages absurdes bornés, famille proposée au bot 1", () => {
  assert.equal(sanitizeSetup("rebond", { drop: "x", target: 0.5, stopAtr: 1, hold: 4 }), null);
  assert.deepEqual(sanitizeSetup("rebond", { drop: 50, target: 9, stopAtr: 0.1, hold: 6 }), { drop: 8, target: 1.5, stopAtr: 0.5, hold: 6 });
  assert.ok(FAMILIES.spot.includes("rebond"));
});

test("« ça vaut les frais » : le backtest refuse les entrées dont l'objectif vaut moins de 4 fois l'aller-retour", () => {
  const c = series(1200);
  const cheap = backtestSetup("rebond", c, P, { allowShort: false, feePct: 0.0005, partial: "half" });
  const gated = backtestSetup("rebond", c, P, { allowShort: false, feePct: 0.0005, partial: "half", minEdge: 0.05 }); // 5 % exigés : aucun rebond ne vaut ça
  assert.ok(cheap.trades > 5, `${cheap.trades} trades`);
  assert.equal(gated.trades, 0);
  assert.ok(Math.abs(expectedMove({ price: 100, target: 101.5 }) - 0.015) < 1e-12);
  assert.equal(expectedMove({ price: 100 }), Infinity); // stop suiveur : pas concerné
});

test("rebond : pause de 5 min après une perte (15 min pour les autres stratégies du bot 1), même règle en backtest", () => {
  assert.equal(cooldownMs("15m", "spot", "rebond"), REBOND_COOLDOWN_MS);
  assert.equal(cooldownMs("15m", "spot", "squeeze"), SPOT_COOLDOWN_MS);
  const m: Market = { name: "Spot SOL · 15 min", product: "SOL-USD", symbol: "SOL", kind: "spot", interval: "15m", feePct: 0.0005, hourlyCost: 0, cap: 1 };
  const r = simulate({ market: m.name, product: m.product, symbol: "SOL", kind: "spot", interval: "15m", family: "rebond", params: P }, series(1200), m);
  assert.ok(r.trades > 5 && r.profitFactor > 1, `${r.trades} trades, PF ${r.profitFactor}`);
});

test("bot 2 : rebond dans les deux sens (envolée anormale → short), filtre de frais pour le rebond seulement", () => {
  assert.ok(FAMILIES.perps.includes("rebond"));
  const up = series(241).map((x) => ({ ...x, o: 200 - x.o, c: 200 - x.c, h: 200 - x.l, l: 200 - x.h })); // miroir : les chutes deviennent des envolées
  const sig = setupSignal("rebond", up, true, P);
  assert.equal(sig.side, "short", sig.reason);
  assert.ok(sig.target! < sig.price && sig.stop > sig.price);
  assert.equal(setupSignal("rebond", up, false, P).side, null); // sans short (bot 1) : rien
  const m: Market = { name: "Perps SOL · 15 min", product: "SOL-USD", symbol: "SOL", kind: "perps", interval: "15m", feePct: 0.0007, hourlyCost: 0.00002, cap: 10 };
  const cand = (f: "rebond" | "vwap", params: unknown) => ({ market: m.name, product: m.product, symbol: "SOL", kind: "perps" as const, interval: "15m" as const, family: f, params: params as RebondParams });
  const tiny: RebondParams = { drop: 3, target: 0.05, stopAtr: 2, hold: 4 }; // objectif minuscule : jamais 4 × les frais
  assert.equal(simulate(cand("rebond", tiny), series(1200), m).trades, 0);
  assert.ok(simulate(cand("rebond", P), series(1200), m).trades > 5);
});

test("bot 2 : jusqu'à 20 stratégies surveillées (12 avant), une par marché", async () => {
  const { loadPerpsConfig, PERPS_PLANS_MAX, perpsMarkets, setPerpsMarkets } = await import("../supabase/functions/pulse/engine/strategy.ts");
  assert.equal(PERPS_PLANS_MAX, 20);
  const before = [...perpsMarkets()];
  setPerpsMarkets([...Array(26)].map((_, i) => ({ asset: `C${i}`, candles: `hl:C${i}` })));
  const plans = [...Array(24)].map((_, i) => ({ asset: `C${i}`, params: { breakout: 24, trailAtr: 3, minTrend: 1 }, interval: "1h", source: "test", score: 1, confidence: "nouvelle" }));
  assert.equal(loadPerpsConfig({ plans }).plans.length, 20);
  setPerpsMarkets(before);
});

test("rebond (29/11) : variantes — seuil short séparé, mèche, volume, anti-couteau, objectif VWAP, stop sous la mèche", () => {
  const base = series(241);
  const last = base.at(-1)!;
  // seuil short séparé : 0 = même seuil que les longs ; un seuil short plus haut ne bloque pas les longs
  assert.equal(setupSignal("rebond", base, true, { ...P, dropShort: 9 }).side, "long");
  const up = base.map((x) => ({ ...x, o: 200 - x.o, c: 200 - x.c, h: 200 - x.l, l: 200 - x.h }));
  assert.equal(setupSignal("rebond", up, true, { ...P, dropShort: 0 }).side, "short");
  assert.equal(setupSignal("rebond", up, true, { ...P, dropShort: 9 }).side, null);
  // mèche : la bougie de chute de la série n'a presque pas de mèche → refusée ; avec une longue mèche basse → acceptée
  assert.equal(setupSignal("rebond", base, false, { ...P, wick: 1 }).side, null);
  const wicked = [...base.slice(0, -1), { ...last, l: last.c - (last.o - last.c) }];
  assert.equal(setupSignal("rebond", wicked, false, { ...P, wick: 1 }).side, "long");
  // volume : volume constant → pas de purge ; volume ×5 → accepté
  assert.equal(setupSignal("rebond", base, false, { ...P, volMult: 2 }).side, null);
  assert.equal(setupSignal("rebond", [...base.slice(0, -1), { ...last, v: 5000 }], false, { ...P, volMult: 2 }).side, "long");
  // stop sous la mèche : juste sous le plus bas de la bougie
  const s2 = setupSignal("rebond", wicked, false, { ...P, smode: "meche" });
  assert.ok(s2.side === "long" && s2.stop < wicked.at(-1)!.l && s2.stop > wicked.at(-1)!.l - wicked.at(-1)!.c * 0.01);
  // les valeurs « sans variante » du chercheur (0 / bougie / atr) donnent exactement le signal d'origine
  const plain = setupSignal("rebond", base, false, P), off = setupSignal("rebond", base, false, { ...P, dropShort: 0, wick: 0 as unknown as 1, volMult: 0, tmode: "bougie" as unknown as "vwap", smode: "atr" as unknown as "meche", knife: 0 });
  assert.deepEqual([off.side, off.stop, off.target], [plain.side, plain.stop, plain.target]);
  // réglages nettoyés : les « sans variante » disparaissent, les vraies variantes restent
  assert.deepEqual(sanitizeSetup("rebond", { ...P, dropShort: 0, wick: 0, volMult: 0, tmode: "bougie", smode: "atr", knife: 0 }), P);
  assert.deepEqual(sanitizeSetup("rebond", { ...P, dropShort: 5, wick: 1, volMult: 3, tmode: "vwap", smode: "meche", knife: 2 }), { ...P, dropShort: 5, wick: 1, volMult: 3, tmode: "vwap", smode: "meche", knife: 2 });
});

test("rebond + funding (29/11) : long seulement si la foule était à l'achat avant la chute ; jamais en spot", async () => {
  const base = series(241), t0 = base[0]!.t;
  const fundAll = (r: number) => ({ funding: [...Array(400)].map((_, i) => ({ t: t0 + i * 3_600_000, r })) });
  assert.equal(setupSignal("rebond", base, true, { ...P, fund: 0.00002 }, fundAll(0.00005)).side, "long");
  assert.equal(setupSignal("rebond", base, true, { ...P, fund: 0.00002 }, fundAll(-0.00005)).side, null);
  assert.equal(setupSignal("rebond", base, true, { ...P, fund: 0.00002 }).side, null); // funding inconnu → rien
  const { randomCandidate, mutate } = await import("../supabase/functions/pulse/engine/research.ts");
  const spot: Market = { name: "Spot SOL", product: "SOL-USD", symbol: "SOL", kind: "spot", interval: "1h", feePct: 0.003, hourlyCost: 0, cap: 1 };
  let r = 1; const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 300; i++) {
    const c = randomCandidate(rnd, spot, false, false, { rebond: 1 });
    if (c.family !== "rebond") continue;
    const p = c.params as unknown as Record<string, number>, q = mutate(rnd, c).params as unknown as Record<string, number>;
    assert.ok(!p.fund && !p.dropShort && !q.fund && !q.dropShort, "réglages sans objet en spot");
  }
});

test("funding (29/11) : « laisser courir » — en gain à la fin de la durée, stop suiveur au lieu de fermer ; sinon comme avant", async () => {
  const { runnerStop, sanitizeSetup: san } = await import("../supabase/functions/pulse/engine/setups.ts");
  assert.equal(runnerStop("long", 95, 110, 2, 3, 100), 104);   // suiveur : 110 − 3 × 2
  assert.equal(runnerStop("long", 95, 101, 2, 3, 100), 100);   // jamais sous l'entrée
  assert.equal(runnerStop("short", 105, 90, 2, 3, 100), 96);
  assert.deepEqual(san("funding", { level: 0.00002, stopAtr: 2, hold: 16, run: 1 }), { level: 0.00002, stopAtr: 2, hold: 16, run: 1 });
  assert.deepEqual(san("funding", { level: 0.00002, stopAtr: 2, hold: 16, run: 0 }), { level: 0.00002, stopAtr: 2, hold: 16 });
});

test("funding (29/11) : backtest — avec « laisser courir », un gagnant en tendance n'est plus coupé à la fin de sa durée", () => {
  const c: Candle[] = []; let p = 100;
  for (let i = 0; i < 700; i++) { const o = p; p = o * (1 + 0.0004 + 0.001 * Math.sin(i / 2)); c.push({ t: 1_790_000_000_000 + i * 900_000, o, h: Math.max(o, p) * 1.001, l: Math.min(o, p) * 0.999, c: p, v: 1000 }); }
  const extra = { funding: c.map((x, i) => ({ t: x.t, r: i % 120 < 60 ? -0.0001 : 0 })) }; // funding extrême par périodes (sinon la position est prolongée)
  const base = { level: 0.00002, stopAtr: 5, hold: 4 };
  const off = backtestSetup("funding", c, base, { allowShort: true, feePct: 0.0007, extra, noCooldown: true });
  const on = backtestSetup("funding", c, { ...base, run: 1 }, { allowShort: true, feePct: 0.0007, extra, noCooldown: true });
  assert.ok(off.log.some((t) => t.reason === "funding_temps"), "sans : sortie au temps");
  assert.ok(!on.log.some((t) => t.reason === "funding_temps"), "avec : plus de sortie au temps en gain");
  assert.ok(on.returnPct > off.returnPct, `${on.returnPct.toFixed(1)} vs ${off.returnPct.toFixed(1)} %`); // en tendance, laisser courir rapporte plus
});

test("bot 2 (29/11) : « half » — la moitié vendue à 2 R en backtest (stop au moins à l'entrée), jamais en spot", async () => {
  const { backtest, HALF, sanitizeTrend } = await import("../supabase/functions/pulse/engine/strategy.ts");
  const c: Candle[] = []; let p = 100;
  for (let i = 0; i < 900; i++) { const o = p; p = o * (1 + 0.0012 + 0.006 * Math.sin(i / 5)); c.push({ t: 1_790_000_000_000 + i * 3_600_000, o, h: Math.max(o, p) * 1.002, l: Math.min(o, p) * 0.998, c: p, v: 1000 }); }
  const P = { breakout: 24, trailAtr: 3, minTrend: 0.5 };
  const off = backtest(c, { params: P, allowShort: true, feePct: 0.0007, partial: "breakeven", noCooldown: true });
  const on = backtest(c, { params: { ...P, half: 1 }, allowShort: true, feePct: 0.0007, partial: "breakeven", noCooldown: true, halfAtR: HALF.atR });
  assert.ok(on.log.some((t) => t.reason === "prise_partielle"), "moitié vendue");
  assert.ok(!off.log.some((t) => t.reason === "prise_partielle"));
  assert.deepEqual(sanitizeTrend({ ...P, half: 1 }), { ...P, half: 1 });
  assert.deepEqual(sanitizeTrend({ ...P, half: 0 }), P);
  const { randomCandidate, mutate } = await import("../supabase/functions/pulse/engine/research.ts");
  const spot: Market = { name: "Spot SOL", product: "SOL-USD", symbol: "SOL", kind: "spot", interval: "1h", feePct: 0.003, hourlyCost: 0, cap: 1 };
  let r = 7; const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 200; i++) { const x = randomCandidate(rnd, spot); assert.ok(!(x.params as { half?: number }).half && !(mutate(rnd, x).params as { half?: number }).half); }
});

test("bot 1 (29/11) : tokens trop chers exclus (aller-retour mesuré > 0,5 %), tokens bon marché prioritaires ; non mesuré = neutre", async () => {
  const { setSpotCosts, tooExpensive, isCheap } = await import("../supabase/functions/pulse/engine/costs.ts");
  const now = Date.now();
  setSpotCosts({ WETH: { side: 0.002, roundTrip: 0.0006, tx: 0.002, at: now }, PUMPX: { side: 0.01, roundTrip: 0.012, tx: 0.002, at: now }, OLD: { side: 0.01, roundTrip: 0.02, tx: 0.002, at: now - 10 * 86_400_000 } });
  assert.deepEqual([tooExpensive("WETH"), isCheap("WETH")], [false, true]);
  assert.deepEqual([tooExpensive("pumpx"), isCheap("PUMPX")], [true, false]);
  assert.deepEqual([tooExpensive("OLD"), isCheap("OLD"), tooExpensive("NEVER")], [false, false, false]); // mesure trop vieille / jamais mesuré
  setSpotCosts({});
  const { pickMarket } = await import("../supabase/functions/pulse/engine/research.ts");
  const pool = [{ product: "A", kind: "spot" as const, interval: "15m" as const }, { product: "B", kind: "spot" as const, interval: "15m" as const }];
  const st = { v: 1, family: {}, market: {}, math: {}, idea: {} } as unknown as Parameters<typeof pickMarket>[1];
  assert.equal(pickMarket(pool, st, now, () => 0, (m) => (m.product === "B" ? 1.5 : 1)).product, "B");
});
