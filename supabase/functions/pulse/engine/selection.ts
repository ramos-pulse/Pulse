import { SOURCES } from "./sources.ts"; // 23/12 (T-N)
import { mergePartials } from "./trades.ts"; // 23/12 (D-M)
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
 * 20/12 (décision B de Ramos, 17:09 ; S1 du directeur, 7e passage) : PAPIER INDÉPENDANT. Une ligne créée avant la date de gel
 * (C-G, 20/12 16:10 UTC) a été jugée sur des données qui recouvrent son papier (grille #18135 : papier = test). Son papier ne
 * compte qu'à partir de la date de gel, et plus jamais la période de test relue. Une ligne créée après compte depuis sa création.
 */
export const PAPER_FREEZE = { at: Date.parse("2026-12-20T16:10:00Z") };
export const paperSince = (r: { created_at: string }): number => Math.max(Date.parse(r.created_at), PAPER_FREEZE.at);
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
export const liveFailed = (earlyFail: boolean, isDemoted: boolean, gate: number | undefined, v1Only = false): boolean =>
  v1Only || gate !== GATE.v ? earlyFail || isDemoted : isDemoted; // 21/12 : un plan pris par la porte v1 garde l'abandon rapide d'avant

// ---------------------------------------------------------------------------------------------------
// 21/12 (décision A de Ramos, 06:58, contre l'avis du directeur) : MODE « PORTE V1 ».
// app_kv « porte_mode » = "v1" → le pilote choisit les plans du réel avec les règles d'avant le 13/12 (index.ts, qualifies et
// autopilot de 5534ac9^) ; "v2", absent, illisible ou toute autre valeur → la porte v2 actuelle, inchangée. Le chercheur calcule
// toujours ses verdicts v2 : on peut revenir en arrière à tout moment. Un plan qui passe la v2 reste « chercheur #id » ; un plan
// pris SEULEMENT grâce à la v1 porte la source « v1 #id » (stats à part, pas de plan_id) mais compte dans son apprentissage réel
// (abandon rapide d'avant + déclassement −5 R / PF < 0,8). Les protections du bot (stops, ligne rouge, E-L, S10-S16, essai) ne
// dépendent pas de ce mode.
export type PorteMode = "v1" | "v2";
export const porteModeOf = (kv: unknown): PorteMode =>
  kv === "v1" || (typeof kv === "object" && kv != null && (kv as { mode?: unknown }).mode === "v1") ? "v1" : "v2";

type V1Row = { verdict: string; train: Record<string, unknown>; test: Record<string, unknown>; kind: "spot" | "perps" };
const num = (x: unknown, d = 0) => (typeof x === "number" && Number.isFinite(x) ? x : d);
/** Exigences du verdict v1 (research.ts, VALID et evaluate de 5534ac9^). */
export const VALID_V1 = { minTestTrades: 8, periodMinTrades: 3, periodMinPF: 1.1, promTestPF: 1.3, promTrainPF: 1.15, minPeriodsWon: 2 };
/**
 * Verdict v1 relu sur les chiffres déjà enregistrés de la ligne (aucun nouveau calcul) : rejetée si entraînement < 3 trades ou
 * test < 2, PF entraînement < 1,05 ou PF test < 1 ; prometteuse si PF test ≥ 1,3, PF entraînement ≥ 1,15, test ≥ 8 trades, tiers
 * du test gagné (≥ 3 trades et PF ≥ 1,1) et 2 tiers gagnés sur 3 ; sinon à surveiller. Écart connu : l'entraînement d'une ligne
 * v2 = 1er tiers seulement (la v1 lisait les 2 premiers) ; la validation (2e tiers) d'une ligne non rejetée a déjà un PF ≥ 1.
 */
export function v1Verdict(r: Pick<V1Row, "verdict" | "train" | "test">): "prometteuse" | "à surveiller" | "rejetée" {
  if (r.verdict === "périmée" || r.verdict === "déçue en réel") return "rejetée";
  const tt = num(r.test.trades), tpf = num(r.test.profitFactor), trt = num(r.train.trades), trpf = num(r.train.profitFactor), V = VALID_V1;
  if (trt < 3 || tt < 2 || trpf < 1.05 || tpf < 1) return "rejetée";
  const wonTest = tt >= V.periodMinTrades && tpf >= V.periodMinPF;
  return tpf >= V.promTestPF && trpf >= V.promTrainPF && tt >= V.minTestTrades && wonTest && num(r.test.periodsWon) >= V.minPeriodsWon ? "prometteuse" : "à surveiller";
}
export interface V1Settings { aggressive: boolean; nerve: number; soft?: boolean }
export interface V1Limits {
  qualify: { minTestTrades: number; minTestPF: number; maxTestDD: number };
  aggr: { minTestTrades: number; minTestPF: number; maxTestDD: number; minTrainPF: number };
  soft: { minTestTrades: number; minTestPF: number; maxTestDD: number; minTrainPF: number };
  luck: number; luckAggr: number;
}
/**
 * Fin de qualifies() d'avant le 13/12, à l'identique (les contrôles communs — fraîcheur, périmée/déçue/échouée, rodage, heures
 * actives, ORB hors UTC — restent dans index.ts, avant l'appel). `tempo` = nervosité de la stratégie (index.ts).
 */
export function v1Pick(r: V1Row, a: V1Settings, tempo: number, L: V1Limits): boolean {
  const T = r.test, tt = num(T.trades), tpf = num(T.profitFactor), dd = num(T.maxDrawdownPct, 99), trpf = num(r.train.profitFactor);
  if (a.soft) { // mode extra souple (risque ÷2 dans les bots pour les plans qui ne passent que grâce à lui : extraSoftMult)
    if (a.nerve === 0 && tempo > 1) return false; if (a.nerve === 3 && tempo < 2) return false;
    return tt >= L.soft.minTestTrades && tpf >= L.soft.minTestPF && dd <= L.soft.maxTestDD && (r.kind === "spot" || trpf >= L.soft.minTrainPF);
  }
  const luck = typeof T.luck === "number" ? T.luck : null;
  if (luck != null && luck > (a.aggressive ? L.luckAggr : L.luck)) return false; // probablement de la chance
  if (a.nerve === 0 && tempo > 1) return false;
  if (a.nerve === 3 && tempo < 2) return false;
  const v = v1Verdict(r);
  if (!a.aggressive) return v === "prometteuse" && tt >= L.qualify.minTestTrades && tpf >= L.qualify.minTestPF && dd <= L.qualify.maxTestDD;
  return (v === "prometteuse" || v === "à surveiller") && tt >= L.aggr.minTestTrades && tpf >= L.aggr.minTestPF && dd <= L.aggr.maxTestDD && trpf >= L.aggr.minTrainPF;
}
/** Id du plan dans la source d'un plan ou d'un trade, qu'il soit « chercheur #id » ou « v1 #id » (pas « essai #id »). */
export function planRefOf(source: string | null | undefined): number | null {
  const m = /(?:^|\s)(?:chercheur|v1) #(\d+)/.exec(source ?? "");
  return m ? Number(m[1]) : null;
}
/** Source d'un plan du pilote : « v1 #id · marché » s'il n'est pris que grâce à la porte v1, sinon « chercheur #id · marché ». */
export const planSourceOf = (r: { id: number; market: string }, v1Only: boolean) => `${v1Only ? "v1" : "chercheur"} #${r.id} · ${r.market}`;
// ---------------------------------------------------------------------------------------------------
// D-M (23/12, solution du directeur du 21/12, accord des quatre) : COUPE-CIRCUIT GLOBAL DE LA PORTE V1.
// Quand la somme des R réels, frais compris, des trades « v1 #id » clôturés depuis l'allumage atteint V1_COUPE.r, le pilote remet
// app_kv « porte_mode » en v2 (index.ts), une seule fois, avec une notification ; la coupe est notée dans app_kv « porte_v1_coupe ».
// Rallumée ensuite, la v1 compte depuis la coupe (jamais de coupe en boucle). Les positions ouvertes gardent leur stop.
// Plancher large et fixe (triple pénitence, carnet du 21/12), pas un PF à 20 trades. C'est un durcissement : rien ne s'assouplit.
export const V1_COUPE = { r: -5, debut: "2026-12-21T06:58:00Z" };
/** Risque initial en $ d'une position : écart du stop initial × taille entière (la moitié vendue est rajoutée). */
export function riskUsdOf(p: { initialRisk?: number; coinSize?: number; halfSz?: number; riskUsd?: number } | null | undefined): number | null {
  if (typeof p?.riskUsd === "number" && p.riskUsd > 0) return p.riskUsd; // figé à l'ouverture (taille exécutée × écart du stop)
  const r = p?.initialRisk, sz = (p?.coinSize ?? 0) + (p?.halfSz ?? 0);
  return typeof r === "number" && r > 0 && sz > 0 ? Math.round(r * sz * 1e6) / 1e6 : null;
}
/** R réel d'un trade clôturé : résultat (frais compris) ÷ risque en $ (detail.risque_usd) ; à défaut r_atteint (sans frais). */
export function rNetOf(t: { pnl_usd?: number | null; detail?: unknown }): number | null {
  if (typeof t.pnl_usd !== "number" || !Number.isFinite(t.pnl_usd)) return null;
  const ru = (t.detail as { risque_usd?: unknown } | null)?.risque_usd;
  if (ru != null) return typeof ru === "number" && ru > 0 ? Math.round((t.pnl_usd / ru) * 1000) / 1000 : null;
  return rOfTrade(t.detail);
}
const isoOk = (x: unknown): x is string => typeof x === "string" && Number.isFinite(Date.parse(x));
/** Début du compte : « depuis » du réglage objet { mode: "v1", depuis }, sinon l'allumage du 21/12 ; jamais avant la dernière coupe. */
export function v1Depuis(kv: unknown, coupe: unknown): string {
  const d = (kv as { depuis?: unknown } | null)?.depuis, at = (coupe as { at?: unknown } | null)?.at;
  const base = isoOk(d) ? d : V1_COUPE.debut;
  return isoOk(at) && Date.parse(at) > Date.parse(base) ? at : base;
}
type CoupeRow = { bot?: string; source?: string | null; symbol?: string | null; asset?: string | null; reason?: string | null; pnl_usd?: number | null; created_at: string; detail?: unknown };
/** État du coupe-circuit : trades v1 clôturés depuis `depuis` (partielles fusionnées), somme des R réels, coupe ou non. */
export function v1CoupeEtat(rows: CoupeRow[], depuis: string): { n: number; sumR: number; inconnus: number; coupe: boolean; depuis: string } {
  const t0 = Date.parse(depuis);
  const mine = rows.filter((t) => /^v1 #\d+/.test(t.source ?? "") && Date.parse(t.created_at) >= t0);
  let n = 0, sum = 0, inconnus = 0;
  for (const t of mergePartials(mine)) {
    if (typeof t.pnl_usd !== "number") continue; // ouverture ou trade non clôturé
    n++; const r = rNetOf(t);
    if (r == null) inconnus++; else sum += r;
  }
  const sumR = Math.round(sum * 1000) / 1000;
  return { n, sumR, inconnus, coupe: n > 0 && sumR <= V1_COUPE.r + 1e-9, depuis };
}

/** Marque d'un trade : plan_id (porte v2, stats de la porte) ou v1_id (porte v1, stats à part). */
export function planTag(source: string | null | undefined): { plan_id?: number; v1_id?: number } {
  const id = planIdOf(source);
  if (id != null) return { plan_id: id };
  const v = /(?:^|\s)v1 #(\d+)/.exec(source ?? "");
  return v ? { v1_id: Number(v[1]) } : {};
}

// ---------------------------------------------------------------------------------------------------
// D-1 (20/12, réunion « points faibles », accord des quatre) : LE TÉMOIN DANS LA PORTE.
// Chaque plan est comparé à un témoin : les MÊMES trades (même sens, mêmes heures d'entrée et de sortie) rejoués sur des
// marchés tirés au hasard, WITNESS.draws tirages à graine fixe (verdict reproductible). Raison : les trois C-G gagnaient sur
// 17 jours et perdaient sur un an, parce qu'elles suivaient le régime du marché et non un signal. Le plan doit battre son
// témoin d'au moins WITNESS.minEdgePct par trade, frais comptés deux fois des deux côtés, sur les longs ET les shorts, en
// semaine ET le week-end. Une partie sans assez de trades (WITNESS.minPart) ne prouve rien : refusée. La porte ne fait que
// se durcir. Mouvement d'un trade = variation du prix dans son sens, en %, sans levier ni taille (le témoin n'a pas de taille).
// ---------------------------------------------------------------------------------------------------
export const WITNESS = { draws: 20, seed: 20261220, minEdgePct: 0.1, minPart: 5 };
export interface WTrade { side: "long" | "short"; t0: number; t: number; entry: number; exit: number }
/** Série de clôtures d'un autre marché, triée par temps (t = horodatage de la bougie). */
export interface WSeries { name: string; t: number[]; c: number[] }
export interface WPart { n: number; plan: number; temoin: number; ecart: number }
export interface Witness { ok: boolean; why: string; tirages: number; seuil: number; parts: Record<"tout" | "long" | "short" | "semaine" | "weekend", WPart> }

/** Clôture de la dernière bougie dont l'horodatage est ≤ t (dichotomie), ou null avant la série / après un trou de plus de 2 jours. */
function closeAt(s: WSeries, t: number): number | null {
  let lo = 0, hi = s.t.length - 1, k = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (s.t[mid]! <= t) { k = mid; lo = mid + 1; } else hi = mid - 1; }
  return k >= 0 && t - s.t[k]! <= 2 * 86_400_000 && s.c[k]! > 0 ? s.c[k]! : null;
}
/** Générateur à graine fixe (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const r4 = (x: number) => Math.round(x * 10000) / 10000;

/** Témoin d'un plan. feePct = frais par côté (comme Market.feePct) ; ils sont comptés GATE.feeMult fois, au plan comme au témoin. */
export function witnessOf(trades: readonly WTrade[], pool: readonly WSeries[], feePct: number, o = WITNESS): Witness {
  const cost = 2 * feePct * GATE.feeMult * 100;
  const move = (side: "long" | "short", a: number, b: number) => (side === "long" ? b / a - 1 : 1 - b / a) * 100 - cost;
  const rows: { side: "long" | "short"; we: boolean; plan: number; temoin: number | null }[] = [];
  const draws = Array.from({ length: o.draws }, (_, d) => rng(o.seed + d * 7919));
  for (const x of trades) {
    if (!(x.entry > 0) || !(x.exit > 0)) continue;
    let sum = 0, n = 0;
    for (const r of draws) { // un marché tiré au hasard par trade et par tirage ; prix absent → marché suivant
      if (!pool.length) break;
      const k0 = Math.floor(r() * pool.length);
      for (let j = 0; j < pool.length; j++) {
        const s = pool[(k0 + j) % pool.length]!, a = closeAt(s, x.t0), b = closeAt(s, x.t);
        if (a != null && b != null) { sum += move(x.side, a, b); n++; break; }
      }
    }
    const day = new Date(x.t0).getUTCDay();
    rows.push({ side: x.side, we: day === 0 || day === 6, plan: move(x.side, x.entry, x.exit), temoin: n ? sum / n : null });
  }
  const part = (f: (r: (typeof rows)[number]) => boolean): WPart => {
    const xs = rows.filter((r) => f(r) && r.temoin != null), n = xs.length;
    const plan = n ? xs.reduce((s, r) => s + r.plan, 0) / n : 0, temoin = n ? xs.reduce((s, r) => s + r.temoin!, 0) / n : 0;
    return { n, plan: r4(plan), temoin: r4(temoin), ecart: r4(plan - temoin) };
  };
  const parts = { tout: part(() => true), long: part((r) => r.side === "long"), short: part((r) => r.side === "short"), semaine: part((r) => !r.we), weekend: part((r) => r.we) };
  const base = { tirages: o.draws, seuil: o.minEdgePct, parts };
  if (!pool.length) return { ok: false, why: "témoin impossible (aucun autre marché)", ...base };
  for (const k of ["tout", "long", "short", "semaine", "weekend"] as const) {
    const p = parts[k];
    if (p.n < o.minPart) return { ok: false, why: `témoin : ${k === "weekend" ? "week-end" : k} avec ${p.n} trade(s) (${o.minPart} au moins), rien à prouver`, ...base };
    if (p.ecart < o.minEdgePct) return { ok: false, why: `témoin non battu (${k === "weekend" ? "week-end" : k} : écart ${p.ecart} %/trade < ${o.minEdgePct})`, ...base };
  }
  return { ok: true, why: `témoin battu (écart ${parts.tout.ecart} %/trade sur ${parts.tout.n} trades, ${o.draws} tirages)`, ...base };
}

// 23/12 (T-N, séance ponctuelle, technicien, proposition) : SOURCES ACTIVES du bot 2, chacune avec son état et son compteur SPRT.
// Liste VIDE par défaut : sans réglage, rien ne change. Une source n'avance d'état (papier → taille minimale → taille normale)
// que par le réglage (décision de Ramos / vote) ; le code ne la promeut jamais seul, il peut seulement l'arrêter (SPRT).
export type SourceEtat = "papier" | "mini" | "normal";
export interface SourceActive { id: string; etat: SourceEtat }
export const SOURCES_ACTIVES: readonly SourceActive[] = [];
/** Réglage `sources` du bot 2 lu prudemment : [{ id, etat }] ; id inconnu, doublon ou état illisible → ignoré. */
export function sourcesActives(raw: unknown): SourceActive[] {
  if (!Array.isArray(raw)) return [...SOURCES_ACTIVES];
  const out: SourceActive[] = [];
  for (const x of raw) {
    const id = (x as { id?: unknown })?.id, etat = (x as { etat?: unknown })?.etat;
    if (typeof id !== "string" || !SOURCES.priority.includes(id) || out.some((o) => o.id === id)) continue;
    if (etat !== "papier" && etat !== "mini" && etat !== "normal") continue;
    out.push({ id, etat });
  }
  return out;
}
/**
 * SPRT par source (paramètres du directeur) : H0 = 0 R contre H1 = +0,4 R par trade, σ = 1,37 R. Compteur Σ(R − 0,2) :
 * arrêt si ≤ −7,3 R (α = 5 %, β = 20 %) ; « accepter » si ≥ +13,0 R (même α, β), ce qui autorise seulement à DEMANDER le passage
 * à l'état suivant. R = résultat net, frais comptés ×2.
 */
export const SPRT = { h0: 0, h1: 0.4, sigma: 1.37, k: 0.2, stopAt: -7.3, acceptAt: 13 } as const;
export interface SprtState { n: number; sumR: number; s: number; verdict: "continuer" | "arreter" | "accepter"; at?: number }
export function sprtNew(): SprtState { return { n: 0, sumR: 0, s: 0, verdict: "continuer" }; }
export function sprtStep(st: SprtState | undefined, r: number, now = Date.now()): SprtState {
  const cur = st ?? sprtNew();
  if (cur.verdict === "arreter" || !Number.isFinite(r)) return cur; // arrêtée : figée (seul un nouveau réglage, compté comme un essai, la relance)
  const n = cur.n + 1, sumR = Math.round((cur.sumR + r) * 1e6) / 1e6, s = Math.round((cur.s + r - SPRT.k) * 1e6) / 1e6;
  const verdict = s <= SPRT.stopAt ? "arreter" : s >= SPRT.acceptAt || cur.verdict === "accepter" ? "accepter" : "continuer";
  return { n, sumR, s, verdict, ...(verdict !== "continuer" ? { at: cur.at ?? now } : {}) };
}
/** Une source peut-elle passer un ordre RÉEL ? Jamais en papier, jamais après un arrêt SPRT. */
export function sourceLive(a: SourceActive, st: SprtState | undefined): boolean {
  return a.etat !== "papier" && st?.verdict !== "arreter";
}
