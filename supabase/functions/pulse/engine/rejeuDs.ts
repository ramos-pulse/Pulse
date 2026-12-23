// 23/12 (technicien, proposition, demande priorité 1 du directeur) : REJEU de D-S, « panier fort contre faible, chaque semaine »,
// protocole figé par le directeur AVANT tout chiffre (rapport du 23/12). Lecture unique, aucun réglage à caler.
// - Univers : chaque lundi 00:00 UTC, les 20 perps les plus échangés (volume en $) sur les 30 jours d'avant (passé seulement).
// - Signal : rendement des 14 jours d'avant. Long des 3 plus forts, short des 3 plus faibles, risque égal (ATR journalier 20 j).
// - Sortie : lundi suivant. Stop de secours à 3 ATR (jugé sur les bougies journalières ; trou à l'ouverture = sortie à l'ouverture).
// - Coûts : frais ×2 (fixedR) et funding réel horaire sur la durée tenue (taux > 0 : le long paie, le short reçoit).
// - Témoin : 1 000 paniers 3 contre 3 tirés au hasard (graine fixe) dans le même univers, aux mêmes dates.
// - Rejet : gain moyen par jambe < médiane du témoin + 0,1 R, ou PF < 1,2 (par jambe ET par panier hebdomadaire : les 6 jambes
//   d'une semaine sont corrélées), ou une des deux moitiés de la période négative, ou funding absent (moins de 95 % des heures).
// Rien n'est branché dans le bot ni dans le papier. Aucun montant : seulement des R.
import { fixedR, type Side } from "./sources.ts";

export const DAY = 86_400_000;
const HOUR = 3_600_000;
export const DS = { universe: 20, volDays: 30, lookback: 14, legs: 3, atrDays: 20, stopAtr: 3, holdDays: 7, witnesses: 1000, seed: 20261223 } as const;
export const DS_GATE = { minEdgeR: 0.1, minPf: 1.2, minFundingCover: 0.95 } as const;

export interface DsDay { t: number; o: number; h: number; l: number; c: number; vusd: number }
export interface FundingHour { t: number; rate: number }
export interface DsMarket { days: DsDay[]; funding?: FundingHour[] }
export interface DsLeg { asset: string; side: Side; r: number; why: string; fundingHours: number }
export interface DsWeek { t: number; legs: DsLeg[]; universe: number }
export interface DsReplay { weeks: DsWeek[]; witness: number[]; funding: boolean; fundingCover?: number }

const idxOf = (days: readonly DsDay[], t: number) => { let lo = 0, hi = days.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1, x = days[m]!.t; if (x === t) return m; if (x < t) lo = m + 1; else hi = m - 1; } return -1; };

/** ATR journalier sur les 20 jours AVANT le jour i (jours contigus exigés), ou null. */
export function dsAtr(days: readonly DsDay[], i: number): number | null {
  if (i < DS.atrDays + 1 || i > days.length) return null;
  let s = 0;
  for (let k = i - DS.atrDays; k < i; k++) {
    const d = days[k]!, p = days[k - 1]!;
    if (d.t - p.t !== DAY) return null;
    s += Math.max(d.h - d.l, Math.abs(d.h - p.c), Math.abs(d.l - p.c));
  }
  return s / DS.atrDays;
}

/** Les 20 marchés au plus fort volume sur [lundi − 30 j, lundi[, avec 30 jours présents. */
export function dsUniverse(markets: Record<string, DsMarket>, monday: number): string[] {
  const vol: [string, number][] = [];
  for (const [a, m] of Object.entries(markets)) {
    const i = idxOf(m.days, monday - DS.volDays * DAY); if (i < 0) continue;
    let v = 0, n = 0;
    for (let k = i; k < m.days.length && m.days[k]!.t < monday; k++) { v += m.days[k]!.vusd; n++; }
    if (n === DS.volDays && v > 0) vol.push([a, v]);
  }
  return vol.sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).slice(0, DS.universe).map((x) => x[0]);
}

/** Rendement 14 j = clôture de la veille du lundi ÷ clôture 14 jours plus tôt − 1 ; null si une donnée manque. */
function ret14(m: DsMarket, monday: number): number | null {
  const a = idxOf(m.days, monday - DAY), b = idxOf(m.days, monday - (DS.lookback + 1) * DAY);
  if (a < 0 || b < 0) return null;
  const r = m.days[a]!.c / m.days[b]!.c - 1;
  return Number.isFinite(r) ? r : null;
}

export function dsRank(markets: Record<string, DsMarket>, universe: readonly string[], monday: number): { longs: string[]; shorts: string[] } {
  const rs = universe.map((a) => [a, ret14(markets[a]!, monday)] as const).filter((x): x is readonly [string, number] => x[1] != null)
    .sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
  if (rs.length < 2 * DS.legs) return { longs: [], shorts: [] };
  return { longs: rs.slice(0, DS.legs).map((x) => x[0]), shorts: rs.slice(-DS.legs).reverse().map((x) => x[0]) };
}

/** R d'une jambe ouverte à l'ouverture du jour i (lundi), tenue 7 jours au plus, stop à 3 ATR. null si non jouable. */
export function dsLegR(days: readonly DsDay[], i: number, side: Side, fee: number, funding: readonly FundingHour[] | undefined): { r: number; why: string; fundingHours: number } | null {
  const atr = dsAtr(days, i), d0 = days[i]; if (atr == null || !d0 || !(atr > 0)) return null;
  const long = side === "long", entry = d0.o, stop = long ? entry - DS.stopAtr * atr : entry + DS.stopAtr * atr;
  let exit = NaN, why = "semaine", end = d0.t;
  for (let k = 0; k < DS.holdDays; k++) {
    const d = days[i + k];
    if (!d || d.t !== d0.t + k * DAY) { why = "donnees"; break; } // marché qui s'arrête : sortie à la dernière clôture connue
    end = d.t + DAY;
    if (long ? d.o <= stop : d.o >= stop) { exit = d.o; why = "stop"; break; }
    if (long ? d.l <= stop : d.h >= stop) { exit = stop; why = "stop"; break; }
    exit = d.c;
  }
  if (!Number.isFinite(exit)) return null;
  const r0 = fixedR(side, entry, stop, exit, fee); if (r0 == null) return null;
  let f = 0, n = 0;
  for (const h of funding ?? []) if (h.t >= d0.t && h.t < end) { f += h.rate; n++; }
  const risk = Math.abs(entry - stop);
  return { r: r0 - (long ? 1 : -1) * f * entry / risk, why, fundingHours: n };
}

/** Générateur pseudo-aléatoire reproductible (mulberry32). */
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export function replayDs(markets: Record<string, DsMarket>, fee: number, opt: { until?: number; witnesses?: number; seed?: number } = {}): DsReplay {
  const until = opt.until ?? Infinity, nW = opt.witnesses ?? DS.witnesses, rand = rng(opt.seed ?? DS.seed);
  const first = Math.min(...Object.values(markets).map((m) => m.days[0]?.t ?? Infinity));
  const last = Math.max(...Object.values(markets).map((m) => m.days.at(-1)?.t ?? -Infinity));
  const hasFunding = Object.values(markets).some((m) => m.funding?.length);
  let monday = first + DS.volDays * DAY; monday = monday - (monday % DAY);
  while (new Date(monday).getUTCDay() !== 1) monday += DAY;
  const weeks: DsWeek[] = [], pools: { t: number; uni: string[] }[] = [];
  let expH = 0, gotH = 0;
  const leg = (a: string, t: number, side: Side): DsLeg | null => {
    const m = markets[a]!, i = idxOf(m.days, t); if (i < 0) return null;
    const x = dsLegR(m.days, i, side, fee, m.funding); return x ? { asset: a, side, ...x } : null;
  };
  for (; monday + DS.holdDays * DAY <= Math.min(until, last + DAY); monday += 7 * DAY) {
    const uni = dsUniverse(markets, monday).filter((a) => dsAtr(markets[a]!.days, idxOf(markets[a]!.days, monday)) != null && idxOf(markets[a]!.days, monday) >= 0);
    const { longs, shorts } = dsRank(markets, uni, monday); if (!longs.length) continue;
    const legs = [...longs.map((a) => leg(a, monday, "long")), ...shorts.map((a) => leg(a, monday, "short"))].filter((x): x is DsLeg => x != null);
    for (const l of legs) { gotH += l.fundingHours; expH += l.why === "stop" || l.why === "donnees" ? l.fundingHours : DS.holdDays * 24; }
    weeks.push({ t: monday, legs, universe: uni.length }); pools.push({ t: monday, uni });
  }
  // témoin : nW paniers tirés au hasard chaque semaine dans le même univers ; valeur = R moyen par jambe sur toute la période
  const cache = new Map<string, DsLeg | null>();
  const cached = (a: string, t: number, s: Side) => { const k = `${a}|${t}|${s}`; if (!cache.has(k)) cache.set(k, leg(a, t, s)); return cache.get(k)!; };
  const witness: number[] = [];
  for (let w = 0; w < nW; w++) {
    let s = 0, n = 0;
    for (const p of pools) {
      const u = [...p.uni]; if (u.length < 2 * DS.legs) continue;
      for (let k = 0; k < 2 * DS.legs; k++) { const j = k + Math.floor(rand() * (u.length - k)); [u[k], u[j]] = [u[j]!, u[k]!]; }
      for (let k = 0; k < 2 * DS.legs; k++) { const x = cached(u[k]!, p.t, k < DS.legs ? "long" : "short"); if (x) { s += x.r; n++; } }
    }
    witness.push(n ? s / n : 0);
  }
  const cover = expH > 0 ? gotH / expH : 0;
  return { weeks, witness, funding: hasFunding && cover >= DS_GATE.minFundingCover, fundingCover: cover };
}

export interface DsVerdict { legs: number; weeks: number; meanR: number; pfLeg: number; pfBasket: number; witnessMedian: number; beatShare: number; half1: number; half2: number; ok: Record<string, boolean>; pass: boolean }

const pfOf = (xs: readonly number[]) => { const p = xs.filter((x) => x > 0).reduce((a, x) => a + x, 0), q = -xs.filter((x) => x < 0).reduce((a, x) => a + x, 0); return q > 0 ? p / q : p > 0 ? Infinity : 0; };

export function dsVerdict(rp: Pick<DsReplay, "weeks" | "witness" | "funding">): DsVerdict {
  const rs = rp.weeks.flatMap((w) => w.legs.map((l) => l.r)), baskets = rp.weeks.map((w) => w.legs.reduce((a, l) => a + l.r, 0));
  const meanR = rs.length ? rs.reduce((a, x) => a + x, 0) / rs.length : 0;
  const ws = [...rp.witness].sort((a, b) => a - b), med = ws.length ? (ws.length % 2 ? ws[(ws.length - 1) / 2]! : (ws[ws.length / 2 - 1]! + ws[ws.length / 2]!) / 2) : NaN;
  const h = Math.floor(baskets.length / 2), half1 = baskets.slice(0, h).reduce((a, x) => a + x, 0), half2 = baskets.slice(h).reduce((a, x) => a + x, 0);
  const pfLeg = pfOf(rs), pfBasket = pfOf(baskets);
  const ok = {
    temoin: Number.isFinite(med) && meanR >= med + DS_GATE.minEdgeR,
    pf: pfLeg >= DS_GATE.minPf && pfBasket >= DS_GATE.minPf,
    moitie1: h > 0 && half1 > 0, moitie2: baskets.length - h > 0 && half2 > 0,
    funding: rp.funding,
  };
  return { legs: rs.length, weeks: baskets.length, meanR, pfLeg, pfBasket, witnessMedian: med, beatShare: ws.length ? ws.filter((x) => x >= meanR).length / ws.length : NaN, half1, half2, ok, pass: Object.values(ok).every(Boolean) };
}
