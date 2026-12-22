// 13/12 (demande de Ramos, proposition) : REJEU DES ENTRÉES du bot 2, hors ligne, sans argent réel.
// Rejoue les signaux d'entrée ACTUELS du moteur (trendSignal / setupSignal, mêmes fonctions qu'en réel), famille par famille,
// avec le stop et les sorties actuels (stop suiveur, moitié à hr R, stop à l'entrée + frais à 1,5 R, durée maximale et
// prolongation, funding laissé courir, recul P7 si actif, E-L pour les longs avec son plancher de distance,
// sortie « échec 3 » D-K depuis le 22/12 (T-M)), frais compris.
// Pas de regard vers le futur : le signal est décidé sur la bougie i CLOSE (fenêtre candles[..i]), l'entrée se fait à
// l'OUVERTURE de la bougie i+1 (i+2 pour un long confirmé E-L). Les sorties logicielles décidées à la clôture d'une bougie
// sont exécutées à l'ouverture de la suivante ; stop et objectif sont touchés pendant la bougie (stop d'abord si les deux).
// Fonctions pures (aucun réseau) : le script scripts/rejeu-entrees.ts télécharge les bougies et appelle replayPlan.
// Une VARIANTE de signal s'ajoute dans VARIANTS (un filtre et/ou des bougies de confirmation) et se compare à la base
// sur exactement les mêmes bougies.
import { atr, beStop, btcWind, ema, exitCheck, HALF, INTERVAL_MS, PARTIAL, reculSignal, smaSeries, trailStop, trendSignal, DEFAULT_PARAMS, type Candle, type Interval, type Params, type ReculParams, type Side, type Signal, windBlocks } from "./strategy.ts";
import { extendOnTime, isSetup, keepStop, MAKER_TP, objectiveFill, runnerStop, RUNNER, setupExit, setupSignal, trailParams, TRAILING, type Extra, type FundingParams, type SetupFamily, type SetupParams, type SetupSignal } from "./setups.ts";
import { EL } from "./entreeLong.ts";
import { ECHEC } from "./echec.ts"; // 22/12 (T-M) : même règle D-K qu'en réel
import { hlSafeLeverage } from "./perpsHl.ts";
// 13/12 v2 (go de Ramos 09:10) : sorties en % du collatéral (variantes ech1, tp30, tp22), variante « nuit », R à la sortie (rExit,
// comme r_atteint du réel), part hors échantillon (plan.since), et CALAGE sur les trades réels (calage) avant de juger une variante.

export const REJEU = { window: 400, days: 60, maxLev: 20 };

export interface ReplayPlan { asset: string; family: "tendance" | SetupFamily; params: Params | SetupParams; interval: Interval; since?: number } // since : date de validation du plan (après = hors échantillon)
export interface ReplayOpts {
  feePct: number;              // frais + glissement PAR CÔTÉ (fraction du prix)
  from?: number;               // premières décisions à partir de cet instant (ms) ; avant : échauffement des indicateurs
  allowShort?: boolean;        // défaut true
  el?: boolean;                // E-L (long confirmé par la bougie suivante) ; défaut EL.on
  partialTp?: boolean;         // stop à l'entrée + frais à 1,5 R ; défaut true (comme cfg.partialTp)
  half?: boolean;              // moitié vendue à hr R si la stratégie est « half » ; défaut true (comme cfg.half)
  recul?: ReculParams;         // P7 ; coupé par défaut
  echec?: boolean;             // 22/12 (T-M) : sortie « échec 3 » (D-K, echec.ts) ; défaut true, comme cfg.echec en réel
  btc1h?: Candle[];            // pour le « vent du marché » (windBlocks) ; absent = pas de filtre
  extra?: Extra;               // historique du funding (famille funding)
  maxLev?: number;             // levier maximum du marché (levier tiré du stop comme en réel) ; défaut REJEU.maxLev
}
export interface Ctx { win: Candle[]; side: Side; sig: Signal; plan: ReplayPlan; t: number } // t : instant de la décision (clôture de la bougie)
/** Sortie en plus des sorties actuelles, en fraction du collatéral : objectif `tpCol` ; stop remonté à `lockCol` dès `lockAtCol` touché. */
export interface ExitRule { tpCol?: number; lockAtCol?: number; lockCol?: number }
/** Variante d'entrée : `signal` remplace le signal du moteur (nouveau signal à tester, même fenêtre de bougies closes) ;
 *  `accept` filtre un signal ; `confirm` = bougies closes de plus dans le sens du signal avant d'entrer. */
export interface Variant { id: string; label: string; signal?: (win: Candle[], plan: ReplayPlan, allowShort: boolean, extra?: Extra) => SetupSignal | Signal; accept?: (x: Ctx) => boolean; confirm?: number; exit?: ExitRule;
  maxStopAtr?: number;              // 22/12 (S31, V3) : pas d'entrée si la distance entrée → stop dépasse maxStopAtr × l'ATR 14 de la dernière bougie close
  elOff?: readonly string[];        // 22/12 (S31, V2) : familles sans E-L (entrée à l'ouverture suivante, comme les shorts)
  breakout?: true }                 // 23/12 (D-Q) : entrée à la cassure de la base, sortie fixe (replayDq)
export interface ReplayTrade { t: number; asset: string; family: string; side: Side; r: number; rExit: number; mfeR: number; reason: string; variant: string; entry: number; exit: number; oos?: boolean;
  regime?: "haussier" | "baissier" } // 22/12 (D-P) : sens du marché sur les 7 jours avant l'entrée (bougies closes)

/** Levier tiré du stop, comme hlSizing en réel, et part du collatéral que vaut 1 R (levier × distance du stop). */
export function colLev(entry: number, risk: number, maxLev: number): { lev: number; colPerR: number } {
  const dist = risk / entry, lev = Math.max(1, Math.min(maxLev, Math.floor(hlSafeLeverage(dist, maxLev))));
  return { lev, colPerR: lev * dist };
}

const closesOf = (c: Candle[]) => c.map((x) => x.c);

/** Bougies 4 h COMPLÈTES construites à partir des bougies closes (aucune bougie 4 h en cours). */
export function to4h(c: Candle[]): Candle[] {
  if (!c.length) return [];
  const bar = c.length > 1 ? c[1]!.t - c[0]!.t : 3_600_000, H4 = 4 * 3_600_000, out: Candle[] = [];
  let cur: Candle | null = null, n = 0;
  for (const k of c) {
    const b = Math.floor(k.t / H4) * H4;
    if (!cur || cur.t !== b) { if (cur && n === H4 / bar) out.push(cur); cur = { t: b, o: k.o, h: k.h, l: k.l, c: k.c }; n = 0; }
    cur.h = Math.max(cur.h, k.h); cur.l = Math.min(cur.l, k.l); cur.c = k.c; n++;
  }
  if (cur && n === H4 / bar) out.push(cur);
  return out;
}
/** Tendance 4 h : +1 (EMA 20 montante et clôture au-dessus), −1 (l'inverse), 0 sinon. */
export function trend4h(c: Candle[]): -1 | 0 | 1 {
  const k = to4h(c); if (k.length < 30) return 0;
  const e = ema(closesOf(k), 20), last = k.at(-1)!.c, e0 = e.at(-1)!, e3 = e.at(-4)!;
  return last > e0 && e0 > e3 ? 1 : last < e0 && e0 < e3 ? -1 : 0;
}

export const VARIANTS: Variant[] = [
  { id: "base", label: "signaux actuels du moteur" },
  { id: "confirm2", label: "une bougie close de confirmation en plus (shorts : 1 ; longs : 2 avec E-L)", confirm: 1 },
  { id: "tendance4h", label: "seulement dans le sens de la tendance 4 h (EMA 20)", accept: (x) => trend4h(x.win) === (x.side === "long" ? 1 : -1) },
  { id: "nuit", label: "aucune entrée décidée entre 00 h et 08 h UTC", accept: (x) => new Date(x.t).getUTCHours() >= 8 },
  // 13/12 soir (demande du directeur) : les trades réels ouverts entre 16 h et 24 h UTC perdent le plus ; on coupe cette tranche
  { id: "soir", label: "aucune entrée décidée entre 16 h et 24 h UTC", accept: (x) => new Date(x.t).getUTCHours() < 16 },
  { id: "ech1", label: "objectif +30 % du collatéral, stop remonté à +3 % dès +10 %", exit: { tpCol: 0.3, lockAtCol: 0.1, lockCol: 0.03 } },
  { id: "tp30", label: "objectif +30 % du collatéral", exit: { tpCol: 0.3 } },
  { id: "tp22", label: "objectif +22 % du collatéral", exit: { tpCol: 0.22 } },
  // 22/12 (séance ponctuelle, test D-P voulu par Ramos) : k = 2 ATR et 3 bougies FIXÉS AVANT tout run (un seul essai, pas d'optimisation)
  { id: "poursuite2", label: "pas de poursuite : pas d'entrée si le prix a fait plus de 2 ATR dans le sens du trade sur les 3 dernières bougies",
    accept: (x) => { const n = x.win.length - 1; if (n < 3) return true; const a = atr(x.win, 14).at(-1)!; return !((x.side === "long" ? 1 : -1) * (x.win[n]!.c - x.win[n - 3]!.c) > 2 * a); } },
  // 22/12 : D-P du directeur, contre-pied de la bougie d'épuisement (famille volume seulement) ; dpSignal ci-dessous
  { id: "dp", label: "D-P : contre-pied d'une bougie d'épuisement (volume ≥ ×4), bougie opposée qui clôture au-delà de son milieu, stop au-delà du pic", signal: (w, p, a, e) => dpSignal(w, p, a, e) },
  // 22/12 (S31, demande du directeur, seuils FIXÉS AVANT tout run : un essai chacun) : V3 et V2
  { id: "stop3atr", label: "V3 : pas d'entrée si le stop est à plus de 3 ATR du prix d'entrée", maxStopAtr: 3 },
  { id: "volsansel", label: "V2 : pas d'E-L pour la famille volume (entrée à l'ouverture suivante)", elOff: ["volume"] },
  // 23/12 (séance ponctuelle, D-Q voulu par Ramos) : réglages DQ FIXÉS AVANT tout run (un seul essai) ; replayDq ci-dessous
  { id: "dq", label: "D-Q : ordre à la cassure d'une base (≥ 6 bougies dans 1,5 ATR), dans le sens de la moyenne 50 en 4 h, stop de l'autre côté, objectif 2 R en faiseur, echec3", breakout: true },
];
export const variantOf = (id: string) => VARIANTS.find((v) => v.id === id);

/**
 * 22/12 (D-P, séance ponctuelle) : CONTRE-PIED DE LA BOUGIE D'ÉPUISEMENT, sur les MÊMES pics que la famille volume du moteur.
 * Pic = bougie s (1 à DP.within bougies avant la dernière close) où signalOf donne un signal volume ET volume ≥ DP.volMult × la
 * moyenne des 20 précédentes. Entrée en sens inverse à la clôture de la dernière bougie n si elle est de sens opposé au pic et
 * clôture au-delà du milieu du pic, et si aucune bougie entre s et n ne l'a déjà fait (un contre-pied par pic). Stop au-delà de
 * l'extrême du pic (plus haut, ou plus bas, de s à n). Bougies closes seulement : aucune donnée future. Mesure seulement.
 */
export const DP = { volMult: 4, within: 3, minGain: 0.1 } as const;
export function dpSignal(win: Candle[], plan: ReplayPlan, allowShort: boolean, extra?: Extra): Signal {
  const n = win.length - 1, last = win[n]!, none: Signal = { side: null, reason: "D-P : pas de bougie d'épuisement", price: last.c, atr: 0, stop: 0, candleTime: last.t, score: 0 };
  if (plan.family !== "volume" || n < 25) return none;
  for (let back = 1; back <= DP.within; back++) {
    const s = n - back, k = win[s]!, prev = win.slice(s - 20, s).map((x) => x.v ?? 0);
    if (prev.length < 20 || prev.some((v) => !(v > 0))) continue;
    if (!((k.v ?? 0) >= DP.volMult * (prev.reduce((a, v) => a + v, 0) / 20))) continue;
    const spike = signalOf(win.slice(0, s + 1), plan, true, extra);
    if (!spike.side) continue;
    const up = spike.side === "long", mid = (k.h + k.l) / 2;
    const beyond = (b: Candle) => (up ? b.c < b.o && b.c < mid : b.c > b.o && b.c > mid);
    if (!beyond(last) || win.slice(s + 1, n).some(beyond)) return none; // le pic le plus récent décide ; un seul contre-pied par pic
    if (up && !allowShort) return none;
    const seg = win.slice(s, n + 1), stop = up ? Math.max(...seg.map((b) => b.h)) : Math.min(...seg.map((b) => b.l));
    if (up ? !(stop > last.c) : !(stop < last.c)) return none;
    return { side: up ? "short" : "long", reason: `D-P : contre-pied du pic de volume de ${new Date(k.t).toISOString().slice(0, 16)}`, price: last.c, atr: atr(win, 14).at(-1)!, stop, candleTime: last.t, score: 1 };
  }
  return none;
}

/** 22/12 (D-P) : pire baisse en R (somme cumulée des trades dans l'ordre des dates, du sommet au creux, départ à 0). */
export function maxDrawdownR(trades: readonly { t: number; r: number }[]): number {
  let cum = 0, peak = 0, dd = 0;
  for (const x of [...trades].sort((a, b) => a.t - b.t)) { cum += x.r; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); }
  return Math.round(dd * 1000) / 1000;
}

export interface DpRow { variant: string; n: number; pf: number | null; avgR: number; sumR: number; maxDdR: number; oosN: number; oosAvgR: number | null; haussier: number | null; baissier: number | null }
/** 22/12 (D-P) : bilan par variante + verdict de D-P selon la règle de Ramos : rejet si le gain apparié hors échantillon (R moyen dp −
 *  R moyen base, mêmes bougies) est sous +DP.minGain R par trade, ou si dp ne gagne pas en marché haussier (« ne tient qu'en baissier »). */
export function dpReport(trades: ReplayTrade[]): { rows: DpRow[]; verdict: "passe" | "rejetée" | "pas de trade"; why: string; oosDate: boolean } {
  const avg = (xs: ReplayTrade[]) => (xs.length ? Math.round((xs.reduce((a, x) => a + x.r, 0) / xs.length) * 1000) / 1000 : null);
  const oosDate = trades.some((t) => t.oos != null), oosOf = (xs: ReplayTrade[]) => (oosDate ? xs.filter((x) => x.oos === true) : xs);
  const rows: DpRow[] = [...new Set(trades.map((t) => t.variant))].map((variant) => {
    const xs = trades.filter((t) => t.variant === variant), S = summarizeReplay(xs.map((x) => ({ ...x, family: "x" })))[0]!, o = oosOf(xs);
    return { variant, n: S.n, pf: S.pf, avgR: S.avgR, sumR: S.sumR, maxDdR: maxDrawdownR(xs), oosN: o.length, oosAvgR: avg(o),
      haussier: avg(o.filter((x) => x.regime === "haussier")), baissier: avg(o.filter((x) => x.regime === "baissier")) };
  });
  const dp = rows.find((r) => r.variant === "dp"), base = rows.find((r) => r.variant === "base");
  if (!dp || !dp.oosN) return { rows, verdict: "pas de trade", why: "aucun trade D-P hors échantillon", oosDate };
  const gain = Math.round(((dp.oosAvgR ?? 0) - (base?.oosAvgR ?? 0)) * 1000) / 1000, g = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(3).replace(".", ",")}`;
  if (gain < DP.minGain) return { rows, verdict: "rejetée", why: `gain apparié hors échantillon ${g(gain)} R par trade, sous +0,1 R`, oosDate };
  if (dp.haussier == null || dp.haussier <= 0) return { rows, verdict: "rejetée", why: `ne tient qu'en marché baissier (haussier : ${dp.haussier == null ? "aucun trade" : g(dp.haussier) + " R"})`, oosDate };
  return { rows, verdict: "passe", why: `gain apparié hors échantillon ${g(gain)} R par trade, positif dans les deux régimes`, oosDate };
}

export function signalOf(win: Candle[], plan: ReplayPlan, allowShort: boolean, extra?: Extra): SetupSignal | Signal {
  return plan.family !== "tendance" && isSetup(plan.family)
    ? setupSignal(plan.family, win, allowShort, plan.params as SetupParams, extra, "perps")
    : trendSignal(win, allowShort, (plan.params as Params) ?? DEFAULT_PARAMS, "perps");
}

/** Résultat net en R d'une position (avec la moitié éventuelle), frais aller et retour compris. */
export function netR(side: Side, entry: number, risk: number, exit: number, feePct: number, half?: { px: number; frac: number }): number {
  const s = side === "long" ? 1 : -1, f = half?.frac ?? 0;
  const gross = s * ((half ? f * (half.px - entry) : 0) + (1 - f) * (exit - entry));
  const fees = feePct * (entry + (half ? f * half.px : 0) + (1 - f) * exit);
  return (gross - fees) / risk;
}

/** Rejoue un plan (un marché, une famille, ses réglages) sur des bougies closes. Une position à la fois, comme en réel. */
export function replayPlan(plan: ReplayPlan, c: Candle[], o: ReplayOpts, v: Variant = VARIANTS[0]!): ReplayTrade[] {
  if (v.breakout) return replayDq(plan, c, o, v); // 23/12 (D-Q) : entrée et sorties à part, les autres variantes sont inchangées
  const out: ReplayTrade[] = [], W = REJEU.window, bar = INTERVAL_MS[plan.interval];
  const allowShort = o.allowShort !== false, useEl = o.el ?? EL.on, fam = plan.family !== "tendance" && isSetup(plan.family) ? plan.family : null;
  const trailing = !fam || TRAILING.includes(fam), P = plan.params as SetupParams;
  const tp: Params = fam ? trailParams(P) : (plan.params as Params);
  const hp = (plan.params ?? {}) as { half?: number; hr?: number; hf?: number }, hAt = hp.hr ?? HALF.atR, hFrac = hp.hf ?? HALF.fraction;
  const winAt = (i: number) => c.slice(Math.max(0, i - W + 1), i + 1);
  const windAt = (t: number) => { if (!o.btc1h) return null; const k = o.btc1h.filter((x) => x.t + 3_600_000 <= t); return btcWind(k.slice(-10)); };
  let i = W - 1;
  while (i < c.length - 2) {
    const decT = c[i]!.t + bar; // clôture de la bougie i = instant de la décision
    if (o.from != null && decT < o.from) { i++; continue; }
    const win = winAt(i), sig = (v.signal ?? signalOf)(win, plan, allowShort, o.extra);
    if (!sig.side || windBlocks(plan.asset, sig.side, plan.family, windAt(decT)) || (v.accept && !v.accept({ win, side: sig.side, sig, plan, t: decT }))) { i++; continue; }
    const side = sig.side, dist0 = Math.abs(sig.price - sig.stop);
    if (!(dist0 > 0)) { i++; continue; }
    // entrée : ouverture de la bougie suivante, ou après les bougies de confirmation (E-L pour les longs, `confirm` de la variante)
    const px = c[i + 1]!.o, conf = (useEl && side === "long" && !v.elOff?.includes(plan.family) ? 1 : 0) + (v.confirm ?? 0);
    let j = i + 1, ok = true, stop = side === "long" ? px - dist0 : px + dist0;
    for (let k = 0; k < conf; k++) {
      const cc = c[i + 1 + k]; if (!cc || i + 2 + k >= c.length) { ok = false; break; }
      if (side === "long" ? !(cc.c > px) : !(cc.c < px)) { ok = false; break; }
      const again = (v.signal ?? signalOf)(winAt(i + 1 + k), plan, allowShort, o.extra); // jamais contre un signal opposé (comme E-L en réel)
      if (again.side && again.side !== side) { ok = false; break; }
      j = i + 2 + k;
    }
    if (!ok) { i++; continue; }
    const entry = c[j]!.o;
    if (conf === 0) stop = side === "long" ? entry - dist0 : entry + dist0; // stop à la même distance que le signal, depuis le prix d'entrée
    if (side === "long" ? entry <= stop : entry >= stop) { i = j; continue; } // déjà au stop : pas d'entrée (elDist)
    // 22/12 (T-M) : plancher E-L du réel (elDist, 16/12) : un long confirmé retombé sous minDistFrac × la distance du signal n'entre pas
    if (useEl && side === "long" && conf > 0 && entry - stop < EL.minDistFrac * dist0 - 1e-12) { i = j; continue; }
    const risk = Math.abs(entry - stop);
    if (v.maxStopAtr != null) { const a = atr(winAt(j - 1), 14).at(-1)!; if (!(a > 0) || risk > v.maxStopAtr * a + 1e-12) { i = j; continue; } } // 22/12 (S31, V3)
    // 13/12 v2 : sorties en % du collatéral (levier tiré du stop, comme en réel) ; un mouvement de x % du collatéral = x ÷ levier du prix
    const X = v.exit, { lev } = colLev(entry, risk, o.maxLev ?? REJEU.maxLev);
    const tpPx = X?.tpCol != null ? entry * (1 + (side === "long" ? 1 : -1) * X.tpCol / lev) : undefined;
    let locked = !(X?.lockAtCol != null && X.lockCol != null);
    let target = "target" in sig && sig.target != null ? (sig.target as number) + (entry - sig.price) : undefined;
    let best = entry, peak = entry, mfe = 0, halfDone = false, partDone = false, half: { px: number; frac: number } | undefined;
    let runner = false, holdIdx = j, holdT = c[j]!.t, exit: number | null = null, reason = "", k = j;
    let echecBest = -Infinity; const useEchec = o.echec !== false; // 22/12 (T-M) : meilleur R des ECHEC.bars bougies après celle de l'entrée
    const s = side === "long" ? 1 : -1;
    for (; k < c.length; k++) {
      const b = c[k]!;
      // 1) pendant la bougie : stop d'abord (prudent), puis objectif
      if (side === "long" ? b.l <= stop : b.h >= stop) {
        exit = side === "long" ? Math.min(b.o, stop) : Math.max(b.o, stop);
        reason = runner ? "trailing_stop" : (side === "long" ? stop >= entry : stop <= entry) ? "trailing_stop" : "stop_loss";
        mfe = Math.max(mfe, s * ((side === "long" ? b.h : b.l) - entry) / risk); break;
      }
      const hitT = !trailing && target != null && (side === "long" ? b.h >= target : b.l <= target);
      const hitC = tpPx != null && (side === "long" ? b.h >= tpPx : b.l <= tpPx);
      if (hitT || hitC) { // le plus proche des deux objectifs touchés
        const useC = hitC && (!hitT || s * (tpPx! - target!) < 0), lvl = useC ? tpPx! : target!;
        exit = side === "long" ? Math.max(b.o, lvl) : Math.min(b.o, lvl); reason = useC ? "tp_col" : "objectif"; mfe = Math.max(mfe, s * (exit - entry) / risk); break;
      }
      const ext = side === "long" ? b.h : b.l;
      mfe = Math.max(mfe, s * (ext - entry) / risk); peak = side === "long" ? Math.max(peak, ext) : Math.min(peak, ext);
      // 2) prises de bénéfices touchées pendant la bougie (le réel les juge chaque minute)
      if (trailing && (o.partialTp ?? true) && !partDone && s * (ext - entry) >= PARTIAL.atR * risk) { partDone = true; stop = beStop(side, stop, entry, o.feePct); }
      if (trailing && (o.partialTp ?? true) && (o.half ?? true) && hp.half && !halfDone && s * (ext - entry) >= hAt * risk) {
        halfDone = true; half = { px: entry + s * hAt * risk, frac: hFrac }; stop = beStop(side, stop, entry, o.feePct);
      }
      if (!locked && s * (ext - entry) >= entry * X!.lockAtCol! / lev) { locked = true; stop = keepStop(side, stop, entry * (1 + s * X!.lockCol! / lev)); } // actif dès la bougie suivante
      // 3) à la clôture : stop suiveur / sortie de la famille / durée maximale ; exécution à l'ouverture suivante
      const w = winAt(k), a = atr(w, 14).at(-1)!;
      let soft: string | null = null;
      if (trailing) {
        best = side === "long" ? Math.max(best, b.c) : Math.min(best, b.c);
        stop = trailStop(side, stop, best, a, tp, { entry, risk });
        soft = exitCheck({ side, entry, price: b.c, stop, initialRisk: risk, openedAt: c[j]!.t, interval: plan.interval }, b.t + bar);
        if (soft === "stop_loss" || soft === "trailing_stop") soft = null; // touché à la bougie suivante, au prix du stop
      } else if (runner) {
        best = side === "long" ? Math.max(best, b.c) : Math.min(best, b.c);
        stop = runnerStop(side, stop, best, a, (P as FundingParams).stopAtr, entry);
        if (k + 1 - holdIdx >= RUNNER.maxHolds * (P as FundingParams).hold) soft = "funding_suiveur_temps";
      } else {
        const r = setupExit(fam!, w, side, P, k + 1 - holdIdx, holdT);
        const e2 = extendOnTime(r, fam!, w, side, allowShort, P, o.extra);
        if (e2) { holdIdx = k + 1; holdT = b.t + bar; stop = keepStop(side, stop, e2.stop + (b.c - e2.price)); if (e2.target != null) target = e2.target + (b.c - e2.price); }
        else if (r === "funding_temps" && s * (b.c - entry) > 0) { runner = true; holdIdx = k + 1; best = b.c; stop = runnerStop(side, stop, b.c, a, (P as FundingParams).stopAtr, entry); }
        else soft = r;
      }
      if (useEchec && k > j && k <= j + ECHEC.bars) echecBest = Math.max(echecBest, s * (ext - entry) / risk);
      // 22/12 (T-M) : D-K comme en réel (exitCheck ?? echec ?? recul) : jugée à la clôture de la 3e bougie après celle de l'entrée
      if (!soft && useEchec && k === j + ECHEC.bars && echecBest < ECHEC.minR) soft = "echec";
      if (!soft && o.recul?.on && reculSignal(side, entry, risk, peak, b.c, o.recul)) soft = "recul";
      if (soft) { if (k + 1 < c.length) { exit = c[k + 1]!.o; reason = soft; k++; } break; }
    }
    if (exit == null) break; // position encore ouverte à la fin des bougies : non comptée
    out.push({ t: c[j]!.t, asset: plan.asset, family: plan.family, side, r: netR(side, entry, risk, exit, o.feePct, half), rExit: s * (exit - entry) / risk, mfeR: Math.round(mfe * 1000) / 1000, reason, variant: v.id, entry, exit,
      ...(plan.since != null ? { oos: c[j]!.t >= plan.since } : {}), regime: c[j - 1]!.c >= c[Math.max(0, j - 1 - Math.round(7 * 86_400_000 / bar))]!.c ? "haussier" : "baissier" });
    i = Math.max(k, i + 1); // une position à la fois : prochaine décision après la sortie
  }
  return out;
}

export interface FamilySummary { family: string; variant: string; n: number; pf: number | null; avgR: number; sumR: number; winRate: number }
export function summarizeReplay(trades: ReplayTrade[]): FamilySummary[] {
  const g = new Map<string, ReplayTrade[]>();
  for (const t of trades) { const key = `${t.family}\u0000${t.variant}`; g.set(key, [...(g.get(key) ?? []), t]); }
  return [...g.entries()].map(([key, xs]) => {
    const [family, variant] = key.split("\u0000") as [string, string];
    const win = xs.filter((x) => x.r > 0).reduce((s, x) => s + x.r, 0), loss = -xs.filter((x) => x.r < 0).reduce((s, x) => s + x.r, 0);
    const sum = xs.reduce((s, x) => s + x.r, 0);
    return { family, variant, n: xs.length, pf: loss > 0 ? Math.round((win / loss) * 100) / 100 : win > 0 ? null : 0, avgR: Math.round((sum / xs.length) * 1000) / 1000, sumR: Math.round(sum * 100) / 100, winRate: Math.round((xs.filter((x) => x.r > 0).length / xs.length) * 100) };
  }).sort((a, b) => a.family.localeCompare(b.family) || a.variant.localeCompare(b.variant));
}

/** 13/12 soir : tranche de 8 h (UTC) de l'heure d'ENTRÉE d'un trade. */
export type Tranche = "00-08" | "08-16" | "16-24";
export function trancheOf(t: number): Tranche { const h = new Date(t).getUTCHours(); return h < 8 ? "00-08" : h < 16 ? "08-16" : "16-24"; }
/** 13/12 soir : résumé par tranche horaire (toutes familles), puis par tranche avant / après la validation du plan (trades datés seulement). */
export function parTranche(trades: ReplayTrade[]): FamilySummary[] {
  return [
    ...summarizeReplay(trades.map((t) => ({ ...t, family: trancheOf(t.t) }))),
    ...summarizeReplay(trades.filter((t) => t.oos != null).map((t) => ({ ...t, family: `${trancheOf(t.t)} ${t.oos ? "après" : "avant"}` }))),
  ];
}

// ---------------------------------------------------------------------------------------------------
// 13/12 v2 : CALAGE du rejeu sur les trades réels. Tant que le rejeu ne retrouve pas le réel, aucune variante n'est fiable.
// ---------------------------------------------------------------------------------------------------
/** Trade réel du bot 2 (diag : trades « close », detail.sorties). r = R au prix de sortie (r_atteint), sans frais. */
export interface RealTrade { t: number; asset: string; family: string; side: Side; r: number | null; entry?: number; risk?: number; qui?: "bot" | "main"; reason?: string; iv?: Interval }
export interface CalageRow { real: RealTrade; rep: ReplayTrade | null; dt?: number; entryGapR?: number }
export interface CalagePart { id: "rejeu_seul" | "rejeu_avant" | "reels_absents" | "plan_retire" | "entree" | "sorties_bot" | "main"; label: string; r: number; n: number }
export interface Calage { n: number; found: number; nPlan: number; foundPlan: number; doublons: number; rows: CalageRow[]; realFound: number; repFound: number; gap: number; parts: CalagePart[]; cause: CalagePart }
export const CALAGE_LABELS: Record<CalagePart["id"], string> = {
  rejeu_seul: "trades pris par le rejeu mais pas par le bot (filtres et places du bot réel, plans validés après coup sur ces bougies)",
  rejeu_avant: "trades du rejeu d'avant la validation du plan (le bot ne pouvait pas les prendre)",
  reels_absents: "trades réels absents du rejeu alors que leur plan est rejoué (filtres ou signal différents)",
  plan_retire: "trades réels d'un plan qui n'est plus rejoué (retiré ou changé depuis)",
  entree: "prix d'entrée (exécution et glissement)",
  sorties_bot: "sorties du bot sur les mêmes trades (stops, règles, frais)",
  main: "fermetures à la main",
};

/**
 * Retrouve chaque trade réel dans le rejeu de base (même actif, famille et sens, entrée à une bougie près), puis décompose
 * l'écart total « R du rejeu − R réel » (R au prix de sortie, sans frais, des deux côtés) sur la fenêtre [from, to] :
 * rejeu seul + réels absents + prix d'entrée + sorties du bot + fermetures à la main. La plus grande part = cause principale.
 * Plusieurs plans d'un même marché et d'une même famille donnent parfois le même trade : un seul est gardé (doublons).
 */
// 22/12 (S30) : `plans` = plans rejoués ; un trade réel sans plan rejoué (même actif, famille, intervalle) va dans plan_retire, et le
// taux utile est foundPlan / nPlan. Un trade du rejeu d'avant la validation de son plan (oos === false) va dans rejeu_avant.
export function calage(reels: RealTrade[], reps: ReplayTrade[], opts: { from?: number; to?: number; plans?: readonly Pick<ReplayPlan, "asset" | "family" | "interval">[] } = {}): Calage {
  const real = [...reels].sort((a, b) => a.t - b.t), bar = (x: RealTrade) => INTERVAL_MS[x.iv ?? "1h"];
  const from = opts.from ?? (real.length ? real[0]!.t - bar(real[0]!) : -Infinity), to = opts.to ?? Infinity;
  const seen = new Set<string>(), pool: ReplayTrade[] = [];
  let doublons = 0;
  for (const x of reps) {
    if (x.variant !== "base" || x.t < from || x.t > to) continue;
    const key = `${x.asset}|${x.family}|${x.side}|${x.t}`;
    if (seen.has(key)) { doublons++; continue; }
    seen.add(key); pool.push(x);
  }
  const used = new Set<ReplayTrade>(), rows: CalageRow[] = [];
  for (const r of real) {
    let best: ReplayTrade | null = null;
    for (const x of pool) if (!used.has(x) && x.asset === r.asset && x.family === r.family && x.side === r.side && Math.abs(x.t - r.t) <= bar(r) && (!best || Math.abs(x.t - r.t) < Math.abs(best.t - r.t))) best = x;
    if (best) used.add(best);
    const s = r.side === "long" ? 1 : -1;
    rows.push(best ? { real: r, rep: best, dt: best.t - r.t, entryGapR: r.entry != null && r.risk != null && r.risk > 0 ? (s * (r.entry - best.entry)) / r.risk : 0 } : { real: r, rep: null });
  }
  const P = (id: CalagePart["id"]): CalagePart => ({ id, label: CALAGE_LABELS[id], r: 0, n: 0 });
  const parts = { rejeu_seul: P("rejeu_seul"), rejeu_avant: P("rejeu_avant"), reels_absents: P("reels_absents"), plan_retire: P("plan_retire"), entree: P("entree"), sorties_bot: P("sorties_bot"), main: P("main") };
  const hasPlan = (x: RealTrade) => !opts.plans || opts.plans.some((p) => p.asset === x.asset && p.family === x.family && p.interval === (x.iv ?? "1h"));
  const blind = new Set(rows.filter((x) => x.rep && x.real.r == null).map((x) => x.rep!)); // R réel inconnu : hors comparaison
  for (const x of pool) if (!used.has(x)) { const q = x.oos === false ? parts.rejeu_avant : parts.rejeu_seul; q.r += x.rExit; q.n++; }
  let realFound = 0, repFound = 0, realAll = 0;
  for (const w of rows) {
    if (w.real.r == null) continue;
    realAll += w.real.r;
    if (!w.rep) { const q = hasPlan(w.real) ? parts.reels_absents : parts.plan_retire; q.r -= w.real.r; q.n++; continue; }
    realFound += w.real.r; repFound += w.rep.rExit;
    parts.entree.r += w.entryGapR!; parts.entree.n++;
    const q = w.real.qui === "main" ? parts.main : parts.sorties_bot;
    q.r += w.rep.rExit - w.real.r - w.entryGapR!; q.n++;
  }
  const gap = pool.filter((x) => !blind.has(x)).reduce((a, x) => a + x.rExit, 0) - realAll;
  const list = Object.values(parts), cause = list.reduce((a, b) => (Math.abs(b.r) > Math.abs(a.r) ? b : a));
  const withPlan = rows.filter((x) => x.rep || hasPlan(x.real));
  return { n: real.length, found: rows.filter((x) => x.rep).length, nPlan: withPlan.length, foundPlan: withPlan.filter((x) => x.rep).length, doublons, rows, realFound, repFound, gap, parts: list, cause };
}

// ---------------------------------------------------------------------------------------------------
// 23/12 (séance ponctuelle, D-Q voulu par Ramos) : ENTRÉE À LA CASSURE DE LA BASE (capture SOL 1h du 22/12 : entrer quand la base
// casse, pas après l'explosion). Tous les réglages sont fixés ici AVANT le moindre run : un seul essai, aucune optimisation.
// ---------------------------------------------------------------------------------------------------
export const DQ = { minBars: 6, maxBars: 48, rangeAtr: 1.5, atrN: 14, validBars: 6, ma4h: 50, targetR: 2 } as const;

/** Base qui se termine sur la dernière bougie close : la plus longue suite (≥ DQ.minBars, ≤ DQ.maxBars) dont la fourchette
 *  haut-bas totale reste ≤ DQ.rangeAtr × ATR(14) de la dernière bougie. Bougies closes seulement. */
export function dqBase(win: Candle[]): { hi: number; lo: number; len: number } | null {
  const n = win.length - 1;
  if (n < DQ.atrN + DQ.minBars) return null;
  const lim = DQ.rangeAtr * atr(win, DQ.atrN).at(-1)!;
  if (!(lim > 0)) return null;
  let hi = -Infinity, lo = Infinity, len = 0;
  for (let k = n; k >= 0 && len < DQ.maxBars; k--) {
    const h = Math.max(hi, win[k]!.h), l = Math.min(lo, win[k]!.l);
    if (h - l > lim + 1e-12) break;
    hi = h; lo = l; len++;
  }
  return len >= DQ.minBars ? { hi, lo, len } : null;
}

/** Rejoue D-Q : à la clôture d'une bougie (décision), s'il y a une base et que la clôture est du même côté que la moyenne 50 des
 *  bougies 4 h COMPLÈTES, ordre d'achat au-dessus du haut (vente sous le bas pour un short), valable DQ.validBars bougies, annulé
 *  si l'autre côté de la base casse avant. Exécution au niveau, ou à l'ouverture si elle saute le niveau (preneur). Stop de l'autre
 *  côté de la base (touché dès la bougie d'entrée : prudent). Objectif DQ.targetR × risque en faiseur s'il est traversé (sinon
 *  contact = sortie à l'ouverture suivante, preneur), barrière echec3 (D-K) comme en réel. Pas de stop suiveur, pas de moitié. */
export function replayDq(plan: ReplayPlan, c: Candle[], o: ReplayOpts, v: Variant): ReplayTrade[] {
  const out: ReplayTrade[] = [], W = REJEU.window, bar = INTERVAL_MS[plan.interval], H4 = 4 * 3_600_000;
  const allowShort = o.allowShort !== false, useEchec = o.echec !== false;
  const k4 = to4h(c), ma = smaSeries(k4.map((x) => x.c), DQ.ma4h);
  const maAt = (t: number): number | null => { // dernière bougie 4 h terminée au plus tard à t
    let lo = 0, hi = k4.length - 1, idx = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (k4[m]!.t + H4 <= t) { idx = m; lo = m + 1; } else hi = m - 1; }
    return idx >= 0 && Number.isFinite(ma[idx]!) ? ma[idx]! : null;
  };
  const windAt = (t: number) => { if (!o.btc1h) return null; const k = o.btc1h.filter((x) => x.t + 3_600_000 <= t); return btcWind(k.slice(-10)); };
  let i = W - 1;
  while (i < c.length - 2) {
    const decT = c[i]!.t + bar;
    if (o.from != null && decT < o.from) { i++; continue; }
    const base = dqBase(c.slice(Math.max(0, i - W + 1), i + 1)), m4 = maAt(decT), close = c[i]!.c;
    const side: Side | null = !base || m4 == null ? null : close > m4 ? "long" : close < m4 && allowShort ? "short" : null;
    if (!side || windBlocks(plan.asset, side, plan.family, windAt(decT))) { i++; continue; }
    const long = side === "long", s = long ? 1 : -1, trig = long ? base!.hi : base!.lo, stop = long ? base!.lo : base!.hi;
    let j = -1, entry = 0, m = i + 1;
    for (; m <= i + DQ.validBars && m < c.length; m++) {
      const b = c[m]!;
      if (long ? b.h > trig : b.l < trig) { j = m; entry = long ? Math.max(b.o, trig) : Math.min(b.o, trig); break; }
      if (long ? b.l < stop : b.h > stop) break; // l'autre côté casse d'abord : ordre annulé
    }
    if (j < 0) { i = Math.max(i + 1, Math.min(m, i + DQ.validBars)); continue; }
    const risk = Math.abs(entry - stop), target = entry + s * DQ.targetR * risk;
    let exit: number | null = null, reason = "", mfe = 0, best = -Infinity, exitFee = o.feePct, k = j;
    for (; k < c.length; k++) {
      const b = c[k]!, ext = long ? b.h : b.l;
      if (long ? b.l <= stop : b.h >= stop) { exit = k === j ? stop : long ? Math.min(b.o, stop) : Math.max(b.o, stop); reason = "stop_loss"; mfe = Math.max(mfe, s * (ext - entry) / risk); break; }
      const f = objectiveFill(side, b, target, true);
      if (f?.maker) { exit = f.exit; reason = "objectif"; exitFee = o.feePct * MAKER_TP.share; mfe = Math.max(mfe, s * (exit - entry) / risk); break; }
      mfe = Math.max(mfe, s * (ext - entry) / risk);
      let soft: string | null = f ? "objectif_touche" : null; // touché sans être traversé : sortie à l'ouverture suivante, preneur
      if (useEchec && k > j && k <= j + ECHEC.bars) best = Math.max(best, s * (ext - entry) / risk);
      if (!soft && useEchec && k === j + ECHEC.bars && best < ECHEC.minR) soft = "echec";
      if (soft) { if (k + 1 < c.length) { exit = c[k + 1]!.o; reason = soft; k++; } break; }
    }
    if (exit == null) break; // encore ouverte à la fin des bougies : non comptée
    out.push({ t: c[j]!.t, asset: plan.asset, family: plan.family, side, r: (s * (exit - entry) - o.feePct * entry - exitFee * exit) / risk, rExit: s * (exit - entry) / risk,
      mfeR: Math.round(mfe * 1000) / 1000, reason, variant: v.id, entry, exit, ...(plan.since != null ? { oos: c[j]!.t >= plan.since } : {}),
      regime: c[j - 1]!.c >= c[Math.max(0, j - 1 - Math.round(7 * 86_400_000 / bar))]!.c ? "haussier" : "baissier" });
    i = Math.max(k, i + 1);
  }
  return out;
}

/** 23/12 : critère de rejet COMMUN à toutes les variantes (règle de Ramos) : rejet si moins de `minN` trades hors échantillon,
 *  ou si le gain apparié hors échantillon (R moyen de la variante − R moyen de la base, mêmes bougies) est sous +`minGain` R par
 *  trade. Les frais ×2 se règlent au lancement (--frais2). Sans date de validation, tout est compté hors échantillon. */
export function pairedVerdict(trades: readonly ReplayTrade[], id: string, minGain = 0.1, minN = 50): { verdict: "passe" | "rejetée" | "pas de trade"; why: string; n: number; gain: number | null } {
  const dated = trades.some((t) => t.oos != null), oos = (v: string) => trades.filter((t) => t.variant === v && (!dated || t.oos === true));
  const xs = oos(id), b = oos("base"), avg = (a: readonly ReplayTrade[]) => a.reduce((s, x) => s + x.r, 0) / a.length;
  if (!xs.length) return { verdict: "pas de trade", why: `aucun trade ${id} hors échantillon`, n: 0, gain: null };
  const gain = Math.round((avg(xs) - (b.length ? avg(b) : 0)) * 1000) / 1000, g = `${gain >= 0 ? "+" : ""}${gain.toFixed(3).replace(".", ",")}`;
  if (xs.length < minN) return { verdict: "rejetée", why: `${xs.length} trades hors échantillon, moins de ${minN}`, n: xs.length, gain };
  if (gain < minGain - 1e-12) return { verdict: "rejetée", why: `gain apparié hors échantillon ${g} R par trade, sous +${String(minGain).replace(".", ",")} R`, n: xs.length, gain };
  return { verdict: "passe", why: `gain apparié hors échantillon ${g} R par trade sur ${xs.length} trades`, n: xs.length, gain };
}
