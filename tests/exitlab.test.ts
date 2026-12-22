import { test } from "node:test";
import assert from "node:assert/strict";
import { AB_RULES, RETRO_RULES, retroRecord, addToLab, ENTRY_RULES, entryReplay, watchLog, WATCH, RETRO, retroTodo, giveBack, labBias, labView, loadRetro, newLab, replay, retroRow, retroView, RULES, type ExitTrade, type LabState, type Rule } from "../supabase/functions/pulse/engine/exitlab.ts";
import { exitParams, exitRecord, sanitizeTrend, tightMult } from "../supabase/functions/pulse/engine/strategy.ts";
import { sanitizeSetup } from "../supabase/functions/pulse/engine/setups.ts";
import { applyExitBias, randomCandidate, seeded, setExitBias } from "../supabase/functions/pulse/engine/research.ts";

const H = 3600_000;
const ALL0 = (): Record<string, number> => Object.fromEntries([...RETRO_RULES, ...ENTRY_RULES].map((r) => [r.id, 0]));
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
  assert.deepEqual(loadPerpsConfig({}).recul, { on: false, minPeakR: 1, share: 0.4 }, "10/12 (T1) : coupé par défaut");
  assert.equal(loadPerpsConfig({ recul: { on: true, minPeakR: 1, share: 0.4 } }).recul.on, false, "10/12 (T1) : config d'avant (on sans actif) lue coupée");
  const rallume = loadPerpsConfig({ recul: { on: true, actif: true, minPeakR: 1, share: 0.4 } }).recul;
  assert.deepEqual(rallume, { on: true, minPeakR: 1, share: 0.4, actif: true }, "rallumé par la route : actif conservé");
  assert.equal(loadPerpsConfig(JSON.parse(JSON.stringify(loadPerpsConfig({ recul: rallume })))).recul.on, true, "rallumé : survit à un aller-retour d'enregistrement");
  assert.equal(loadPerpsConfig({ recul: { on: false, actif: true } }).recul.on, false, "on: false l'emporte");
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

// 8/12 (accord T3) : test anti-avenir du rejeu. Pour chaque règle de AB_RULES (et la base), le R ne doit dépendre
// que des bougies jusqu'à la sortie : on remplace la suite par des prix absurdes, puis on la supprime.
const Q = 900_000;
function walk(seed: number, n: number) {
  let s = seed >>> 0, px = 1.02;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  return Array.from({ length: n }, (_, i) => {
    const o = px; px = Math.max(0.2, px * (1 + (rnd() - 0.48) * 0.02));
    return { t: i * Q, o, h: Math.max(o, px) * (1 + rnd() * 0.004), l: Math.min(o, px) * (1 - rnd() * 0.004), c: px, v: 1 };
  });
}
const absurd = (c: ReturnType<typeof walk>, from: number, up = true) => c.map((k, i) => (i <= from ? k : up ? { ...k, o: 40, h: 60, l: 30, c: 50 + (i % 3) } : { ...k, o: 0.05, h: 0.06, l: 0.01, c: 0.02 + (i % 3) / 100 }));
/** Plus petite bougie après laquelle la suite ne change plus le R (la bougie de sortie). */
function exitBar(c: ReturnType<typeof walk>, t: ExitTrade, rule: (typeof AB_RULES)[number] | null, maxBars: number, start: number) {
  const full = replay(c, t, rule, maxBars, start);
  for (let j = start + 1; j < c.length; j++) if (replay(absurd(c, j), t, rule, maxBars, start) === full && replay(absurd(c, j, false), t, rule, maxBars, start) === full) return j;
  return c.length - 1;
}
test("T3 — rejeu anti-avenir : le R ne bouge pas quand on supprime les bougies après la sortie (AB_RULES et base)", () => {
  let exits = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const c = walk(seed, 260), start = 20, e0 = c[start]!.c;
    for (const side of ["long", "short"] as const) {
      const t: ExitTrade = { kind: "perps", family: "tendance", side, entry: e0, risk: e0 * 0.01, peak: null, exit: null, openedAt: start * Q, trailAtr: 3 };
      for (const rule of [null, ...AB_RULES]) {
        const full = replay(c, t, rule, 200, start), e = exitBar(c, t, rule, 200, start);
        assert.equal(replay(c.slice(0, e + 1), t, rule, 200, start), full, `graine ${seed} ${side} ${rule?.id ?? "base"} : bougies supprimées après ${e}`);
        assert.equal(replay(absurd(c, e, false), t, rule, 200, start), full, `graine ${seed} ${side} ${rule?.id ?? "base"} : suite absurde après ${e}`);
        if (e < Math.min(c.length - 1, start + 200)) exits++;
      }
    }
  }
  assert.ok(exits > 200, `assez de sorties réelles testées (${exits})`);
});
test("T3 — recul : décidé sur la clôture, sorti à l'ouverture suivante, rien après", () => {
  const closes = [...Array(20).fill(1), 1.005, 1.01, 1.02, 1.03, 1.025, 1.012, 1.011, 1.04, 1.06];
  const c = closes.map((x, i) => ({ t: i * Q, o: i ? closes[i - 1]! : x, h: x + 0.0005, l: x - 0.0005, c: x, v: 1 }));
  c[26] = { ...c[26]!, o: 1.0105 };
  const t: ExitTrade = { kind: "perps", family: "tendance", side: "long", entry: 1, risk: 0.02, peak: null, exit: null, openedAt: 19 * Q, trailAtr: 50 };
  const r40 = AB_RULES.find((r) => r.id === "recul40")!;
  const full = replay(c, t, r40, 100, 19);
  assert.ok(Math.abs(full - 0.525) < 1e-9, `sortie à l'ouverture de la bougie 26 (${full})`);
  assert.equal(replay(c.slice(0, 27), t, r40, 100, 19), full);
});

// 8/12 (accord C1) : stop à l'entrée dès +0,7 R, sur papier seulement (AB_RULES, jamais RULES ni ordre réel).
test("C1 — be07 : pic 0,8 R puis retour → 0 R ; pic 0,6 R → −1 R ; hors de RULES", () => {
  const be07 = AB_RULES.find((r) => r.id === "be07");
  assert.ok(be07, "be07 dans AB_RULES");
  assert.ok(!RULES.some((r) => r.id === "be07"), "hors de RULES : labBias ne la choisit jamais");
  const path = (peakHi: number, long = true) => {
    const s = long ? 1 : -1, px = (x: number) => 1 + s * (x - 1);
    const rows = [...Array(20).fill([1, 1.001, 0.999, 1]), [1, peakHi, 0.999, 1.005], [1.005, 1.006, 0.95, 0.96], [0.96, 0.97, 0.9, 0.92]] as number[][];
    return rows.map(([o, h, l, c], i) => { const a = px(h!), b = px(l!); return { t: i * Q, o: px(o!), h: Math.max(a, b), l: Math.min(a, b), c: px(c!), v: 1 }; });
  };
  for (const side of ["long", "short"] as const) {
    const t: ExitTrade = { kind: "perps", family: "tendance", side, entry: 1, risk: 0.02, peak: null, exit: null, openedAt: 19 * Q, trailAtr: 50 };
    assert.ok(Math.abs(replay(path(1.016, side === "long"), t, be07!, 100, 19)) < 1e-9, `${side} : pic 0,8 R puis retour → 0 R`);
    assert.ok(Math.abs(replay(path(1.012, side === "long"), t, be07!, 100, 19) + 1) < 1e-9, `${side} : pic 0,6 R → −1 R`);
    assert.ok(Math.abs(replay(path(1.016, side === "long"), t, null, 100, 19) + 1) < 1e-9, `${side} : la base, elle, perd 1 R`);
  }
});

// 8/12 (accord « rejeu rétroactif », P5 du 7/12) : passe séparée exit_retro, base contre chaque règle de AB_RULES, en paires.
test("exit_retro : une ligne par trade, base + chaque règle de AB_RULES, anti-avenir", () => {
  const c = walk(11, 300), start = 20, e0 = c[start]!.c;
  const t: ExitTrade = { kind: "perps", family: "squeeze", side: "short", entry: e0, risk: e0 * 0.01, peak: null, exit: null, openedAt: start * Q, trailAtr: 3 };
  const row = retroRow("7", t, c, start, "15m")!;
  assert.equal(row.id, "7"); assert.equal(row.family, "squeeze");
  assert.deepEqual(Object.keys(row.r).sort(), [...RETRO_RULES.map((r) => r.id), ...ENTRY_RULES.map((r) => r.id)].sort()); // 10/12 tour 2 (P2) : RETRO_RULES
  assert.equal(row.base, Math.round(replay(c, t, null, 384, start) * 1000) / 1000);
  let eRow = start + 1; // 10/12 (P1) : avec les entrées sur repli, sortie la plus tardive cherchée sur la ligne entière
  while (eRow < c.length - 1 && !(JSON.stringify(retroRow("7", t, absurd(c, eRow), start, "15m")) === JSON.stringify(row) && JSON.stringify(retroRow("7", t, absurd(c, eRow, false), start, "15m")) === JSON.stringify(row))) eRow++;
  const e = Math.max(eRow, exitBar(c, t, null, 384, start), ...RETRO_RULES.map((r) => exitBar(c, t, r, 384, start)));
  assert.ok(e < c.length - 1, "toutes les règles sont sorties avant la fin");
  assert.deepEqual(retroRow("7", t, c.slice(0, e + 1), start, "15m"), row, "bougies supprimées après la dernière sortie");
  assert.deepEqual(retroRow("7", t, absurd(c, e), start, "15m"), row, "suite absurde après la dernière sortie");
  assert.equal(retroRow("8", t, c.slice(0, start + 2), start, "15m"), null, "pas assez de bougies : pas de ligne");
  assert.equal(retroRow("9", { ...t, risk: 0 }, c, start, "15m"), null, "risque inconnu : pas de ligne");
});
test("exit_retro : comparaison en paires par famille (et toutes familles), état borné", () => {
  const rows = [
    { id: "1", iv: "15m", family: "tendance", side: "long" as const, base: -1, r: { be07: 0, suiv3: -1 } },
    { id: "2", iv: "1h", family: "tendance", side: "short" as const, base: 2, r: { be07: 2, suiv3: 1 } },
    { id: "3", iv: "15m", family: "squeeze", side: "long" as const, base: 1, r: { be07: 1.5, suiv3: 1 } },
  ];
  const v = retroView(rows);
  const tb = v.find((x) => x.family === "tendance" && x.rule === "be07")!;
  assert.deepEqual({ n: tb.n, base: tb.base, r: tb.r, ecart: tb.ecart, mieux: tb.mieux, pire: tb.pire }, { n: 2, base: 0.5, r: 1, ecart: 0.5, mieux: 1, pire: 0 });
  const all = v.find((x) => x.family === "toutes" && x.rule === "suiv3")!;
  assert.deepEqual({ n: all.n, ecart: all.ecart, mieux: all.mieux, pire: all.pire }, { n: 3, ecart: -0.333, mieux: 0, pire: 1 });
  const st = loadRetro({ rows: [...rows.map((x) => ({ ...x, r: { ...ALL0(), ...x.r } })), { id: "x" }], skip: ["4", 5] }); // 10/12 (P1) : lignes complètes
  assert.equal(st.rows.length, 3, "ligne illisible écartée"); assert.deepEqual(st.skip, ["4", "5"]);
  assert.deepEqual(loadRetro(null), { v: 1, rows: [], skip: [] });
});

// 9/12 (accord T1) : le rejeu rétroactif prend les bougies de l'intervalle du trade (15 min ou 1 h), comme le labo.
test("exit_retro : intervalle du trade (1 h borné à 168 bougies), lignes sans intervalle écartées", () => {
  // prix plat jusqu'à la bougie start+168, puis +5 R : en 1 h le rejeu s'arrête à 168 bougies (0 R) ; en 15 min il voit la hausse
  const start = 20, n = start + 300;
  const c = Array.from({ length: n }, (_, i) => { const px = i <= start + 168 ? 1 : 1.1; return { t: i * H, o: px, h: px + 0.003, l: px - 0.003, c: px, v: 1 }; });
  const t: ExitTrade = { kind: "perps", family: "tendance", side: "long", entry: 1, risk: 0.02, peak: null, exit: null, openedAt: start * H, trailAtr: 3 };
  const h1 = retroRow("1", t, c, start, "1h")!, q = retroRow("1", t, c, start, "15m")!;
  assert.equal(h1.iv, "1h"); assert.equal(q.iv, "15m");
  assert.equal(h1.base, 0, "1 h : 168 bougies au plus");
  assert.equal(h1.base, Math.round(replay(c, t, null, 168, start) * 1000) / 1000);
  assert.ok(q.base > 4, "15 min : 384 bougies, la hausse est vue");
  const st = loadRetro({ rows: [h1, q, { ...q, id: "2", iv: undefined }, { ...q, id: "3", iv: "5m" }], skip: [] });
  assert.deepEqual(st.rows.map((x) => x.id + x.iv), ["11h", "115m"], "ligne sans intervalle (ou inconnu) écartée : rejouée au cycle suivant");
});
// 9/12 (accord T2) : rejeu plus rapide, 12 trades au plus par cycle (lectures de bougies seulement).
test("exit_retro : 12 trades au plus par cycle, déjà vus exclus", () => {
  assert.equal(RETRO.perCycle, 12);
  const all = Array.from({ length: 30 }, (_, i) => ({ id: i }));
  const todo = retroTodo(all, new Set(["0", "1"]), Date.UTC(2026, 11, 12)); // 10/12 tour 2 (T4) : hors de la fenêtre de rattrapage
  assert.equal(todo.length, 12);
  assert.deepEqual(todo.map((x) => x.id), Array.from({ length: 12 }, (_, i) => i + 2));
  assert.equal(retroTodo(all.slice(0, 5), new Set()).length, 5);
});

// 10/12 (P1, accord) : entrée sur repli, en rejeu rétroactif seulement. Deux variantes comparées en paires avec l'entrée immédiate :
// « conf » = la bougie qui suit le signal (celle de l'entrée réelle) clôture dans le bon sens, entrée à cette clôture ; « repli » = limite à −0,3 ATR, valable 4 bougies.
// Même prix de stop ; résultat ramené au risque de départ ; pas d'entrée = 0 R.
test("P1 — entrée sur repli : sans repli → 0 ; repli exécuté → R recalculé (même stop, risque de départ)", () => {
  const flat = (n: number) => Array.from({ length: n }, (_, i) => ({ t: i * H, o: 1, h: 1.01, l: 0.99, c: 1, v: 1 })); // ATR ≈ 0,02
  const start = 20, risk = 0.03;
  const t: ExitTrade = { kind: "perps", family: "tendance", side: "long", entry: 1, risk, peak: null, exit: null, openedAt: start * H, trailAtr: 100 };
  // sans repli ni confirmation : la suite monte sans jamais revenir à −0,3 ATR, mais la 1re bougie clôture plus bas
  const up = flat(start).concat(Array.from({ length: 30 }, (_, k) => { const c = k === 0 ? 0.999 : 1 + 0.004 * k; return { t: (start + k) * H, o: k === 0 ? 1 : c - 0.004, h: c + 0.001, l: k === 0 ? 0.998 : c - 0.005, c, v: 1 }; }));
  assert.equal(entryReplay(up, t, start, 384, "repli"), 0, "pas de repli : 0 R");
  assert.equal(entryReplay(up, t, start, 384, "conf"), 0, "1re clôture dans le mauvais sens : 0 R");
  // repli à la 3e bougie après le signal jusqu'à 0,99 (limite ≈ 1 − 0,3 × 0,02 = 0,994), puis montée et sortie sur la dernière clôture
  const a = 0.02, lim = 1 - 0.3 * a, stopPx = 1 - risk;
  const dip = flat(start).concat([[1, 1.002, 0.997, 1.001], [1.001, 1.002, 0.997, 0.998], [0.998, 0.999, 0.99, 0.995], [0.995, 1.02, 0.995, 1.02], [1.02, 1.05, 1.02, 1.05]].map(([o, h, l, c], k) => ({ t: (start + k) * H, o: o!, h: h!, l: l!, c: c!, v: 1 })));
  const rRepli = entryReplay(dip, t, start, 384, "repli");
  const want = (1.05 - lim) / risk; // même stop : R(nouvelle entrée) × (nouveau risque / risque de départ) = gain en prix / risque de départ
  assert.ok(Math.abs(rRepli - want) < 0.02, `repli exécuté : ${rRepli} ≈ ${want}`);
  assert.ok(rRepli > replay(dip, t, null, 384, start), "meilleur que l'entrée immédiate sur ce chemin");
  // confirmation : la bougie de l'entrée clôture à 1,001 > 1 → entrée à 1,001
  assert.ok(Math.abs(entryReplay(dip, t, start, 384, "conf") - (1.05 - 1.001) / risk) < 1e-9, "confirmation : entrée à la clôture suivante");
  // repli qui touche aussi le stop dans la même bougie : perte comptée (prudent), en risque de départ
  const crash = flat(start).concat([{ t: start * H, o: 1, h: 1, l: 0.96, c: 0.965, v: 1 }, { t: (start + 1) * H, o: 0.965, h: 0.97, l: 0.96, c: 0.965, v: 1 }]);
  assert.ok(Math.abs(entryReplay(crash, t, start, 384, "repli") - (stopPx - lim) / risk) < 0.02, "stop touché dans la bougie du repli");
  // short : symétrique
  const mir = dip.map((k) => ({ ...k, o: 2 - k.o, h: 2 - k.l, l: 2 - k.h, c: 2 - k.c }));
  assert.ok(Math.abs(entryReplay(mir, { ...t, side: "short" }, start, 384, "repli") - rRepli) < 1e-9, "short symétrique");
  // limite au-delà du stop (risque < 0,3 ATR) : pas d'entrée valable
  assert.equal(entryReplay(dip, { ...t, risk: 0.005 }, start, 384, "repli"), 0);
  assert.deepEqual(ENTRY_RULES.map((r) => r.id), ["e_conf_k"]); // 10/12 tour 2 (T1) ; 13/12 (3A) : e_conf et e_repli retirés
  assert.ok(!RULES.some((r) => r.id.startsWith("e_")) && !AB_RULES.some((r) => r.id.startsWith("e_")), "papier seulement : jamais dans RULES ni AB_RULES");
});
test("P1 — anciennes lignes du rejeu sans entrée sur repli : rejouées au cycle suivant", () => {
  const old = { id: "1", iv: "15m", family: "tendance", side: "long" as const, base: 1, r: { be07: 1 } };
  const neu = { ...old, id: "2", r: { ...ALL0(), be07: 1 } }; // 10/12 tour 2 : toutes les règles du rejeu requises // 10/12 tour 2 (T1) : e_conf_k requis
  assert.deepEqual(loadRetro({ rows: [old, neu], skip: [] }).rows.map((x) => x.id), ["2"]);
});

// 10/12 (P4 b, accord) : journal « regardé sans fermer ». Ouvrir l'écran d'une position écrit une trace (R du moment, pic en R),
// une par position et par 15 min au plus, anneau de 300 dans app_kv. Sans effet sur le bot.
test("P4 b — regardé sans fermer : une trace à l'ouverture, pas deux dans les 15 min, anneau de 300", () => {
  const now = Date.UTC(2026, 11, 10, 12);
  const pos = [{ key: "SOL", symbol: "SOL", side: "long" as const, entry: 1.02, initialRisk: 0.02, peak: 1.06, live: { price: 1.04, pnlPct: 2, at: now } },
    { key: "ADA", symbol: "ADA", side: "short" as const, entry: 0.99, initialRisk: 0.01, live: { price: 1.0, pnlPct: -1, at: now } }];
  const a = watchLog(null, "perps", pos, ["SOL"], now);
  assert.equal(a.added, 1); assert.equal(a.log.length, 1);
  const w = a.log[0]!;
  assert.deepEqual({ kind: w.kind, key: w.key, side: w.side, t: w.t }, { kind: "perps", key: "SOL", side: "long", t: now });
  assert.ok(Math.abs(w.r! - 1) < 1e-9, "R du moment = (1,04 − 1,02) / 0,02"); assert.ok(Math.abs(w.pic_r! - 2) < 1e-9, "pic en R");
  const b = watchLog(a.log, "perps", pos, ["SOL"], now + 14 * 60_000);
  assert.equal(b.added, 0, "pas deux traces dans les 15 min"); assert.equal(b.log.length, 1);
  const c = watchLog(b.log, "perps", pos, ["SOL", "ADA"], now + 15 * 60_000);
  assert.equal(c.added, 2, "après 15 min : nouvelle trace ; ADA : première trace");
  assert.ok(Math.abs(c.log.find((x) => x.key === "ADA")!.r! + 1) < 1e-9, "short : R = (0,99 − 1,00) / 0,01");
  assert.equal(watchLog(c.log, "perps", pos, ["BTC"], now + 99 * 60_000).added, 0, "position inconnue (déjà fermée) : rien");
  assert.equal(watchLog(c.log, "spot", pos, ["SOL"], now + 1).added, 1, "autre bot : compté à part");
  const noRisk = watchLog(null, "perps", [{ ...pos[0]!, initialRisk: 0, live: undefined }], ["SOL"], now).log[0]!;
  assert.equal(noRisk.r, null, "risque ou prix inconnu : R nul, trace quand même");
  let l: ReturnType<typeof watchLog>["log"] = [];
  for (let i = 0; i < WATCH.keep + 7; i++) l = watchLog(l, "perps", [{ ...pos[0]!, key: `K${i}` }], [`K${i}`], now + i).log;
  assert.equal(l.length, WATCH.keep); assert.equal(l[0]!.key, "K7");
  assert.equal(watchLog("n'importe quoi", "perps", pos, ["SOL"], now).log.length, 1, "journal illisible : repart à zéro");
});

// 10/12 tour 2 (T1, accord) : e_conf_k = entrée confirmée avec la taille réelle (hlSizing fixe la perte au stop) : même prix de stop,
// résultat en R du NOUVEAU risque. Un long confirmé puis stoppé vaut −1 R (pas −1,x R).
test("T1 — e_conf_k : long confirmé puis stoppé = −1 R ; gain en R du nouveau risque", () => {
  const flat = (n: number) => Array.from({ length: n }, (_, i) => ({ t: i * H, o: 1, h: 1.01, l: 0.99, c: 1, v: 1 }));
  const start = 20, risk = 0.03, stopPx = 1 - risk;
  const t: ExitTrade = { kind: "perps", family: "tendance", side: "long", entry: 1, risk, peak: null, exit: null, openedAt: start * H, trailAtr: 100 };
  const bars = (rows: number[][]) => flat(start).concat(rows.map(([o, h, l, c], k) => ({ t: (start + k) * H, o: o!, h: h!, l: l!, c: c!, v: 1 })));
  const stopped = bars([[1, 1.012, 0.999, 1.01], [1.01, 1.011, 0.95, 0.96], [0.96, 0.97, 0.95, 0.96]]);
  assert.ok(Math.abs(entryReplay(stopped, t, start, 384, "conf_k") + 1) < 1e-9, "stoppé : −1 R");
  assert.ok(entryReplay(stopped, t, start, 384, "conf") < -1, "l'ancien e_conf comptait plus de −1 R");
  const won = bars([[1, 1.002, 0.997, 1.001], [1.001, 1.05, 1.0, 1.05], [1.05, 1.05, 1.05, 1.05]]);
  assert.ok(Math.abs(entryReplay(won, t, start, 384, "conf_k") - (1.05 - 1.001) / (1.001 - stopPx)) < 1e-9, "gain en R du nouveau risque");
  assert.equal(entryReplay(bars([[1, 1.002, 0.99, 0.999], [0.999, 1.05, 0.99, 1.05]]), t, start, 384, "conf_k"), 0, "non confirmé : 0 R");
  const row = retroRow("1", t, won, start, "1h")!;
  assert.equal(row.r.e_conf_k, Math.round(entryReplay(won, t, start, 168, "conf_k") * 1000) / 1000, "ligne e_conf_k dans exit_retro");
  assert.ok(ENTRY_RULES.some((r) => r.id === "e_conf_k"));
  const old = { id: "1", iv: "1h", family: "tendance", side: "long" as const, base: 1, r: { e_conf: 0, e_repli: 0 } };
  assert.equal(loadRetro({ rows: [old, row], skip: [] }).rows.length, 1, "ligne sans e_conf_k : rejouée");
});

// 10/12 tour 2 (P2, accord) : règles de prise de bénéfice et « échec » ajoutées au rejeu exit_retro seulement (papier), + E1 (BTC).
// 10/12 (T2 « alléger ») : tp1, moitie15, moitie2 et recul40_px retirés du rejeu ; leur mécanique de replay reste testée ici.
const OLD: Record<string, Rule> = { tp1: { id: "tp1", label: "", target: 1 }, recul40_px: { id: "recul40_px", label: "", reculPx: { minPeakR: 1, share: 0.4 } } };
const RR = (id: string) => RETRO_RULES.find((r) => r.id === id) ?? RULES.find((r) => r.id === id) ?? OLD[id]!;
const pathR = (rs: number[][], start = 20) => { // [o, h, l, c] en R d'un long entrée 1, risque 0,02 ; bougies plates avant
  const px = (r: number) => 1 + r * 0.02;
  return Array.from({ length: start }, (_, i) => ({ t: i * H, o: 1, h: 1.0001, l: 0.9999, c: 1, v: 1 }))
    .concat(rs.map(([o, h, l, c], k) => ({ t: (start + k) * H, o: px(o!), h: px(h!), l: px(l!), c: px(c!), v: 1 })));
};
const L0: ExitTrade = { kind: "perps", family: "tendance", side: "long", entry: 1, risk: 0.02, peak: null, exit: null, openedAt: 20 * H, trailAtr: 500 };
const L = L0;
test("P2 — moitie15, moitie2, tp1 rejoués (perps)", () => {
  const up15 = pathR([[0, 0, 0, 0], [0, 1.6, 0, 1.4], [1.4, 1.4, -0.5, -0.5]]);
  assert.ok(Math.abs(replay(up15, L, RR("moitie15"), 100, 20) - 0.75) < 1e-9, "moitié à 1,5 R puis retour à l'entrée : +0,75 R");
  assert.ok(Math.abs(replay(up15, L, null, 100, 20)) < 1e-9, "base : 0 R (stop à l'entrée)");
  const up2 = pathR([[0, 0, 0, 0], [0, 2.1, 0, 1.9], [1.9, 1.9, -0.5, -0.5]]);
  assert.ok(Math.abs(replay(up2, L, RR("moitie2"), 100, 20) - 1) < 1e-9, "moitié à 2 R : +1 R");
  assert.ok(Math.abs(replay(up15, L, RR("moitie2"), 100, 20)) < 1e-9, "moitie2 sans 2 R : comme la base");
  assert.ok(Math.abs(replay(pathR([[0, 0, 0, 0], [0, 1.2, 0, 0.5], [0.5, 0.5, -1.5, -1.5]]), L, RR("tp1"), 100, 20) - 1) < 1e-9, "tp1 : tout à +1 R");
});
test("P2 — echec3 / echec4 : sortie si +0,3 R pas atteint après N bougies, sans lire l'avenir", () => {
  // pic 0,2 R sur les bougies 1 à 4, ouverture de la 5e à −0,1 R puis chute au stop
  const weak = pathR([[0, 0, 0, 0], [0, 0.2, -0.1, 0.1], [0.1, 0.2, -0.2, 0], [0, 0.1, -0.3, -0.2], [-0.2, 0.1, -0.3, -0.1], [-0.1, -0.1, -0.4, -0.4], [-0.4, -0.4, -1.5, -1.5]]);
  assert.ok(Math.abs(replay(weak, L, RR("echec3"), 100, 20) - -0.2) < 1e-9, "echec3 : sortie à l'ouverture de la 4e bougie (−0,2 R)");
  assert.ok(Math.abs(replay(weak, L, RR("echec4"), 100, 20) - -0.1) < 1e-9, "echec4 : sortie à l'ouverture de la 5e bougie (−0,1 R)");
  assert.ok(Math.abs(replay(weak, L, null, 100, 20) + 1) < 1e-9, "base : stop, −1 R");
  const ok = pathR([[0, 0, 0, 0], [0, 0.4, -0.1, 0.1], [0.1, 0.2, -0.2, 0], [0, 0.1, -0.3, -0.2], [-0.2, 0.1, -0.3, -0.1], [-0.1, -0.1, -0.4, -0.4], [-0.4, -0.4, -1.5, -1.5]]);
  assert.ok(Math.abs(replay(ok, L, RR("echec3"), 100, 20) + 1) < 1e-9, "pic 0,4 R : pas de sortie « échec »");
  const later = weak.map((k, i) => (i >= 25 ? { ...k, h: 9, c: 9, o: 9, l: 9 } : k)); // suite absurde après la décision
  assert.equal(replay(later, L, RR("echec3"), 100, 20), replay(weak, L, RR("echec3"), 100, 20), "décision prise sans les bougies suivantes");
});
test("P2 — echec3 / echec4 dans la ligne exit_retro, hors du labo et de labBias (E1 retiré le 10/12)", () => {
  const c = pathR([[0, 0, 0, 0], [0, 1.2, 0, 1], [1, 1, -1.5, -1.5]]), rl = retroRow("1", { ...L0, openedAt: 30 * H }, c, 20, "1h")!;
  for (const id of ["echec3", "echec4"]) assert.equal(typeof rl.r[id], "number", id);
  assert.ok(!RULES.some((r) => ["echec3", "echec4"].includes(r.id)) && !AB_RULES.some((r) => ["echec3", "echec4"].includes(r.id)), "papier : hors du labo et de labBias");
  const old = { ...rl, r: { ...rl.r } }; delete old.r.echec4;
  assert.equal(loadRetro({ rows: [old, rl], skip: [] }).rows.length, 1, "ligne sans les nouvelles règles : rejouée");
});
// 10/12 tour 2 (P3, accord) : recul40_px — pic suivi sur les plus hauts (plus bas en short), comme le réel ; recul40 reste sur clôtures.
test("P3 — recul40_px : le pic est pris sur le plus haut de la bougie, pas sur la clôture", () => {
  const c = pathR([[0, 0, 0, 0], [0, 2, 0.9, 1.1], [1.1, 1.15, 1.0, 1.0], [1.0, 1.0, -1.5, -1.5]]);
  assert.ok(Math.abs(replay(c, L0, RR("recul40_px"), 100, 20) - 1.1) < 1e-9, "pic 2 R (plus haut) : sortie à 1,2 R, ouverture à 1,1 R");
  assert.ok(Math.abs(replay(c, L0, RR("recul40"), 100, 20)) < 1e-9, "recul40 (clôtures, pic 1,1 R) : pas de sortie, stop à l'entrée");
  const mir = c.map((k) => ({ ...k, o: 2 - k.o, h: 2 - k.l, l: 2 - k.h, c: 2 - k.c }));
  assert.ok(Math.abs(replay(mir, { ...L0, side: "short" }, RR("recul40_px"), 100, 20) - 1.1) < 1e-9, "short symétrique");
  const sb = [[0, 0, 0, 0], [0, 2, 1.1, 1.3], [1.3, 1.4, 1.25, 1.3], [1.3, 1.3, 1.0, 1.0]];
  assert.ok(Math.abs(replay(pathR(sb), L0, RR("recul40_px"), 100, 20) - 1.2) < 1e-9, "niveau 1,2 R actif dès la bougie suivante, sortie au niveau");
  const sb2 = pathR([[0, 0, 0, 0], [0, 2, 1.1, 1.3], [1.3, 1.3, 1.3, 1.3]]);
  assert.equal(replay(sb2, L0, RR("recul40_px"), 100, 20), replay(sb2, L0, null, 100, 20), "la bougie qui fait le pic ne déclenche pas la sortie (ordre inconnu)");
  assert.ok(RETRO_RULES.some((r) => r.id === "recul40") && !RETRO_RULES.some((r) => r.id === "recul40_px"), "recul40 gardé, recul40_px retiré (T2 alléger)");
});
// 10/12 tour 2 (T2, accord) : une panne de lecture passagère n'écarte plus un trade du rejeu ; il est retenté (3 essais au plus).
test("T2 — panne de lecture : trade retenté au cycle suivant ; sans bougies : écarté", () => {
  const st = loadRetro(null);
  retroRecord(st, "5", null, true);
  assert.deepEqual(st.skip, [], "1re panne : pas écarté");
  assert.equal(retroTodo([{ id: 5 }], new Set([...st.rows.map((x) => x.id), ...st.skip])).length, 1, "retenté au cycle suivant");
  retroRecord(st, "5", null, true); retroRecord(st, "5", null, true);
  assert.deepEqual(st.skip, ["5"], "3 pannes de suite : écarté (pas de blocage sans fin)");
  retroRecord(st, "6", null, false);
  assert.deepEqual(st.skip, ["5", "6"], "aucune bougie : écarté tout de suite");
  retroRecord(st, "7", null, true);
  const row = { id: "7", iv: "1h", family: "tendance", side: "long" as const, base: 1, r: ALL0() };
  retroRecord(st, "7", row, false);
  assert.deepEqual(st.rows.map((x) => x.id), ["7"]); assert.equal(st.essais?.["7"], undefined, "réussi : compteur effacé");
  const back = loadRetro(JSON.parse(JSON.stringify({ ...st, essais: { "8": 1, "9": "x" } })));
  assert.deepEqual(back.essais, { "8": 1 }, "compteur gardé d'un cycle à l'autre, valeurs illisibles écartées");
});
// 10/12 tour 2 (T4, accord) : rejeu accéléré pour la journée — 30 trades par cycle tant qu'il reste plus de 12 trades à rejouer,
// puis retour à 12 ; fenêtre limitée (fin le 11/12 à 23:00 UTC), ensuite 12 comme avant.
test("T4 — 30 trades par cycle pendant le rattrapage du 10/12, puis 12", () => {
  const all = Array.from({ length: 88 }, (_, i) => ({ id: i })), today = Date.UTC(2026, 11, 10, 12), after = Date.UTC(2026, 11, 12);
  assert.equal(retroTodo(all, new Set(), today).length, 30, "rattrapage : 30");
  assert.equal(retroTodo(all, new Set(all.slice(0, 80).map((x) => String(x.id))), today).length, 8, "fin du rattrapage : le reste");
  assert.equal(retroTodo(all.concat({ id: 99 }), new Set(all.map((x) => String(x.id))), today).length, 1);
  assert.equal(retroTodo(all, new Set(all.slice(0, 70).map((x) => String(x.id))), today).length, 18, "plus de 12 restants : jusqu'à 30");
  assert.equal(retroTodo(all, new Set(), after).length, 12, "après la fenêtre : 12 comme avant");
  assert.equal(RETRO.perCycle, 12);
});
// 10/12 tour 2 (T2 « alléger le rejeu », go de Ramos 12:38) : tp1, moitie15, moitie2, E1 et recul40_px retirés d'exit_retro.
const RETIRES = ["tp1", "moitie15", "moitie2", "e1", "recul40_px"];
test("T2 alléger — les règles retirées ne sont plus calculées ; base, recul40, echec3, echec4, e_conf_k gardés", () => {
  assert.deepEqual(RETRO_RULES.map((r) => r.id), ["recul40", "echec3", "echec4"]); // 13/12 (3A)
  const c = pathR([[0, 0, 0, 0], [0, 1.2, 0, 1], [1, 1, -1.5, -1.5]]), row = retroRow("1", { ...L0, openedAt: 30 * H }, c, 20, "1h")!;
  for (const id of RETIRES) assert.equal(row.r[id], undefined, id);
  for (const id of ["recul40", "echec3", "echec4", "e_conf_k"]) assert.equal(typeof row.r[id], "number", id);
  assert.equal(typeof row.base, "number");
  assert.ok(RULES.some((r) => r.id === "moitie15") && RULES.some((r) => r.id === "moitie2"), "le labo (RULES) n'est pas touché");
});
test("T2 alléger — une ligne qui porte encore les anciennes clés est gardée sans être rejouée", () => {
  const c = pathR([[0, 0, 0, 0], [0, 1.2, 0, 1], [1, 1, -1.5, -1.5]]), neu = retroRow("2", L0, c, 20, "1h")!;
  const old = { ...neu, id: "1", r: { ...neu.r, tp1: 1, moitie15: 0.5, moitie2: 0, e1: 0, recul40_px: 0.3 } };
  const st = loadRetro({ rows: [old, neu], skip: [] });
  assert.deepEqual(st.rows.map((x) => x.id), ["1", "2"], "ancienne et nouvelle ligne gardées");
  assert.equal(retroTodo([{ id: 1 }, { id: 2 }], new Set(st.rows.map((x) => x.id))).length, 0, "rien à rejouer");
});

// 13/12 (go de Ramos, 3A) : suiv25, suiv3, recul50, be07, e_conf et e_repli retirés d'exit_retro ; les lignes déjà faites restent valables.
test("3A — règles perdantes retirées du rejeu : plus calculées, anciennes lignes gardées, labo intact", () => {
  const c = pathR([[0, 0, 0, 0], [0, 1.2, 0, 1], [1, 1, -1.5, -1.5]]), row = retroRow("1", { ...L0, openedAt: 30 * H }, c, 20, "1h")!;
  for (const id of ["suiv25", "suiv3", "recul50", "be07", "e_conf", "e_repli"]) assert.equal(row.r[id], undefined, id);
  for (const id of ["recul40", "echec3", "echec4", "e_conf_k"]) assert.equal(typeof row.r[id], "number", id);
  const ancienne = { id: "9", iv: "1h", family: "tendance", side: "long" as const, base: 1, r: { ...ALL0(), suiv25: 0.5, be07: 0, e_conf: 1, e_repli: 0 } };
  assert.equal(loadRetro({ rows: [ancienne], skip: [] }).rows.length, 1, "ligne avec les anciennes clés : gardée, pas rejouée");
  assert.ok(["suiv25", "suiv3", "recul50", "be07"].every((id) => AB_RULES.some((r) => r.id === id)), "le labo (AB_RULES) n'est pas touché");
});

// 22/12 (S23, technicien) : le labo des sorties (runExitLab, qui oriente le chercheur par labBias) étudiait un trade 12 h après sa
// fermeture, la base coupée à « maintenant » ; et un trade étudié tard ne recevait plus les bougies de son entrée (fenêtre finie à now).
import { labWindow, EXIT_LAB } from "../supabase/functions/pulse/engine/exitlab.ts";

test("S23 : labWindow — pas mûr avant maxBars + 2 bougies ; à maturité, fenêtre fixée sur l'entrée, même 20 jours après", () => {
  const H = 3_600_000, o = Date.UTC(2026, 11, 1, 8);
  assert.equal(labWindow(o, "1h", o + 13 * H).mature, false); // 12 h après une fermeture rapide : trop tôt
  assert.equal(labWindow(o, "15m", o + 2 * 86_400_000).mature, false);
  const w = labWindow(o, "1h", o + 20 * 86_400_000);
  assert.equal(w.mature, true);
  assert.equal(w.end, o + (EXIT_LAB.maxBars["1h"]! + 2) * H); // pas « maintenant »
  assert.ok(w.end - w.need * H <= o - 15 * H, "au moins 15 bougies avant l'entrée (ATR)");
  const q = labWindow(o, "15m", o + (EXIT_LAB.maxBars["15m"]! + 2) * 900_000);
  assert.equal(q.mature, true); assert.ok(q.end - q.need * 900_000 <= o - 15 * 900_000);
  assert.equal(labWindow(0, "1h", o).mature, true); // sans date : traité tout de suite (pas de rejeu, comme avant)
});
