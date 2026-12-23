// 23/12 (séance ponctuelle, décision A de Ramos 10:46) : lecture des bougies 15 min reconstruites depuis Hydromancer Reservoir
// (CC BY 4.0) pour le rejeu des entrées hors ligne (scripts/rejeu-entrees.ts --bougies). Trois formes acceptées, lues pareil :
// CSV du cache de scripts/reservoir15m.py (t,o,h,l,c,v), tableaux [t,o,h,l,c,v] (candles/<COIN>.json du même script) et objets
// {t,o,h,l,c,v} (sonde du chasseur, <COIN>-15m.json). Fonctions pures, aucune donnée de compte.
import type { Candle } from "./strategy.ts";

const H = 3_600_000, Q = 900_000;
const ok = (b: Candle) => [b.t, b.o, b.h, b.l, b.c].every((x) => Number.isFinite(x)) && b.t > 0;

/** Bougies d'un fichier (CSV si le nom finit par .csv, sinon JSON), triées par heure, doublons écartés (la première gardée). */
export function bougiesDe(text: string, name: string): Candle[] {
  let rows: Candle[] = [];
  if (name.endsWith(".csv")) {
    const lines = text.split(/\r?\n/).filter((l) => l.trim()), head = lines[0]!.split(",").map((x) => x.trim());
    const at = (k: string) => head.indexOf(k);
    rows = lines.slice(1).map((l) => { const x = l.split(",").map(Number); return { t: x[at("t")]!, o: x[at("o")]!, h: x[at("h")]!, l: x[at("l")]!, c: x[at("c")]!, v: x[at("v")] ?? 0 }; });
  } else {
    const raw = JSON.parse(text) as unknown[];
    rows = (Array.isArray(raw) ? raw : []).map((r) => Array.isArray(r)
      ? { t: Number(r[0]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]), v: Number(r[5] ?? 0) }
      : (({ t, o, h, l, c, v }) => ({ t: Number(t), o: Number(o), h: Number(h), l: Number(l), c: Number(c), v: Number(v ?? 0) }))(r as Record<string, unknown>));
  }
  const seen = new Set<number>(), out: Candle[] = [];
  for (const b of rows.filter(ok).sort((a, b) => a.t - b.t)) if (!seen.has(b.t)) { seen.add(b.t); out.push(b); }
  return out;
}

/** Bougies 1 h tirées des 15 min : seulement les heures dont les 4 tranches sont présentes (une heure incomplète est écartée). */
export function vers1h(q: Candle[]): Candle[] {
  const g = new Map<number, Candle[]>();
  for (const b of q) { const k = Math.floor(b.t / H) * H; g.set(k, [...(g.get(k) ?? []), b]); }
  const out: Candle[] = [];
  for (const [t, xs] of [...g.entries()].sort((a, b) => a[0] - b[0])) {
    const s = xs.sort((a, b) => a.t - b.t);
    if (s.length !== 4 || s.some((b, i) => b.t !== t + i * Q)) continue;
    out.push({ t, o: s[0]!.o, h: Math.max(...s.map((b) => b.h)), l: Math.min(...s.map((b) => b.l)), c: s[3]!.c, v: s.reduce((a, b) => a + (b.v ?? 0), 0) });
  }
  return out;
}
