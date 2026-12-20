// SÉLECTION SANS HASARD (13/12, go de Ramos 13:20) — logique pure, testable.
//
// Constat (directeur, RECH 4) : 20 plans en réel annonçaient un PF de test médian de 3,9 ; en réel, PF ~0,1 à 0,3.
// Cause : le dernier tiers (« jamais vu ») servait à la fois à CLASSER les variantes et à les JUGER, sur des milliers
// d'essais, avec 8 trades (3 en extra souple). Les gagnants l'étaient souvent par hasard.
//
// Nouvelle porte :
//  1. trois périodes : entraînement (1er tiers), validation (2e tiers : on classe et on choisit), test (3e tiers : verdict) ;
//  2. test d'au moins GATE.minTestTrades trades, sinon « pas assez de trades », jamais « prometteuse » ;
//  3. seuil relevé selon le nombre d'essais : probabilité de chance (meilleur de N essais) ≤ GATE.maxLuck ;
//  4. extra souple coupé (index.ts) ;
//  5. papier d'abord : GATE.paperTrades trades APRÈS la découverte du plan, frais comptés deux fois, gain moyen > 0 ;
//  6. déclassement : R cumulé < GATE.demoteR dès GATE.demoteTrades trades réels, ou PF < GATE.demotePF dès GATE.demotePFTrades → retiré du réel.

/**
 * RÉGLAGE DE RAMOS — nombre de trades sur papier exigés avant le réel (13/12). Un plan validé par la porte doit faire ce
 * nombre de trades APRÈS sa découverte, frais comptés deux fois, avec un gain moyen positif. Plus bas = réel plus tôt mais
 * plus de hasard ; plus haut = plus sûr mais plus lent (~3 semaines à 15 au rythme médian de 22 trades par mois).
 */
export const PAPER_TRADES = 15; // 13/12 15:06 : choix de Ramos (30 avant)

export const GATE = {
  v: 2,                 // version de la porte écrite dans test.gate : une ligne jugée avant (gate absent) est rejugée
  minTestTrades: 50,    // trades exigés sur le test
  minTestPF: 1.2,       // PF minimal sur le test (en plus de la chance)
  minValidPF: 1.15,     // PF minimal sur la validation (période de choix)
  maxLuck: 0.1,         // probabilité maximale que le meilleur de N essais fasse aussi bien par hasard
  correlated: 20,       // essais voisins comptés comme un seul (même convention que LUCK.correlated)
  paperTrades: PAPER_TRADES, // trades sur papier après la découverte (réglage en tête de fichier)
  feeMult: 2,           // frais comptés deux fois sur papier
  demoteTrades: 10, demoteR: -5,   // 13/12 (correction b du directeur) : R cumulé < −5 R dès 10 trades (−3 déclassait 42 % des vrais plans à PF 1,3)
  demotePFTrades: 20, demotePF: 0.8, // PF < 0,8 seulement à partir de 20 trades (trop de bruit à 10)
  // 20/12 (tour 4, condition du directeur pour les lignes Actions « gha| ») : PF < 0,8 jugé dès 15 trades réels, et −5 R dès le
  // premier trade (simulé : +2 points de faux déclassements sur un plan PF 1,3, protège d'une série de grosses pertes au démarrage). Simulé (gain 1,95 R,
  // 40 % de gagnants) sur les 15 premiers trades : vrai plan PF 1,3 déclassé 24 % (au lieu de 16 %), plan PF 0,8 repéré 60 % (au lieu de 32 %).
  demoteStrictPFTrades: 15,
};

/** Loi normale centrée réduite (Abramowitz-Stegun 7.1.26, erreur < 1,5e-7). */
export function phi(x: number): number {
  const z = Math.abs(x) / Math.SQRT2, t = 1 / (1 + 0.3275911 * z);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
/** Nombre d'essais indépendants équivalents. */
export const effTrials = (trials: number) => Math.max(1, trials / GATE.correlated);
/** Probabilité que le meilleur de N essais sans aucun avantage atteigne ce t-stat : 1 − Φ(t)^N. */
export function luckOf(s: { trades: number; meanPct?: number; sdPct?: number }, trials: number): number | null {
  if (s.meanPct == null || s.sdPct == null || s.trades < 2) return null;
  if (s.meanPct <= 0) return 1;
  const t = s.sdPct > 0 ? s.meanPct / (s.sdPct / Math.sqrt(s.trades)) : 10;
  return Math.round((1 - Math.pow(phi(t), effTrials(trials))) * 1000) / 1000;
}
/** t-stat exigé sur le test pour N essais (bissection) : il monte avec le nombre de variantes testées. */
export function requiredT(trials: number): number {
  const target = Math.pow(1 - GATE.maxLuck, 1 / effTrials(trials));
  let lo = 0, hi = 10;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (phi(mid) >= target) hi = mid; else lo = mid; }
  return Math.round(hi * 100) / 100;
}

export interface Seg { trades: number; profitFactor: number; meanPct?: number; sdPct?: number }
/** Verdict du test, lu une seule fois : jamais utilisé pour classer. */
export function testGate(test: Seg, valid: Seg, trials: number): { ok: boolean; why: string; luck: number | null } {
  const luck = luckOf(test, trials);
  if (test.trades < GATE.minTestTrades) return { ok: false, luck, why: `pas assez de trades sur le test (${test.trades}/${GATE.minTestTrades})` };
  if (valid.profitFactor < GATE.minValidPF) return { ok: false, luck, why: `validation trop faible (PF ${round2(valid.profitFactor)} < ${GATE.minValidPF})` };
  if (test.profitFactor < GATE.minTestPF) return { ok: false, luck, why: `test trop faible (PF ${round2(test.profitFactor)} < ${GATE.minTestPF})` };
  if (luck == null || luck > GATE.maxLuck) return { ok: false, luck, why: `probablement de la chance (${luck ?? "?"} > ${GATE.maxLuck} pour ${Math.round(trials)} essais, t exigé ${requiredT(trials)})` };
  return { ok: true, luck, why: `tient sur le test (${test.trades} trades, PF ${round2(test.profitFactor)}, chance ${luck} pour ${Math.round(trials)} essais)` };
}
const round2 = (x: number) => Math.round(x * 100) / 100;

/** Papier : trades entrés APRÈS `sinceT` (données que le plan n'avait pas vues), simulés avec frais ×2. */
export interface Paper { trades: number; meanPct: number; since: string; ok: boolean }
export function paperOf(log: { t: number; t0?: number; pnlPct: number }[], sinceT: number): Paper {
  const xs = log.filter((x) => (x.t0 ?? x.t) >= sinceT);
  const mean = xs.length ? xs.reduce((a, x) => a + x.pnlPct, 0) / xs.length : 0;
  return { trades: xs.length, meanPct: Math.round(mean * 10000) / 10000, since: new Date(sinceT).toISOString(), ok: xs.length >= GATE.paperTrades && mean > 0 };
}
/**
 * 20/12 (S1 du directeur, 6e passage) : départ du papier. Le papier doit compter des trades que le verdict n'a pas vus.
 * Une ligne rejugée avec une porte nouvelle (`regated`), ou une grille créée avant le rejeu actuel (GRID_REPLAY_V 3, 14/12),
 * a eu son verdict pris sur toutes les données jusqu'au rejugement : compter depuis la création relisait la période de test
 * (#18135 : papier 386 trades = test 386). Le papier repart alors de maintenant, et la date est écrite (test.paper_from)
 * pour ne pas repartir à chaque revalidation. Sinon : max(création, paper_from). Jamais plus souple qu'avant.
 */
export const PAPER_START = { gridResetBefore: Date.parse("2026-12-15T00:00:00Z") };
export function paperStart(r: { created_at: string; family: string; test: Record<string, unknown> }, now: number, regated: boolean): { since: number; from?: string } {
  const created = Date.parse(r.created_at), pf = typeof r.test.paper_from === "string" ? Date.parse(r.test.paper_from) : NaN;
  const reset = regated || (!Number.isFinite(pf) && r.family === "grille" && created < PAPER_START.gridResetBefore);
  if (reset) return { since: now, from: new Date(now).toISOString() };
  if (Number.isFinite(pf)) return { since: Math.max(created, pf), from: r.test.paper_from as string };
  return { since: created };
}
export const paperOk = (p: { trades?: number; meanPct?: number } | null | undefined) => !!p && (p.trades ?? 0) >= GATE.paperTrades && (p.meanPct ?? 0) > 0;

/** Porte complète d'une ligne du chercheur (pilote) : nouvelle porte, test ≥ 50 trades, chance ≤ seuil, papier validé, pas déclassée. */
export function gatePassed(r: { verdict: string; test: Record<string, unknown>; live?: { failed?: boolean; demoted?: boolean } | null }): boolean {
  const t = r.test as { gate?: number; trades?: number; luck?: number; paper?: { trades?: number; meanPct?: number } };
  return r.verdict === "prometteuse" && t.gate === GATE.v && (t.trades ?? 0) >= GATE.minTestTrades && (t.luck ?? 1) <= GATE.maxLuck
    && paperOk(t.paper) && !r.live?.failed && !r.live?.demoted;
}
/** Déclassement en réel : R cumulé < −5 R dès 10 trades, ou PF < 0,8 dès 20 trades. `rs` = R de chaque trade quand il est connu.
 *  strict (lignes Actions, 20/12 tour 4) : −5 R dès le premier trade et PF < 0,8 dès 15 trades ; jamais plus souple. */
export function demoted(pnl: number[], rs: (number | null)[], strict = false): boolean {
  if (!strict && pnl.length < GATE.demoteTrades) return false;
  const gw = pnl.filter((x) => x > 0).reduce((a, x) => a + x, 0), gl = -pnl.filter((x) => x <= 0).reduce((a, x) => a + x, 0);
  const pf = gl > 0 ? gw / gl : gw > 0 ? 99 : 0;
  const known = rs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  const rSum = known.reduce((a, x) => a + x, 0);
  return (pnl.length >= (strict ? GATE.demoteStrictPFTrades : GATE.demotePFTrades) && pf < GATE.demotePF) || ((strict || known.length >= GATE.demoteTrades) && rSum < GATE.demoteR);
}
/** 20/12 (tour 4) : déclassement strict pour les lignes du chercheur Actions (clé « gha| »), nouvelles en réel. */
export const demoteStrict = (r: { key?: string | null }) => typeof r.key === "string" && r.key.startsWith("gha|");
/** R d'un trade fermé, lu dans son détail (`sorties.r_atteint`), sinon null. */
export function rOfTrade(detail: unknown): number | null {
  const r = (detail as { sorties?: { r_atteint?: unknown } } | null)?.sorties?.r_atteint;
  return typeof r === "number" && Number.isFinite(r) ? r : null;
}
/** Id du plan du chercheur dans la source d'un trade (« chercheur #123 · Perps SOL »). */
export function planIdOf(source: string | null | undefined): number | null {
  const m = /chercheur #(\d+)/.exec(source ?? "");
  return m ? Number(m[1]) : null;
}

/**
 * HISTORIQUE DU CHERCHEUR (13/12, relecture du directeur, correction 1). Avec 2 160 bougies 1h, le test (dernier tiers)
 * ne dure que 30 jours : aucune ligne n'atteint GATE.minTestTrades. Le perps 1h passe à 4 800 bougies (200 jours, test
 * d'environ 67 jours), sous la limite de Hyperliquid (seules les 5 000 dernières bougies sont servies). Spot et 15m
 * inchangés (le 15m est déjà plafonné par Hyperliquid à ~5 000 bougies, soit ~17 jours de test).
 */
export const HL_MAX_CANDLES = 5000;
type Iv = "1h" | "15m";
const HISTORY_BASE: Record<Iv, number> = { "1h": 2160, "15m": 5760 };
const HISTORY_PERPS: Record<Iv, number> = { "1h": 4800, "15m": 5760 };
export const historyOf = (kind: "spot" | "perps", iv: Iv): number => (kind === "perps" ? HISTORY_PERPS : HISTORY_BASE)[iv];
/** Minimum pour étudier un marché : inchangé (60 % de l'ancien historique), pour ne pas écarter les perps récents. */
export const historyMin = (iv: Iv): number => Math.round(HISTORY_BASE[iv] * 0.6);
/**
 * 13/12 : l'ancienne règle du réel (LIVE : PF < 0,8 dès 6 trades, PF < 0,3 dès 4) abandonnait 53 % des vrais plans à PF 1,3
 * sur 30 trades, avant même le déclassement. Un plan passé par la nouvelle porte (test.gate = GATE.v, papier validé) n'est
 * retiré du réel que par `demoted` ; les lignes de l'ancienne porte gardent l'ancienne règle.
 */
export const liveFailed = (earlyFail: boolean, isDemoted: boolean, gate: number | undefined): boolean =>
  gate === GATE.v ? isDemoted : earlyFail || isDemoted;
