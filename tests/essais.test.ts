// 20/12 (technicien, T-H, vote unanime du brainstorming) : le nombre d'essais qui sert au calcul de la chance doit être CUMULÉ.
// Avant : trialsOf = max(lignes research encore en base, stats.market.n). Les rejetées de plus de 3 jours sont effacées
// (ménage du chercheur) et stats.market.n oublie 0,5 % par cycle : avec 10 réglages par cycle, il plafonne vers 2 000,
// alors que 10 000 réglages ont été essayés. La chance était donc sous-estimée, et la porte v2 plus souple qu'annoncé.
import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyStats, marketKey, recordCycle, trialsFor, type Market } from "../supabase/functions/pulse/engine/research.ts";
import { luckOf } from "../supabase/functions/pulse/engine/selection.ts";

const m: Market = { name: "Perps XYZ", product: "hl:XYZ", symbol: "XYZ", kind: "perps", interval: "1h", feePct: 0.0012, hourlyCost: 0.00002, cap: 3 };
const rows = (n: number) => Array.from({ length: n }, () => ({ family: "tendance" as never, verdict: "rejetée", origin: "chercheur" }));

test("essais cumulés : 1 000 cycles de 10 réglages comptent 10 000 essais, sans oubli", () => {
  const st = emptyStats();
  for (let i = 0; i < 1000; i++) recordCycle(st, m, rows(10), i);
  assert.ok(st.market[marketKey(m)]!.n < 2100, "le compteur d'allocation garde son oubli progressif (inchangé)");
  assert.equal(st.trials?.[marketKey(m)], 10000);
  // 300 lignes encore en base (les rejetées anciennes sont effacées) : on compte quand même les 10 000 essais
  assert.equal(trialsFor(st, m, 300), 10000);
});

test("essais cumulés : jamais moins qu'avant (lignes en base, compteur d'allocation)", () => {
  const st = emptyStats();
  recordCycle(st, m, rows(5), 0);
  assert.equal(trialsFor(st, m, 800), 800);
  assert.equal(trialsFor(emptyStats(), m, 0), 0);
});

test("essais cumulés : des statistiques déjà en base partent de leur compteur actuel", () => {
  const st = emptyStats();
  delete st.trials;
  st.market[marketKey(m)] = { n: 500, ok: 3 };
  recordCycle(st, m, rows(10), 1);
  assert.equal(st.trials?.[marketKey(m)], 510);
});

test("essais cumulés : la chance d'un même test monte avec les essais oubliés", () => {
  const s = { trades: 50, meanPct: 0.3, sdPct: 1.2 };
  const st = emptyStats();
  for (let i = 0; i < 1000; i++) recordCycle(st, m, rows(10), i);
  const before = luckOf(s, Math.max(300, st.market[marketKey(m)]!.n))!;
  const after = luckOf(s, trialsFor(st, m, 300))!;
  assert.ok(after > before, `chance ${after} > ${before}`);
});
