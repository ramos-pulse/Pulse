// 13/12 : rejeu des entrées (engine/rejeu.ts). Prix inventés, aucune donnée réelle.
import test from "node:test";
import assert from "node:assert/strict";
import { netR, replayPlan, summarizeReplay, to4h, VARIANTS, type ReplayPlan, type Variant } from "../supabase/functions/pulse/engine/rejeu.ts";
import { plansFrom, reelsFrom } from "../scripts/rejeu-entrees.ts";
import type { Candle, Signal } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000, T0 = Date.UTC(2026, 0, 5);
const flat = (n: number, px = 100): Candle[] => Array.from({ length: n }, (_, k) => ({ t: T0 + k * H, o: px, h: px + 0.2, l: px - 0.2, c: px }));
const FUND: ReplayPlan = { asset: "TEST", family: "funding", params: { level: 0.00004, stopAtr: 2, hold: 48 }, interval: "1h" };
/** Signal inventé : long à la clôture de la bougie `at`, stop 2 sous le prix, objectif 4 au-dessus. */
const longAt = (at: number, side: "long" | "short" = "long"): Variant => ({ id: "test", label: "test", signal: (win) => {
  const last = win.at(-1)!, s = side === "long" ? 1 : -1;
  return (last.t === T0 + at * H ? { side, reason: "test", price: last.c, atr: 1, stop: last.c - 2 * s, target: last.c + 4 * s, candleTime: last.t, score: 1 } : { side: null, reason: "", price: last.c, atr: 0, stop: 0, candleTime: last.t, score: 0 }) as Signal;
} });

test("rejeu : frais appliqués (aller et retour, en R)", () => {
  assert.equal(Math.round(netR("long", 100, 2, 100, 0.001) * 1e9) / 1e9, -0.1); // 0,1 + 0,1 de frais sur 2 de risque
  assert.equal(Math.round(netR("short", 100, 2, 96, 0) * 1e9) / 1e9, 2);
  const gross = netR("long", 100, 2, 104, 0), net = netR("long", 100, 2, 104, 0.0007);
  assert.ok(net < gross && Math.abs(gross - net - 0.0007 * 204 / 2) < 1e-9);
});

test("rejeu : cas connu — long sans E-L, entrée à l'ouverture suivante, objectif touché", () => {
  const c = flat(460); c[421] = { ...c[421]!, o: 100.5, h: 100.6, l: 100.4, c: 100.5 };
  c[425] = { ...c[425]!, o: 101, h: 105, l: 100.9, c: 104.8 };
  const [t, ...rest] = replayPlan(FUND, c, { feePct: 0.0007, el: false, echec: false }, longAt(420)); // 22/12 (T-M) : sans D-K (testée à part)
  assert.equal(rest.length, 0);
  assert.equal(t!.t, c[421]!.t); // décision sur la bougie 420 close, entrée à l'ouverture de 421
  assert.equal(t!.entry, 100.5); assert.equal(t!.reason, "objectif"); assert.equal(t!.exit, 104.5); // stop et objectif décalés du prix d'entrée
  assert.ok(Math.abs(t!.r - netR("long", 100.5, 2, 104.5, 0.0007)) < 1e-9);
  assert.ok(Math.abs(t!.mfeR - 2) < 1e-9);
});

test("rejeu : E-L — long confirmé entre à l'ouverture de i+2 avec le stop du signal ; refusé si la bougie clôture dessous", () => {
  const c = flat(460); c[421] = { ...c[421]!, c: 100.4, h: 100.5 }; c[422] = { ...c[422]!, o: 100.4 };
  c[424] = { ...c[424]!, l: 97.5, c: 98 }; // stop du signal (98) touché
  const [t] = replayPlan(FUND, c, { feePct: 0.0007, el: true }, longAt(420));
  assert.equal(t!.t, c[422]!.t); assert.equal(t!.entry, 100.4); assert.equal(t!.exit, 98); assert.equal(t!.reason, "stop_loss");
  assert.ok(Math.abs(t!.r - netR("long", 100.4, 2.4, 98, 0.0007)) < 1e-9 && t!.r < -1);
  const d = flat(460); d[421] = { ...d[421]!, c: 99.9 }; // clôture sous le prix du signal : pas d'entrée
  assert.equal(replayPlan(FUND, d, { feePct: 0.0007, el: true }, longAt(420)).length, 0);
  // short : pas de confirmation en base ; la variante confirm (2e bougie) exige une clôture sous le prix du signal
  assert.equal(replayPlan(FUND, flat(460), { feePct: 0.0007 }, { ...longAt(420, "short"), confirm: 1 }).length, 0);
});

test("rejeu : pas de regard vers le futur — un rejeu tronqué donne les mêmes trades clos que le rejeu complet", () => {
  // marché inventé en dents de scie montantes : la tendance du moteur y trouve des entrées
  const c: Candle[] = []; let px = 100;
  for (let k = 0; k < 1400; k++) { const d = Math.sin(k / 9) * 0.6 + (k % 200 < 120 ? 0.12 : -0.15); const o = px; px = Math.max(5, px + d); c.push({ t: T0 + k * H, o, h: Math.max(o, px) + 0.3, l: Math.min(o, px) - 0.3, c: px, v: 1000 + (k % 17) * 50 }); }
  const plan: ReplayPlan = { asset: "TEST", family: "tendance", params: { breakout: 24, trailAtr: 2.5, minTrend: 1 }, interval: "1h" };
  const full = replayPlan(plan, c, { feePct: 0.0007 }), cut = 1000;
  const part = replayPlan(plan, c.slice(0, cut), { feePct: 0.0007 });
  assert.ok(full.length > 0, "le marché inventé doit donner au moins une entrée");
  const sig = (x: (typeof full)[number]) => `${x.t}|${x.side}|${x.entry}|${x.exit}|${x.reason}`;
  const early = (x: (typeof full)[number]) => x.t < c[cut - 200]!.t; // une position dure au plus ~96 h : close avant la coupure
  assert.ok(full.filter(early).length > 0);
  assert.deepEqual(part.filter(early).map(sig), full.filter(early).map(sig));
  for (const x of part) assert.ok(full.some((y) => sig(y) === sig(x)), "un trade du rejeu tronqué doit exister à l'identique dans le rejeu complet");
  for (const x of full) { const k = c.findIndex((y) => y.t === x.t); assert.equal(x.entry, c[k]!.o); } // entrée toujours au prix d'ouverture
});

test("rejeu : bougies 4 h complètes seulement, résumé par famille et plans du moteur", () => {
  const k = to4h(flat(10)); assert.equal(k.length, 2); // 10 h : 2 bougies 4 h complètes (la 3e est en cours)
  const s = summarizeReplay([{ t: 1, asset: "A", family: "volume", side: "long", r: 2, mfeR: 3, reason: "x", variant: "base", entry: 1, exit: 1 }, { t: 2, asset: "A", family: "volume", side: "short", r: -1, mfeR: 0, reason: "x", variant: "base", entry: 1, exit: 1 }]);
  assert.deepEqual(s.map((x) => [x.family, x.n, x.pf, x.avgR]), [["volume", 2, 2, 0.5]]);
  assert.ok(VARIANTS.some((v) => v.id === "base") && VARIANTS.some((v) => v.id === "confirm2") && VARIANTS.some((v) => v.id === "tendance4h"));
  const p = plansFrom([{ market: "hl:ETH", family: "funding", params: { level: 0.00004, stopAtr: 2, hold: 16 }, interval: "1h" }, { asset: "X", family: "grille", params: {} }]);
  assert.equal(p.length, 1); assert.equal(p[0]!.asset, "ETH");
});

test("22/12 (S29) : plans du chercheur nommés « Perps X · 15 min » → marché X (sinon bougies introuvables, plan jamais rejoué)", () => {
  const params = { breakout: 48, trailAtr: 3, minTrend: 1.2 };
  const p = plansFrom([
    { market: "Perps ZEC · 15 min", family: "tendance", params, interval: "15m" },
    { market: "Perps SOL · 15 min", family: "tendance", params, interval: null }, // intervalle absent : lu dans le nom
    { market: "Perps kPEPE", family: "tendance", params, interval: "1h" },
  ]);
  assert.deepEqual(p.map((x) => [x.asset, x.interval]), [["ZEC", "15m"], ["SOL", "15m"], ["kPEPE", "1h"]]);
  const r = reelsFrom([{ t: 1, market: "Perps NEAR · 15 min", side: "long", r: 1 }]);
  assert.deepEqual(r.map((x) => [x.asset, x.iv]), [["NEAR", "15m"]]);
});

// 22/12 (T-M, technicien) : le rejeu applique les règles réelles D-K (« échec 3 ») et le plancher de distance E-L.
test("rejeu T-M : sortie « échec 3 » comme en réel (D-K), coupable par echec: false", () => {
  // long sans E-L, entrée à l'ouverture de 421 (100), stop 98 (risque 2) ; bougies 422 à 424 : plus haut 100,4 = +0,2 R < 0,3 R
  const c = flat(460);
  for (let k = 421; k <= 470 && k < 460; k++) c[k] = { ...c[k]!, o: 100, h: 100.4, l: 99.8, c: 100 };
  const [t] = replayPlan(FUND, c, { feePct: 0, el: false }, longAt(420));
  assert.equal(t!.reason, "echec"); assert.equal(t!.exit, c[425]!.o); // décidé à la clôture de 424, sorti à l'ouverture de 425
  const [u] = replayPlan(FUND, c, { feePct: 0, el: false, echec: false }, longAt(420));
  assert.notEqual(u?.reason, "echec");
  // +0,3 R atteint dans les 3 bougies (plus haut 100,7 = +0,35 R) : pas de sortie « échec »
  const d = flat(460);
  for (let k = 421; k < 460; k++) d[k] = { ...d[k]!, o: 100, h: 100.4, l: 99.8, c: 100 };
  d[423] = { ...d[423]!, h: 100.7 };
  const [w] = replayPlan(FUND, d, { feePct: 0, el: false }, longAt(420));
  assert.notEqual(w?.reason, "echec");
  // la bougie d'entrée ne compte pas (comme echecSignal en réel) : un plus haut de +1 R sur 421 seul ne sauve pas le trade
  const e = flat(460);
  for (let k = 421; k < 460; k++) e[k] = { ...e[k]!, o: 100, h: 100.4, l: 99.8, c: 100 };
  e[421] = { ...e[421]!, h: 102 };
  const [x] = replayPlan(FUND, e, { feePct: 0, el: false }, longAt(420));
  assert.equal(x!.reason, "echec");
});

test("rejeu T-M : E-L refuse une entrée retombée sous la moitié de la distance du signal (elDist, comme en réel)", () => {
  // signal long à 100 (stop 98, distance 2) ; confirmation : 421 clôture à 100,3 ; mais 422 ouvre en baisse à 98,8 (distance 0,8 < 1)
  const c = flat(460);
  c[421] = { ...c[421]!, h: 100.4, c: 100.3 }; c[422] = { ...c[422]!, o: 98.8, h: 99, l: 98.7, c: 98.9 };
  c[426] = { ...c[426]!, l: 97 }; // stop touché ensuite : sans le plancher, le trade serait compté
  const ok = { ...c[422]!, o: 99.5, h: 99.6, l: 99.4, c: 99.5 }; // témoin : distance 1,5 ≥ 1 → entrée comptée
  assert.equal(replayPlan(FUND, c.map((k, i) => (i === 422 ? ok : k)), { feePct: 0, el: true, echec: false }, longAt(420)).length, 1);
  assert.equal(replayPlan(FUND, c, { feePct: 0, el: true, echec: false }, longAt(420)).length, 0);
});

test("22/12 (S31) : variante stop3atr (V3 du directeur) — pas d'entrée si le stop est à plus de 3 ATR du prix d'entrée", () => {
  const v3 = VARIANTS.find((v) => v.id === "stop3atr");
  assert.ok(v3 && v3.maxStopAtr === 3);
  const narrow = flat(460); narrow[425] = { ...narrow[425]!, o: 101, h: 105, l: 100.9, c: 104.8 }; // ATR 0,4 : stop à 2 = 5 ATR
  const wide = flat(460).map((k) => ({ ...k, h: k.c + 1, l: k.c - 1 })); wide[425] = { ...wide[425]!, o: 101, h: 105, l: 100.9, c: 104.8 }; // ATR 2 : 1 ATR
  const sig = { ...longAt(420), maxStopAtr: 3 };
  assert.equal(replayPlan(FUND, narrow, { feePct: 0, el: false }, longAt(420)).length, 1); // témoin sans le filtre
  assert.equal(replayPlan(FUND, narrow, { feePct: 0, el: false }, sig).length, 0);
  assert.equal(replayPlan(FUND, wide, { feePct: 0, el: false }, sig).length, 1);
});

test("22/12 (S31) : variante volsansel (V2 du directeur) — pas d'E-L pour la famille volume", () => {
  const v2 = VARIANTS.find((v) => v.id === "volsansel");
  assert.ok(v2 && v2.elOff?.includes("volume") && !v2.elOff.includes("squeeze"));
  const c = flat(460); c[421] = { ...c[421]!, o: 100.5, h: 100.6, l: 100.4, c: 100.4 }; // 421 ne clôture pas plus haut : E-L refuse
  c[425] = { ...c[425]!, o: 101, h: 105, l: 100.9, c: 104.8 };
  assert.equal(replayPlan(FUND, c, { feePct: 0, el: true }, longAt(420)).length, 0);
  assert.equal(replayPlan(FUND, c, { feePct: 0, el: true }, { ...longAt(420), elOff: ["funding"] }).length, 1);
});
