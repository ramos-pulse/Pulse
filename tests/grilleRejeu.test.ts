// 14/12 (go A de Ramos, S1 du directeur) : rejeu des grilles corrigé — cassure à travers l'échelle, traversée de 0,05 %, pire jour.
import { test } from "node:test";
import assert from "node:assert/strict";
import { backtestGrid, GRID } from "../supabase/functions/pulse/engine/grid.ts";
import { segment } from "../supabase/functions/pulse/engine/research.ts";

const H = 3600_000;
const bar = (i: number, o: number, h: number, l: number, c: number) => ({ t: i * H, o, h, l, c, v: 1000 });
// 25 bougies de largeur 1 autour de 100 (ATR ≈ 1) : la grille est posée à i = 24, centre 100, cran 0,5, bord à 2,5
const base = () => Array.from({ length: 25 }, (_, i) => bar(i, 100, 100.5, 99.5, 100));
const calm = (from: number, k: number) => Array.from({ length: k }, (_, j) => bar(from + j, 100, 100.04, 99.96, 100));
const P = { n: 3, stepAtr: 0.5, look: 24, maxDrift: 1, stopAtr: 1, holdH: 168 };
const fee = { feePct: 0.0007 };

test("grille : une bougie part du centre et franchit le bord → n unités perdues, pas zéro", () => {
  const c = [...base(), ...calm(25, 3), bar(28, 100, 100, 90, 90), ...calm(29, 2).map((b) => ({ ...b, o: 90, h: 90.05, l: 89.95, c: 90 }))];
  const r = backtestGrid(c, P, fee);
  const cut = r.log.filter((x) => x.reason === "grille_cassure");
  assert.equal(cut.length, P.n, "les 3 achats traversés sont exécutés puis stoppés");
  assert.ok(cut.every((x) => x.side === "long" && x.pnlPct < 0));
  assert.ok(r.returnPct < 0);
});
test("grille : toucher un niveau ne suffit pas, il faut le traverser de 0,05 %", () => {
  const lvl = 99.5, end = (k: number) => calm(k, 2);
  const touch = backtestGrid([...base(), ...calm(25, 3), bar(28, 100, 100, lvl, 100), ...end(29)], P, fee);
  assert.equal(touch.trades, 0, "simple contact : pas d'exécution");
  const thru = lvl * (1 - GRID.crossPct) - 0.001;
  const fill = backtestGrid([...base(), ...calm(25, 3), bar(28, 100, 100, thru, 99.6), ...end(29)], P, fee);
  assert.equal(fill.log.filter((x) => x.reason === "grille_fin").length, 1, "traversé : exécuté, fermé en fin d'historique");
  // revente un cran plus haut (100) : un contact ne suffit pas non plus
  const tpTouch = backtestGrid([...base(), ...calm(25, 3), bar(28, 100, 100, thru, 99.6), bar(29, 99.6, 100, 99.6, 99.9), ...end(30)], P, fee);
  assert.equal(tpTouch.log.filter((x) => x.reason === "grille_cran").length, 0);
  const tpThru = backtestGrid([...base(), ...calm(25, 3), bar(28, 100, 100, thru, 99.6), bar(29, 99.6, 100.06, 99.6, 99.9), ...end(30)], P, fee);
  assert.equal(tpThru.log.filter((x) => x.reason === "grille_cran").length, 1);
});
test("segment : pire jour (somme des résultats par jour UTC de sortie)", () => {
  const D = 24 * H, t = (d: number, h = 1) => d * D + h * H;
  const log = [1, -2, -1.5, 3, -0.5].map((p, i) => ({ side: "long" as const, entry: 1.02, exit: 0.99, pnlPct: p, reason: "x", t: t([0, 1, 1, 2, 2][i]!), t0: 0 }));
  assert.equal(segment(log).worstDayPct, -3.5);
  assert.equal(segment([]).worstDayPct, 0);
});

import { evaluate } from "../supabase/functions/pulse/engine/research.ts";
import { GRID_REPLAY_V, gridStale } from "../supabase/functions/pulse/engine/grid.ts";
test("grilles jugées avec l'ancien rejeu → rejugées en premier ; les nouvelles portent la version du rejeu", () => {
  const m = { name: "Perps X", product: "hl:X", symbol: "X", kind: "perps" as const, interval: "1h" as const, feePct: 0.0007, hourlyCost: 0.00002, cap: 3 };
  const c = { market: m.name, product: m.product, symbol: "X", kind: "perps" as const, interval: "1h" as const, family: "grille" as const, params: P };
  const e = evaluate(c, [...base(), ...calm(25, 60)], m);
  assert.equal(e.test.gridV, GRID_REPLAY_V);
  assert.equal(gridStale("grille", e.test), false);
  assert.equal(gridStale("grille", { gate: 2 }), true, "ligne de l'ancien rejeu");
  assert.equal(gridStale("grille", null), true);
  assert.equal(gridStale("rebond", { gate: 2 }), false, "les autres familles ne sont pas concernées");
});
