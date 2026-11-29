import { test } from "node:test";
import assert from "node:assert/strict";
import { backtestFundingCarousel, backtestTokenCarousel, carouselPick, carouselValid, sanitizeCarousel, sanitizeTokenCarousel, summarizeLog, topFunding, type CarouselMarket } from "../supabase/functions/pulse/engine/carousel.ts";
import { formOf, sanitizePerpsPlan, sanitizeSpotPlans } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3600_000;
const candles = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => { const c = f(i); return { t: i * H, o: c, h: c * 1.002, l: c * 0.998, c, v: 1000 }; });

test("carrousel de risque : forme neutre sans assez de trades réels", () => {
  assert.equal(formOf(null), 1);
  assert.equal(formOf({ trades: 4, profitFactor: 5, pnlUsd: 3 }), 1);
});
test("carrousel de risque : en forme ×1,5, en méforme ×0,5, jamais au-dessus de ×1 en perte", () => {
  assert.equal(formOf({ trades: 8, profitFactor: 3, pnlUsd: 2 }), 1.5);
  assert.equal(formOf({ trades: 8, profitFactor: 2, pnlUsd: 2 }), 1.5);
  assert.equal(formOf({ trades: 8, profitFactor: 1.4, pnlUsd: 1 }), 1.2);
  assert.equal(formOf({ trades: 8, profitFactor: 1, pnlUsd: 0 }), 1);
  assert.equal(formOf({ trades: 8, profitFactor: 0.4, pnlUsd: -1 }), 0.7);
  assert.equal(formOf({ trades: 8, profitFactor: 0, pnlUsd: -2 }), 0.5);
  assert.equal(formOf({ trades: 8, profitFactor: 3, pnlUsd: -0.1 }), 1);
});
test("carrousel de risque : le champ form survit au nettoyage, borné à [0,5 ; 1,5]", () => {
  const p = sanitizePerpsPlan({ asset: "BTC", params: { breakout: 24, trailAtr: 3, minTrend: 1 }, interval: "1h", source: "x", score: 1, confidence: "confirmée", form: 9 });
  assert.equal(p?.form, 1.5);
  const q = sanitizePerpsPlan({ asset: "BTC", params: { breakout: 24, trailAtr: 3, minTrend: 1 }, interval: "1h", source: "x", score: 1, confidence: "confirmée" });
  assert.equal(q?.form, undefined);
  const s = sanitizeSpotPlans([{ symbol: "SOL", family: "tendance", params: { breakout: 24, trailAtr: 3, minTrend: 1 }, interval: "1h", source: "x", score: 1, confidence: "nouvelle", form: 0.1 }]);
  assert.equal(s[0]?.form, 0.5);
});

test("carrousel du funding : classement des marchés au funding le plus extrême", () => {
  const ms: CarouselMarket[] = [
    { name: "A", candles: [], funding: Array.from({ length: 10 }, (_, i) => ({ t: i * H, r: 0.0001 })) },
    { name: "B", candles: [], funding: Array.from({ length: 10 }, (_, i) => ({ t: i * H, r: -0.0003 })) },
    { name: "C", candles: [], funding: Array.from({ length: 10 }, (_, i) => ({ t: i * H, r: 0.000001 })) },
  ];
  assert.deepEqual([...topFunding(ms, 9 * H, 0.00002, 2)].sort(), ["A", "B"]);
  assert.deepEqual([...topFunding(ms, 9 * H, 0.00002, 1)], ["B"]);
});
test("carrousel du funding : le backtest tourne sans erreur et respecte le blocage hors classement", () => {
  const n = 600;
  const mk = (name: string, r: number, k: number): CarouselMarket => ({ name, candles: candles(n, (i) => 100 + 5 * Math.sin(i / k) + i * 0.01), funding: Array.from({ length: n }, (_, i) => ({ t: i * H, r })) });
  const ms = [mk("A", 0.0002, 9), mk("B", 0.0000001, 7)];
  const r = backtestFundingCarousel(ms, { level: 0.00002, stopAtr: 2, hold: 8, top: 1 }, { feePct: 0.0007, hourlyCost: 0, leverageCap: 3 });
  assert.ok(r.log.every((x) => x.market === "A"), "B n'est jamais dans le haut du classement");
  assert.equal(r.thirds.length, 3);
  assert.ok(Number.isFinite(r.returnPct));
});
test("carrousel du funding : validation sur 3 périodes", () => {
  const ok = summarizeLog(Array.from({ length: 15 }, (_, i) => ({ market: "A", t0: i * 10, t: i * 10 + 5, pnlPct: i % 3 === 0 ? -1 : 2, reason: "x" })), 0, 150);
  assert.equal(carouselValid(ok).ok, true);
  const few = summarizeLog(ok.log.slice(0, 5), 0, 150);
  assert.equal(carouselValid(few).ok, false);
  const badEnd = summarizeLog(ok.log.map((x) => (x.t > 100 ? { ...x, pnlPct: -2 } : x)), 0, 150);
  assert.equal(carouselValid(badEnd).ok, false);
});
test("carrousel du funding : réglages nettoyés", () => {
  assert.equal(sanitizeCarousel({ level: 0.00004, stopAtr: 2, hold: 16, top: 9 }), null);
  assert.equal(sanitizeCarousel({ level: 0.00004, stopAtr: 2, hold: 16, top: 2 })?.top, 2);
});

test("carrousel de jetons : choisit le plus fort au-dessus de sa moyenne, sinon USDC", () => {
  const up = Array.from({ length: 300 }, (_, i) => 100 + i), flat = Array.from({ length: 300 }, () => 100), down = Array.from({ length: 300 }, (_, i) => 400 - i);
  const S = (symbol: string, closes: number[], e: number[]) => ({ symbol, closes, emas: e });
  const avg = (xs: number[]) => xs.map((_, i) => xs.slice(Math.max(0, i - 50), i + 1).reduce((s, x) => s + x, 0) / Math.min(i + 1, 51));
  assert.equal(carouselPick([S("UP", up, avg(up)), S("DOWN", down, avg(down))], 250, { look: 24, ema: 50, edge: 0.05, minHold: 12 })?.symbol, "UP");
  assert.equal(carouselPick([S("FLAT", flat, avg(flat)), S("DOWN", down, avg(down))], 250, { look: 24, ema: 50, edge: 0.05, minHold: 12 }), null);
});
test("carrousel de jetons : backtest, frais comptés, rotation vers le plus fort", () => {
  const a = candles(500, (i) => (i < 250 ? 100 + i * 0.5 : 225 - (i - 250) * 0.5));
  const b = candles(500, (i) => (i < 250 ? 100 : 100 + (i - 250) * 0.6));
  const r = backtestTokenCarousel([{ symbol: "A", candles: a, feePct: 0.002 }, { symbol: "B", candles: b, feePct: 0.002 }], { look: 24, ema: 50, edge: 0.03, minHold: 12 });
  assert.ok(r.log.some((x) => x.market === "A") && r.log.some((x) => x.market === "B"), "tient A puis passe à B");
  assert.ok(r.returnPct > 0);
  for (let i = 1; i < r.log.length; i++) assert.ok(r.log[i]!.t0 >= r.log[i - 1]!.t, "jamais deux jetons en même temps");
});
test("carrousel de jetons : réglages bornés", () => {
  assert.deepEqual(sanitizeTokenCarousel({ look: 1, ema: 999, edge: -1, minHold: 1000 }), { look: 12, ema: 300, edge: 0, minHold: 168 });
  assert.equal(sanitizeTokenCarousel({ look: "x" }), null);
});

import { loadCarouselState, newTrack, shuffledGrid, stepPaper, stepTrack, CAROUSEL } from "../supabase/functions/pulse/engine/carousel.ts";
const D = 86_400_000;
const goodRes = () => summarizeLog(Array.from({ length: 15 }, (_, i) => ({ market: "A", t0: i * 10, t: i * 10 + 5, pnlPct: i % 3 === 0 ? -1 : 2, reason: "x" })), 0, 150);
const badRes = () => summarizeLog(Array.from({ length: 15 }, (_, i) => ({ market: "A", t0: i * 10, t: i * 10 + 5, pnlPct: -1, reason: "x" })), 0, 150);

test("suivi : nouveau réglage valide → essai ; actif seulement après 3 jours encore valide", () => {
  const P = { level: 0.00004, stopAtr: 2, hold: 16, top: 2 };
  let t = stepTrack(newTrack<typeof P>(), null, { params: P, result: goodRes() }, 5, 0);
  assert.equal(t.status, "essai");
  t = stepTrack(t, goodRes(), null, 5, 2 * D);
  assert.equal(t.status, "essai");
  t = stepTrack(t, goodRes(), null, 5, CAROUSEL.paperDays * D);
  assert.equal(t.status, "actif");
  assert.equal(t.tried, 15);
});
test("suivi : un réglage actif qui échoue sur les prix frais est retiré tout de suite", () => {
  const P = { level: 0.00004, stopAtr: 2, hold: 16, top: 2 }, Q = { ...P, top: 1 };
  const act = { ...newTrack<typeof P>(), params: P, status: "actif" as const, firstValidAt: new Date(0).toISOString() };
  const off = stepTrack(act, badRes(), null, 3, 5 * D);
  assert.equal(off.status, "recherche"); assert.equal(off.params, null);
  const sw = stepTrack(act, badRes(), { params: Q, result: goodRes() }, 3, 5 * D);
  assert.equal(sw.status, "essai"); assert.deepEqual(sw.params, Q); assert.equal(sw.firstValidAt, new Date(5 * D).toISOString());
});
test("suivi : un réglage en place valide n'est pas remplacé par un autre", () => {
  const P = { level: 0.00004, stopAtr: 2, hold: 16, top: 2 }, Q = { ...P, top: 3 };
  const t = stepTrack({ ...newTrack<typeof P>(), params: P, status: "essai", firstValidAt: new Date(0).toISOString() }, goodRes(), { params: Q, result: goodRes() }, 3, D);
  assert.deepEqual(t.params, P);
});
test("suivi : état relu proprement (réglage invalide → recherche)", () => {
  const st = loadCarouselState({ funding: { params: { level: 1, top: 9 }, status: "actif" }, tokens: null, paper: { pos: { symbol: "SOL", entry: -1 } } });
  assert.equal(st.funding.status, "recherche"); assert.equal(st.funding.params, null); assert.equal(st.paper.pos, null); assert.equal(st.paper.equity, 1);
});
test("grille mélangée : toutes les combinaisons, run=0 retiré", () => {
  const g = shuffledGrid<Record<string, number>>({ a: [1, 2], run: [0, 1] }, () => 0.3);
  assert.equal(g.length, 4);
  assert.equal(g.filter((x) => !("run" in x)).length, 2);
});
test("essai à blanc des jetons : achète le plus fort, revend sous la moyenne, frais comptés", () => {
  const P = { look: 24, ema: 50, edge: 0.05, minHold: 12 };
  const up = candles(300, (i) => 100 + i), flat = candles(300, () => 100);
  let p = stepPaper({ pos: null, trades: [], equity: 1 }, P, [{ symbol: "UP", candles: up, feePct: 0.002 }, { symbol: "FLAT", candles: flat, feePct: 0.002 }], 0);
  assert.equal(p.pos?.symbol, "UP");
  assert.equal(stepPaper(p, P, [], 3600_000), p, "pas avant 4 h");
  const crash = candles(300, (i) => (i < 290 ? 100 + i : 50));
  p = stepPaper(p, P, [{ symbol: "UP", candles: crash, feePct: 0.002 }, { symbol: "FLAT", candles: flat, feePct: 0.002 }], 5 * 3600_000);
  assert.equal(p.trades.length, 1); assert.equal(p.trades[0]!.reason, "sous_moyenne"); assert.ok(p.equity < 1);
  assert.equal(p.pos, null);
});
test("suivi : après 3 jours, il reste en essai si les trades sur prix nouveaux perdent", () => {
  const P = { level: 0.00004, stopAtr: 2, hold: 16, top: 2 };
  const res = summarizeLog([...goodRes().log, { market: "A", t0: 145, t: 147, pnlPct: -4, reason: "x" }, { market: "A", t0: 146, t: 149, pnlPct: -1, reason: "x" }], 0, 150);
  assert.equal(carouselValid(res).ok, true);
  const t = stepTrack({ ...newTrack<typeof P>(), params: P, status: "essai", firstValidAt: new Date(145).toISOString() }, res, null, 1, 145 + CAROUSEL.paperDays * D);
  assert.equal(t.status, "essai"); assert.match(t.why, /prolongé/);
});

import { coolAggr, SAME_SIDE } from "../supabase/functions/pulse/engine/strategy.ts";
test("29/11 bot 2 : « Agressif » redescend à « Normal » après 3 pertes d'affilée, revient au prochain gain", () => {
  assert.deepEqual(coolAggr(3, -3), { level: 1, cooled: true });
  assert.deepEqual(coolAggr(3, -2), { level: 3, cooled: false });
  assert.deepEqual(coolAggr(3, 1), { level: 3, cooled: false });
  assert.deepEqual(coolAggr(1, -5), { level: 1, cooled: false }, "déjà Normal : rien ne change");
  assert.deepEqual(coolAggr(0, -5), { level: 0, cooled: false }, "Calme reste Calme");
  assert.equal(SAME_SIDE.max, 2); assert.equal(SAME_SIDE.hardMax, 3);
});

import { beStop, dayLock, tightMult, trailStop } from "../supabase/functions/pulse/engine/strategy.ts";
test("29/11 stop qui se resserre : distance normale avant 2 R, 2/3 après 2 R, moitié après 3 R", () => {
  const ctx = { entry: 100, risk: 2 };
  assert.equal(tightMult("long", 103, ctx), 1);
  assert.equal(tightMult("long", 104, ctx), 2 / 3);
  assert.equal(tightMult("long", 107, ctx), 0.5);
  assert.equal(tightMult("short", 94, ctx), 0.5);
  const P = { breakout: 24, trailAtr: 3, minTrend: 1 };
  assert.equal(trailStop("long", 90, 107, 1, P, ctx), 104, "sans « tight » : 3 ATR");
  assert.equal(trailStop("long", 90, 107, 1, { ...P, tight: 1 }, ctx), 105.5, "avec « tight » au-delà de 3 R : 1,5 ATR");
  assert.equal(trailStop("long", 106, 107, 1, { ...P, tight: 1 }, ctx), 106, "le stop ne recule jamais");
  assert.equal(trailStop("long", 90, 107, 1, { ...P, tight: 1 }), 104, "sans contexte : distance normale");
});
test("29/11 stop « entrée + frais » et cliquet de journée", () => {
  assert.equal(beStop("long", 95, 100, 0.001), 100.2);
  assert.equal(beStop("short", 105, 100, 0.001), 99.8);
  assert.equal(beStop("long", 101, 100, 0.001), 101, "un stop déjà plus haut ne bouge pas");
  assert.equal(dayLock(100, 102.9), 1);
  assert.equal(dayLock(100, 103), 0.5);
  assert.equal(dayLock(undefined, 200), 1);
});
import { riskGate } from "../supabase/functions/pulse/engine/strategy.ts";
test("29/11 pause après une perte : coupable depuis l'app", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const mem = () => ({ cooldownUntil: now + 30 * 60_000 }) as never;
  assert.match(riskGate(mem(), 40, now, Infinity)!, /pause après une perte/);
  assert.equal(riskGate(mem(), 40, now, Infinity, false), null);
});

import { isProtected, sameSideRisk } from "../supabase/functions/pulse/engine/strategy.ts";
test("même sens : les positions protégées ne comptent pas, la 3e prend la moitié du risque", () => {
  const L = (entry: number, stop: number) => ({ side: "long" as const, entry, stop });
  const S = (entry: number, stop: number) => ({ side: "short" as const, entry, stop });
  assert.equal(isProtected(L(100, 100.2)), true); assert.equal(isProtected(L(100, 98)), false);
  assert.equal(isProtected(S(100, 99.8)), true); assert.equal(isProtected(S(100, 101)), false);
  assert.deepEqual(sameSideRisk([L(100, 98)], "long"), { mult: 1, open: 1 });
  assert.deepEqual(sameSideRisk([L(100, 98), L(50, 49)], "long"), { mult: 0.5, open: 2 });
  assert.deepEqual(sameSideRisk([L(100, 98), L(50, 49), L(10, 9)], "long"), { mult: 0, open: 3 });
  assert.deepEqual(sameSideRisk([L(100, 100.2), L(50, 49), L(10, 9)], "long"), { mult: 0.5, open: 2 });
  assert.deepEqual(sameSideRisk([L(100, 98), L(50, 49), L(10, 9)], "short"), { mult: 1, open: 0 });
});
