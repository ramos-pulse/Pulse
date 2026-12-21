import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// 21/12 (décision de Ramos) : le bot 2 ne réduit plus son risque après une série de pertes.
test("bot 2 : pas de retour à « Normal » ni de risque réduit après des pertes d'affilée", () => {
  const s = readFileSync("supabase/functions/pulse/engine/perpsHl.ts", "utf8");
  assert.ok(!/coolAggr\(effectiveAggr/.test(s), "plus de coolAggr sur le bot 2");
  assert.ok(!/brainMult\(brain\.riskMult/.test(s), "plus de mise réduite par le cerveau");
  assert.match(s, /riskMult: brainMult\(1, plan\)/);
});

test("bot 2 : l'app n'affiche plus « je réduis mon risque » après des pertes (21/12, Ramos)", () => {
  const s = readFileSync("supabase/functions/pulse/engine/perpsHl.ts", "utf8");
  assert.ok(!/mindset\(brain,/.test(s));
  assert.match(s, /mindset\(\{ \.\.\.brain, riskMult: 1, streak: Math\.max\(brain\.streak, -2\) \}/);
});
