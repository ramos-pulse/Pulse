// 23/12 (séance ponctuelle, décision A de Ramos 10:46) : convertisseur des bougies 15 min Reservoir vers le format de
// rejeu-entrees --bougies (<COIN>-15m.json et <COIN>-1h.json, objets {t,o,h,l,c,v}).
//   node --experimental-strip-types --no-warnings scripts/bougies-reservoir.ts <entrée> <sortie>
// <entrée> : dossier du cache de reservoir15m.py (<COIN>_<AAAA-MM>.csv), son candles/<COIN>.json, ou les <COIN>-15m.json de la
// sonde du chasseur. Les tranches sans échange sont remplies (fill15m, comme le chercheur Actions) ; 1 h = 4 tranches complètes.
// Données de marché publiques (Hydromancer Reservoir, CC BY 4.0) ; aucune adresse, aucun montant de compte.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bougiesDe, vers1h } from "../supabase/functions/pulse/engine/bougiesReservoir.ts";
import { fill15m } from "../supabase/functions/pulse/engine/chercheurGha.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

/** Nom de marché d'un fichier : BTC_2026-03.csv, BTC.json ou BTC-15m.json → BTC ; autre fichier → null. */
export function coinOf(f: string): string | null {
  const m = /^([A-Za-z0-9]+)(?:_\d{4}-\d{2}\.csv|-15m\.json|\.json)$/.exec(f);
  return m && !/-1h\.json$/.test(f) ? m[1]! : null;
}

function main() {
  const [inp, out] = process.argv.slice(2);
  if (!inp || !out) throw new Error("usage : bougies-reservoir.ts <entrée> <sortie>");
  mkdirSync(out, { recursive: true });
  const by = new Map<string, Candle[]>();
  for (const d of [inp, join(inp, "candles")]) {
    let files: string[] = []; try { files = readdirSync(d); } catch { continue; }
    for (const f of files) { const c = coinOf(f); if (c) by.set(c, [...(by.get(c) ?? []), ...bougiesDe(readFileSync(join(d, f), "utf8"), f)]); }
  }
  for (const [c, xs] of [...by.entries()].sort()) {
    const q = fill15m(bougiesDe(JSON.stringify(xs), "x.json")), h = vers1h(q);
    writeFileSync(join(out, `${c}-15m.json`), JSON.stringify(q)); writeFileSync(join(out, `${c}-1h.json`), JSON.stringify(h));
    console.log(`${c} : ${q.length} bougies 15 min, ${h.length} bougies 1 h, ${q.length ? new Date(q[0]!.t).toISOString().slice(0, 10) : "-"} → ${q.length ? new Date(q.at(-1)!.t).toISOString().slice(0, 10) : "-"}`);
  }
  console.log(`marchés convertis : ${by.size}`);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
