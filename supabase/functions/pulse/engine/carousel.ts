// CARROUSELS (29/11) — rotations testées par le chercheur avant l'argent réel.
//  - Carrousel du funding (bot 2) : chaque heure, seuls les `top` marchés au funding le plus extrême (sur 20) peuvent ouvrir
//    un trade « funding extrême » (pari contre la foule quand le prix confirme). Backtest = la famille funding, marché par
//    marché, avec l'entrée bloquée quand le marché n'est pas dans le haut du classement à cette heure-là.
//  - Carrousel de jetons (bot 1) : un seul jeton tenu à la fois parmi les moins chers à trader, celui qui monte le plus
//    sur `look` heures s'il est au-dessus de sa moyenne `ema` ; sinon USDC. Changement seulement si l'écart dépasse `edge`
//    et après `minHold` heures.
// Pur et testable : aucune base, aucun réseau.
import { backtestSetup, fundingAt, sanitizeSetup, type FundingParams } from "./setups.ts";
import { ema, type Candle } from "./strategy.ts";

export interface CarouselMarket { name: string; candles: Candle[]; funding: { t: number; r: number }[]; feePct?: number }
export interface FundingCarousel extends FundingParams { top: number }
export interface CarouselTrade { market: string; t0: number; t: number; pnlPct: number; reason: string }
export interface CarouselResult { trades: number; returnPct: number; profitFactor: number; winRate: number; maxDd: number; thirds: { trades: number; pf: number }[]; log: CarouselTrade[] }

export const CAROUSEL = { minTrades: 12, thirdMinTrades: 3, thirdMinPF: 1.1, paperDays: 3, paperMinTrades: 2, grid: { level: [0.00002, 0.00004, 0.00008], stopAtr: [1.5, 2, 3], hold: [8, 16, 32], run: [0, 1], top: [1, 2, 3] } };

export function sanitizeCarousel(x: unknown): FundingCarousel | null {
  if (!x || typeof x !== "object") return null;
  const f = sanitizeSetup("funding", x) as FundingParams | null, top = Math.round(Number((x as { top?: unknown }).top));
  return f && top >= 1 && top <= 3 ? { ...f, top } : null;
}

/** Les `top` marchés au funding moyen (8 h) le plus extrême à l'instant t, au-delà du seuil. */
export function topFunding(markets: CarouselMarket[], t: number, level: number, top: number): Set<string> {
  return new Set(markets.map((m) => ({ m: m.name, f: fundingAt(m.funding, t) })).filter((x) => x.f != null && Math.abs(x.f) >= level)
    .sort((a, b) => Math.abs(b.f!) - Math.abs(a.f!)).slice(0, top).map((x) => x.m));
}

function pfOf(xs: number[]) { const g = xs.filter((x) => x > 0).reduce((s, x) => s + x, 0), l = -xs.filter((x) => x < 0).reduce((s, x) => s + x, 0); return l > 0 ? g / l : g > 0 ? 99 : 0; }

/** Résultat d'un journal de trades (rendement composé, gains/pertes, découpage en 3 périodes de même durée). */
export function summarizeLog(log: CarouselTrade[], start: number, end: number): CarouselResult {
  const sorted = [...log].sort((a, b) => a.t - b.t);
  let eq = 1, peak = 1, dd = 0;
  for (const x of sorted) { eq *= 1 + x.pnlPct / 100; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); }
  const span = Math.max(1, end - start);
  const thirds = [0, 1, 2].map((k) => { const xs = sorted.filter((x) => x.t >= start + (k * span) / 3 && x.t < start + ((k + 1) * span) / 3 + (k === 2 ? 1 : 0)).map((x) => x.pnlPct); return { trades: xs.length, pf: Math.round(pfOf(xs) * 100) / 100 }; });
  const pnl = sorted.map((x) => x.pnlPct);
  return { trades: sorted.length, returnPct: (eq - 1) * 100, profitFactor: Math.round(pfOf(pnl) * 100) / 100, winRate: sorted.length ? (pnl.filter((x) => x > 0).length / sorted.length) * 100 : 0, maxDd: dd * 100, thirds, log: sorted };
}

/** Validation : assez de trades, et gagnant (gains/pertes ≥ 1,1) sur CHACUNE des 3 périodes. */
export function carouselValid(r: CarouselResult): { ok: boolean; why: string } {
  if (r.trades < CAROUSEL.minTrades) return { ok: false, why: `trop peu de trades (${r.trades} < ${CAROUSEL.minTrades})` };
  const bad = r.thirds.findIndex((x) => x.trades < CAROUSEL.thirdMinTrades || x.pf < CAROUSEL.thirdMinPF);
  if (bad >= 0) return { ok: false, why: `période ${bad + 1} sur 3 insuffisante (${r.thirds[bad]!.trades} trades, gains/pertes ${r.thirds[bad]!.pf})` };
  return { ok: true, why: `gagnant sur les 3 périodes (${r.thirds.map((x) => x.pf).join(" / ")}), ${r.trades} trades` };
}

export function backtestFundingCarousel(markets: CarouselMarket[], P: FundingCarousel, o: { feePct: number; hourlyCost: number; leverageCap: number }): CarouselResult {
  const cache = new Map<number, Set<string>>();
  const topAt = (t: number) => { let s = cache.get(t); if (!s) { s = topFunding(markets, t, P.level, P.top); cache.set(t, s); } return s; };
  const log: CarouselTrade[] = [];
  let start = Infinity, end = 0;
  for (const m of markets) {
    if (m.candles.length < 100 || m.funding.length < 20) continue;
    start = Math.min(start, m.candles[0]!.t); end = Math.max(end, m.candles.at(-1)!.t);
    const r = backtestSetup("funding", m.candles, { level: P.level, stopAtr: P.stopAtr, hold: P.hold, ...(P.run ? { run: 1 as const } : {}) },
      { allowShort: true, feePct: m.feePct ?? o.feePct, hourlyCost: o.hourlyCost, leverageCap: o.leverageCap, partial: "breakeven", extra: { funding: m.funding }, blockedAt: (t) => !topAt(t).has(m.name) });
    for (const x of r.log) log.push({ market: m.name, t0: x.t0 ?? x.t, t: x.t, pnlPct: x.pnlPct, reason: x.reason });
  }
  return summarizeLog(log, Number.isFinite(start) ? start : 0, end);
}

// ---------------------------------------------------------------------------------------------------
// Carrousel de jetons (bot 1)
// ---------------------------------------------------------------------------------------------------
export interface TokenCarousel { look: number; ema: number; edge: number; minHold: number }
export const TOKEN_CAROUSEL = { grid: { look: [24, 72, 168], ema: [50, 100, 200], edge: [0.03, 0.06, 0.1], minHold: [12, 24, 48] }, checkH: 4 };
export interface TokenSeries { symbol: string; candles: Candle[]; feePct: number }

/** Jeton visé à l'instant (indice horaire commun) : le plus fort sur `look` h parmi ceux au-dessus de leur moyenne, sinon null (USDC). */
export function carouselPick(series: { symbol: string; closes: number[]; emas: number[] }[], i: number, P: TokenCarousel): { symbol: string; mom: number } | null {
  let best: { symbol: string; mom: number } | null = null;
  for (const s of series) {
    const c = s.closes[i], c0 = s.closes[i - P.look], e = s.emas[i];
    if (!(c! > 0) || !(c0! > 0) || !(e! > 0) || c! <= e!) continue;
    const mom = c! / c0! - 1;
    if (mom > 0 && (!best || mom > best.mom)) best = { symbol: s.symbol, mom };
  }
  return best;
}

/** Backtest du carrousel de jetons sur des bougies d'1 h alignées (même début, même pas). Frais par côté propres à chaque jeton. */
export function backtestTokenCarousel(tokens: TokenSeries[], P: TokenCarousel): CarouselResult {
  const n = Math.min(...tokens.map((t) => t.candles.length));
  const series = tokens.map((t) => { const cs = t.candles.slice(-n); const closes = cs.map((x) => x.c); return { symbol: t.symbol, closes, emas: ema(closes, P.ema), times: cs.map((x) => x.t), fee: t.feePct }; });
  const times = series[0]?.times ?? [];
  const log: CarouselTrade[] = [];
  let held: { symbol: string; entry: number; i: number } | null = null;
  const start0 = Math.max(P.look, P.ema) + 1;
  for (let i = start0; i < n; i += TOKEN_CAROUSEL.checkH) {
    const pick = carouselPick(series, i, P);
    const S = (sym: string) => series.find((x) => x.symbol === sym)!;
    if (held) {
      const s = S(held.symbol), c = s.closes[i]!, aboveEma = c > s.emas[i]!;
      const curMom = c / s.closes[i - P.look]! - 1;
      const better = pick && pick.symbol !== held.symbol && pick.mom > curMom + P.edge;
      if (!aboveEma || (better && i - held.i >= P.minHold)) {
        const pnl = (c / held.entry - 1) - 2 * s.fee;
        log.push({ market: held.symbol, t0: times[held.i]!, t: times[i]!, pnlPct: pnl * 100, reason: !aboveEma ? "sous_moyenne" : "rotation" });
        held = null;
      }
    }
    if (!held && pick) held = { symbol: pick.symbol, entry: S(pick.symbol).closes[i]!, i };
  }
  if (held) { const s = series.find((x) => x.symbol === held!.symbol)!; log.push({ market: held.symbol, t0: times[held.i]!, t: times[n - 1]!, pnlPct: ((s.closes[n - 1]! / held.entry - 1) - 2 * s.fee) * 100, reason: "fin" }); }
  return summarizeLog(log, times[start0] ?? 0, times[n - 1] ?? 0);
}

export function sanitizeTokenCarousel(x: unknown): TokenCarousel | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>, look = Number(o.look), e = Number(o.ema), edge = Number(o.edge), mh = Number(o.minHold);
  if (![look, e, edge, mh].every(Number.isFinite)) return null;
  return { look: Math.round(Math.min(336, Math.max(12, look))), ema: Math.round(Math.min(300, Math.max(20, e))), edge: Math.min(0.3, Math.max(0, edge)), minHold: Math.round(Math.min(168, Math.max(4, mh))) };
}

// ---------------------------------------------------------------------------------------------------
// Suivi des deux carrousels (gardé dans app_kv « carousel ») : recherche → essai (3 jours) → actif.
// ---------------------------------------------------------------------------------------------------
export type TrackStatus = "recherche" | "essai" | "actif";
export type Summary = Omit<CarouselResult, "log">;
export interface Track<P> { params: P | null; result: Summary | null; status: TrackStatus; why: string; firstValidAt?: string; testedAt?: string; tried: number }
export interface PaperPos { symbol: string; entry: number; at: string }
export interface TokenPaper { pos: PaperPos | null; trades: { symbol: string; t0: string; t: string; pnlPct: number; reason: string }[]; lastCheck?: string; equity: number }
export interface CarouselState { v: 1; funding: Track<FundingCarousel>; tokens: Track<TokenCarousel>; paper: TokenPaper }
export const CAROUSEL_RUN_MS = 6 * 3_600_000;

export const newTrack = <P>(): Track<P> => ({ params: null, result: null, status: "recherche", why: "pas encore testé", tried: 0 });
export function loadCarouselState(raw: unknown): CarouselState {
  const o = (raw && typeof raw === "object" ? raw : {}) as Partial<CarouselState>;
  const tr = <P>(t: unknown, clean: (x: unknown) => P | null): Track<P> => {
    if (!t || typeof t !== "object") return newTrack<P>();
    const x = t as Partial<Track<P>>, params = clean(x.params);
    const status: TrackStatus = params && (x.status === "essai" || x.status === "actif") ? x.status : "recherche";
    return { params, result: x.result ?? null, status, why: String(x.why ?? "").slice(0, 200), ...(typeof x.firstValidAt === "string" && params ? { firstValidAt: x.firstValidAt } : {}), ...(typeof x.testedAt === "string" ? { testedAt: x.testedAt } : {}), tried: Number(x.tried) || 0 };
  };
  const p = (o.paper ?? {}) as Partial<TokenPaper>;
  const pos = p.pos && typeof p.pos.symbol === "string" && p.pos.entry > 0 ? p.pos : null;
  return { v: 1, funding: tr(o.funding, sanitizeCarousel), tokens: tr(o.tokens, sanitizeTokenCarousel),
    paper: { pos, trades: Array.isArray(p.trades) ? p.trades.slice(-60) : [], equity: Number(p.equity) > 0 ? Number(p.equity) : 1, ...(typeof p.lastCheck === "string" ? { lastCheck: p.lastCheck } : {}) } };
}
const strip = (r: CarouselResult): Summary => { const { log: _l, ...s } = r; return s; };

/**
 * Une étape de suivi. `current` = les réglages en place retestés sur des prix frais ; `best` = le meilleur réglage
 * valide trouvé dans ce passage. Un réglage en place qui reste valide est gardé (pas de changement pour un petit mieux) ;
 * il devient « actif » après CAROUSEL.paperDays jours d'essai validés deux fois. S'il échoue sur les prix frais, il est
 * retiré tout de suite (y compris s'il était actif) et remplacé par le meilleur nouveau réglage valide, qui recommence l'essai.
 */
export function stepTrack<P>(t: Track<P>, current: CarouselResult | null, best: { params: P; result: CarouselResult } | null, tried: number, now: number): Track<P> {
  const at = new Date(now).toISOString(), base = { ...t, testedAt: at, tried: t.tried + tried };
  if (t.params && current) {
    const v = carouselValid(current);
    if (v.ok) {
      const since = Date.parse(t.firstValidAt ?? at);
      // trades de l'essai = ceux ouverts APRÈS la première validation : des prix que le réglage n'avait jamais vus
      const oos = current.log.filter((x) => x.t0 >= since), oosPnl = oos.reduce((a, x) => a + x.pnlPct, 0);
      const days = now - since >= CAROUSEL.paperDays * 86_400_000, ready = t.status === "actif" || (days && oos.length >= CAROUSEL.paperMinTrades && oosPnl >= 0);
      const why = ready ? `actif : ${v.why}` : !days ? `en essai depuis ${Math.floor((now - since) / 3_600_000)} h sur ${CAROUSEL.paperDays * 24} : ${v.why}`
        : `essai prolongé : ${oos.length} trade(s) sur des prix nouveaux (${oosPnl >= 0 ? "+" : ""}${oosPnl.toFixed(1)} %), il en faut ${CAROUSEL.paperMinTrades} et un total positif`;
      return { ...base, result: strip(current), status: ready ? "actif" : "essai", why, firstValidAt: t.firstValidAt ?? at };
    }
    if (!best) return { ...newTrack<P>(), testedAt: at, tried: base.tried, why: `réglage retiré (${v.why}), aucun autre valide pour l'instant` };
  }
  if (best && carouselValid(best.result).ok) return { params: best.params, result: strip(best.result), status: "essai", why: `nouveau réglage, essai de ${CAROUSEL.paperDays} jours : ${carouselValid(best.result).why}`, firstValidAt: at, testedAt: at, tried: base.tried };
  return { ...base, ...(t.params ? {} : { result: null }), why: t.params ? t.why : "aucun réglage gagnant sur les 3 périodes pour l'instant" };
}

/** Essai à blanc du carrousel de jetons (pas d'argent) : même règle que le backtest, appliquée aux derniers prix. */
export function stepPaper(p: TokenPaper, P: TokenCarousel, tokens: TokenSeries[], now: number): TokenPaper {
  if (p.lastCheck && now - Date.parse(p.lastCheck) < TOKEN_CAROUSEL.checkH * 3_600_000 - 60_000) return p;
  if (!tokens.length) return p;
  const n = Math.min(...tokens.map((t) => t.candles.length));
  if (!(n > Math.max(P.look, P.ema) + 1)) return p;
  const series = tokens.map((t) => { const cs = t.candles.slice(-n), closes = cs.map((x) => x.c); return { symbol: t.symbol, closes, emas: ema(closes, P.ema), fee: t.feePct }; });
  const i = n - 1, pick = carouselPick(series, i, P), at = new Date(now).toISOString();
  const out: TokenPaper = { ...p, trades: [...p.trades], lastCheck: at };
  if (out.pos) {
    const s = series.find((x) => x.symbol === out.pos!.symbol);
    if (s) {
      const c = s.closes[i]!, curMom = c / s.closes[i - P.look]! - 1;
      const heldH = (now - Date.parse(out.pos.at)) / 3_600_000;
      const better = pick && pick.symbol !== out.pos.symbol && pick.mom > curMom + P.edge;
      if (c <= s.emas[i]! || (better && heldH >= P.minHold)) {
        const pnl = (c / out.pos.entry - 1) - 2 * s.fee;
        out.trades.push({ symbol: out.pos.symbol, t0: out.pos.at, t: at, pnlPct: pnl * 100, reason: c <= s.emas[i]! ? "sous_moyenne" : "rotation" });
        out.trades = out.trades.slice(-60); out.equity *= 1 + pnl; out.pos = null;
      }
    } else return { ...out, lastCheck: p.lastCheck }; // prix du jeton tenu indisponibles : on garde la position, on réessaie au prochain passage
  }
  if (!out.pos && pick) out.pos = { symbol: pick.symbol, entry: series.find((x) => x.symbol === pick.symbol)!.closes[i]!, at };
  return out;
}

/** Grille complète d'un carrousel, mélangée (on en teste une partie à chaque passage, dans le temps imparti). */
export function shuffledGrid<T>(grid: Record<string, readonly unknown[]>, rnd: () => number): T[] {
  let out: Record<string, unknown>[] = [{}];
  for (const [k, vs] of Object.entries(grid)) out = out.flatMap((o) => vs.map((v) => ({ ...o, [k]: v })));
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out.map((o) => { const x = { ...o }; if (x.run === 0) delete x.run; return x as T; });
}
