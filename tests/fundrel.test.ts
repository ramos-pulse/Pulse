// 15/12 (pivot P2 du directeur, go A de Ramos 12:35) : famille « funding relatif » = écart du funding moyen 72 h d'un marché
// à la médiane du panier, jugé à 0 h / 8 h / 16 h UTC. Données : table hl_funding (rattrapage borné, puis lecture en base).
import { test } from "node:test";
import assert from "node:assert/strict";
import { type Candle } from "../supabase/functions/pulse/engine/strategy.ts";
import { f72Of, fundBasket, basketAt, planFundingFetch, emptyAdvance, FUNDREL, type FundPoint } from "../supabase/functions/pulse/engine/fundrel.ts";
import { fundingWeight } from "../supabase/functions/pulse/engine/multimarche.ts";
import { backtestSetup, needsFundBasket, sanitizeSetup, setupExit, setupSignal, describeSetup, PERPS_ONLY, type FundrelParams } from "../supabase/functions/pulse/engine/setups.ts";
import { FAMILIES, randomCandidate, SPACE } from "../supabase/functions/pulse/engine/research.ts";

const H = 3_600_000, D0 = Date.UTC(2026, 10, 2); // lundi 0 h UTC
const flat = (r: number, from: number, n: number): FundPoint[] => Array.from({ length: n }, (_, k) => ({ t: from + k * H, r }));

test("f72 : moyenne des 72 fundings réglés AVANT t ; trop peu de points ou dernier point trop vieux → absent", () => {
  const f = flat(0.00001, D0, 100); f[99] = { t: D0 + 99 * H, r: 1 }; // point énorme à D0+99h : pas encore réglé à t = D0+99h
  const g = f72Of(f);
  assert.ok(Math.abs(g(D0 + 99 * H)! - 0.00001) < 1e-15, "le funding réglé à t n'est pas compté");
  assert.ok(g(D0 + 100 * H)! > 0.01, "compté une fois passé");
  assert.equal(g(D0 + 50 * H), null, "moins de 72 points");
  assert.equal(g(D0 + 104 * H), null, "dernier point 5 h avant");
});

test("panier : médiane des f72 (marché compris) à 0/8/16 h UTC, au moins 5 marchés présents", () => {
  const from = D0, others = [0.00001, 0.00001, 0.00001, 0.00002].map((r) => flat(r, from, 200));
  const b = fundBasket(flat(0.00005, from, 200), others, from + 72 * H, from + 199 * H);
  assert.ok(b.length > 0 && b.every((x) => x.t % (8 * H) === 0 && x.n === 5));
  assert.ok(Math.abs(b[0]!.med72 - 0.00001) < 1e-15 && Math.abs(b[0]!.f72 - 0.00005) < 1e-15);
  assert.equal(fundBasket(flat(0.00005, from, 200), others.slice(1), from + 72 * H, from + 199 * H).length, 0, "4 marchés : pas de signal");
  assert.equal(basketAt(b, b[0]!.t)!.t, b[0]!.t); assert.equal(basketAt(b, b[0]!.t + H), null);
});

/** 300 bougies 1h qui finissent à `end` (clôture), tendance douce `slope` par bougie. */
function candles(end: number, slope: number): Candle[] {
  return Array.from({ length: 300 }, (_, i) => { const t = end - (300 - i) * H, c = 100 + slope * i + (i % 2 ? 0.1 : -0.1); return { t, o: c - slope, h: c + 0.3, l: c - 0.3, c, v: 100 }; });
}
const P: FundrelParams = { spread: 0.00001 };

test("funding relatif : écart ≥ spread et clôture sous l'EMA(24) → short ; ≤ −spread et au-dessus → long ; hors 0/8/16 h → rien", () => {
  const end = D0 + 10 * 24 * H + 16 * H; // clôture à 16 h UTC
  const down = candles(end, -0.01), up = candles(end, 0.01);
  const hi = [{ t: end, f72: 0.00004, med72: 0.00001, n: 6 }], lo = [{ t: end, f72: -0.00001, med72: 0.00001, n: 6 }];
  const s = setupSignal("fundrel", down, true, P, { fundBasket: hi });
  assert.equal(s.side, "short", s.reason);
  assert.equal(s.target, undefined, "pas d'objectif");
  assert.ok(Math.abs(s.stop - (s.price + FUNDREL.stopAtr * s.atr)) < 1e-9);
  assert.equal(setupSignal("fundrel", up, true, P, { fundBasket: hi }).side, null, "écart haut mais prix au-dessus de l'EMA");
  assert.equal(setupSignal("fundrel", up, true, P, { fundBasket: lo }).side, "long");
  assert.equal(setupSignal("fundrel", down, false, P, { fundBasket: hi }).side, null, "pas de short en spot");
  assert.equal(setupSignal("fundrel", up, true, { spread: 0.00004 }, { fundBasket: lo }).side, null, "écart trop petit");
  assert.equal(setupSignal("fundrel", up, true, P, {}).side, null, "sans données");
  const off = candles(end + H, 0.01); // clôture à 17 h
  assert.equal(setupSignal("fundrel", off, true, P, { fundBasket: [{ ...lo[0]!, t: end + H }] }).side, null, "17 h : pas d'heure de signal");
});

test("funding relatif : sortie après 24 bougies ; backtest bout à bout", () => {
  assert.equal(setupExit("fundrel", candles(D0 + 400 * H, 0), "long", P, 23, D0), null);
  assert.equal(setupExit("fundrel", candles(D0 + 400 * H, 0), "long", P, 24, D0), "fundrel_temps");
  const end = D0 + 20 * 24 * H, c = candles(end, 0.01);
  const fb = [{ t: end, f72: -0.00002, med72: 0.00001, n: 6 }];
  const more = Array.from({ length: 30 }, (_, k) => ({ t: end + k * H, o: 103, h: 103.4, l: 102.8, c: 103.1, v: 100 }));
  const r = backtestSetup("fundrel", [...c, ...more], P, { allowShort: true, feePct: 0.0005, extra: { fundBasket: fb } });
  assert.equal(r.trades, 1);
  assert.equal(r.log[0]!.reason, "fundrel_temps");
});

test("funding relatif : réglages, 2 essais, perps 1h seulement, jamais tiré sans panier", () => {
  assert.deepEqual(sanitizeSetup("fundrel", { spread: 0.00002 }), { spread: 0.00002 });
  assert.equal(sanitizeSetup("fundrel", { spread: "x" }), null);
  assert.deepEqual(SPACE.fundrel, { spread: [0.00001, 0.00002] });
  assert.ok(PERPS_ONLY.includes("fundrel") && FAMILIES.perps.includes("fundrel") && !FAMILIES.spot.includes("fundrel"));
  assert.equal(needsFundBasket("fundrel"), true); assert.equal(needsFundBasket("funding"), false);
  const m = { name: "Perps SOL", product: "hl:SOL", symbol: "SOL", kind: "perps" as const, interval: "1h" as const, feePct: 0.0005 };
  let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const fams = (iv: "1h" | "15m", fb: boolean) => new Set([...Array(3000)].map(() => randomCandidate(rnd, { ...m, interval: iv }, false, false, undefined, false, fb).family));
  assert.ok(fams("1h", true).has("fundrel")); assert.ok(!fams("1h", false).has("fundrel")); assert.ok(!fams("15m", true).has("fundrel"));
  assert.match(describeSetup("fundrel", P, "perps"), /médiane/);
});

test("enregistreur hl_funding : à jour → sauté ; jamais lu → rattrapage par tranches de 40 jours d'abord ; budget ≤ 120 ; poids = fundingWeight", () => {
  const now = D0 + 300 * 24 * H + 20 * 60_000, hour = Math.floor(now / H) * H;
  assert.equal(fundingWeight(4824), 20 * 11 + 242);
  const last = { BTC: hour, ETH: hour - H, SOL: hour - 2 * H, XRP: hour - H, DOGE: hour - H };
  const p = planFundingFetch(["BTC", "ETH", "SOL", "XRP", "DOGE", "NEW"], last, now);
  assert.ok(!p.some((x) => x.coin === "BTC"), "à jour");
  assert.ok(p.reduce((a, x) => a + x.weight, 0) <= FUNDREL.budget);
  assert.deepEqual(p.map((x) => x.coin), ["NEW"], "le rattrapage (le plus en retard) d'abord : une tranche de 40 jours par passage, rien d'autre ne tient dans 120");
  assert.equal(p[0]!.to - p[0]!.from, FUNDREL.chunkDays * 24 * H); assert.equal(p[0]!.from, now - FUNDREL.backfillDays * 24 * H);
  assert.equal(p[0]!.weight, fundingWeight(FUNDREL.chunkDays * 24));
  assert.equal(planFundingFetch(["BTC"], { BTC: now - 500 * 24 * H }, now)[0]!.from, now - FUNDREL.backfillDays * 24 * H, "jamais plus de 200 jours");
  const p2 = planFundingFetch(["BTC", "ETH", "SOL", "XRP", "DOGE"], last, now);
  assert.deepEqual(p2.map((x) => x.coin), ["SOL", "ETH"], "à jour : 2 marchés par passage, les plus en retard d'abord");
  assert.ok(p2.every((x) => x.weight <= 41));
  assert.ok(Math.floor(FUNDREL.budget / 41) * 12 >= 20, "12 passages par heure × 2 marchés ≥ les 20 marchés suivis (HL_SELECT.keep)");
});

test("funding relatif : aucune donnée future — changer les fundings réglés à t ou après ne change ni le panier ni le signal à t", () => {
  const from = D0, T = from + 160 * H; // 16 h UTC
  const mk = (r: number) => flat(r, from, 200);
  const target = mk(-0.00002), others = [0.00001, 0.00001, 0.00001, 0.00002].map(mk);
  const spoil = (f: FundPoint[]) => f.map((p) => (p.t >= T ? { ...p, r: p.r + 0.01 } : p));
  const a = basketAt(fundBasket(target, others, from + 72 * H, T + 40 * H), T)!, b = basketAt(fundBasket(spoil(target), others.map(spoil), from + 72 * H, T + 40 * H), T)!;
  assert.deepEqual(a, b);
  const c = candles(T, 0.01);
  assert.deepEqual(setupSignal("fundrel", c, true, P, { fundBasket: [a] }), setupSignal("fundrel", c, true, P, { fundBasket: [b] }));
  assert.equal(setupSignal("fundrel", c, true, P, { fundBasket: [a] }).side, "long");
});

test("lecture vide : « dernier point » n'avance que pendant le rattrapage (tranche finie depuis plus de 2 h) — relecture du directeur 15/12", () => {
  const now = D0 + 300 * 24 * H + 60_000; // h:01
  assert.equal(emptyAdvance(now, now), undefined, "funding de h:00 pas encore publié : on relira au passage suivant");
  assert.equal(emptyAdvance(now - H, now), undefined);
  assert.equal(emptyAdvance(now - 3 * H, now), now - 3 * H, "tranche ancienne vide (marché pas encore listé) : on avance");
});

test("débit Hyperliquid : chercheur (≤ 600) + enregistreur hl_funding (≤ 120) + sélecteur et hl_oi (≈ 40) + bot 2 (estimé ≤ 200) ≤ 1 000 par minute, sous la limite de 1 200", async () => {
  const { cycleWeight } = await import("../supabase/functions/pulse/engine/multimarche.ts");
  const { historyOf } = await import("../supabase/functions/pulse/engine/selection.ts");
  const worst = Math.max(...[...Array(8)].map((_, k) => Math.max(cycleWeight(k, historyOf("perps", "1h"), "1h"), cycleWeight(k, historyOf("perps", "15m"), "15m"))));
  assert.ok(worst <= 600, `chercheur ${worst}`);
  // Bot 2 : ESTIMATION des lectures d'un passage (compte 2, ordres 20, prix 2, exécutions 20+, transferts 20, réserve 20,
  // bougies des plans 20+ chacune) ; non mesurée ici : le contrôle réel est « 0 refus 429 sur 24 h » après l'installation.
  const BOT_TICK_EST = 200, SELECTOR_OI = 40;
  assert.ok(worst + FUNDREL.budget + SELECTOR_OI + BOT_TICK_EST <= 1000, `pire minute ${worst + FUNDREL.budget + SELECTOR_OI + BOT_TICK_EST}`);
});
