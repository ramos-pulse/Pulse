import { test } from "node:test";
import assert from "node:assert/strict";
import { backtestGrid, describeGrid, isRanging, sanitizeGrid, GRID } from "../supabase/functions/pulse/engine/grid.ts";
import { adviseSignal, auc, features, label, loadModel, paperScore, precompute, predict, samples, train, FEATURES, AI } from "../supabase/functions/pulse/engine/ai.ts";
import { randomCandidate, seeded, simulate, describe } from "../supabase/functions/pulse/engine/research.ts";

const H = 3600_000;
const wave = (n: number, amp = 2, per = 12, drift = 0) => Array.from({ length: n }, (_, i) => { const c = 100 + amp * Math.sin((2 * Math.PI * i) / per) + drift * i, o = 100 + amp * Math.sin((2 * Math.PI * (i - 1)) / per) + drift * (i - 1); return { t: i * H, o, h: Math.max(o, c) + 0.2, l: Math.min(o, c) - 0.2, c, v: 1000 }; });
const P = { n: 2, stepAtr: 0.7, look: 24, maxDrift: 0.3, stopAtr: 1, holdH: 72 };

test("grille : réglages bornés", () => {
  assert.deepEqual(sanitizeGrid({ n: 9, stepAtr: 0, look: 5, maxDrift: 2, stopAtr: 9, holdH: 1000 }), { n: 4, stepAtr: 0.2, look: 12, maxDrift: 1, stopAtr: 4, holdH: 168 });
  assert.equal(sanitizeGrid({ n: "x" }), null);
  assert.match(describeGrid(P), /2 niveaux/);
});
test("grille : marché en surplace → crans gagnants ; tendance forte → pas de grille ou coupée", () => {
  const flat = wave(500, 1, 8), Pw = { ...P, stepAtr: 0.5, stopAtr: 2 };
  assert.equal(isRanging(flat, 100, Pw), true);
  const r = backtestGrid(flat, Pw, { feePct: 0.0007 });
  assert.ok(r.trades > 10, `trades ${r.trades}`);
  assert.ok(r.log.filter((x) => x.reason === "grille_cran").every((x) => x.pnlPct > 0), "un cran encaissé est toujours gagnant (frais compris)");
  assert.ok(r.returnPct > 0);
  const trend = wave(500, 0.5, 12, 0.4);
  assert.equal(isRanging(trend, 200, P), false);
  const rt = backtestGrid(trend, Pw, { feePct: 0.0007 });
  assert.ok(rt.trades < r.trades);
});
test("grille : une cassure coupe tout (perte limitée), puis pause", () => {
  const c = [...wave(200), ...Array.from({ length: 50 }, (_, i) => { const v = 100 - i * 1.5; return { t: (200 + i) * H, o: v + 1.5, h: v + 1.6, l: v - 0.2, c: v, v: 1000 }; })];
  const r = backtestGrid(c, P, { feePct: 0.0007 });
  assert.ok(r.log.some((x) => x.reason === "grille_cassure"));
  assert.ok(r.log.filter((x) => x.reason === "grille_cassure").every((x) => x.pnlPct > -100 * GRID.leverage));
});
test("chercheur : la grille est une famille perps testée comme les autres", () => {
  const rnd = seeded(11), m = { name: "Perps ETH", product: "hl:ETH", symbol: "ETH", kind: "perps" as const, interval: "1h" as const, feePct: 0.0007, hourlyCost: 0.00002, cap: 3 };
  let found = null;
  for (let i = 0; i < 400 && !found; i++) { const c = randomCandidate(rnd, m); if (c.family === "grille") found = c; }
  assert.ok(found, "la grille est tirée");
  const r = simulate(found!, wave(600), m);
  assert.ok(Number.isFinite(r.returnPct));
  assert.match(describe(found!), /grille/);
  const sp = { ...m, kind: "spot" as const, name: "Spot SOL" };
  for (let i = 0; i < 300; i++) assert.notEqual(randomCandidate(rnd, sp).family, "grille", "jamais en spot");
});

test("IA : 16 indicateurs en miroir pour un short, étiquette triple barrière", () => {
  const c = wave(300, 2, 40), pre = precompute(c);
  const xl = features(c, 150, "long", pre)!, xs = features(c, 150, "short", pre)!;
  assert.equal(xl.length, FEATURES.length);
  assert.equal(xl[0], -xs[0]!, "élan inversé");
  assert.equal(xl[12], xs[12], "l'heure ne change pas");
  const up = Array.from({ length: 200 }, (_, i) => ({ t: i * H, o: 100 + i, h: 101 + i, l: 99.5 + i, c: 100.5 + i, v: 1 }));
  assert.equal(label(up, 100, "long", precompute(up)), 1);
  assert.equal(label(up, 100, "short", precompute(up)), 0);
});
test("IA : apprend une structure réelle, et juge sur des données jamais vues", () => {
  let seed = 5; const r = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const mk = () => { let p = 100; return Array.from({ length: 1080 }, (_, i) => { const o = p; p *= 1 + (r() - 0.5) * 0.02 + Math.sin(i / 30) * 0.002; return { t: i * H, o, h: Math.max(o, p) * 1.003, l: Math.min(o, p) * 0.997, c: p, v: 1000 + r() * 500 }; }); };
  const all = Array.from({ length: 12 }, mk).flatMap((c) => samples(c));
  const M = train(all)!;
  assert.ok(M.auc > 0.55, `auc ${M.auc}`);
  assert.equal(M.ok, true);
  assert.ok(loadModel(JSON.parse(JSON.stringify(M))));
  const p = adviseSignal(M, mk(), "long")!; assert.ok(p > 0 && p < 1);
  assert.equal(train(all.slice(0, 100)), null, "trop peu d'exemples : pas de modèle");
  assert.equal(predict(M, [1, 2]), 0.5, "mauvais format : neutre");
});
test("IA : AUC et bilan sur papier", () => {
  assert.equal(auc([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1]), 1);
  assert.equal(auc([0.9, 0.8, 0.2, 0.1], [0, 0, 1, 1]), 0);
  const s = paperScore([{ pnl: -1, p: 0.3 }, { pnl: 2, p: 0.4 }, { pnl: 1, p: 0.7 }]);
  assert.deepEqual(s, { n: 3, passed: 2, lossesAvoided: 1, winsMissed: 1, net: -1 });
  assert.equal(AI.threshold, 0.5);
});

import { isProtected, sameSideRisk } from "../supabase/functions/pulse/engine/strategy.ts";
test("même sens : les positions protégées ne comptent pas, la 3e prend la moitié du risque", () => {
  const L = (entry: number, stop: number) => ({ side: "long" as const, entry, stop });
  const S = (entry: number, stop: number) => ({ side: "short" as const, entry, stop });
  assert.equal(isProtected(L(100, 100.2)), true); assert.equal(isProtected(L(100, 98)), false);
  assert.equal(isProtected(S(100, 99.8)), true); assert.equal(isProtected(S(100, 101)), false);
  assert.deepEqual(sameSideRisk([L(100, 98)], "long"), { mult: 1, open: 1 });
  assert.deepEqual(sameSideRisk([L(100, 98), L(50, 49)], "long"), { mult: 0.5, open: 2 }, "3e longue : moitié");
  assert.deepEqual(sameSideRisk([L(100, 98), L(50, 49), L(10, 9)], "long"), { mult: 0, open: 3 }, "4e : refusée");
  assert.deepEqual(sameSideRisk([L(100, 100.2), L(50, 49), L(10, 9)], "long"), { mult: 0.5, open: 2 }, "une protégée libère une place");
  assert.deepEqual(sameSideRisk([L(100, 98), L(50, 49), L(10, 9)], "short"), { mult: 1, open: 0 }, "l'autre sens n'est pas concerné");
});
