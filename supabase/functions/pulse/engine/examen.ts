// 23/12 (décision B de Ramos, 12:21 ; technicien, proposition) : EXAMEN SUR 11 MOIS.
// Constat de départ (verdicts de Claude, 23/12) : les mêmes 47 plans font PF 1,30 sur les 52 jours récents et 0,87 sur les 11 mois
// d'avant (Reservoir, frais ×2). Aucun plan ne va en réel s'il ne gagne pas aussi sur l'historique long.
// C'est un DURCISSEMENT : un filtre en plus de la porte (v1 comme v2), jamais un remplacement. Interrupteur éteint par défaut
// (app_kv « examen_mode » = "on" pour l'allumer). Le calcul tourne sur GitHub Actions (scripts/examen.ts, examen.yml), jamais dans
// la fonction Supabase ; le verdict arrive au pilote par app_kv « examen_11m ». Fonctions pures ici, testées.
import { luckOf } from "./selection.ts";
import { dedupLog } from "./multimarche.ts";
import type { BacktestResult } from "./strategy.ts";

const DAY = 86_400_000;
export const EXAMEN = {
  v: 1,                                          // version des critères : un verdict d'une autre version ne compte pas
  debut: Date.parse("2025-11-18T00:00:00Z"),     // première journée Reservoir
  fin: Date.parse("2026-11-01T00:00:00Z"),       // avant les 52 jours récents déjà lus ; rien d'après n'est examiné
  feeMult: 2,                                    // frais comptés deux fois (appliqué au marché simulé, scripts/examen.ts)
  minTrades: 100,                                // trades comptés (hors réserve, paniers dédoublonnés)
  minPF: 1.15,                                   // PF minimal sur toute la fenêtre lue, frais ×2
  quarters: 4, minQuartersWon: 3,                // 4 trimestres égaux : au moins 3 gagnants…
  minPFsansMeilleur: 1.0,                        // …et PF ≥ 1 sans le meilleur trimestre (pas « un seul bon mois »)
  maxLuck: 0.1,                                  // chance maximale, essais = plans déjà examinés (cumul, app_kv)
  minJours: 240,                                 // marché présent au moins 240 jours avant `fin`, sinon « trop jeune »
  reserveEvery: 4,                               // une semaine sur 4 (la 4e) n'est jamais lue : réserve pour une lecture unique future
};

export type ExamLog = BacktestResult["log"];
export interface ExamVerdict { ok: boolean; why: string; trades: number; pf: number | null; quartersWon: number; luck: number | null }
export interface ExamStore { v: number; at?: string; essais?: number; plans: Record<string, { key: string; ok: boolean; why?: string }> }

const W = 7 * DAY;
/** Semaine de réserve (jamais lue par l'examen) : la 4e de chaque bloc de 4 semaines depuis `debut`. */
export const inReserve = (t: number): boolean => Math.floor((t - EXAMEN.debut) / W) % EXAMEN.reserveEvery === EXAMEN.reserveEvery - 1;
const entryT = (x: { t: number; t0?: number }) => x.t0 ?? x.t;
const pfOf = (xs: number[]) => { const gw = xs.filter((x) => x > 0).reduce((a, x) => a + x, 0), gl = -xs.filter((x) => x <= 0).reduce((a, x) => a + x, 0); return gl > 0 ? gw / gl : gw > 0 ? 99 : 0; };
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Marchés à examiner pour une ligne du chercheur : le panier multi s'il existe, sinon son marché. */
export function examenMarkets(r: { symbol?: string | null; test: Record<string, unknown> }): string[] {
  const ms = (r.test as { multi?: { markets?: string[] } }).multi?.markets;
  return ms?.length ? [...ms] : r.symbol ? [r.symbol] : [];
}

/**
 * Verdict d'un plan à partir de ses simulations sur Reservoir (une par marché, frais ×2 déjà comptés).
 * `first` = première bougie Reservoir du marché. `trials` = plans examinés jusqu'ici (correction des essais multiples).
 */
export function examenVerdict(markets: { log: ExamLog; first: number }[], trials: number): ExamVerdict {
  const no = (why: string, extra: Partial<ExamVerdict> = {}): ExamVerdict => ({ ok: false, why, trades: 0, pf: null, quartersWon: 0, luck: null, ...extra });
  if (!markets.length) return no("aucune donnée Reservoir");
  if (markets.some((m) => !(m.first <= EXAMEN.fin - EXAMEN.minJours * DAY))) return no(`marché trop jeune (moins de ${EXAMEN.minJours} jours avant la fin de l'examen)`);
  const keep = (log: ExamLog) => log.filter((x) => entryT(x) >= EXAMEN.debut && entryT(x) < EXAMEN.fin && !inReserve(entryT(x)));
  const logs = markets.map((m) => keep(m.log));
  const log = (logs.length > 1 ? dedupLog(logs) : logs[0]!).slice().sort((a, b) => entryT(a) - entryT(b));
  const xs = log.map((x) => x.pnlPct), n = xs.length, pf = n ? r2(pfOf(xs)) : null;
  const q = (x: ExamLog[number]) => Math.min(EXAMEN.quarters - 1, Math.floor(((entryT(x) - EXAMEN.debut) / (EXAMEN.fin - EXAMEN.debut)) * EXAMEN.quarters));
  const sums = Array.from({ length: EXAMEN.quarters }, () => 0);
  for (const x of log) sums[q(x)]! += x.pnlPct;
  const quartersWon = sums.filter((s) => s > 0).length;
  const best = sums.indexOf(Math.max(...sums)), pfRest = pfOf(log.filter((x) => q(x) !== best).map((x) => x.pnlPct));
  const mean = n ? xs.reduce((a, x) => a + x, 0) / n : 0, sd = n > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : 0;
  const luck = luckOf({ trades: n, meanPct: mean, sdPct: sd }, Math.max(1, trials));
  const base = { trades: n, pf, quartersWon, luck };
  if (n < EXAMEN.minTrades) return no(`pas assez de trades (${n}/${EXAMEN.minTrades})`, base);
  if ((pf ?? 0) < EXAMEN.minPF) return no(`PF ${pf} < ${EXAMEN.minPF} (frais ×${EXAMEN.feeMult})`, base);
  if (quartersWon < EXAMEN.minQuartersWon) return no(`tenue insuffisante : ${quartersWon} trimestre(s) gagnant(s) sur ${EXAMEN.quarters}`, base);
  if (pfRest < EXAMEN.minPFsansMeilleur) return no(`gain porté par un seul trimestre (PF ${r2(pfRest)} sans lui)`, base);
  if (luck == null || luck > EXAMEN.maxLuck) return no(`probablement de la chance (${luck ?? "?"} > ${EXAMEN.maxLuck} pour ${Math.round(trials)} plans examinés)`, base);
  return { ok: true, why: `tient sur 11 mois (${n} trades, PF ${pf}, ${quartersWon}/${EXAMEN.quarters} trimestres, chance ${luck})`, ...base };
}

/** Le pilote peut-il prendre ce plan ? Bot 2 seulement (Reservoir = Hyperliquid) ; sans verdict lisible de cette version et de cette clé : non. */
export function examenOk(r: { id: number; key?: string | null; kind: string }, store: ExamStore | null | undefined): boolean {
  if (r.kind !== "perps") return true;
  const e = store && store.v === EXAMEN.v && store.plans ? store.plans[String(r.id)] : undefined;
  return !!e && e.ok === true && typeof r.key === "string" && e.key === r.key;
}

/** Interrupteur (app_kv « examen_mode ») : allumé seulement par la chaîne "on" exacte. Absent, autre valeur, erreur : éteint. */
export const examenModeOf = (raw: unknown): boolean => raw === "on";

/** Filtre du pilote (index.ts, autopilot), appliqué APRÈS la porte et le repli v1 : éteint = rien ne change ; allumé = chaque plan
 *  du bot 2 doit avoir réussi l'examen. Les positions ouvertes ne passent jamais par ici : elles gardent leur stop et leur gestion. */
export function examenFilter<T extends { id: number; key?: string | null; kind: string }>(rows: T[], on: boolean, store: ExamStore | null | undefined): T[] {
  return on ? rows.filter((r) => examenOk(r, store)) : rows;
}
