// 20/12 (D-I, voté par les quatre) : objectif posé en ordre limite faiseur chez Hyperliquid. Au rejeu, il n'est compté
// exécuté (frais faiseur) que si le prix TRAVERSE l'objectif ; un simple contact = sortie au passage suivant, frais preneur.
import { test } from "node:test";
import assert from "node:assert/strict";
import { backtestSetup, objectiveFill, MAKER_TP } from "../supabase/functions/pulse/engine/setups.ts";
import { simulate } from "../supabase/functions/pulse/engine/research.ts";

const bar = (o: number, h: number, l: number, c: number) => ({ t: 0, o, h, l, c, v: 1 });

test("D-I : objectif traversé = faiseur ; touché seulement = preneur ; pas atteint = rien", () => {
  const tgt = 100;
  assert.deepEqual(objectiveFill("long", bar(99, 100 * (1 + MAKER_TP.crossPct) + 0.001, 98, 99.5), tgt, true), { exit: 100, maker: true });
  assert.deepEqual(objectiveFill("long", bar(99, 100.01, 98, 99.5), tgt, true), { exit: 100, maker: false }, "contact sans traversée : file d'attente");
  assert.equal(objectiveFill("long", bar(99, 99.9, 98, 99.5), tgt, true), null);
  assert.deepEqual(objectiveFill("short", bar(101, 102, 100 * (1 - MAKER_TP.crossPct) - 0.001, 100.5), tgt, true), { exit: 100, maker: true });
  assert.deepEqual(objectiveFill("long", bar(99, 101, 98, 99.5), tgt, false), { exit: 100, maker: false }, "sans objectif faiseur (spot) : preneur");
  assert.ok(MAKER_TP.share > 0.2 && MAKER_TP.share < 0.25, "0,015 % de frais faiseur sur 0,07 % de coût preneur");
});

function walk(n: number) {
  let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const c = []; let px = 100; const t0 = Date.UTC(2026, 0, 5);
  for (let i = 0; i < n; i++) { const o = px; px *= 1 + (rnd() - 0.5) * 0.01; c.push({ t: t0 + i * 900_000, o, h: Math.max(o, px) * (1 + rnd() * 0.003), l: Math.min(o, px) * (1 - rnd() * 0.003), c: px, v: 1000 }); }
  return c;
}
const P = { dev: 2, stopAtr: 1.5, hold: 8 };

test("D-I : rejeu perps (chercheur) = mêmes trades, seuls les objectifs traversés paient moins de frais", () => {
  const c = walk(3000), base = { allowShort: true, feePct: 0.0007, leverageCap: 5, partial: "breakeven" as const };
  const a = backtestSetup("vwap", c, P as never, base), b = backtestSetup("vwap", c, P as never, { ...base, makerTp: true });
  assert.equal(b.trades, a.trades);
  let better = 0;
  a.log.forEach((x, i) => {
    const y = b.log[i]!;
    assert.equal(y.reason, x.reason); assert.equal(y.exit, x.exit);
    if (x.reason !== "objectif") assert.equal(y.pnlPct, x.pnlPct, "les autres sorties ne changent pas");
    else { assert.ok(y.pnlPct >= x.pnlPct - 1e-12); if (y.pnlPct > x.pnlPct + 1e-9) better++; }
  });
  assert.ok(better > 0, "au moins un objectif traversé payé au tarif faiseur");
  // le chercheur (simulate) branche l objectif faiseur pour les perps
  const m = { name: "X", product: "hl:X", symbol: "X", interval: "15m" as const, feePct: 0.0007, hourlyCost: 0, cap: 5 };
  const cand = { family: "vwap", params: P } as never;
  const perps = simulate(cand, c as never, { ...m, kind: "perps" } as never);
  const perpsBase = backtestSetup("vwap", c, P as never, { ...base, leverageCap: 5, hourlyCost: 0 });
  assert.ok(perps.returnPct > perpsBase.returnPct, "perps : objectif faiseur compté au rejeu");
});
