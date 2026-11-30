import { test } from "node:test";
import assert from "node:assert/strict";
import { backtestSetup, describeSetup, EDGE_FAMILIES, linFit, quadFit, sanitizeSetup, setupExit, setupSignal, type ArrondiParams, type BumpParams, type SetupFamily, type SetupParams, type TasseParams } from "../supabase/functions/pulse/engine/setups.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";
import { FAMILIES } from "../supabase/functions/pulse/engine/research.ts";

const T0 = 1_790_000_000_000, H = 3_600_000;
/** 250 bougies calmes, puis les clôtures données ; `flip` retourne tout (sommet au lieu de creux). */
function build(closes: number[], flip = false, calm = 250): Candle[] {
  const xs = [...Array.from({ length: calm }, (_, i) => 100 * (1 + 0.002 * Math.sin(i))), ...closes];
  const out: Candle[] = []; let prev = 100;
  for (const x0 of xs) { const x = flip ? 200 - x0 : x0, o = prev; out.push({ t: T0 + out.length * H, o, h: Math.max(o, x) * 1.001, l: Math.min(o, x) * 0.999, c: x, v: 1000 }); prev = x; }
  return out;
}
const sides = (fam: SetupFamily, c: Candle[], P: SetupParams, allow: boolean, from = 251) =>
  Array.from({ length: c.length - from + 1 }, (_, i) => ({ k: from + i, s: setupSignal(fam, c.slice(0, from + i), allow, P).side })).filter((x) => x.s);

// fond arrondi : parabole de 96 bougies (100 → 94 → 100), puis cassure du bord à 100,6
const bowl = Array.from({ length: 96 }, (_, i) => 100 - 6 * (1 - ((i - 47.5) / 47.5) ** 2) + 0.05 * Math.sin(i * 1.7));
const ARR: ArrondiParams = { look: 96, r2: 0.7, depth: 3, stopAtr: 2, tgt: 1, hold: 48 };

test("figures : ajustements parabole et droite", () => {
  const f = quadFit(Array.from({ length: 11 }, (_, i) => 3 * (i / 10) ** 2 - 2 * (i / 10) + 1));
  assert.ok(Math.abs(f.a - 3) < 1e-9 && Math.abs(f.b + 2) < 1e-9 && Math.abs(f.c - 1) < 1e-9 && f.r2 > 0.999);
  const l = linFit([5, 7, 9, 11]); assert.ok(Math.abs(l.m - 2) < 1e-12 && Math.abs(l.q - 5) < 1e-12);
});

test("fond arrondi : une seule entrée, à la cassure du bord ; sommet arrondi = short en perps seulement", () => {
  const c = build([...bowl, 100.6, 100.9, 101.2]);
  const got = sides("arrondi", c, ARR, false);
  assert.deepEqual(got.map((x) => x.k), [250 + 97], "entrée à la bougie qui casse le bord");
  const s = setupSignal("arrondi", c.slice(0, 347), false, ARR);
  assert.ok(s.stop < s.price && s.target! > 100.6 + 4, `objectif bord + profondeur : ${s.target}`);
  assert.deepEqual(sides("arrondi", c.slice(0, 340), ARR, false), [], "rien avant la cassure");
  const top = build([...bowl, 100.6, 100.9], true);
  assert.deepEqual(sides("arrondi", top, ARR, false), [], "le spot ne vend pas à découvert");
  assert.deepEqual(sides("arrondi", top, ARR, true).map((x) => x.s), ["short"]);
  assert.deepEqual(sides("arrondi", build(Array.from({ length: 100 }, (_, i) => 100 + 0.2 * Math.sin(i))), ARR, true), [], "marché calme : rien");
  assert.deepEqual(sides("arrondi", c, { ...ARR, depth: 30 }, false), [], "trop peu profond : rien");
  // relecture du 30/11 : cassure qui dépasse déjà l'objectif (bord + 50 % de la profondeur) → pas d'entrée à objectif négatif
  const far = build([...bowl, 104]);
  assert.equal(setupSignal("arrondi", far, false, { ...ARR, tgt: 0.5 }).side, null);
});

test("tasse avec anse : cassure après l'anse, stop sous l'anse ; sans anse ou anse trop profonde : rien", () => {
  const cup = Array.from({ length: 48 }, (_, i) => 100 - 5 * (1 - ((i - 23.5) / 23.5) ** 2));
  const handle = [99.4, 98.9, 98.6, 98.9, 99.5];
  const P: TasseParams = { look: 48, hb: 5, r2: 0.6, depth: 2, tgt: 1, hold: 48 };
  const c = build([...cup, ...handle, 100.8, 101.2]);
  const got = sides("tasse", c, P, false);
  assert.deepEqual(got.map((x) => x.k), [250 + 54]);
  const s = setupSignal("tasse", c.slice(0, 304), false, P);
  assert.ok(s.stop < 98.6 * 0.999 && s.stop > 98, `stop sous l'anse : ${s.stop}`);
  assert.deepEqual(sides("tasse", build([...cup, 99.9, 100, 100.1, 100, 100.1, 100.8]), P, false), [], "pas d'anse");
  assert.deepEqual(sides("tasse", build([...cup, 98, 96.5, 96, 97, 98.5, 100.8]), P, false), [], "anse trop profonde");
  assert.deepEqual(sides("tasse", build([...cup, ...handle, 100.8], true), P, true).map((x) => x.s), ["short"], "tasse renversée");
  // relecture du 30/11 : anse longue (8 bougies) puis cassure et une 2e bougie plus haute → une seule entrée (avant : deux)
  const P8 = { ...P, hb: 8 };
  const long8 = build([...cup, 99.4, 98.7, 98.6, 98.9, 99.3, 99.5, 99.6, 99.7, 100.3, 100.55, 100.8]); // petites cassures : la bougie suivante clôt au-dessus du plus haut de la précédente
  assert.equal(sides("tasse", long8, P8, false).length, 1, "une seule entrée par tasse");
});

test("bump-and-run : baisse douce, chute raide, entrée quand le prix repasse la droite", () => {
  const lead = Array.from({ length: 60 }, (_, i) => 100 - 0.05 * i + 0.03 * Math.sin(i));
  const bump = Array.from({ length: 12 }, (_, i) => lead.at(-1)! - 0.7 * (i + 1));
  const run = Array.from({ length: 14 }, (_, i) => bump.at(-1)! + 0.9 * (i + 1));
  const P: BumpParams = { look: 72, steep: 2, depth: 3, stopAtr: 2, tgt: 1.5, hold: 24 };
  const c = build([...lead, ...bump, ...run]);
  const got = sides("bump", c, P, false);
  assert.equal(got.length, 1, `une seule entrée : ${JSON.stringify(got)}`);
  const s = setupSignal("bump", c.slice(0, got[0]!.k), false, P);
  assert.ok(s.target! > s.price && s.stop < s.price);
  assert.deepEqual(sides("bump", c, { ...P, steep: 50 }, false), [], "chute pas assez raide : rien");
  assert.deepEqual(sides("bump", build([...lead, ...bump, ...run], true), P, true).map((x) => x.s), ["short"]);
});

test("figures : nettoyage, sortie, description, chercheur, frais", () => {
  assert.equal(sanitizeSetup("arrondi", { look: 5 }), null);
  assert.deepEqual(sanitizeSetup("tasse", { look: 48.2, hb: 5, r2: 0.6, depth: 2, tgt: 1, hold: 48 }), { look: 48, hb: 5, r2: 0.6, depth: 2, tgt: 1, hold: 48 });
  for (const f of ["arrondi", "tasse", "bump"] as const) {
    assert.equal(setupExit(f, build([1]), "long", ARR as unknown as SetupParams, 48, 0), `${f}_temps`);
    assert.ok(FAMILIES.spot.includes(f) && FAMILIES.perps.includes(f) && EDGE_FAMILIES.includes(f));
  }
  assert.match(describeSetup("arrondi", ARR, "perps"), /fond arrondi \(sommet arrondi pour un short\) sur 96 bougies/);
  // backtest : des fonds arrondis répétés → des trades, frais compris, sans planter
  const many: number[] = []; for (let k = 0; k < 5; k++) many.push(...bowl, 100.6, 101.2, 101.8, 102.4, ...Array.from({ length: 40 }, () => 102.4));
  const r = backtestSetup("arrondi", build(many), ARR, { allowShort: false, feePct: 0.001, hourlyCost: 0, leverageCap: 1, partial: "breakeven", minEdge: 0.008 });
  assert.ok(r.trades >= 1, `trades : ${r.trades}`);
});
