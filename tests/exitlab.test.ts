import { test } from "node:test";
import assert from "node:assert/strict";
import { AB_RULES, addToLab, giveBack, labBias, labView, newLab, replay, RULES, type ExitTrade, type LabState } from "../supabase/functions/pulse/engine/exitlab.ts";
import { exitParams, exitRecord, sanitizeTrend, tightMult } from "../supabase/functions/pulse/engine/strategy.ts";
import { sanitizeSetup } from "../supabase/functions/pulse/engine/setups.ts";
import { applyExitBias, randomCandidate, seeded, setExitBias } from "../supabase/functions/pulse/engine/research.ts";

const H = 3600_000;
const mk = (closes: number[]) => closes.map((c, i) => ({ t: i * H, o: i ? closes[i - 1]! : c, h: c + 0.3, l: c - 0.3, c, v: 1 }));

test("sorties apprises : réglages bornés, gardés seulement avec leur interrupteur", () => {
  assert.deepEqual(exitParams({ half: 1, hr: 9, hf: 0.1, tight: 1, tr: 0.2, tm: 2 }), { half: 1, hr: 4, hf: 0.25, tight: 1, tr: 1, tm: 1 });
  assert.deepEqual(exitParams({ hr: 2, tr: 2 }), {}, "sans half/tight : rien");
  assert.deepEqual(exitParams({ half: 1, hr: 2 }, false), {});
  assert.equal(sanitizeTrend({ breakout: 24, trailAtr: 3, minTrend: 1, tight: 1, tr: 1.5, tm: 0.5 })?.tr, 1.5);
  assert.equal((sanitizeSetup("squeeze", { bbPeriod: 20, bbK: 2, lookback: 100, pct: 0.1, trailAtr: 2, half: 1, hr: 3, hf: 0.33 }) as { hr?: number }).hr, 3);
});
test("stop resserré : niveau et force appris", () => {
  const ctx = { entry: 100, risk: 2 };
  assert.equal(tightMult("long", 103.2, ctx, { tr: 1.5, tm: 0.5 }), 0.5);
  assert.equal(tightMult("long", 105.2, ctx, { tr: 1.5, tm: 0.5 }), 0.375, "1 R plus loin : ×0,75 de plus");
  assert.equal(tightMult("long", 103.2, ctx), 1, "défaut : rien avant 2 R");
});
test("chercheur : réglages de sortie sans objet retirés (spot sans half), orientation appliquée", () => {
  const rnd = seeded(7);
  const m = { name: "Spot SOL", product: "SOL-USD", symbol: "SOL", kind: "spot" as const, interval: "1h" as const, feePct: 0.003, hourlyCost: 0, cap: 1 };
  for (let i = 0; i < 200; i++) {
    const c = randomCandidate(rnd, m), p = c.params as Record<string, unknown>;
    assert.equal(p.half, undefined, "jamais de half en spot"); assert.equal(p.hr, undefined);
    if (!p.tight) { assert.equal(p.tr, undefined); assert.equal(p.tm, undefined); }
  }
  setExitBias({ "perps|squeeze": { tight: 1, tr: 1.5, half: 0 } });
  const c = applyExitBias(() => 0.1, { market: "Perps ETH", product: "hl:ETH", symbol: "ETH", kind: "perps", interval: "1h", family: "squeeze", params: { bbPeriod: 20, bbK: 2, lookback: 100, pct: 0.1, trailAtr: 2 } as never });
  const p = c.params as Record<string, unknown>;
  assert.equal(p.tight, 1); assert.equal(p.tr, 1.5); assert.equal(p.half, 0);
  setExitBias(null);
});

const T = (o: Partial<ExitTrade> = {}): ExitTrade => ({ kind: "perps", family: "tendance", side: "long", entry: 100, risk: 2, peak: 107, exit: 103, openedAt: 20 * H, trailAtr: 3, ...o });
test("part rendue : gain maximal face au gain encaissé", () => {
  assert.equal(giveBack(T()), 4 / 7);
  assert.equal(giveBack(T({ peak: 101 })), null, "jamais arrivé à 1 R : pas mesuré");
  assert.equal(giveBack(T({ side: "short", peak: 93, exit: 97 })), 4 / 7);
});
test("rejeu : monte à +8 puis redescend — un objectif à 2 R ou un stop resserré gardent plus", () => {
  const path = [...Array.from({ length: 21 }, () => 100), 101, 102, 103, 104, 105, 106, 107, 108, 107, 105, 103, 101, 99, 97, 95];
  const c = mk(path), t = T();
  const base = replay(c, t, null, 200, 20);
  const obj = replay(c, t, RULES.find((r) => r.id === "objectif2")!, 200, 20);
  const tight = replay(c, t, RULES.find((r) => r.id === "serre15")!, 200, 20);
  assert.equal(obj, 2);
  assert.ok(tight >= base, `resserré ${tight} ≥ actuel ${base}`);
});
test("labo : avis seulement après 5 trades, et orientation du chercheur", () => {
  const path = [...Array.from({ length: 21 }, () => 100), 101, 102, 103, 104, 105, 106, 107, 108, 107, 105, 103, 101, 99, 97, 95];
  let st = newLab();
  for (let i = 0; i < 4; i++) st = addToLab(st, "t" + i, T(), mk(path), "1h", 20);
  assert.deepEqual(labBias(st), {}, "4 trades : pas encore d'avis");
  st = addToLab(st, "t4", T(), mk(path), "1h", 20);
  st = addToLab(st, "t4", T(), mk(path), "1h", 20);
  assert.equal(labView(st)[0]!.n, 5, "un trade n'est jamais compté deux fois");
  const b = labBias(st)["perps|tendance"]!;
  assert.ok(b && (b.tight === 0.75 || b.half === 0.75), JSON.stringify(b));
  const spot = addToLab(newLab(), "s", T({ kind: "spot" }), mk(path), "1h", 20);
  assert.equal(spot.cells["spot|tendance"]!.rules.moitie2, undefined, "pas de vente partielle « half » en spot");
});

// 7/12 (accord P2 + T2) : stop suiveur 2,5 et 3 ATR, sur papier, comparé en paires ; jamais choisi par labBias.
const PATH = [...Array.from({ length: 21 }, () => 100), 101, 102, 103, 104, 105, 106, 107, 108, 107, 105, 103, 101, 99, 97, 95];
test("P2 (a) : suiv3 sur une famille déjà à 3 ATR donne exactement la base ; suiv25 existe", () => {
  const s3 = AB_RULES.find((r) => r.id === "suiv3")!, s25 = AB_RULES.find((r) => r.id === "suiv25")!;
  assert.equal(s3.trail, 3); assert.equal(s25.trail, 2.5);
  const c = mk(PATH);
  assert.equal(replay(c, T({ trailAtr: 3 }), s3, 200, 20), replay(c, T({ trailAtr: 3 }), null, 200, 20));
  assert.equal(replay(c, T({ trailAtr: 2 }), s3, 200, 20), replay(c, T({ trailAtr: 3 }), null, 200, 20), "trail de la règle prioritaire");
  assert.ok(!RULES.some((r) => r.id.startsWith("suiv")), "hors de RULES");
});
test("P2 : comparaison en paires (exit_ab) par famille, sur les nouveaux trades seulement", () => {
  let st = newLab();
  st = addToLab(st, "a", T({ trailAtr: 2 }), mk(PATH), "1h", 20);
  st = addToLab(st, "a", T({ trailAtr: 2 }), mk(PATH), "1h", 20);
  const cell = st.cells["perps|tendance"]!;
  assert.equal(cell.ab?.suiv3?.n, 1, "un trade compté une fois");
  assert.equal(cell.ab!.suiv3!.base, cell.base, "même base, mêmes trades");
  assert.equal(cell.ab!.suiv3!.r, replay(mk(PATH), T({ trailAtr: 3 }), null, 168, 20));
  const v = labView(st)[0]!;
  assert.equal(v.ab.find((x) => x.id === "suiv25")!.n, 1);
  // un ancien état (sans ab) garde ses cases : les règles suiv ne comptent que les trades ajoutés ensuite
  const old: LabState = { v: 1, done: ["x"], cells: { "perps|tendance": { n: 3, base: 1, rules: {}, giveN: 0, give: 0 } } };
  const nx = addToLab(old, "y", T(), mk(PATH), "1h", 20);
  assert.equal(nx.cells["perps|tendance"]!.n, 4); assert.equal(nx.cells["perps|tendance"]!.ab!.suiv3!.n, 1);
});
test("T2 (b) : labBias inchangé quand suiv3 est la meilleure", () => {
  const cells = { "perps|tendance": { n: 6, base: 0, rules: { serre2: 0.3, moitie2: 0.1 }, giveN: 0, give: 0 } };
  const ref = labBias({ v: 1, done: [], cells });
  const withAb = labBias({ v: 1, done: [], cells: { "perps|tendance": { ...cells["perps|tendance"], ab: { suiv3: { n: 6, base: 0, r: 60 } } } } });
  assert.deepEqual(withAb, ref);
  // même si une règle suiv se retrouvait parmi les règles du labo, labBias ne la choisit pas (ni ne plante)
  const leaked = labBias({ v: 1, done: [], cells: { "perps|tendance": { ...cells["perps|tendance"], rules: { ...cells["perps|tendance"].rules, suiv3: 60 } } } });
  assert.deepEqual(leaked, ref);
});

test("P4 + T1 : une seule règle « rendu » (giveBack, seuil 0,5 R en observation, 1 R au labo)", () => {
  const rendu = (peak: number, exit: number) => (exitRecord({ side: "long", entry: 1, initialRisk: 0.01, peak }, exit) as { sorties: Record<string, unknown> }).sorties.rendu;
  assert.equal(rendu(1.002, 1.001), null, "pic 0,2 R : null");
  assert.ok(Math.abs((rendu(1.01, 0.998) as number) - 1.2) < 1e-9, "pic 1 R, sortie −0,2 R : 1,2");
  assert.equal(rendu(1, 0.99), null, "pic = entrée : null");
  assert.equal(rendu(1.005, 1.0), 1, "pic 0,5 R pile : mesuré");
  assert.ok(Math.abs((rendu(1.05, 0.95) as number) - 1.5) < 1e-9, "borne 1,5 gardée");
  // labo : seuil 1 R inchangé ; le même calcul avec le seuil 0,5 R
  assert.equal(giveBack(T({ peak: 101.5, exit: 100 })), null, "0,75 R : pas au labo");
  assert.equal(giveBack(T({ peak: 101.5, exit: 100 }), 0.5), 1);
});

// 8/12 (P7) : « recul depuis le meilleur ». Signal pur (réel) et règles recul40 / recul50 au labo (jamais choisies par labBias).
import { loadPerpsConfig, reculSignal } from "../supabase/functions/pulse/engine/strategy.ts";
test("P7 : reculSignal (long et short), seuils et interrupteur", () => {
  const P = { on: true, minPeakR: 1, share: 0.4 };
  assert.equal(reculSignal("long", 1, 0.01, 1.02, 1.011, P), true, "pic 2 R, prix 1,1 R");
  assert.equal(reculSignal("long", 1, 0.01, 1.02, 1.013, P), false, "1,3 R");
  assert.equal(reculSignal("long", 1, 0.01, 1.008, 1.003, P), false, "pic 0,8 R");
  assert.equal(reculSignal("short", 1, 0.01, 0.98, 0.989, P), true, "short");
  assert.equal(reculSignal("short", 1, 0.01, 0.98, 0.987, P), false);
  assert.equal(reculSignal("long", 1, 0.01, 1.02, 1.011, { ...P, share: 0.5 }), false, "50 %");
  assert.equal(reculSignal("long", 1, 0.01, 1.02, 1.011, { ...P, on: false }), false, "coupé");
  for (const bad of [[0, 1.02, 1.011], [0.01, undefined, 1.011], [0.01, 1.02, Number.NaN]] as const)
    assert.equal(reculSignal("long", 1, bad[0], bad[1], bad[2], P), false, "donnée manquante : rien");
  assert.deepEqual(loadPerpsConfig({}).recul, { on: true, minPeakR: 1, share: 0.4 }, "activé par défaut");
  assert.deepEqual(loadPerpsConfig({ recul: { on: false, minPeakR: 99, share: -1 } }).recul, { on: false, minPeakR: 1, share: 0.4 });
  assert.equal(loadPerpsConfig({ recul: { minPeakR: 1.5, share: 0.5 } }).recul.share, 0.5);
});
test("P7 labo : recul40 et recul50 dans AB_RULES ; trade sous 1 R = la base ; sortie à l'ouverture suivante", () => {
  const r40 = AB_RULES.find((r) => r.id === "recul40")!, r50 = AB_RULES.find((r) => r.id === "recul50")!;
  assert.deepEqual(r40.recul, { minPeakR: 1, share: 0.4 }); assert.deepEqual(r50.recul, { minPeakR: 1, share: 0.5 });
  assert.ok(!RULES.some((r) => r.recul), "hors de RULES");
  const low = mk([...Array.from({ length: 21 }, () => 100), 100.5, 101, 101.5, 101, 100.2, 99.5, 99, 98.5, 98]);
  assert.equal(replay(low, T(), r40, 200, 20), replay(low, T(), null, 200, 20), "jamais +1 R : exactement la base");
  // clôtures +2 R (104) puis +1,1 R (102,2) : sortie à l'ouverture de la bougie suivante
  const path = [...Array.from({ length: 21 }, () => 100), 102, 104, 102.2, 102.5, 90];
  const c = mk(path);
  assert.equal(replay(c, T({ trailAtr: 20 }), r40, 200, 20), (c[24]!.o - 100) / 2);
  const c2 = mk([...path.slice(0, 25), 130, 140]); // bougies après la sortie changées : même résultat
  assert.equal(replay(c2, T({ trailAtr: 20 }), r40, 200, 20), replay(c, T({ trailAtr: 20 }), r40, 200, 20));
});
test("P7 labo : labBias inchangé quand recul40 est la meilleure", () => {
  const cells = { "perps|tendance": { n: 6, base: 0, rules: { serre2: 0.3, moitie2: 0.1 }, giveN: 0, give: 0 } };
  const ref = labBias({ v: 1, done: [], cells });
  assert.deepEqual(labBias({ v: 1, done: [], cells: { "perps|tendance": { ...cells["perps|tendance"], ab: { recul40: { n: 6, base: 0, r: 60 } } } } }), ref);
  assert.deepEqual(labBias({ v: 1, done: [], cells: { "perps|tendance": { ...cells["perps|tendance"], rules: { ...cells["perps|tendance"].rules, recul40: 60 } } } }), ref);
});
