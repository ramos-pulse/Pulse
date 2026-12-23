// 23/12 (décision B de Ramos) : EXAMEN SUR 11 MOIS — entrées-sorties. Lancé par .github/workflows/examen.yml :
//   node --experimental-strip-types --no-warnings scripts/examen.ts <dossier d'entrée> <dossier de sortie>
// Entrée : db.json (plans candidats, marchés, coûts mesurés, verdicts déjà rendus) et candles/<COIN>.json (15m Reservoir de
// reservoir15m.py). Sortie : examen.json { v, at, essais, plans: { id: { key, ok, why } } }, fusionné dans app_kv « examen_11m ».
// Aucun appel à Hyperliquid ni à la base. Journal : nombres de plans seulement, aucun résultat chiffré (dépôt public).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { EXAMEN, type ExamStore } from "../supabase/functions/pulse/engine/examen.ts";
import { examinePlan, type ExamPlan } from "../supabase/functions/pulse/engine/examenRun.ts";
import type { Candle, PerpsMarket } from "../supabase/functions/pulse/engine/strategy.ts";

interface Db { markets: PerpsMarket[] | null; tca: { n: number; perSidePct: number } | null; store: ExamStore | null; plans: ExamPlan[] | null }
const [inDir, outDir] = process.argv.slice(2);
if (!inDir || !outDir) throw new Error("usage : examen.ts <entrée> <sortie>");
const db = JSON.parse(readFileSync(join(inDir, "db.json"), "utf8")) as Db;
const budget = Number(process.env.BUDGET_MS ?? 40 * 60_000), start = Date.now();
const store = db.store && db.store.v === EXAMEN.v ? db.store : null;
const cache = new Map<string, Candle[] | null>();
const raw = (coin: string): Candle[] | null => {
  if (!cache.has(coin)) {
    const f = join(inDir, "candles", `${coin}.json`);
    cache.set(coin, existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as number[][]).map(([t, o, h, l, c, v]) => ({ t: t!, o: o!, h: h!, l: l!, c: c!, v: v! })) : null);
  }
  return cache.get(coin)!;
};
// essais : tous les plans déjà examinés (toutes versions confondues, jamais remis à zéro) + chacun de ce run, dans l'ordre
let essais = db.store?.essais ?? 0, ok = 0, ko = 0;
const plans: ExamStore["plans"] = {};
const todo = (db.plans ?? []).filter((p) => store?.plans?.[String(p.id)]?.key !== p.key); // un plan n'est examiné qu'une fois par version
for (const p of todo) {
  if (Date.now() - start > budget) break;
  essais++;
  const v = examinePlan(p, raw, db.markets ?? [], db.tca, essais);
  plans[String(p.id)] = { key: p.key, ok: v.ok, why: v.why };
  if (v.ok) ok++; else ko++;
}
writeFileSync(join(outDir, "examen.json"), JSON.stringify({ v: EXAMEN.v, at: new Date().toISOString(), essais, plans }));
console.log(`examen v${EXAMEN.v} : ${todo.length} plan(s) à examiner, ${ok + ko} examiné(s), ${ok} reçu(s), ${ko} refusé(s), ${essais} essais cumulés, ${Math.round((Date.now() - start) / 1000)} s`);
