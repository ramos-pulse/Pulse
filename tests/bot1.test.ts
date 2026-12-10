// 10/12 (décision de Ramos 04:05, point 7) : bot 1 débranché — plus aucun cycle du bot spot, du sélectionneur de tokens,
// de l'agent nouveaux tokens, du relevé des frais Jupiter (runCostScout) ni des écarts entre DEX (runArbScout). Aucune donnée effacée.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BOT1, BOT1_AGENTS, bot1Agent, tickKinds } from "../supabase/functions/pulse/engine/bot1.ts";

const SRC = readFileSync(new URL("../supabase/functions/pulse/index.ts", import.meta.url), "utf8");

test("bot 1 débranché : seul le bot 2 fait un passage", () => {
  assert.equal(BOT1.on, false);
  assert.deepEqual(tickKinds(["spot", "perps"]), ["perps"]);
  assert.deepEqual(tickKinds(["spot", "perps"], true), ["spot", "perps"], "rebranchable par l'interrupteur");
});
test("bot 1 débranché : sélectionneur, nouveaux tokens, frais Jupiter et écarts DEX ne tournent plus", async () => {
  assert.deepEqual([...BOT1_AGENTS].sort(), ["arb", "costs", "fresh", "selector"]);
  let calls = 0;
  const run = () => { calls++; return Promise.resolve("fait"); };
  for (const a of BOT1_AGENTS) assert.equal(await bot1Agent(a, run), "bot 1 débranché");
  assert.equal(calls, 0, "aucun agent du bot 1 appelé");
  assert.equal(await bot1Agent("selector", run, true), "fait");
});
test("bot 1 débranché : index.ts passe par l'interrupteur (passage, agents, activation des nouveaux tokens)", () => {
  assert.match(SRC, /kinds = tickKinds\(KINDS\), results = await Promise\.all\(kinds\.map\(\(k\) => tickBot\(k\)/, "/tick : bots filtrés par tickKinds");
  for (const [k, fn] of [["selector", "runSelector"], ["fresh", "runFreshScout"], ["arb", "runArbScout"], ["costs", "runCostScout"]]) {
    assert.match(SRC, new RegExp(`bot1Agent\\("${k}", \\(\\) => ${fn}\\(\\)\\)`), `/research : ${fn} derrière l'interrupteur`);
  }
  assert.match(SRC, /route === "\/api\/agents\/fresh"\) \{\s*if \(!BOT1\.on\)/, "activation des nouveaux tokens refusée");
  assert.match(SRC, /selector\/run"\) return json\(\{ result: await bot1Agent\("selector", \(\) => runSelector\(true\)\) \}\)/, "sélection forcée derrière l'interrupteur");
  assert.match(SRC, /async function startMission\([^)]*\) \{\s*if \(kind === "spot" && !BOT1\.on\) throw/, "le bot 1 ne peut plus être relancé");
});
test("bot 1 débranché : l'appli ne montre plus sa tuile, sa carte, son onglet ni ses agents", () => {
  const web = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  assert.match(web, /const BOT1_ON = false;/);
  assert.match(web, /\$\{BOT1_ON \? tile\("spot", "Bot 1"\) : ""\}/, "tuile");
  assert.match(web, /\(BOT1_ON \? missionCard\("spot", botTitle\("spot"\)\) : ""\)/, "carte de mission");
  assert.match(web, /BOT1_POSTS = new Set\(\["Agent sélectionneur", "Agent nouveaux tokens", "Agent arbitrage · éclaireur"\]\)/, "agents");
});
