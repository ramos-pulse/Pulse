// 21/12 (D-K du directeur, technicien, proposition) : sortie « échec 3 » en réel.
// Même règle que echec3 du labo des sorties (exitlab.ts) : si le meilleur prix des 3 bougies qui suivent celle de l'entrée
// n'a pas atteint +0,3 R, on sort (décidé à la clôture de la 3e, sorti au passage suivant).
// Prix inventés (dépôt public).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ECHEC, echecDue, echecLate, echecSignal, echecOf } from "../supabase/functions/pulse/engine/echec.ts";
import { loadPerpsConfig, type Candle } from "../supabase/functions/pulse/engine/strategy.ts";
import { replay, RETRO_RULES as RULES } from "../supabase/functions/pulse/engine/exitlab.ts";

const H = 3_600_000;
const E = Date.UTC(2026, 0, 5, 10); // ouverture de la bougie d'entrée
const k = (i: number, h: number, l: number, c = (h + l) / 2): Candle => ({ t: E + i * H, o: c, h, l, c });

test("D-K : réglage par défaut = 3 bougies, +0,3 R, allumé", () => {
  assert.deepEqual({ bars: ECHEC.bars, minR: ECHEC.minR }, { bars: 3, minR: 0.3 });
  assert.equal(loadPerpsConfig({}).echec, true);
  assert.equal(loadPerpsConfig({ echec: false }).echec, false);
  assert.equal(echecOf(undefined), true);
  assert.equal(echecOf("non"), true); // seule la valeur false coupe
});

test("D-K : jugée seulement après la clôture de la 3e bougie qui suit celle de l'entrée", () => {
  const opened = E + 20 * 60_000; // entrée à 10:20
  assert.equal(echecDue(opened, E + 4 * H - 1, "1h"), false); // 13:59 : la 3e bougie (13:00) n'est pas close
  assert.equal(echecDue(opened, E + 4 * H, "1h"), true);      // 14:00 : close
  assert.equal(echecDue(undefined, E + 9 * H, "1h"), false);  // date d'entrée inconnue : jamais
  assert.equal(echecDue(opened, E + 5 * 900_000 - 1, "15m"), false); // bougie d'entrée 10:15, 3e bougie après = 11:00
  assert.equal(echecDue(opened, E + 5 * 900_000, "15m"), true);
});

test("D-K : long qui n'a pas atteint +0,3 R → sortie ; qui l'a atteint → on garde", () => {
  const entry = 1.0, risk = 0.02; // +0,3 R = 1,006
  const flat = [k(0, 1.004, 0.996), k(1, 1.005, 0.99), k(2, 1.003, 0.992), k(3, 1.0059, 0.995), k(4, 1.02, 1.0)];
  assert.equal(echecSignal("long", entry, risk, flat, E + 60_000, "1h"), true);
  const ok = [k(0, 1.004, 0.996), k(1, 1.005, 0.99), k(2, 1.0061, 0.992), k(3, 1.0, 0.995)];
  assert.equal(echecSignal("long", entry, risk, ok, E + 60_000, "1h"), false);
});

test("D-K : le plus haut de la bougie d'entrée ne compte pas (comme au labo)", () => {
  const c = [k(0, 1.05, 0.99), k(1, 1.004, 0.99), k(2, 1.003, 0.99), k(3, 1.002, 0.99)];
  assert.equal(echecSignal("long", 1.0, 0.02, c, E + 60_000, "1h"), true);
});

test("D-K : short, le meilleur prix est le plus bas", () => {
  const entry = 1.0, risk = 0.02; // +0,3 R = 0,994
  const c = [k(0, 1.0, 0.99), k(1, 1.01, 0.995), k(2, 1.01, 0.9945), k(3, 1.008, 0.996)];
  assert.equal(echecSignal("short", entry, risk, c, E + 60_000, "1h"), true);
  const c2 = [k(0, 1.0, 0.99), k(1, 1.01, 0.995), k(2, 1.01, 0.9939), k(3, 1.008, 0.996)];
  assert.equal(echecSignal("short", entry, risk, c2, E + 60_000, "1h"), false);
});

test("D-K : donnée manquante → aucune décision (null), jamais de fermeture", () => {
  const c = [k(0, 1.004, 0.996), k(1, 1.005, 0.99), k(3, 1.0, 0.995)]; // bougie 2 absente
  assert.equal(echecSignal("long", 1.0, 0.02, c, E + 60_000, "1h"), null);
  const full = [k(0, 1.0, 0.99), k(1, 1.0, 0.99), k(2, 1.0, 0.99), k(3, 1.0, 0.99)];
  assert.equal(echecSignal("long", 1.0, undefined, full, E + 60_000, "1h"), null); // risque inconnu
  assert.equal(echecSignal("long", 1.0, 0, full, E + 60_000, "1h"), null);
  assert.equal(echecSignal("long", 1.0, 0.02, full, undefined, "1h"), null);
  assert.equal(echecSignal("long", 1.0, 0.02, [k(0, 1.0, 0.99), k(1, NaN, 0.99), k(2, 1.0, 0.99), k(3, 1.0, 0.99)], E + 60_000, "1h"), null);
});

test("D-K : même verdict que la règle echec3 du labo des sorties", () => {
  const rule = RULES.find((r) => r.id === "echec3")!;
  const t = { side: "long" as const, entry: 1.0, risk: 0.02, kind: "perps" as const, trailAtr: 50 };
  // 20 bougies plates avant (ATR), entrée à la bougie 20, puis 3 bougies sous +0,3 R, puis une forte hausse
  const pre = Array.from({ length: 20 }, (_, i): Candle => ({ t: E + (i - 20) * H, o: 1, h: 1.002, l: 0.998, c: 1 }));
  const post = [k(0, 1.002, 0.998, 1.0), k(1, 1.004, 0.999, 1.002), k(2, 1.005, 0.999, 1.003), k(3, 1.005, 0.999, 1.004), { t: E + 4 * H, o: 1.004, h: 1.06, l: 1.0, c: 1.05 }];
  const c = [...pre, ...post];
  const withRule = replay(c, t as never, rule, 10, 20), base = replay(c, t as never, null, 10, 20);
  assert.ok(Math.abs(withRule - 0.2) < 1e-9, "labo : sortie à l'ouverture de la 4e bougie (+0,2 R)");
  assert.ok(base > withRule);
  assert.equal(echecSignal("long", 1.0, 0.02, post, E + 60_000, "1h"), true);
});

test("D-K : trop tard (position d'avant l'installation, passages manqués) → on garde, sans relire les bougies à chaque minute", () => {
  const opened = E + 20 * 60_000;
  assert.equal(echecLate(opened, E + 6 * H - 1, "1h"), false); // jusqu'à 2 bougies de retard : encore jugée
  assert.equal(echecLate(opened, E + 6 * H, "1h"), true);
  assert.equal(echecLate(undefined, E, "1h"), true); // date d'entrée inconnue : jamais jugée
});

// --- Séance ponctuelle du 21/12 07:48 : essai exclu + garde-fou des 20 trades ---
import { echecApplies, gardeEchec, GARDE_ECHEC } from "../supabase/functions/pulse/engine/echec.ts";

test("D-K : jamais sur une position d'essai (essai A inchangé)", () => {
  assert.equal(echecApplies("essai #26492 · Perps AAVE"), false);
  assert.equal(echecApplies("chercheur #12 · Perps SOL"), true);
  assert.equal(echecApplies("v1 #12 · Perps SOL"), true);
  assert.equal(echecApplies(undefined), true);
});

const T0 = Date.UTC(2026, 11, 21, 8);
const row = (id: number, ouvert: number, base: number, echec3: number, source = "chercheur #1 · Perps X") => ({ id: String(id), ouvert, source, base, echec3 });

test("S20 : jamais sur une position reprise (trouvée sur Hyperliquid : trade manuel ou position retournée)", async () => {
  assert.equal(echecApplies("position trouvée sur Hyperliquid"), false);
  // la source écrite par la réconciliation (perpsHl.ts) doit rester celle que la règle reconnaît
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../supabase/functions/pulse/engine/perpsHl.ts", import.meta.url), "utf8");
  const m = /source: "(position trouvée[^"]*)"/.exec(src);
  assert.ok(m, "source de reprise introuvable dans perpsHl.ts");
  assert.equal(echecApplies(m![1]), false);
  // le garde-fou ne compte pas non plus ces positions
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, ouvert: 10, source: "position trouvée sur Hyperliquid", base: 1, echec3: 0 }));
  assert.equal(gardeEchec(null, rows, 0, 100).n, 0);
});

test("garde D-K : 20 trades au moins, comptés seulement s'ils sont ouverts après l'allumage, essai exclu", () => {
  assert.equal(GARDE_ECHEC.minTrades, 20);
  const rows = [row(1, T0 - 1, 0, -5), row(2, T0 + 1, 0.5, 0.2, "essai #3 · Perps AAVE"),
    ...Array.from({ length: 19 }, (_, i) => row(10 + i, T0 + 60_000 * (i + 1), 0, -0.1))];
  const g = gardeEchec(null, rows, T0, T0 + 86_400_000);
  assert.equal(g.n, 19); // trade 1 (avant) et trade 2 (essai) écartés
  assert.equal(g.retirer, false); // pas encore 20 trades, même si l'écart est négatif
  assert.ok(Math.abs(g.ecart - -1.9) < 1e-9);
});

test("garde D-K : écart négatif sur 20 trades → retrait, une seule fois ; positif → on garde", () => {
  const neg = Array.from({ length: 20 }, (_, i) => row(i, T0 + 1000 * (i + 1), 0.3, i === 0 ? 1.3 : 0.2)); // +1 −19×0,1 = −0,9
  const g = gardeEchec(null, neg, T0, T0 + 1);
  assert.equal(g.n, 20); assert.equal(g.retirer, true); assert.ok(g.retireLe);
  const g2 = gardeEchec(g, neg, T0, T0 + 2);
  assert.equal(g2.retirer, false); // déjà retirée : pas de deuxième retrait
  assert.equal(g2.retireLe, g.retireLe);
  const pos = Array.from({ length: 20 }, (_, i) => row(i, T0 + 1000 * (i + 1), 0, 0.05));
  const g3 = gardeEchec(null, pos, T0, T0 + 1);
  assert.equal(g3.retirer, false); assert.ok(g3.ecart > 0);
});

test("garde D-K : un trade déjà compté le reste même s'il sort de la fenêtre du rejeu (30 j)", () => {
  const first = Array.from({ length: 12 }, (_, i) => row(i, T0 + 1000 * (i + 1), 0, -0.1));
  const g = gardeEchec(null, first, T0, T0 + 1);
  const later = Array.from({ length: 8 }, (_, i) => row(100 + i, T0 + 9e6 + i, 0, -0.1));
  const g2 = gardeEchec(g, later, T0, T0 + 2); // les 12 premiers ne sont plus dans les lignes
  assert.equal(g2.n, 20); assert.equal(g2.retirer, true);
  assert.equal(gardeEchec(g2, first, T0, T0 + 3).n, 20); // jamais comptés deux fois
});

import { ECHEC_FAMILIES, echecFamily } from "../supabase/functions/pulse/engine/echec.ts";

test("S21 : D-K seulement sur les familles mesurées par le rejeu (tendance, squeeze, volume, funding)", async () => {
  assert.deepEqual([...ECHEC_FAMILIES].sort(), ["funding", "squeeze", "tendance", "volume"]);
  assert.equal(echecFamily(undefined), true); // pas de famille = tendance, comme sorties.famille
  for (const f of ["squeeze", "volume", "funding", "tendance"]) assert.equal(echecFamily(f), true);
  for (const f of ["range", "orb", "vwap", "rebond", "retournement", "arrondi", "tasse", "bump", "desendettement", "fundrel"]) assert.equal(echecFamily(f), false, f);
  // le bot lit bien la famille de la position
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../supabase/functions/pulse/engine/perpsHl.ts", import.meta.url), "utf8");
  assert.match(src, /const dk = cfg\.echec && echecApplies\(p\.source\) && echecFamily\(p\.strategy\)/);
  // le garde-fou ne compte que ces familles
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: `f${i}`, ouvert: 10, source: "chercheur #1 · Perps SOL", famille: "range", base: 1, echec3: 0 }));
  assert.equal(gardeEchec(null, rows, 0, 100).n, 0);
  assert.equal(gardeEchec(null, rows.map((r) => ({ ...r, famille: "squeeze" })), 0, 100).n, 20);
});

// 22/12 (S22, technicien) : le rejeu rétroactif (exit_retro) jugeait un trade dès sa fermeture. La base (sans la règle) était alors
// coupée à « maintenant » et notée au dernier prix : pour un trade coupé par D-K, le gain manqué plus tard n'était jamais vu, et le
// garde-fou des 20 trades restait aveugle au défaut qu'il doit détecter. Un trade n'est plus rejoué avant la fin de son horizon.
import { retroMature, retroPurge, EXIT_LAB, type RetroState } from "../supabase/functions/pulse/engine/exitlab.ts";

test("S22 : rejoué trop tôt, la base est coupée et l'écart D-K disparaît ; à maturité, il apparaît", () => {
  const rule = RULES.find((r) => r.id === "echec3")!;
  const t = { side: "long" as const, entry: 1.0, risk: 0.02, kind: "perps" as const, trailAtr: 3 };
  const pre = Array.from({ length: 20 }, (_, i): Candle => ({ t: E + (i - 20) * H, o: 1, h: 1.01, l: 0.99, c: 1 }));
  const flat = [k(0, 1.002, 0.998, 1.0), k(1, 1.004, 0.999, 1.002), k(2, 1.005, 0.999, 1.003), k(3, 1.005, 0.999, 1.004)];
  const up = Array.from({ length: 20 }, (_, i): Candle => { const c0 = 1.004 + 0.003 * i; return { t: E + (4 + i) * H, o: c0, h: c0 + 0.003, l: c0 - 0.001, c: c0 + 0.003 }; });
  const all = [...pre, ...flat, ...up];
  const gap = (c: Candle[]) => replay(c, t as never, rule, 168, 20) - replay(c, t as never, null, 168, 20);
  assert.ok(Math.abs(gap(all.slice(0, 26))) < 0.3, "rejoué 2 bougies après la sortie D-K : écart ≈ 0");
  assert.ok(gap(all) < -2, "toutes les bougies : la base gagne +3 R de plus que D-K");
});

test("S22 : retroMature — rejoué seulement après maxBars + 2 bougies (1h : ~7 j, 15m : ~4 j)", () => {
  const o = Date.UTC(2026, 11, 21, 8);
  assert.equal(retroMature({ ouvert: o, iv: "15m" }, o + 86_400_000), false);
  assert.equal(retroMature({ ouvert: o, iv: "15m" }, o + (EXIT_LAB.maxBars["15m"]! + 2) * 900_000), true);
  assert.equal(retroMature({ ouvert: o, iv: "1h" }, o + 4 * 86_400_000), false);
  assert.equal(retroMature({ ouvert: o }, o + (EXIT_LAB.maxBars["1h"]! + 2) * H), true); // sans iv = 1h, comme runExitRetro
  assert.equal(retroMature({ ouvert: null }, o), true); // sans date : traité tout de suite (écarté comme avant)
});

test("S22 : retroPurge — lignes et écartés d'un trade pas encore mûr retirés, rejoués plus tard ; les autres gardés", () => {
  const st: RetroState = { v: 1, rows: [{ id: "1", iv: "1h", family: "funding", side: "long", base: 0.1, r: { echec3: 0 } }, { id: "2", iv: "15m", family: "volume", side: "short", base: 1, r: { echec3: 0.5 } }], skip: ["3", "4"] };
  const gone = retroPurge(st, new Set(["2", "4", "9"]));
  assert.deepEqual(gone.sort(), ["2", "4"]);
  assert.deepEqual(st.rows.map((r) => r.id), ["1"]);
  assert.deepEqual(st.skip, ["3"]);
});

test("S22 : garde D-K — un trade compté sur un rejeu trop tôt est retiré du compte, puis recompté une fois mûr", () => {
  const rows = Array.from({ length: 20 }, (_, i) => row(i, T0 + 1000 * (i + 1), 0, -0.1));
  const g = gardeEchec(null, rows, T0, T0 + 1);
  assert.equal(g.n, 20);
  const g2 = gardeEchec(g, [], T0, T0 + 2, ["0", "1", "2"]);
  assert.equal(g2.n, 17); assert.equal(g2.ids["0"], undefined);
  const g3 = gardeEchec(g2, [row(0, T0 + 1000, 1, -0.5)], T0, T0 + 3);
  assert.equal(g3.n, 18); assert.equal(g3.ids["0"], -1.5); // nouvel écart, celui du rejeu complet
});
