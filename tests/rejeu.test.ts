// 13/12 : rejeu des entrées (engine/rejeu.ts). Prix inventés, aucune donnée réelle.
import test from "node:test";
import assert from "node:assert/strict";
import { netR, replayPlan, summarizeReplay, to4h, VARIANTS, type ReplayPlan, type Variant } from "../supabase/functions/pulse/engine/rejeu.ts";
import { plansFrom } from "../scripts/rejeu-entrees.ts";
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
  const [t, ...rest] = replayPlan(FUND, c, { feePct: 0.0007, el: false }, longAt(420));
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

// 22/12 (S24, technicien) : variante « elmax2 » du rejeu, même plafond qu'en réel (config perps elMax).
test("rejeu : variante elmax2 — long E-L refusé si la confirmation a emmené le prix à plus d'une distance de stop", () => {
  const v = VARIANTS.find((x) => x.id === "elmax2");
  assert.ok(v, "variante elmax2 présente");
  // signal à 100 (ouverture 421), stop 98 ; confirmation clôture à 103, entrée à 103 : risque 5 > 2 × 2
  const c = flat(560); c[421] = { ...c[421]!, h: 103.2, c: 103 }; c[422] = { ...c[422]!, o: 103, h: 103.2, l: 102.8, c: 103 };
  for (let k = 423; k < 560; k++) c[k] = { ...c[k]!, o: 103, h: 103.2, l: 102.8, c: 103 };
  const sig = longAt(420).signal!;
  assert.equal(replayPlan(FUND, c, { feePct: 0.0007, el: true }, { ...longAt(420) }).length, 1, "base : entrée");
  assert.equal(replayPlan(FUND, c, { feePct: 0.0007, el: true }, { ...v!, signal: sig }).length, 0, "elmax2 : refusé");
  // confirmation modeste (101,5 : risque 3,5 ≤ 4) : entrée gardée
  const d = flat(560); d[421] = { ...d[421]!, h: 101.6, c: 101.5 }; d[422] = { ...d[422]!, o: 101.5 }; for (let k = 423; k < 560; k++) d[k] = { ...d[k]!, o: 101.5, h: 101.7, l: 101.3, c: 101.5 };
  assert.equal(replayPlan(FUND, d, { feePct: 0.0007, el: true }, { ...v!, signal: sig }).length, 1);
});

// 22/12 (S25, technicien) : variante « tendu3 » du rejeu (idée 9 de la liste de Ramos, pas de poursuite au signal) : signal ignoré
// si la clôture est à plus de 3 ATR de l'EMA 20 dans le sens du trade (long au sommet d'une bougie verticale). Mesure seulement.
test("rejeu : variante tendu3 — long décidé à plus de 3 ATR au-dessus de l'EMA 20 ignoré, long près de l'EMA gardé", () => {
  const v = VARIANTS.find((x) => x.id === "tendu3");
  assert.ok(v, "variante tendu3 présente");
  const c = flat(560); c[420] = { ...c[420]!, o: 100, h: 104.2, l: 99.9, c: 104 }; // bougie verticale : ~5 ATR au-dessus de l'EMA
  const sig = longAt(420).signal!;
  assert.equal(replayPlan(FUND, c, { feePct: 0.0007, el: false }, longAt(420)).length, 1, "base : entrée");
  assert.equal(replayPlan(FUND, c, { feePct: 0.0007, el: false }, { ...v!, signal: sig }).length, 0, "tendu3 : ignoré");
  assert.equal(replayPlan(FUND, flat(560), { feePct: 0.0007, el: false }, { ...v!, signal: sig }).length, 1, "près de l'EMA : gardé");
  // short au fond d'une chute verticale : même règle, en miroir
  const d = flat(560); d[420] = { ...d[420]!, o: 100, h: 100.1, l: 95.8, c: 96 };
  assert.equal(replayPlan(FUND, d, { feePct: 0.0007, el: false }, { ...v!, signal: longAt(420, "short").signal! }).length, 0);
});
