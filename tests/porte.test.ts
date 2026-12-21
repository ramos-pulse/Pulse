import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { GATE, VALID_V1, gatePassed, liveFailed, planIdOf, planRefOf, planSourceFor, planSourceOf, planTag, porteModeOf, v1Pick, v1Verdict } from "../supabase/functions/pulse/engine/selection.ts";
import { EXTRA_SOFT } from "../supabase/functions/pulse/engine/strategy.ts";
import { essaiSource, isEssai } from "../supabase/functions/pulse/engine/essai.ts";

// 21/12 (décision A de Ramos, 06:58) : mode « porte v1 » (app_kv « porte_mode »), retour possible en v2.
// Limites passées par index.ts (QUALIFY, QUALIFY_AGGR, EXTRA_SOFT, LUCK.reject) : mêmes valeurs qu'avant le 13/12.
const L = { qualify: { minTestTrades: 5, minTestPF: 1.3, maxTestDD: 10 }, aggr: { minTestTrades: 4, minTestPF: 1.15, maxTestDD: 20, minTrainPF: 1.0 }, soft: EXTRA_SOFT, luck: 0.5, luckAggr: 0.5 };
const N = { aggressive: false, nerve: 1 };
const row = (o: { verdict?: string; tt?: number; tpf?: number; dd?: number; trt?: number; trpf?: number; won?: number; luck?: number; paper?: { trades: number; meanPct: number } } = {}) => ({
  id: 7, market: "Perps AAA", kind: "perps" as const, verdict: o.verdict ?? "à surveiller",
  train: { trades: o.trt ?? 20, profitFactor: o.trpf ?? 1.3 },
  test: { trades: o.tt ?? 12, profitFactor: o.tpf ?? 1.5, maxDrawdownPct: o.dd ?? 6, periodsWon: o.won ?? 2, gate: GATE.v, luck: o.luck ?? 0.3, ...(o.paper ? { paper: o.paper } : {}) },
  live: null,
});

test("porte_mode : v2 si absent ou autre valeur, v1 seulement pour \"v1\" exact (la migration écrit la chaîne JSON \"v1\")", () => {
  for (const x of [undefined, null, {}, "V1", " v1", "v2", { mode: "v2" }, 1, true]) assert.equal(porteModeOf(x), "v2");
  assert.equal(porteModeOf("v1"), "v1");
  assert.equal(porteModeOf({ mode: "v1" }), "v1");
});

test("v1 laisse passer un plan que la v2 refuse (12 trades de test, pas de papier)", () => {
  const r = row();
  assert.equal(gatePassed(r), false, "v2 : refusé (50 trades exigés, papier absent)");
  assert.equal(v1Pick(r, N, 1, L), true, "v1 : passe");
});

test("verdict v1 relu sur les chiffres enregistrés = règles d'avant le 13/12", () => {
  assert.deepEqual(VALID_V1, { minTestTrades: 8, periodMinTrades: 3, periodMinPF: 1.1, promTestPF: 1.3, promTrainPF: 1.15, minPeriodsWon: 2 });
  assert.equal(v1Verdict(row()), "prometteuse");
  assert.equal(v1Verdict(row({ tt: 7 })), "à surveiller");
  assert.equal(v1Verdict(row({ tpf: 1.29 })), "à surveiller");
  assert.equal(v1Verdict(row({ trpf: 1.14 })), "à surveiller");
  assert.equal(v1Verdict(row({ won: 1 })), "à surveiller");
  assert.equal(v1Verdict(row({ tpf: 0.99 })), "rejetée");
  assert.equal(v1Verdict(row({ trpf: 1.04 })), "rejetée");
  assert.equal(v1Verdict(row({ trt: 2 })), "rejetée");
  assert.equal(v1Verdict(row({ tt: 1 })), "rejetée");
  assert.equal(v1Verdict(row({ verdict: "périmée" })), "rejetée");
  assert.equal(v1Verdict(row({ verdict: "déçue en réel" })), "rejetée");
});

test("v1Pick : fin de qualifies() d'avant le 13/12 (normal, agressif, extra souple, chance, nervosité)", () => {
  assert.equal(v1Pick(row({ dd: 10.5 }), N, 1, L), false, "baisse du test > 10 %");
  assert.equal(v1Pick(row({ luck: 0.6 }), N, 1, L), false, "probablement de la chance");
  assert.equal(v1Pick(row({ tpf: 1.2 }), N, 1, L), false, "à surveiller : refusé en normal");
  assert.equal(v1Pick(row({ tpf: 1.2 }), { aggressive: true, nerve: 1 }, 1, L), true, "agressif : à surveiller accepté");
  assert.equal(v1Pick(row(), { aggressive: false, nerve: 0 }, 2, L), false, "calme : pas de stratégie nerveuse");
  assert.equal(v1Pick(row(), { aggressive: false, nerve: 3 }, 1, L), false, "très nerveux : seulement les nerveuses");
  const weak = row({ tt: 3, tpf: 1.0, dd: 20, trpf: 1.0, luck: 0.9 });
  assert.equal(v1Pick(weak, N, 1, L), false);
  assert.equal(v1Pick(weak, { ...N, soft: true }, 1, L), true, "extra souple : ≥ 3 trades, PF ≥ 1, baisse ≤ 25 %, PF entraînement ≥ 1 (perps)");
  assert.equal(v1Pick(row({ tt: 3, tpf: 1.0, dd: 20, trpf: 0.9 }), { ...N, soft: true }, 1, L), false, "perps : jamais une stratégie qui perd à l'entraînement");
});

test("sources : « v1 #id » compté pour l'apprentissage, hors plan_id ; « chercheur #id » inchangé ; essai non touché", () => {
  assert.equal(planSourceOf({ id: 7, market: "Perps AAA" }, true), "v1 #7 · Perps AAA");
  assert.equal(planSourceOf({ id: 7, market: "Perps AAA" }, false), "chercheur #7 · Perps AAA");
  assert.equal(planRefOf("v1 #7 · Perps AAA"), 7);
  assert.equal(planRefOf("chercheur #8 · Perps AAA"), 8);
  assert.equal(planIdOf("v1 #7 · Perps AAA"), null, "stats de la porte v2 : un trade v1 n'y entre pas");
  assert.deepEqual(planTag("v1 #7 · Perps AAA"), { v1_id: 7 });
  assert.deepEqual(planTag("chercheur #8 · Perps AAA"), { plan_id: 8 });
  for (const s of ["essai #26492 · Perps AAVE", "réglages de l'app", null]) { assert.equal(planRefOf(s), null); assert.deepEqual(planTag(s), {}); }
  assert.equal(planRefOf(essaiSource(26492, "Perps AAVE")), null, "essai : jamais lu comme plan v1 ou chercheur"); assert.equal(isEssai(planSourceOf({ id: 7, market: "Perps AAA" }, true)), false);
});

test("liveFailed : plan v1 → abandon rapide d'avant + déclassement ; plan v2 inchangé", () => {
  assert.equal(liveFailed(true, false, GATE.v), false);
  assert.equal(liveFailed(true, false, GATE.v, true), true);
  assert.equal(liveFailed(false, true, GATE.v, true), true);
  assert.equal(liveFailed(false, false, GATE.v, true), false);
});

test("migration : création seule de porte_mode = \"v1\", rien d'existant modifié", () => {
  const dir = "supabase/migrations", f = readdirSync(dir).find((x) => x.includes("porte_mode"));
  assert.ok(f, "migration porte_mode présente");
  const sql = readFileSync(`${dir}/${f}`, "utf8").replace(/--.*$/gm, "").toLowerCase();
  assert.match(sql, /insert into (public\.)?app_kv/);
  assert.match(sql, /'"v1"'/);
  assert.match(sql, /on conflict \(key\) do nothing/);
  assert.doesNotMatch(sql, /\b(update|delete|drop|alter|truncate)\b/);
});

test("multi : un plan passé de « v1 #id » à « chercheur #id » garde son attente d'une heure (même clé)", async () => {
  const { multiBlocked, multiMark } = await import("../supabase/functions/pulse/engine/multimarche.ts");
  const log = multiMark(undefined, { multi: 1, source: "v1 #7 · Panier AAA" }, "long", 1_000);
  assert.equal(multiBlocked(log, { multi: 1, source: "chercheur #7 · Panier AAA" }, "long", 2_000), true);
});

// 21/12 (technicien, solutions du jour) : la source d'un plan ne dépend plus de la variable globale PORTE d'index.ts. « Appliquer »
// à la main (applyResearch) ne relisait jamais app_kv : sur un worker neuf, PORTE valait "v2" par défaut et un plan hors porte v2
// recevait « chercheur #id », donc un plan_id compté dans les stats de la porte v2. Règle : « chercheur #id » seulement si la ligne
// passe la porte v2, sinon « v1 #id » (stats à part), quel que soit le mode et quel que soit le chemin (pilote ou bouton).
test("source d'un plan : « chercheur » seulement si la porte v2 est passée, sans lire le mode (pilote = bouton Appliquer)", () => {
  const v2 = row({ verdict: "prometteuse", tt: GATE.minTestTrades, luck: 0.05, paper: { trades: 20, meanPct: 0.1 } });
  assert.equal(gatePassed(v2), true, "ligne de contrôle : passe la porte v2");
  assert.equal(planSourceFor(v2), "chercheur #7 · Perps AAA");
  assert.deepEqual(planTag(planSourceFor(v2)), { plan_id: 7 });
  const hors = row({ verdict: "prometteuse", tt: 12, luck: 0.3 });
  assert.equal(gatePassed(hors), false);
  assert.equal(planSourceFor(hors), "v1 #7 · Perps AAA", "hors porte v2 : jamais de plan_id, même appliqué à la main en mode v2");
  assert.deepEqual(planTag(planSourceFor(hors)), { v1_id: 7 });
  assert.equal(planSourceFor({ ...v2, live: { demoted: true } }), "chercheur #7 · Perps AAA", "le label suit le verdict, pas l'état réel (comme learnFromBots)");
});

test("index.ts : la source des plans passe par planSourceFor (plus de PORTE dans le label), applyResearch compris", () => {
  const src = readFileSync("supabase/functions/pulse/index.ts", "utf8");
  assert.match(src, /const sourceOfRow = \(r: ResearchRow\) => planSourceFor\(r\)/);
  assert.doesNotMatch(src, /planSourceOf\(r, v1Only\(r\)\)/);
});
