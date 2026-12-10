// Accords de Ramos du 10/12 (points 5 et 6) : retrait de l'IA prédictive et du test « filtre hasard » sur papier.
// Tests écrits avant le correctif. Ils lisent le code source : index.ts n'est pas importable sous Node (imports Deno).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { regimeFitLabel } from "../supabase/functions/pulse/engine/math.ts";
import * as trader from "../supabase/functions/pulse/engine/trader.ts";

const M = new URL("../supabase/functions/pulse/", import.meta.url);
const src = (p: string) => readFileSync(new URL(p, M), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""); // sans les commentaires

test("10/12 point 5 : le cycle (index.ts) n'entraîne plus l'IA et ne la charge plus", () => {
  const s = code("index.ts");
  assert.doesNotMatch(s, /engine\/ai\.ts/);
  assert.doesNotMatch(s, /trainIa|aiTrain|iaModel|iaBoard/);
  assert.doesNotMatch(s, /upsert\(\{\s*key:\s*"ia_model"/);
});

test("10/12 point 5 : les bots ne demandent plus l'avis de l'IA (perpsHl.ts, spot.ts)", () => {
  for (const f of ["engine/perpsHl.ts", "engine/spot.ts", "store.ts"]) {
    const s = code(f);
    assert.doesNotMatch(s, /\.\/(engine\/)?ai\.ts/, f);
    assert.doesNotMatch(s, /adviseSignal|iaModel/, f);
  }
  assert.equal(existsSync(new URL("engine/ai.ts", M)), false);
});

test("10/12 point 5 : plus de tableau « IA prédictive » dans l'appli", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /IA prédictive/);
  assert.doesNotMatch(html, /A\.ia\b/);
});

test("10/12 point 5 : les trades déjà notés gardent leur ia_p à la fermeture (aucune donnée effacée)", () => {
  assert.match(code("engine/perpsHl.ts"), /ia_p: p\.iaP/);
});

test("10/12 point 6 : le cycle ne calcule plus le filtre « marché hasard » sur papier", () => {
  const s = code("index.ts");
  assert.doesNotMatch(s, /randomFilter|regime_filter/);
  assert.equal("randomFilter" in trader, false);
  assert.equal("RANDOM_FILTER" in trader, false);
});

test("10/12 point 6 : le régime « hasard » reste, accord famille/régime identique avant et après", () => {
  const F = ["tendance", "range", "rsi", "vwap", "rebond", "retournement", "orb", "squeeze", "volume", "funding", "arrondi", "tasse", "bump", "compression", "grille"];
  const R = ["tendance", "retour à la moyenne", "hasard", undefined];
  const got = F.map((f) => R.map((r) => regimeFitLabel(f, r)[0]).join("")).join(" ");
  assert.equal(got, "fdnn dfnn dfnn dfnn dfnn dfnn fnnn fnnn fnnn fnnn fnnn fnnn fnnn fdnn fdnn"); // relevé sur main 8dff49b
});
