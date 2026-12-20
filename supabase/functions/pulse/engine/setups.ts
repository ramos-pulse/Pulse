// NOUVELLES FAMILLES DE STRATÉGIES (logique pure, testable et backtestable).
//
//  - orb      : cassure de la zone d'ouverture (minuit UTC, Europe, Wall Street) ; objectif = multiple de la zone, stop de l'autre côté
//  - vwap     : retour au prix moyen de la journée (VWAP) quand le prix s'en écarte trop ; marché sans tendance forte
//  - squeeze  : cassure de compression : les bandes de Bollinger se resserrent fort, on suit l'explosion qui suit (stop suiveur)
//  - volume   : momentum de volume : volume anormal + bougie forte dans un sens (stop suiveur)
//  - funding  : funding extrême (perps) : quand la foule est massivement d'un côté, pari inverse si le prix confirme
//  - range    : (déjà existante) sortie des bandes de Bollinger, retour à la moyenne
//
// Deux types de gestion :
//  - « à objectif » (range, orb, vwap, funding) : stop fixe, sortie à l'objectif ou après un délai ;
//  - « suiveuses » (squeeze, volume) : gérées comme la tendance (stop suiveur chandelier, prise partielle, sortie si ça stagne).
import { basketAt, FUNDREL, type FundBasketPoint } from "./fundrel.ts";
import { isWeekendUtc, SESSION_RULES, activeHour, atr, beStop, exitParams, barMsOf, bollinger, ema, HALF, PARTIAL, perpsChange, rangeExit, rangeSignal, RISK, sanitizeRange, STRATEGY, summarize, tfOf, trailStop, volScale, type BacktestResult, type Candle, type Params, type RangeParams, type Side, type Signal, type SimOpts, lossPause, stopProtects } from "./strategy.ts";

export type SetupFamily = "range" | "orb" | "vwap" | "squeeze" | "volume" | "funding" | "rebond" | "retournement" | "arrondi" | "tasse" | "bump" | "desendettement" | "fundrel";
export const SETUP_FAMILIES: readonly SetupFamily[] = ["range", "orb", "vwap", "squeeze", "volume", "funding", "rebond", "retournement", "arrondi", "tasse", "bump", "desendettement", "fundrel"];
/** 30/11 : figures de Bulkowski (fond arrondi, tasse avec anse, bump-and-run) — à objectif, comme le retournement en V. */
export const FIGURES: readonly SetupFamily[] = ["arrondi", "tasse", "bump"];
/** Familles à objectif dont le bot 2 exige aussi un objectif ≥ 4 × les frais (bot 1 : toutes les familles à objectif). */
export const EDGE_FAMILIES: readonly string[] = ["rebond", "retournement", "arrondi", "tasse", "bump"];
export const isSetup = (f: unknown): f is SetupFamily => SETUP_FAMILIES.includes(f as SetupFamily);
/** Familles gérées avec un stop suiveur (comme la tendance). */
export const TRAILING: readonly SetupFamily[] = ["squeeze", "volume"];
/** Familles réservées aux perps (elles parient aussi à la baisse, ou utilisent des données perps). */
export const PERPS_ONLY: readonly SetupFamily[] = ["range", "funding", "desendettement", "fundrel"];

export type Session = "utc" | "eu" | "us";
export interface OrbParams { session: Session; zoneMin: number; target: number; window: number; hours?: "actives" }
export interface VwapParams { dev: number; stopAtr: number; maxTrend: number; hours?: "actives" }
export interface SqueezeParams { half?: 1; tight?: 1; hr?: number; hf?: number; tr?: number; tm?: number; bbPeriod: number; bbK: number; lookback: number; pct: number; trailAtr: number; hours?: "actives" }
export interface VolumeParams { volMult: number; body: number; trailAtr: number; hours?: "actives"; half?: 1; tight?: 1; hr?: number; hf?: number; tr?: number; tm?: number }
export interface FundingParams { level: number; stopAtr: number; hold: number; run?: 1 } // run (29/11) : en gain à la fin de la durée, stop suiveur au lieu de fermer
/** 29/11 : « laisser courir » un trade funding gagnant : stop au moins à l'entrée, puis suiveur de stopAtr ATR ; sortie forcée après RUNNER.maxHolds × la durée. */
export const RUNNER = { maxHolds: 4 };
/** 1/12 (bug 2 du technicien) : à la prolongation, le stop ne peut que se RAPPROCHER du prix, jamais s'éloigner
 *  (sinon la perte au stop dépasse le risque prévu et la liquidation se retrouve trop près du stop). */
export const keepStop = (side: Side, cur: number | null | undefined, next: number): number =>
  cur == null || !isFinite(cur) ? next : side === "long" ? Math.max(cur, next) : Math.min(cur, next);
export function runnerStop(side: Side, stop: number, best: number, a: number, stopAtr: number, entry: number): number {
  return side === "long" ? Math.max(stop, entry, best - stopAtr * a) : Math.min(stop, entry, best + stopAtr * a);
}
/** REBOND APRÈS EXCÈS (28/11, « scalping lent ») : après une bougie anormalement violente, le prix revient souvent en partie. */
export interface RebondParams {
  drop: number; target: number; stopAtr: number; hold: number; hours?: "actives";
  // 29/11 — variantes (absentes = comportement d'origine) :
  dropShort?: number;      // seuil séparé pour les shorts (envolées) : le rebond est moins fiable après une hausse brutale
  wick?: 1;                // exige une mèche de capitulation (≥ 30 % de la bougie du côté de l'excès)
  volMult?: number;        // exige un volume ≥ volMult × la moyenne des 20 bougies précédentes (purge, liquidations)
  tmode?: "vwap";          // objectif : retour au prix moyen du jour (VWAP) au lieu d'une fraction de la bougie
  smode?: "meche";         // stop : juste au-delà de la mèche (0,25 ATR) au lieu de stopAtr ATR
  knife?: number;          // anti-couteau : pas de rebond contre une tendance de fond plus forte que ce nombre d'ATR
  fund?: number;           // perps : funding moyen 8 h (par heure) ≥ fund côté de la foule piégée (longs avant une chute, shorts avant une envolée)
}
/**
 * RETOURNEMENT EN V (30/11) : chute (ou envolée) rapide d'au moins `drop` ATR sur les `look` dernières bougies, puis reprise
 * CONFIRMÉE : une clôture repasse pour la première fois au-dessus de `reclaim` (38,2 % à 61,8 %) du mouvement — on n'achète
 * jamais le creux lui-même (Bulkowski : V confirmé à 38,2 % de reprise ; « reclaim » des traders de perps).
 * Stop juste sous le creux (0,25 ATR), objectif `tgt` × le chemin jusqu'au sommet d'avant la chute, `hold` bougies maximum.
 * Pas de pause au fond : le creux date de moins de la moitié de la fenêtre.
 */
export interface RetournementParams {
  look: number; drop: number; reclaim: number; tgt: number; hold: number; hours?: "actives";
  volMult?: number;        // pic de volume au creux : ≥ volMult × la moyenne des 20 bougies d'avant la chute (purge, liquidations)
  fund?: number;           // perps : funding ≥ fund du côté de la foule piégée au moment du creux (longs avant une chute)
  pause?: 1;               // « V étendu » (Bulkowski : bien plus fiable, 9e sur 39 contre 30e) : pause au fond acceptée, fenêtre doublée
}
/**
 * FIGURES DE BULKOWSKI (30/11), les plus fiables de son classement de 39 figures (actions, journalier) :
 *  - arrondi : fond arrondi (7e en performance, 1re en fiabilité) / sommet arrondi pour un short : les clôtures des `look`
 *    dernières bougies suivent une parabole (qualité R² ≥ `r2`, creux au milieu), profondeur ≥ `depth` ATR ; entrée à la
 *    première clôture au-dessus du bord gauche ; stop `stopAtr` ATR, objectif bord + `tgt` × la profondeur.
 *  - tasse : tasse avec anse (3e et 2e) : une tasse arrondie (bords à peu près égaux), puis une petite anse de `hb` bougies
 *    qui reprend au plus la moitié de la profondeur ; entrée à la cassure du bord ; stop sous l'anse ; objectif bord + `tgt` × profondeur.
 *  - bump : bump-and-run (1re en performance, 6e en fiabilité) : une baisse douce (« lead-in »), puis une chute au moins `steep`
 *    fois plus raide (la « bosse ») d'au moins `depth` ATR sous la droite de départ ; entrée quand le prix repasse au-dessus de
 *    cette droite (« run ») ; stop `stopAtr` ATR, objectif `tgt` × la hauteur de la bosse.
 * Toutes : à l'envers pour un short (perps), `hold` bougies maximum, rodage obligatoire.
 */
export interface ArrondiParams { look: number; r2: number; depth: number; stopAtr: number; tgt: number; hold: number; hours?: "actives" }
export interface TasseParams { look: number; hb: number; r2: number; depth: number; tgt: number; hold: number; hours?: "actives" }
export interface BumpParams { look: number; steep: number; depth: number; stopAtr: number; tgt: number; hold: number; hours?: "actives" }
/**
 * 15/12 (pivot P1 du directeur) : DÉSENDETTEMENT. À la clôture de la bougie 1h [h, h+1) : l'intérêt ouvert EN PIÈCES chute d'au
 * moins `oiDrop` entre les mesures hl_oi de h−1 et de h, pendant que le prix (mark des mêmes mesures) bouge d'au moins `move` ATR.
 * Hypothèse (écrite avant les chiffres) : des positions à levier sont liquidées de force, le prix reprend une partie du mouvement.
 * Long après une baisse, short après une hausse ; stop au-delà de l'extrême des bougies h−1 et h (+ 1 ATR) ;
 * objectif 0,5 × |dPx| ; sortie au bout de DESEND.hold bougies. Perps 1h seulement.
 */
export interface DesendParams { oiDrop: number; move: number }
export const DESEND = { hold: 12, stopAtr: 1, tgt: 0.5 };
/** 15/12 (pivot P2 du directeur) : FUNDING RELATIF, voir fundrel.ts. spread = écart minimal (par heure) au funding médian du panier. */
export interface FundrelParams { spread: number }
export type SetupParams = RangeParams | OrbParams | VwapParams | SqueezeParams | VolumeParams | FundingParams | RebondParams | RetournementParams | ArrondiParams | TasseParams | BumpParams | DesendParams | FundrelParams;
/** 30/11 : la stratégie a besoin de l'historique du funding (perps). */
export const needsFunding = (family: string | null | undefined, P: unknown) => family === "funding" || ((family === "rebond" || family === "retournement") && Number((P as { fund?: number } | null)?.fund) > 0);

/** Données externes : taux de financement horaires (Hyperliquid, indicateur du positionnement de la foule). */
export interface Extra { funding?: { t: number; r: number }[]; oi?: OiPoint[]; fundBasket?: FundBasketPoint[] }
/** 15/12 (pivot P2) : la stratégie a besoin du funding du panier (table hl_funding). */
export const needsFundBasket = (family: string | null | undefined) => family === "fundrel";
/** 15/12 : une mesure horaire de la table hl_oi : t = début de l'heure mesurée (ms), oi = intérêt ouvert EN PIÈCES, px = prix mark. */
export interface OiPoint { t: number; oi: number; px: number }
/** 15/12 : la stratégie a besoin de l'historique de l'intérêt ouvert (table hl_oi, 0 de débit Hyperliquid). */
export const needsOi = (family: string | null | undefined) => family === "desendettement";
/**
 * Lignes hl_oi → points triés. oi_usd vaut l'OI en pièces × le prix : sans la division, une baisse du prix passerait pour une
 * baisse de l'OI. Lignes illisibles (prix nul, valeurs absentes) ignorées.
 */
export function oiFromRows(rows: readonly { t: string | number; oi_usd: number | string; px: number | string }[] | null | undefined): OiPoint[] {
  const out: OiPoint[] = [];
  for (const r of rows ?? []) {
    const t = typeof r.t === "number" ? r.t : Date.parse(r.t), usd = Number(r.oi_usd), px = Number(r.px);
    if (Number.isFinite(t) && usd > 0 && px > 0) out.push({ t, oi: usd / px, px });
  }
  return out.sort((a, b) => a.t - b.t);
}
/** Mesure hl_oi de l'heure qui commence exactement à t (recherche dichotomique), ou null. */
export function oiAt(oi: readonly OiPoint[] | undefined, t: number): OiPoint | null {
  if (!oi?.length) return null;
  let lo = 0, hi = oi.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1, v = oi[mid]!.t; if (v === t) return oi[mid]!; if (v < t) lo = mid + 1; else hi = mid - 1; }
  return null;
}

/** Signal d'une stratégie « à objectif » : en plus du stop, un prix cible (facultatif). */
export interface SetupSignal extends Signal { target?: number }

const fmt = (n: number) => (n >= 1 ? n.toFixed(2) : n.toPrecision(3));
const num = (v: unknown, lo: number, hi: number) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };
const hrs = (x: { hours?: unknown }) => (x.hours === "actives" ? { hours: "actives" as const } : {});

// ---------------------------------------------------------------------------------------------------
// Heures d'ouverture (heure d'été comprise)
// ---------------------------------------------------------------------------------------------------
const DAY = 86_400_000;
const nthSunday = (y: number, m: number, n: number) => { const wd = new Date(Date.UTC(y, m, 1)).getUTCDay(); return 1 + ((7 - wd) % 7) + (n - 1) * 7; };
const lastSunday = (y: number, m: number) => { const d = new Date(Date.UTC(y, m + 1, 0)); return d.getUTCDate() - d.getUTCDay(); };
/** Heure d'été américaine : du 2e dimanche de mars au 1er dimanche de novembre. */
export function usDst(t: number) { const y = new Date(t).getUTCFullYear(); return t >= Date.UTC(y, 2, nthSunday(y, 2, 2), 7) && t < Date.UTC(y, 10, nthSunday(y, 10, 1), 6); }
/** Heure d'été européenne : du dernier dimanche de mars au dernier dimanche d'octobre (1 h UTC). */
export function euDst(t: number) { const y = new Date(t).getUTCFullYear(); return t >= Date.UTC(y, 2, lastSunday(y, 2), 1) && t < Date.UTC(y, 9, lastSunday(y, 9), 1); }
/**
 * Ouverture d'une séance un jour donné (minuit UTC du jour) :
 *  utc = minuit UTC (aussi l'ouverture de l'Asie, Tokyo 9 h) ; eu = Londres 8 h ; us = Wall Street 9 h 30 (New York).
 * En hiver, Wall Street ouvre à 15 h 30 heure de Paris ; en été aussi (les deux pays changent d'heure), sauf 2-3 semaines par an.
 */
export function sessionOpen(s: Session, day: number): number | null {
  const wd = new Date(day).getUTCDay();
  if (s !== "utc" && (wd === 0 || wd === 6)) return null; // bourses fermées le week-end
  if (s === "utc") return day;
  if (s === "eu") return day + (euDst(day + 12 * 3_600_000) ? 7 : 8) * 3_600_000;
  return day + ((usDst(day + 18 * 3_600_000) ? 13 : 14) * 60 + 30) * 60_000;
}
/** Dernière ouverture de séance ≤ t (cherche jusqu'à 3 jours en arrière, pour passer le week-end). */
export function sessionStart(s: Session, t: number): number | null {
  const d0 = Math.floor(t / DAY) * DAY;
  for (let k = 0; k < 4; k++) { const o = sessionOpen(s, d0 - k * DAY); if (o != null && o <= t) return o; }
  return null;
}
export const SESSION_NAMES: Record<Session, string> = { utc: "minuit UTC (Asie)", eu: "ouverture de l'Europe", us: "ouverture de Wall Street" };

// ---------------------------------------------------------------------------------------------------
// Nettoyage des réglages (jamais de valeur absurde venant de la base ou de l'app)
// ---------------------------------------------------------------------------------------------------
export function sanitizeSetup(family: SetupFamily, raw: unknown): SetupParams | null {
  if (!raw || typeof raw !== "object") return null;
  const x = raw as Record<string, unknown>;
  switch (family) {
    case "range": return sanitizeRange(raw);
    case "orb": {
      const z = num(x.zoneMin, 15, 120), t = num(x.target, 0.5, 5), w = num(x.window, 1, 12);
      const s = x.session === "eu" || x.session === "us" ? x.session : "utc";
      return z && t && w ? { session: s, zoneMin: Math.round(z / 15) * 15, target: t, window: w, ...hrs(x) } : null;
    }
    case "vwap": {
      const d = num(x.dev, 0.5, 5), s = num(x.stopAtr, 0.5, 5), m = num(x.maxTrend, 0.2, 5);
      return d && s && m ? { dev: d, stopAtr: s, maxTrend: m, ...hrs(x) } : null;
    }
    case "squeeze": {
      const n = num(x.bbPeriod, 8, 60), k = num(x.bbK, 1, 3.5), l = num(x.lookback, 30, 300), p = num(x.pct, 0.02, 0.5), a = num(x.trailAtr, 1, 6);
      return n && k && l && p && a ? { bbPeriod: Math.round(n), bbK: k, lookback: Math.round(l), pct: p, trailAtr: a, ...hrs(x), ...exitParams(x as Record<string, unknown>) } : null;
    }
    case "volume": {
      const v = num(x.volMult, 1.2, 10), b = num(x.body, 0.2, 3), a = num(x.trailAtr, 1, 6);
      return v && b && a ? { volMult: v, body: b, trailAtr: a, ...hrs(x), ...exitParams(x as Record<string, unknown>) } : null;
    }
    case "funding": {
      const l = num(x.level, 0.000001, 0.001), s = num(x.stopAtr, 0.5, 5), h = num(x.hold, 2, 200);
      return l && s && h ? { level: l, stopAtr: s, hold: Math.round(h), ...(Number(x.run) === 1 ? { run: 1 as const } : {}) } : null;
    }
    case "fundrel": {
      const sp = num(x.spread, 0.000001, 0.001);
      return sp ? { spread: sp } : null;
    }
    case "desendettement": {
      const o = num(x.oiDrop, 0.005, 0.5), m = num(x.move, 0.5, 6);
      return o && m ? { oiDrop: o, move: m } : null;
    }
    case "rebond": {
      const d = num(x.drop, 1.5, 8), t = num(x.target, 0.2, 1.5), s = num(x.stopAtr, 0.5, 4), h = num(x.hold, 1, 24);
      if (!(d && t && s && h)) return null;
      const ds = Number(x.dropShort) > 0 ? num(x.dropShort, 1.5, 10) : null, vm = x.volMult == null ? null : num(x.volMult, 0, 10), kn = x.knife == null ? null : num(x.knife, 0, 10);
      return { drop: d, target: t, stopAtr: s, hold: Math.round(h), ...hrs(x), ...(ds ? { dropShort: ds } : {}), ...(Number(x.wick) === 1 ? { wick: 1 as const } : {}),
        ...(vm && vm >= 1 ? { volMult: vm } : {}), ...(x.tmode === "vwap" ? { tmode: "vwap" as const } : {}), ...(x.smode === "meche" ? { smode: "meche" as const } : {}), ...(kn && kn > 0 ? { knife: kn } : {}),
        ...(Number(x.fund) > 0 ? { fund: num(x.fund, 0.000005, 0.001)! } : {}) };
    }
    case "retournement": {
      const l = num(x.look, 4, 48), d = num(x.drop, 2, 12), r = num(x.reclaim, 0.25, 0.8), t = num(x.tgt, 0.5, 1.2), h = num(x.hold, 2, 72);
      if (!(l && d && r && t && h) || t <= r) return null;
      const vm = x.volMult == null ? null : num(x.volMult, 0, 10);
      return { look: Math.round(l), drop: d, reclaim: r, tgt: t, hold: Math.round(h), ...hrs(x), ...(vm && vm >= 1 ? { volMult: vm } : {}),
        ...(Number(x.fund) > 0 ? { fund: num(x.fund, 0.000005, 0.001)! } : {}), ...(Number(x.pause) === 1 ? { pause: 1 as const } : {}) };
    }
    case "arrondi": {
      const l = num(x.look, 20, 200), r = num(x.r2, 0.3, 0.99), d = num(x.depth, 1, 20), s = num(x.stopAtr, 0.5, 5), t = num(x.tgt, 0.2, 3), h = num(x.hold, 2, 200);
      return l && r && d && s && t && h ? { look: Math.round(l), r2: r, depth: d, stopAtr: s, tgt: t, hold: Math.round(h), ...hrs(x) } : null;
    }
    case "tasse": {
      const l = num(x.look, 20, 200), b = num(x.hb, 2, 30), r = num(x.r2, 0.3, 0.99), d = num(x.depth, 1, 20), t = num(x.tgt, 0.2, 3), h = num(x.hold, 2, 200);
      return l && b && r && d && t && h ? { look: Math.round(l), hb: Math.round(b), r2: r, depth: d, tgt: t, hold: Math.round(h), ...hrs(x) } : null;
    }
    case "bump": {
      const l = num(x.look, 20, 200), k = num(x.steep, 1.2, 10), d = num(x.depth, 1, 20), s = num(x.stopAtr, 0.5, 5), t = num(x.tgt, 0.2, 4), h = num(x.hold, 2, 200);
      return l && k && d && s && t && h ? { look: Math.round(l), steep: k, depth: d, stopAtr: s, tgt: t, hold: Math.round(h), ...hrs(x) } : null;
    }
  }
}

// ---------------------------------------------------------------------------------------------------
// Signaux (sur la dernière bougie CLÔTURÉE)
// ---------------------------------------------------------------------------------------------------
const noSig = (c: Candle[], reason: string): SetupSignal => { const l = c.at(-1); return { side: null, reason, price: l?.c ?? 0, atr: 0, stop: 0, candleTime: l?.t ?? 0, score: 0 }; };
const closeTime = (c: Candle[]) => c.at(-1)!.t + barMsOf(c);

/** VWAP de la séance (depuis minuit UTC) : prix moyen pondéré par le volume. */
export function sessionVwap(c: Candle[]): { vwap: number; bars: number } | null {
  const last = c.at(-1); if (!last) return null;
  const day = Math.floor(last.t / DAY) * DAY;
  let pv = 0, vv = 0, bars = 0;
  for (let i = c.length - 1; i >= 0 && c[i]!.t >= day; i--) {
    const x = c[i]!, w = x.v && x.v > 0 ? x.v : 1;
    pv += ((x.h + x.l + x.c) / 3) * w; vv += w; bars++;
  }
  return vv > 0 ? { vwap: pv / vv, bars } : null;
}

function orbSignal(c: Candle[], allowShort: boolean, P: OrbParams): SetupSignal {
  const last = c.at(-1)!, bar = barMsOf(c), now = closeTime(c);
  const S = sessionStart(P.session, last.t);
  if (S == null) return noSig(c, `ORB : pas de séance ${SESSION_NAMES[P.session]} (week-end)`);
  const zoneEnd = S + P.zoneMin * 60_000;
  if (P.zoneMin * 60_000 < bar || (P.zoneMin * 60_000) % bar) return noSig(c, "ORB : zone incompatible avec l'unité de temps");
  if (now <= zoneEnd) return noSig(c, `ORB : zone d'ouverture en formation (${SESSION_NAMES[P.session]})`);
  if (now > zoneEnd + P.window * 3_600_000) return noSig(c, `ORB : fenêtre de cassure passée (${SESSION_NAMES[P.session]})`);
  const zone = c.filter((x) => x.t >= S && x.t < zoneEnd);
  if (zone.length !== P.zoneMin * 60_000 / bar) return noSig(c, "ORB : zone d'ouverture incomplète");
  const hi = Math.max(...zone.map((x) => x.h)), lo = Math.min(...zone.map((x) => x.l)), width = hi - lo;
  const a = atr(c, STRATEGY.atrPeriod).at(-1)!;
  if (width < 0.3 * a || width / last.c < 0.001) return noSig(c, `ORB : zone trop étroite (${fmt(lo)} – ${fmt(hi)})`);
  if (width > 4 * a) return noSig(c, `ORB : zone trop large (${fmt(lo)} – ${fmt(hi)})`);
  const after = c.filter((x) => x.t >= zoneEnd && x.t < last.t);
  const fresh = (above: boolean) => after.every((x) => (above ? x.c <= hi : x.c >= lo)); // première cassure seulement
  const why = (d: string) => `ORB ${SESSION_NAMES[P.session]} : cassure ${d} de la zone ${P.zoneMin} min (${fmt(lo)} – ${fmt(hi)})`;
  if (last.c > hi && fresh(true)) return { side: "long", reason: why("haussière"), price: last.c, atr: a, stop: lo, target: last.c + P.target * width, candleTime: last.t, score: (last.c - hi) / width };
  if (allowShort && last.c < lo && fresh(false)) return { side: "short", reason: why("baissière"), price: last.c, atr: a, stop: hi, target: last.c - P.target * width, candleTime: last.t, score: (lo - last.c) / width };
  return noSig(c, `ORB : prix dans la zone d'ouverture (${fmt(lo)} – ${fmt(hi)})`);
}

function vwapSignal(c: Candle[], allowShort: boolean, P: VwapParams): SetupSignal {
  const last = c.at(-1)!, closes = c.map((x) => x.c);
  const a = atr(c, STRATEGY.atrPeriod).at(-1)!;
  const V = sessionVwap(c);
  if (!V || V.bars < 4) return noSig(c, "VWAP : séance trop jeune (attente de 4 bougies après minuit UTC)");
  const strength = Math.abs(ema(closes, STRATEGY.emaFast).at(-1)! - ema(closes, STRATEGY.emaSlow).at(-1)!) / a;
  if (strength > P.maxTrend) return noSig(c, `VWAP : marché en tendance (force ${strength.toFixed(1)} > ${P.maxTrend})`);
  const dev = (last.c - V.vwap) / a;
  if (dev <= -P.dev) return { side: "long", reason: `VWAP : prix ${Math.abs(dev).toFixed(1)} ATR sous le prix moyen du jour (${fmt(V.vwap)}), retour attendu`, price: last.c, atr: a, stop: last.c - P.stopAtr * a, target: V.vwap, candleTime: last.t, score: -dev };
  if (allowShort && dev >= P.dev) return { side: "short", reason: `VWAP : prix ${dev.toFixed(1)} ATR au-dessus du prix moyen du jour (${fmt(V.vwap)}), retour attendu`, price: last.c, atr: a, stop: last.c + P.stopAtr * a, target: V.vwap, candleTime: last.t, score: dev };
  return noSig(c, `VWAP : prix proche du prix moyen du jour (${fmt(V.vwap)}, écart ${dev.toFixed(1)} ATR)`);
}

/** Largeur des bandes de Bollinger (en % du milieu) sur les `n` dernières bougies. */
function bandwidths(closes: number[], P: SqueezeParams, n: number): number[] {
  const out: number[] = [];
  for (let i = closes.length - n; i < closes.length; i++) {
    if (i < P.bbPeriod) continue;
    const b = bollinger(closes.slice(i + 1 - P.bbPeriod, i + 1), P.bbPeriod, P.bbK);
    out.push((b.up - b.lo) / b.mid);
  }
  return out;
}

function squeezeSignal(c: Candle[], allowShort: boolean, P: SqueezeParams): SetupSignal {
  const last = c.at(-1)!, closes = c.map((x) => x.c);
  if (c.length < P.lookback + P.bbPeriod + 2) return noSig(c, "compression : historique insuffisant");
  const a = atr(c, STRATEGY.atrPeriod).at(-1)!;
  const bw = bandwidths(closes.slice(0, -1), P, P.lookback); // compression jugée AVANT la bougie de cassure
  const prev = bw.at(-1)!, rank = bw.filter((x) => x <= prev).length / bw.length;
  if (rank > P.pct) return noSig(c, `compression : bandes pas assez resserrées (${Math.round(rank * 100)} % des cas, seuil ${Math.round(P.pct * 100)} %)`);
  const b = bollinger(closes, P.bbPeriod, P.bbK);
  const dist = (side: Side) => Math.max(a, Math.abs(last.c - b.mid)) * (side === "long" ? 1 : -1);
  if (last.c > b.up) return { side: "long", reason: `compression des bandes puis cassure haussière (${fmt(b.up)})`, price: last.c, atr: a, stop: last.c - dist("long"), candleTime: last.t, score: (last.c - b.up) / a };
  if (allowShort && last.c < b.lo) return { side: "short", reason: `compression des bandes puis cassure baissière (${fmt(b.lo)})`, price: last.c, atr: a, stop: last.c - dist("short"), candleTime: last.t, score: (b.lo - last.c) / a };
  return noSig(c, `compression en cours, pas encore de cassure (${fmt(b.lo)} – ${fmt(b.up)})`);
}

function volumeSignal(c: Candle[], allowShort: boolean, P: VolumeParams): SetupSignal {
  const last = c.at(-1)!;
  const prev = c.slice(-21, -1).map((x) => x.v ?? 0);
  if (!last.v || prev.some((v) => !(v > 0))) return noSig(c, "volume : données de volume indisponibles");
  const avg = prev.reduce((s, v) => s + v, 0) / prev.length, ratio = last.v / avg;
  const a = atr(c, STRATEGY.atrPeriod).at(-1)!, body = Math.abs(last.c - last.o), range = Math.max(last.h - last.l, 1e-12);
  if (ratio < P.volMult) return noSig(c, `volume normal (×${ratio.toFixed(1)}, seuil ×${P.volMult})`);
  if (body < P.body * a) return noSig(c, `volume ×${ratio.toFixed(1)} mais bougie trop petite`);
  const clamp = (d: number) => Math.min(3 * a, Math.max(0.5 * a, d));
  if (last.c > last.o && (last.h - last.c) / range <= 0.3)
    return { side: "long", reason: `explosion du volume (×${ratio.toFixed(1)}) avec une forte bougie haussière`, price: last.c, atr: a, stop: last.c - clamp(last.c - last.l), candleTime: last.t, score: ratio };
  if (allowShort && last.c < last.o && (last.c - last.l) / range <= 0.3)
    return { side: "short", reason: `explosion du volume (×${ratio.toFixed(1)}) avec une forte bougie baissière`, price: last.c, atr: a, stop: last.c + clamp(last.h - last.c), candleTime: last.t, score: ratio };
  return noSig(c, `volume ×${ratio.toFixed(1)} mais clôture indécise`);
}

/** Financement moyen sur les 8 dernières heures connues à l'instant t. */
export function fundingAt(f: { t: number; r: number }[] | undefined, t: number): number | null {
  if (!f?.length) return null;
  let hi = f.length - 1; while (hi >= 0 && f[hi]!.t > t) hi--;
  if (hi < 7 || t - f[hi]!.t > 3 * 3_600_000) return null;
  let s = 0; for (let k = hi - 7; k <= hi; k++) s += f[k]!.r;
  return s / 8;
}

function fundingSignal(c: Candle[], allowShort: boolean, P: FundingParams, extra?: Extra): SetupSignal {
  const last = c.at(-1)!, closes = c.map((x) => x.c);
  const f = fundingAt(extra?.funding, closeTime(c));
  if (f == null) return noSig(c, "funding : données de financement indisponibles");
  const a = atr(c, STRATEGY.atrPeriod).at(-1)!, m20 = ema(closes, 20).at(-1)!;
  const yearly = (f * 24 * 365 * 100).toFixed(0);
  if (allowShort && f >= P.level && last.c < m20)
    return { side: "short", reason: `funding extrême (${yearly} %/an) : la foule est massivement à l'achat, le prix commence à céder`, price: last.c, atr: a, stop: last.c + P.stopAtr * a, target: last.c - 2 * P.stopAtr * a, candleTime: last.t, score: f / P.level };
  if (f <= -P.level && last.c > m20)
    return { side: "long", reason: `funding extrême (${yearly} %/an) : la foule est massivement à la vente, le prix commence à remonter`, price: last.c, atr: a, stop: last.c - P.stopAtr * a, target: last.c + 2 * P.stopAtr * a, candleTime: last.t, score: -f / P.level };
  return noSig(c, `funding normal (${yearly} %/an)`);
}

/** 15/12 (pivot P1) : désendettement, voir DesendParams. Aucune donnée future : la mesure de l'heure h est faite pendant l'heure h. */
function desendSignal(c: Candle[], allowShort: boolean, P: DesendParams, extra?: Extra): SetupSignal {
  if (barMsOf(c) !== 3_600_000) return noSig(c, "désendettement : bougies d'1 h seulement");
  const last = c.at(-1)!, prev = c.at(-2)!, h = last.t;
  const now = oiAt(extra?.oi, h), before = oiAt(extra?.oi, h - 3_600_000);
  if (!now || !before) return noSig(c, "désendettement : mesure de l'intérêt ouvert absente (h ou h−1)");
  const dOi = now.oi / before.oi - 1, dPx = now.px - before.px, a = atr(c, STRATEGY.atrPeriod).at(-1)!;
  if (!(a > 0)) return noSig(c, "désendettement : ATR indisponible");
  const pct = (dOi * 100).toFixed(1), moved = (Math.abs(dPx) / a).toFixed(1);
  if (dOi > -P.oiDrop) return noSig(c, `désendettement : intérêt ouvert ${pct} % en 1 h, pas de purge`);
  if (Math.abs(dPx) < P.move * a) return noSig(c, `désendettement : intérêt ouvert ${pct} % mais prix ${moved} ATR seulement`);
  const score = -dOi / P.oiDrop;
  if (dPx < 0) return { side: "long", reason: `désendettement : intérêt ouvert ${pct} % en 1 h et chute de ${moved} ATR (liquidations des acheteurs à levier), pari sur une reprise partielle`,
    price: last.c, atr: a, stop: Math.min(last.l, prev.l) - DESEND.stopAtr * a, target: last.c + DESEND.tgt * Math.abs(dPx), candleTime: last.t, score };
  if (!allowShort) return noSig(c, "désendettement : hausse purgée, pas de short ici");
  return { side: "short", reason: `désendettement : intérêt ouvert ${pct} % en 1 h et envolée de ${moved} ATR (liquidations des vendeurs à levier), pari sur un repli partiel`,
    price: last.c, atr: a, stop: Math.max(last.h, prev.h) + DESEND.stopAtr * a, target: last.c - DESEND.tgt * Math.abs(dPx), candleTime: last.t, score };
}

/** 15/12 (pivot P2) : funding relatif, voir fundrel.ts. À la clôture des bougies de 0 h, 8 h et 16 h UTC seulement. */
function fundrelSignal(c: Candle[], allowShort: boolean, P: FundrelParams, extra?: Extra): SetupSignal {
  if (barMsOf(c) !== 3_600_000) return noSig(c, "funding relatif : bougies d'1 h seulement");
  const t = closeTime(c);
  if (t % FUNDREL.everyMs !== 0) return noSig(c, "funding relatif : jugé à 0 h, 8 h et 16 h UTC seulement");
  const b = basketAt(extra?.fundBasket, t);
  if (!b) return noSig(c, "funding relatif : funding du panier indisponible (moins de 5 marchés ou données en retard)");
  const last = c.at(-1)!, e = b.f72 - b.med72, a = atr(c, STRATEGY.atrPeriod).at(-1)!, m = ema(c.map((x) => x.c), FUNDREL.ema).at(-1)!;
  const yr = (x: number) => (x * 24 * 365 * 100).toFixed(0);
  const txt = `funding 72 h ${yr(b.f72)} %/an contre ${yr(b.med72)} %/an pour la médiane du panier (${b.n} marchés)`;
  if (e >= P.spread && last.c < m) {
    if (!allowShort) return noSig(c, `funding relatif : ${txt}, pas de short ici`);
    return { side: "short", reason: `funding relatif : ${txt}, trop d'acheteurs à levier et le prix passe sous sa moyenne`, price: last.c, atr: a, stop: last.c + FUNDREL.stopAtr * a, candleTime: last.t, score: e / P.spread };
  }
  if (e <= -P.spread && last.c > m)
    return { side: "long", reason: `funding relatif : ${txt}, trop de vendeurs à levier et le prix passe au-dessus de sa moyenne`, price: last.c, atr: a, stop: last.c - FUNDREL.stopAtr * a, candleTime: last.t, score: -e / P.spread };
  return noSig(c, `funding relatif : ${txt}, pas d'écart exploitable`);
}

/**
 * Rebond après excès : la dernière bougie clôturée a bougé de plus de `drop` fois l'ATR HABITUEL (mesuré avant elle).
 * On parie sur un retour partiel (`target` × la taille de la bougie), stop `stopAtr` ATR, sortie après `hold` bougies.
 * Base : à 15 min, les prix crypto ont tendance à revenir en arrière (effet faible, utile seulement sur les gros excès).
 */
function rebondSignal(c: Candle[], allowShort: boolean, P: RebondParams, extra?: Extra): SetupSignal {
  const last = c.at(-1)!, before = c.slice(0, -1), a0 = atr(before, STRATEGY.atrPeriod).at(-1)!;
  if (!(a0 > 0)) return noSig(c, "rebond : volatilité habituelle inconnue");
  const move = last.c - last.o, size = Math.abs(move) / a0, long = move < 0;
  if (!long && !allowShort) return noSig(c, size >= P.drop ? `rebond : envolée anormale (${size.toFixed(1)} ATR), le spot n'achète que les chutes` : `rebond : bougie normale (${size.toFixed(1)} ATR)`);
  const need = long ? P.drop : P.dropShort || P.drop; // 0 = pas de seuil séparé
  if (size < need) return noSig(c, `rebond : bougie normale (${size.toFixed(1)} ATR, excès à partir de ${need})`);
  const range = last.h - last.l;
  if (P.wick && range > 0) { // mèche de capitulation : le prix est revenu d'au moins 30 % de la bougie depuis l'extrême
    const w = long ? (Math.min(last.o, last.c) - last.l) / range : (last.h - Math.max(last.o, last.c)) / range;
    if (w < 0.3) return noSig(c, `rebond : pas de mèche de capitulation (${Math.round(w * 100)} % < 30 %)`);
  }
  if (P.volMult) {
    const prev = before.slice(-20), avg = prev.reduce((t, x) => t + (x.v ?? 0), 0) / Math.max(1, prev.length), lv = last.v ?? 0;
    if (!(avg > 0) || lv < P.volMult * avg) return noSig(c, `rebond : volume ordinaire (×${avg > 0 ? (lv / avg).toFixed(1) : "?"}, seuil ×${P.volMult})`);
  }
  if (P.knife) { // anti-couteau : tendance de fond mesurée AVANT la bougie d'excès
    const cl = before.map((x) => x.c), force = (ema(cl, STRATEGY.emaFast).at(-1)! - ema(cl, STRATEGY.emaSlow).at(-1)!) / a0;
    if (long ? force < -P.knife : force > P.knife) return noSig(c, `rebond : vraie tendance ${long ? "baissière" : "haussière"} (force ${Math.abs(force).toFixed(1)} > ${P.knife}), pas de rebond contre elle`);
  }
  if (P.fund) { // 29/11 : rebond + funding — la foule à levier du mauvais côté vient d'être liquidée (mesuré AVANT la bougie d'excès)
    const f = fundingAt(extra?.funding, last.t);
    if (f == null) return noSig(c, "rebond : funding indisponible");
    if (long ? f < P.fund : f > -P.fund) return noSig(c, `rebond : funding ${(f * 24 * 365 * 100).toFixed(0)} %/an, la foule n'était pas ${long ? "massivement à l'achat" : "massivement à la vente"}`);
  }
  let target = last.c - move * P.target;
  if (P.tmode === "vwap") {
    const V = sessionVwap(c);
    if (!V || (long ? V.vwap <= last.c : V.vwap >= last.c)) return noSig(c, "rebond : prix déjà du bon côté du prix moyen du jour, pas d'objectif VWAP");
    target = V.vwap;
  }
  const stop = P.smode === "meche" ? (long ? last.l - 0.25 * a0 : last.h + 0.25 * a0) : long ? last.c - P.stopAtr * a0 : last.c + P.stopAtr * a0;
  if (long ? !(stop < last.c) : !(stop > last.c)) return noSig(c, "rebond : stop incohérent");
  const what = long ? "chute" : "envolée";
  return { side: long ? "long" : "short", reason: `rebond : ${what} anormale (${size.toFixed(1)} fois la bougie habituelle), retour ${P.tmode === "vwap" ? "vers le prix moyen du jour" : "partiel"} attendu`,
    price: last.c, atr: a0, stop, target, candleTime: last.t, score: size / need };
}

function retournementSignal(c: Candle[], allowShort: boolean, P: RetournementParams, extra?: Extra): SetupSignal {
  const n = c.length, last = c[n - 1]!, prev = c[n - 2]!, start = n - 1 - (P.pause ? 2 * P.look : P.look);
  if (start < STRATEGY.atrPeriod + 2) return noSig(c, "retournement : historique insuffisant");
  const a0 = atr(c.slice(0, start), STRATEGY.atrPeriod).at(-1)!; // volatilité habituelle, mesurée AVANT le mouvement
  if (!(a0 > 0)) return noSig(c, "retournement : volatilité habituelle inconnue");
  let best = "";
  for (const long of allowShort ? [true, false] : [true]) {
    // extrême du V (creux pour un long, sommet pour un short) parmi les bougies de la fenêtre, la bougie qui confirme exclue
    let iX = start; for (let i = start; i < n - 1; i++) if (long ? c[i]!.l < c[iX]!.l : c[i]!.h > c[iX]!.h) iX = i;
    if (iX === start) continue; // pas de mouvement avant l'extrême
    const h0 = Math.max(start, iX - P.look); // la chute elle-même reste rapide : au plus `look` bougies
    if (iX === h0) continue;
    let iH = h0; for (let i = h0; i < iX; i++) if (long ? c[i]!.h > c[iH]!.h : c[i]!.l < c[iH]!.l) iH = i;
    const X = long ? c[iX]!.l : c[iX]!.h, H = long ? c[iH]!.h : c[iH]!.l, leg = Math.abs(H - X), size = leg / a0;
    if (size < P.drop) { best ||= `retournement : pas de ${long ? "chute" : "envolée"} rapide (${size.toFixed(1)} ATR, seuil ${P.drop})`; continue; }
    if (!P.pause && n - 1 - iX > Math.max(2, Math.floor(P.look / 2))) { best = `retournement : ${long ? "creux" : "sommet"} trop ancien, pause au fond (pas un V)`; continue; }
    const level = long ? X + P.reclaim * leg : X - P.reclaim * leg;
    const over = (v: number) => (long ? v >= level : v <= level);
    if (!over(last.c)) { best = `retournement : ${long ? "creux" : "sommet"} de ${size.toFixed(1)} ATR, reprise pas encore confirmée (${Math.round(P.reclaim * 100)} % du mouvement)`; continue; }
    let first = !over(prev.c); for (let i = iX; i < n - 1 && first; i++) if (over(c[i]!.c)) first = false;
    if (!first) { best = "retournement : reprise déjà confirmée plus tôt (on n'entre qu'au premier passage)"; continue; }
    if (P.volMult) {
      const base = c.slice(Math.max(0, start - 20), start), avg = base.reduce((t, x) => t + (x.v ?? 0), 0) / Math.max(1, base.length);
      const pk = Math.max(...c.slice(Math.max(start, iX - 1), Math.min(n, iX + 2)).map((x) => x.v ?? 0));
      if (!(avg > 0) || pk < P.volMult * avg) { best = `retournement : pas de pic de volume au ${long ? "creux" : "sommet"} (×${avg > 0 ? (pk / avg).toFixed(1) : "?"}, seuil ×${P.volMult})`; continue; }
    }
    if (P.fund) {
      const f = fundingAt(extra?.funding, c[iX]!.t);
      if (f == null) { best = "retournement : funding indisponible"; continue; }
      if (long ? f < P.fund : f > -P.fund) { best = `retournement : funding ${(f * 24 * 365 * 100).toFixed(0)} %/an, pas de foule ${long ? "acheteuse" : "vendeuse"} piégée`; continue; }
    }
    const stop = long ? X - 0.25 * a0 : X + 0.25 * a0, target = long ? X + P.tgt * leg : X - P.tgt * leg;
    if (long ? !(stop < last.c && target > last.c) : !(stop > last.c && target < last.c)) { best = "retournement : stop ou objectif incohérent"; continue; }
    return { side: long ? "long" : "short", reason: `retournement en V : ${long ? "chute" : "envolée"} de ${size.toFixed(1)} ATR puis reprise de ${Math.round(P.reclaim * 100)} % confirmée, objectif ${long ? "vers le sommet d'avant la chute" : "vers le creux d'avant l'envolée"}`,
      price: last.c, atr: a0, stop, target, candleTime: last.t, score: size / P.drop };
  }
  return noSig(c, best || "retournement : rien");
}

/** Parabole des moindres carrés y = a·x² + b·x + c (x de 0 à 1) et sa qualité R². */
export function quadFit(ys: number[]): { a: number; b: number; c: number; r2: number } {
  const n = ys.length; let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
  for (let i = 0; i < n; i++) { const x = n > 1 ? i / (n - 1) : 0, y = ys[i]!; s0++; s1 += x; s2 += x * x; s3 += x ** 3; s4 += x ** 4; t0 += y; t1 += x * y; t2 += x * x * y; }
  // système 3×3 (règle de Cramer)
  const det3 = (m: number[]) => m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) - m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) + m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!);
  const M = [s4, s3, s2, s3, s2, s1, s2, s1, s0], D = det3(M);
  if (!(Math.abs(D) > 1e-12)) return { a: 0, b: 0, c: 0, r2: 0 };
  const a = det3([t2, s3, s2, t1, s2, s1, t0, s1, s0]) / D, b = det3([s4, t2, s2, s3, t1, s1, s2, t0, s0]) / D, c = det3([s4, s3, t2, s3, s2, t1, s2, s1, t0]) / D;
  const mean = t0 / n; let ss = 0, sr = 0;
  for (let i = 0; i < n; i++) { const x = n > 1 ? i / (n - 1) : 0, y = ys[i]!, f = a * x * x + b * x + c; ss += (y - mean) ** 2; sr += (y - f) ** 2; }
  return { a, b, c, r2: ss > 0 ? 1 - sr / ss : 0 };
}
/** Droite des moindres carrés y = m·i + q (i = rang de la bougie). */
export function linFit(ys: number[]): { m: number; q: number } {
  const n = ys.length, mx = (n - 1) / 2, my = ys.reduce((t, y) => t + y, 0) / Math.max(1, n);
  let sxy = 0, sxx = 0; for (let i = 0; i < n; i++) { sxy += (i - mx) * (ys[i]! - my); sxx += (i - mx) ** 2; }
  const m = sxx > 0 ? sxy / sxx : 0; return { m, q: my - m * mx };
}
/** Vue « fond » d'une série : pour un short, les prix sont retournés (un sommet devient un creux), d = +1 ou −1. */
function view(c: Candle[], long: boolean) {
  const d = long ? 1 : -1;
  return { d, H: (i: number) => (long ? c[i]!.h : -c[i]!.l), L: (i: number) => (long ? c[i]!.l : -c[i]!.h), C: (i: number) => d * c[i]!.c };
}
const atrBefore = (c: Candle[], start: number) => (start > STRATEGY.atrPeriod + 1 ? atr(c.slice(0, start), STRATEGY.atrPeriod).at(-1)! : NaN);
const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a) }, (_, k) => a + k);

function arrondiSignal(c: Candle[], allowShort: boolean, P: ArrondiParams): SetupSignal {
  const n = c.length, s0 = n - 1 - P.look, a0 = atrBefore(c, s0), last = c[n - 1]!;
  if (!(a0 > 0)) return noSig(c, "arrondi : historique insuffisant");
  let why = "";
  for (const long of allowShort ? [true, false] : [true]) {
    const V = view(c, long), idx = range(s0, n - 1), f = quadFit(idx.map(V.C)), xv = f.a > 0 ? -f.b / (2 * f.a) : -1, edge = Math.max(2, Math.ceil(P.look * 0.15));
    if (!(f.a > 0) || xv < 0.3 || xv > 0.7) { why ||= `arrondi : pas de ${long ? "fond" : "sommet"} arrondi`; continue; }
    if (f.r2 < P.r2) { why = `arrondi : forme trop irrégulière (R² ${f.r2.toFixed(2)} < ${P.r2})`; continue; }
    const rim = Math.max(...range(s0, s0 + edge).map(V.H)), low = Math.min(...idx.map(V.L)), depth = rim - low;
    if (depth < P.depth * a0) { why = `arrondi : ${long ? "fond" : "sommet"} trop peu profond (${(depth / a0).toFixed(1)} ATR < ${P.depth})`; continue; }
    if (!(V.C(n - 1) > rim)) { why = `arrondi : ${long ? "fond" : "sommet"} arrondi en place (R² ${f.r2.toFixed(2)}), cassure du bord pas encore faite`; continue; }
    if (range(s0 + edge, n - 1).some((i) => V.C(i) > rim)) { why = "arrondi : bord déjà cassé plus tôt (on n'entre qu'à la première cassure)"; continue; }
    const px = last.c, stop = px - V.d * P.stopAtr * a0, target = V.d * (rim + P.tgt * depth);
    if (!(V.d * target > V.C(n - 1))) { why = "arrondi : cassure déjà au-delà de l'objectif"; continue; } // 30/11 (relecture) : jamais d'objectif du mauvais côté
    return { side: long ? "long" : "short", reason: `${long ? "fond" : "sommet"} arrondi sur ${P.look} bougies (R² ${f.r2.toFixed(2)}, ${(depth / a0).toFixed(1)} ATR) : cassure du bord ${long ? "gauche" : "gauche, vers le bas"}`,
      price: px, atr: a0, stop, target, candleTime: last.t, score: f.r2 * depth / (P.depth * a0) };
  }
  return noSig(c, why || "arrondi : rien");
}

function tasseSignal(c: Candle[], allowShort: boolean, P: TasseParams): SetupSignal {
  const n = c.length, s0 = n - 1 - P.hb - P.look, e0 = n - 1 - P.hb, a0 = atrBefore(c, s0), last = c[n - 1]!;
  if (!(a0 > 0)) return noSig(c, "tasse : historique insuffisant");
  let why = "";
  for (const long of allowShort ? [true, false] : [true]) {
    const V = view(c, long), cup = range(s0, e0), handle = range(e0, n - 1), f = quadFit(cup.map(V.C)), xv = f.a > 0 ? -f.b / (2 * f.a) : -1, edge = Math.max(2, Math.ceil(P.look * 0.2));
    if (!(f.a > 0) || xv < 0.25 || xv > 0.75 || f.r2 < P.r2) { why ||= `tasse : pas de tasse ${long ? "" : "renversée "}(R² ${f.r2.toFixed(2)})`; continue; }
    const L = Math.max(...range(s0, s0 + edge).map(V.H)), R = Math.max(...range(e0 - edge, e0).map(V.H)), low = Math.min(...cup.map(V.L));
    const rim = Math.max(L, R), depth = Math.min(L, R) - low;
    if (depth < P.depth * a0) { why = `tasse : trop peu profonde (${(depth / a0).toFixed(1)} ATR < ${P.depth})`; continue; }
    if (Math.abs(L - R) > 0.3 * depth) { why = "tasse : bords trop différents"; continue; }
    const hl = Math.min(...handle.map(V.L)), hh = Math.max(...handle.map(V.H)), level = Math.max(rim, hh);
    if (hl < low + 0.5 * depth) { why = "tasse : anse trop profonde (plus de la moitié de la tasse)"; continue; }
    if (hl > rim - 0.1 * depth) { why = "tasse : pas encore d'anse (petit repli sous le bord)"; continue; }
    if (hh > rim + 0.1 * depth) { why = "tasse : l'anse dépasse déjà le bord"; continue; }
    // 30/11 (relecture) : première cassure seulement — une clôture de l'anse au-dessus du bord = cassure déjà faite
    // (avant : comparée au plus haut de l'anse, qui contient la bougie de cassure elle-même → signal répété bougie après bougie)
    if (handle.some((i) => V.C(i) > rim)) { why = "tasse : bord déjà cassé plus tôt (on n'entre qu'à la première cassure)"; continue; }
    if (!(V.C(n - 1) > level)) { why = `tasse avec anse en place (${(depth / a0).toFixed(1)} ATR), cassure du bord pas encore faite`; continue; }
    const stop = V.d * (hl - 0.25 * a0), target = V.d * (level + P.tgt * depth);
    if (long ? !(stop < last.c && target > last.c) : !(stop > last.c && target < last.c)) { why = "tasse : cassure déjà au-delà de l'objectif, ou stop incohérent"; continue; }
    return { side: long ? "long" : "short", reason: `tasse ${long ? "" : "renversée "}avec anse (${P.look} + ${P.hb} bougies, ${(depth / a0).toFixed(1)} ATR) : cassure du bord`,
      price: last.c, atr: a0, stop, target, candleTime: last.t, score: f.r2 * depth / (P.depth * a0) };
  }
  return noSig(c, why || "tasse : rien");
}

function bumpSignal(c: Candle[], allowShort: boolean, P: BumpParams): SetupSignal {
  const n = c.length, s0 = n - 1 - P.look, mid = s0 + Math.floor(P.look / 2), a0 = atrBefore(c, s0), last = c[n - 1]!;
  if (!(a0 > 0)) return noSig(c, "bump : historique insuffisant");
  let why = "";
  for (const long of allowShort ? [true, false] : [true]) {
    const V = view(c, long), lead = linFit(range(s0, mid).map(V.C)), line = (i: number) => lead.q + lead.m * (i - s0);
    if (!(lead.m < 0)) { why ||= `bump : pas de ${long ? "baisse" : "hausse"} douce au départ`; continue; }
    let iX = mid; for (let i = mid; i < n - 1; i++) if (V.L(i) < V.L(iX)) iX = i;
    if (iX - mid < 2) { why = "bump : pas de bosse"; continue; }
    const bump = linFit(range(mid, iX + 1).map(V.C));
    if (!(bump.m <= P.steep * lead.m)) { why = `bump : la chute n'accélère pas assez (${(bump.m / lead.m).toFixed(1)} fois, seuil ${P.steep})`; continue; }
    const hgt = line(iX) - V.L(iX);
    if (hgt < P.depth * a0) { why = `bump : bosse trop petite (${(hgt / a0).toFixed(1)} ATR < ${P.depth})`; continue; }
    if (!(V.C(n - 1) > line(n - 1))) { why = `bump : bosse de ${(hgt / a0).toFixed(1)} ATR, le prix n'a pas encore repassé la droite de départ`; continue; }
    if (range(iX, n - 1).some((i) => V.C(i) > line(i))) { why = "bump : droite déjà repassée plus tôt (on n'entre qu'au premier passage)"; continue; }
    const stop = last.c - V.d * P.stopAtr * a0, target = last.c + V.d * P.tgt * hgt;
    return { side: long ? "long" : "short", reason: `bump-and-run : ${long ? "chute" : "envolée"} ${(bump.m / lead.m).toFixed(1)} fois plus raide que la tendance de départ (${(hgt / a0).toFixed(1)} ATR), le prix repasse la droite : départ de la « course »`,
      price: last.c, atr: a0, stop, target, candleTime: last.t, score: hgt / (P.depth * a0) };
  }
  return noSig(c, why || "bump : rien");
}

/** Signal d'une famille, avec les filtres communs (volatilité extrême, heures creuses). */
export function setupSignal(family: SetupFamily, c: Candle[], allowShort: boolean, P: SetupParams, extra?: Extra, venue: "spot" | "perps" = allowShort ? "perps" : "spot"): SetupSignal {
  const last = c.at(-1);
  if (!last || c.length < STRATEGY.emaSlow + 5) return noSig(c, `historique insuffisant (${c.length} bougies)`);
  if (family === "range") return rangeSignal(c, allowShort, P as RangeParams);
  const a = atr(c, STRATEGY.atrPeriod).at(-1)!, T = tfOf(c);
  if (a / last.c > T.maxAtrPct && family !== "rebond" && family !== "retournement" && family !== "desendettement") return noSig(c, `marché trop agité (ATR ${((a / last.c) * 100).toFixed(2)} %)`);
  if (a / last.c < T.minAtrPct / 4) return noSig(c, `marché quasi immobile (ATR ${((a / last.c) * 100).toFixed(2)} %)`);
  if ((P as { hours?: string }).hours === "actives" && !activeHour(closeTime(c))) return noSig(c, "heures creuses (nuit ou week-end) : pas d'entrée");
  if (venue === "perps") { // 30/11 calendrier des familles (voir SESSION_RULES)
    const t = closeTime(c);
    if (SESSION_RULES.weekendOff.includes(family) && isWeekendUtc(t)) return noSig(c, `${FAMILY_NAMES[family] ?? family} : pas d'entrée le week-end (marché trop vide pour suivre un élan)`);
    const off = SESSION_RULES.usOpenOffMin[family], o = off ? sessionOpen("us", Math.floor(t / DAY) * DAY) : null;
    if (off && o != null && t >= o && t < o + off * 60_000) return noSig(c, `${FAMILY_NAMES[family] ?? family} : pas d'entrée dans la 1re heure après l'ouverture de Wall Street`);
  }
  switch (family) {
    case "orb": return orbSignal(c, allowShort, P as OrbParams);
    case "vwap": return vwapSignal(c, allowShort, P as VwapParams);
    case "squeeze": return squeezeSignal(c, allowShort, P as SqueezeParams);
    case "volume": return volumeSignal(c, allowShort, P as VolumeParams);
    case "funding": return fundingSignal(c, allowShort, P as FundingParams, extra);
    case "rebond": return rebondSignal(c, allowShort, P as RebondParams, extra);
    case "retournement": return retournementSignal(c, allowShort, P as RetournementParams, extra);
    case "arrondi": return arrondiSignal(c, allowShort, P as ArrondiParams);
    case "tasse": return tasseSignal(c, allowShort, P as TasseParams);
    case "bump": return bumpSignal(c, allowShort, P as BumpParams);
    case "desendettement": return desendSignal(c, allowShort, P as DesendParams, extra);
    case "fundrel": return fundrelSignal(c, allowShort, P as FundrelParams, extra);
  }
}

/**
 * Sortie d'une position « à objectif », jugée à la clôture de chaque bougie (le stop et l'objectif sont aussi
 * surveillés chaque minute avec le prix en direct). Renvoie la raison, ou null pour garder la position.
 */
export function setupExit(family: SetupFamily, c: Candle[], side: Side, P: SetupParams, heldBars: number, openedAt: number): string | null {
  const bar = barMsOf(c);
  switch (family) {
    case "range": return rangeExit(c, side, P as RangeParams, heldBars);
    case "orb": return heldBars * bar >= (P as OrbParams).window * 2 * 3_600_000 ? "orb_temps" : null;
    case "vwap": {
      const V = sessionVwap(c), last = c.at(-1)!;
      if (Math.floor(last.t / DAY) !== Math.floor(openedAt / DAY)) return "vwap_temps"; // nouvelle journée : nouveau VWAP
      if (V && (side === "long" ? last.c >= V.vwap : last.c <= V.vwap)) return "vwap_atteint";
      return null;
    }
    case "funding": return heldBars >= (P as FundingParams).hold ? "funding_temps" : null;
    case "rebond": return heldBars >= (P as RebondParams).hold ? "rebond_temps" : null;
    case "retournement": return heldBars >= (P as RetournementParams).hold ? "retournement_temps" : null;
    case "arrondi": case "tasse": case "bump": return heldBars >= (P as { hold: number }).hold ? `${family}_temps` : null;
    case "desendettement": return heldBars >= DESEND.hold ? "desendettement_temps" : null;
    case "fundrel": return heldBars >= FUNDREL.hold ? "fundrel_temps" : null;
    default: return null; // familles suiveuses : gérées comme la tendance
  }
}

/**
 * PROLONGER AU LIEU DE SORTIR-RENTRER (28/11) : quand la durée maximale d'une stratégie est atteinte mais que son signal
 * d'entrée est toujours valable dans le même sens, on garde la position (nouveau stop / objectif du signal, compteur remis
 * à zéro) au lieu de payer une sortie puis une entrée identique. Même règle en réel et en backtest.
 */
export function extendOnTime(reason: string | null, family: SetupFamily, c: Candle[], side: Side, allowShort: boolean, P: SetupParams, extra?: Extra): SetupSignal | null {
  if (!reason || !reason.endsWith("_temps")) return null;
  const sig = setupSignal(family, c, allowShort, P, extra);
  return sig.side === side ? sig : null;
}

/** Réglages de stop suiveur (pour trailStop) d'une famille suiveuse. */
export const trailParams = (P: SetupParams): Params => { const q = P as SqueezeParams; return { breakout: 0, trailAtr: q.trailAtr ?? 3, minTrend: 0, ...(q.tight ? { tight: 1 as const, ...(q.tr ? { tr: q.tr } : {}), ...(q.tm ? { tm: q.tm } : {}) } : {}) }; };

// ---------------------------------------------------------------------------------------------------
// Backtest générique : mêmes signaux et mêmes sorties que les bots réels, frais, portage, prise partielle,
// pause après perte, filtre de marché et taille selon la volatilité compris.
// ---------------------------------------------------------------------------------------------------
/**
 * « ÇA VAUT LES FRAIS » (28/11) : mouvement visé par un signal à objectif (ORB, VWAP, rebond), en fraction du prix.
 * Le bot 1 refuse une entrée dont l'objectif est à moins de EDGE.mult fois le coût aller-retour du token.
 * Les stratégies à stop suiveur n'ont pas d'objectif (leurs gains courent) : pas concernées.
 */
export const EDGE = { mult: 4 };
export const expectedMove = (sig: { price: number; target?: number }) => sig.target == null ? Infinity : sig.price > 0 ? Math.abs(sig.target - sig.price) / sig.price : 0;
/**
 * 20/12 (D-I, voté par les quatre) : l'objectif est posé chez Hyperliquid en ordre limite faiseur « réduire seulement »
 * (syncTarget, perpsHl.ts). Au rejeu, il n'est compté EXÉCUTÉ au tarif faiseur que si le prix TRAVERSE l'objectif d'au moins
 * crossPct (au simple contact, il reste une file d'attente devant soi) ; sinon le bot sort au passage suivant au marché, frais
 * preneur (comme avant). share = part du coût d'une sortie faiseur dans le coût preneur du chercheur (0,015 % sur 0,07 %, frais +
 * glissement) : elle suit donc les frais du marché et les frais ×2 du papier. Le stop reste un ordre déclenché, jamais faiseur.
 */
export const MAKER_TP = { share: 0.00015 / 0.0007, crossPct: 0.0005 };
export function objectiveFill(side: Side, c: Candle, target: number, makerTp: boolean): { exit: number; maker: boolean } | null {
  const long = side === "long";
  if (!(long ? c.h >= target : c.l <= target)) return null;
  const maker = makerTp && (long ? c.h >= target * (1 + MAKER_TP.crossPct) : c.l <= target * (1 - MAKER_TP.crossPct));
  return { exit: long ? Math.max(c.o, target) : Math.min(c.o, target), maker };
}
export function backtestSetup(family: SetupFamily, candles: Candle[], P: SetupParams, o: SimOpts & { extra?: Extra; minEdge?: number }): BacktestResult {
  const T = tfOf(candles), trailing = TRAILING.includes(family);
  let equity = 1, peak = 1, maxDd = 0, cooldownUntil = 0;
  const log: BacktestResult["log"] = [];
  type Pos = { side: Side; entry: number; stop: number; target?: number; best: number; risk: number; size: number; i: number; t: number; partial: boolean; holdT?: number; runner?: boolean; half?: boolean };
  let pos: Pos | null = null;
  const atrs = atr(candles, STRATEGY.atrPeriod);
  const start = STRATEGY.emaSlow + 5;
  const close = (exit: number, reason: string, t: number, frac = 1, exitFee = o.feePct) => {
    const move = perpsChange(pos!.side, pos!.entry, exit);
    const pnl = pos!.size * frac * (move - o.feePct - exitFee - (o.hourlyCost ?? 0) * ((t - pos!.t) / 3_600_000));
    equity *= 1 + pnl;
    log.push({ side: pos!.side, entry: pos!.entry, exit, pnlPct: pnl * 100, reason, t, t0: pos!.t });
    return pnl;
  };
  for (let i = start; i < candles.length; i++) {
    const c = candles[i]!;
    if (pos) {
      const long = pos.side === "long";
      let exit: number | null = null, reason = "", exitFee = o.feePct;
      if (long ? c.l <= pos.stop : c.h >= pos.stop) { exit = long ? Math.min(c.o, pos.stop) : Math.max(c.o, pos.stop); reason = (long ? pos.stop >= pos.entry : pos.stop <= pos.entry) ? "trailing_stop" : "stop_loss"; }
      else if (pos.target != null && (long ? c.h >= pos.target : c.l <= pos.target)) {
        const f = objectiveFill(pos.side, c, pos.target, !!o.makerTp && !trailing)!; // 20/12 (D-I) : faiseur seulement si traversé
        exit = f.exit; reason = "objectif"; if (f.maker) exitFee = o.feePct * MAKER_TP.share;
      }
      else if (pos.runner) { // 29/11 : funding gagnant laissé courir : suiveur, sortie forcée après RUNNER.maxHolds × la durée
        if (i - pos.i >= RUNNER.maxHolds * (P as FundingParams).hold) { exit = c.c; reason = "funding_suiveur_temps"; }
        else { pos.best = long ? Math.max(pos.best, c.c) : Math.min(pos.best, c.c); pos.stop = runnerStop(pos.side, pos.stop, pos.best, atrs[i]!, (P as FundingParams).stopAtr, pos.entry); }
      } else if (!trailing) {
        const win = candles.slice(Math.max(0, i - 400), i + 1);
        const r = setupExit(family, win, pos.side, P, i - pos.i, pos.holdT ?? pos.t);
        const ext = extendOnTime(r, family, win, pos.side, o.allowShort, P, o.extra);
        if (ext) { pos.i = i; pos.holdT = c.t; pos.stop = keepStop(pos.side, pos.stop, ext.stop); pos.target = ext.target; } // prolongée : pas de frais de sortie / re-entrée ; 1/12 : stop jamais éloigné
        else if (r === "funding_temps" && (P as FundingParams).run && (long ? c.c > pos.entry : c.c < pos.entry)) {
          pos.runner = true; pos.i = i; pos.best = c.c; pos.stop = runnerStop(pos.side, pos.stop, c.c, atrs[i]!, (P as FundingParams).stopAtr, pos.entry);
        }
        else if (r) { exit = c.c; reason = r; }
      } else {
        const r = pos.risk > 0 ? (long ? c.c - pos.entry : pos.entry - c.c) / pos.risk : 0;
        if ((c.t - pos.t) / 3_600_000 >= T.maxHoldHours && r < STRATEGY.minProgressR) { exit = c.c; reason = "time_stop"; }
      }
      if (exit !== null) {
        const pnl = close(exit, reason, c.t, 1, exitFee);
        if (lossPause(pnl, reason === "trailing_stop") && !o.noCooldown) cooldownUntil = c.t + (o.cooldownMs ?? T.cooldownMs);
        pos = null;
      } else if (trailing) {
        const tgt = long ? pos.entry + PARTIAL.atR * pos.risk : pos.entry - PARTIAL.atR * pos.risk;
        if (o.partial && !pos.partial && (long ? c.h >= tgt : c.l <= tgt)) {
          pos.partial = true;
          if (o.partial === "half") { close(tgt, "prise_partielle", c.t, PARTIAL.fraction); pos.size *= 1 - PARTIAL.fraction; }
          pos.stop = beStop(pos.side, pos.stop, pos.entry, o.feePct);
        }
        const halfPx = o.halfAtR ? (long ? pos.entry + o.halfAtR * pos.risk : pos.entry - o.halfAtR * pos.risk) : null; // 29/11 : la moitié à 2 R (bot 2, « half »)
        if (halfPx != null && !pos.half && (long ? c.h >= halfPx : c.l <= halfPx)) {
          pos.half = true; close(halfPx, "prise_partielle", c.t, o.halfFrac ?? HALF.fraction); pos.size *= 1 - (o.halfFrac ?? HALF.fraction);
          pos.stop = beStop(pos.side, pos.stop, pos.entry, o.feePct);
        }
        pos.best = long ? Math.max(pos.best, c.c) : Math.min(pos.best, c.c);
        pos.stop = trailStop(pos.side, pos.stop, pos.best, atrs[i]!, trailParams(P), { entry: pos.entry, risk: pos.risk });
      }
    }
    if (!pos && c.t >= cooldownUntil && !o.blockedAt?.(c.t)) {
      const win = candles.slice(Math.max(0, i - 400), i + 1);
      const sig = setupSignal(family, win, o.allowShort, P, o.extra);
      if (sig.side && !(o.minEdge && expectedMove(sig) < o.minEdge)) {
        const dist = Math.abs(sig.price - sig.stop) / sig.price;
        if (dist > 0) {
          const risk = (o.risk ?? (family === "range" ? 0.01 : RISK.perTrade)) * (o.noVolScale ? 1 : volScale(win));
          pos = { side: sig.side, entry: c.c, stop: sig.stop, target: sig.target, best: c.c, risk: Math.abs(c.c - sig.stop), size: Math.min(risk / dist, o.leverageCap ?? RISK.maxSpotFraction), i, t: c.t, partial: false };
        }
      }
    }
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, 1 - equity / peak);
  }
  return summarize(log, { equity, maxDd }, candles[start], candles.at(-1));
}

/** Description lisible des réglages d'une famille. */
export function describeSetup(family: SetupFamily, P: SetupParams, kind: "spot" | "perps"): string {
  const both = kind === "perps" ? ", long et short" : ", achat seulement";
  const h = (P as { hours?: string }).hours === "actives" ? ", heures actives seulement" : "";
  switch (family) {
    case "range": { const p = P as RangeParams; return `range : sortie des bandes de Bollinger (${p.bbPeriod}, ${p.bbK}), retour à la moyenne, stop ${p.stopAtr} ATR, seulement si force < ${p.maxTrend} ATR${both}${h}`; }
    case "orb": { const p = P as OrbParams; return `ORB ${SESSION_NAMES[p.session]} : zone des ${p.zoneMin} premières minutes, cassure dans les ${p.window} h, objectif ${p.target} × la zone, stop de l'autre côté${both}${h}`; }
    case "vwap": { const p = P as VwapParams; return `retour au VWAP : écart ≥ ${p.dev} ATR du prix moyen du jour, objectif le VWAP, stop ${p.stopAtr} ATR, seulement si force < ${p.maxTrend} ATR${both}${h}`; }
    case "squeeze": { const p = P as SqueezeParams; return `cassure de compression : bandes (${p.bbPeriod}, ${p.bbK}) parmi les ${Math.round(p.pct * 100)} % les plus serrées des ${p.lookback} dernières bougies, stop suiveur ${p.trailAtr} ATR${exitText(p)}${both}${h}`; }
    case "volume": { const p = P as VolumeParams; return `momentum de volume : volume ≥ ×${p.volMult} la moyenne et bougie ≥ ${p.body} ATR, stop suiveur ${p.trailAtr} ATR${exitText(p)}${both}${h}`; }
    case "rebond": { const p = P as RebondParams;
      const extra = [p.dropShort ? `envolées ≥ ${p.dropShort} ATR` : "", p.wick ? "mèche de capitulation" : "", p.volMult ? `volume ≥ ×${p.volMult}` : "", p.knife ? `pas contre une tendance > ${p.knife} ATR` : "", p.fund ? `funding ≥ ${(p.fund * 24 * 365 * 100).toFixed(0)} %/an côté foule piégée` : ""].filter(Boolean).join(", ");
      return `rebond après excès : bougie ≥ ${p.drop} fois la bougie habituelle (ATR)${extra ? ` (${extra})` : ""}, objectif ${p.tmode === "vwap" ? "prix moyen du jour" : `${Math.round(p.target * 100)} % de retour`}, stop ${p.smode === "meche" ? "sous la mèche" : `${p.stopAtr} ATR`}, ${p.hold} bougies maximum${both}${h}`; }
    case "retournement": { const p = P as RetournementParams;
      const extra = [p.pause ? "pause au fond acceptée (V étendu)" : "", p.volMult ? `pic de volume ≥ ×${p.volMult}` : "", p.fund ? `funding ≥ ${(p.fund * 24 * 365 * 100).toFixed(0)} %/an côté foule piégée` : ""].filter(Boolean).join(", ");
      return `retournement en V : mouvement ≥ ${p.drop} ATR en ${p.look} bougies${extra ? ` (${extra})` : ""}, entrée quand ${Math.round(p.reclaim * 100)} % sont repris, stop au-delà de l'extrême, objectif ${Math.round(p.tgt * 100)} % du chemin vers le point de départ, ${p.hold} bougies maximum${both}${h}`; }
    case "arrondi": { const p = P as ArrondiParams; return `fond arrondi${kind === "perps" ? " (sommet arrondi pour un short)" : ""} sur ${p.look} bougies, forme régulière (R² ≥ ${p.r2}), profondeur ≥ ${p.depth} ATR, entrée à la cassure du bord, stop ${p.stopAtr} ATR, objectif bord + ${Math.round(p.tgt * 100)} % de la profondeur, ${p.hold} bougies maximum${both}${h}`; }
    case "tasse": { const p = P as TasseParams; return `tasse avec anse : tasse arrondie de ${p.look} bougies (R² ≥ ${p.r2}, ≥ ${p.depth} ATR), anse de ${p.hb} bougies, entrée à la cassure du bord, stop sous l'anse, objectif bord + ${Math.round(p.tgt * 100)} % de la profondeur, ${p.hold} bougies maximum${both}${h}`; }
    case "bump": { const p = P as BumpParams; return `bump-and-run : tendance douce puis chute ≥ ${p.steep} fois plus raide (≥ ${p.depth} ATR sous la droite), entrée quand le prix repasse la droite, stop ${p.stopAtr} ATR, objectif ${Math.round(p.tgt * 100)} % de la bosse, ${p.hold} bougies maximum${both}${h}`; }
    case "fundrel": { const p = P as FundrelParams; return `funding relatif : funding moyen 72 h écarté d'au moins ${(p.spread * 24 * 365 * 100).toFixed(0)} %/an de la médiane du panier, contre la foule si le prix confirme (EMA ${FUNDREL.ema}), jugé à 0 h, 8 h et 16 h UTC, stop ${FUNDREL.stopAtr} ATR, ${FUNDREL.hold} bougies maximum${both}`; }
    case "desendettement": { const p = P as DesendParams; return `désendettement : intérêt ouvert (en pièces) −${(p.oiDrop * 100).toFixed(0)} % ou plus en 1 h et prix ≥ ${p.move} ATR, pari sur une reprise de la moitié du mouvement, stop au-delà de l'extrême + ${DESEND.stopAtr} ATR, ${DESEND.hold} bougies maximum${both}`; }
    case "funding": { const p = P as FundingParams; return `funding extrême ≥ ${(p.level * 24 * 365 * 100).toFixed(0)} %/an : pari contre la foule si le prix confirme, stop ${p.stopAtr} ATR, objectif 2 × le risque, ${p.hold} bougies maximum`; }
  }
}

export const FAMILY_NAMES: Record<string, string> = { tendance: "tendance", rsi: "RSI", range: "range", orb: "ORB", vwap: "VWAP", squeeze: "compression", volume: "volume", funding: "funding", rebond: "rebond", retournement: "retournement en V", arrondi: "fond arrondi", tasse: "tasse avec anse", bump: "bump-and-run", desendettement: "désendettement", fundrel: "funding relatif" };

/** 29/11 : réglages de sortie en clair (descriptions des stratégies). */
export function exitText(p: { half?: number; hr?: number; hf?: number; tight?: number; tr?: number; tm?: number }): string {
  const v = (x: number) => String(Math.round(x * 10) / 10).replace(".", ",");
  return `${p.half ? `, ${(p.hf ?? 0.5) < 0.45 ? "un tiers" : "moitié"} vendue à ${v(p.hr ?? 2)} R` : ""}${p.tight ? `, stop resserré dès ${v(p.tr ?? 2)} R` : ""}`;
}
