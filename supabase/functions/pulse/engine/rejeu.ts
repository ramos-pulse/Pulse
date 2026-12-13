// 13/12 (demande de Ramos, proposition) : REJEU DES ENTRÉES du bot 2, hors ligne, sans argent réel.
// Rejoue les signaux d'entrée ACTUELS du moteur (trendSignal / setupSignal, mêmes fonctions qu'en réel), famille par famille,
// avec le stop et les sorties actuels (stop suiveur, moitié à hr R, stop à l'entrée + frais à 1,5 R, durée maximale et
// prolongation, funding laissé courir, recul P7 si actif, E-L pour les longs), frais compris.
// Pas de regard vers le futur : le signal est décidé sur la bougie i CLOSE (fenêtre candles[..i]), l'entrée se fait à
// l'OUVERTURE de la bougie i+1 (i+2 pour un long confirmé E-L). Les sorties logicielles décidées à la clôture d'une bougie
// sont exécutées à l'ouverture de la suivante ; stop et objectif sont touchés pendant la bougie (stop d'abord si les deux).
// Fonctions pures (aucun réseau) : le script scripts/rejeu-entrees.ts télécharge les bougies et appelle replayPlan.
// Une VARIANTE de signal s'ajoute dans VARIANTS (un filtre et/ou des bougies de confirmation) et se compare à la base
// sur exactement les mêmes bougies.
import { atr, beStop, btcWind, ema, exitCheck, HALF, INTERVAL_MS, PARTIAL, reculSignal, trailStop, trendSignal, DEFAULT_PARAMS, type Candle, type Interval, type Params, type ReculParams, type Side, type Signal, windBlocks } from "./strategy.ts";
import { extendOnTime, isSetup, keepStop, runnerStop, RUNNER, setupExit, setupSignal, trailParams, TRAILING, type Extra, type FundingParams, type SetupFamily, type SetupParams, type SetupSignal } from "./setups.ts";
import { EL } from "./entreeLong.ts";

export const REJEU = { window: 400, days: 60 };

export interface ReplayPlan { asset: string; family: "tendance" | SetupFamily; params: Params | SetupParams; interval: Interval }
export interface ReplayOpts {
  feePct: number;              // frais + glissement PAR CÔTÉ (fraction du prix)
  from?: number;               // premières décisions à partir de cet instant (ms) ; avant : échauffement des indicateurs
  allowShort?: boolean;        // défaut true
  el?: boolean;                // E-L (long confirmé par la bougie suivante) ; défaut EL.on
  partialTp?: boolean;         // stop à l'entrée + frais à 1,5 R ; défaut true (comme cfg.partialTp)
  half?: boolean;              // moitié vendue à hr R si la stratégie est « half » ; défaut true (comme cfg.half)
  recul?: ReculParams;         // P7 ; coupé par défaut
  btc1h?: Candle[];            // pour le « vent du marché » (windBlocks) ; absent = pas de filtre
  extra?: Extra;               // historique du funding (famille funding)
}
export interface Ctx { win: Candle[]; side: Side; sig: Signal; plan: ReplayPlan }
/** Variante d'entrée : `signal` remplace le signal du moteur (nouveau signal à tester, même fenêtre de bougies closes) ;
 *  `accept` filtre un signal ; `confirm` = bougies closes de plus dans le sens du signal avant d'entrer. */
export interface Variant { id: string; label: string; signal?: (win: Candle[], plan: ReplayPlan, allowShort: boolean, extra?: Extra) => SetupSignal | Signal; accept?: (x: Ctx) => boolean; confirm?: number }
export interface ReplayTrade { t: number; asset: string; family: string; side: Side; r: number; mfeR: number; reason: string; variant: string; entry: number; exit: number }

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
];
export const variantOf = (id: string) => VARIANTS.find((v) => v.id === id);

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
    if (!sig.side || windBlocks(plan.asset, sig.side, plan.family, windAt(decT)) || (v.accept && !v.accept({ win, side: sig.side, sig, plan }))) { i++; continue; }
    const side = sig.side, dist0 = Math.abs(sig.price - sig.stop);
    if (!(dist0 > 0)) { i++; continue; }
    // entrée : ouverture de la bougie suivante, ou après les bougies de confirmation (E-L pour les longs, `confirm` de la variante)
    const px = c[i + 1]!.o, conf = (useEl && side === "long" ? 1 : 0) + (v.confirm ?? 0);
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
    const risk = Math.abs(entry - stop);
    let target = "target" in sig && sig.target != null ? (sig.target as number) + (entry - sig.price) : undefined;
    let best = entry, peak = entry, mfe = 0, halfDone = false, partDone = false, half: { px: number; frac: number } | undefined;
    let runner = false, holdIdx = j, holdT = c[j]!.t, exit: number | null = null, reason = "", k = j;
    const s = side === "long" ? 1 : -1;
    for (; k < c.length; k++) {
      const b = c[k]!;
      // 1) pendant la bougie : stop d'abord (prudent), puis objectif
      if (side === "long" ? b.l <= stop : b.h >= stop) {
        exit = side === "long" ? Math.min(b.o, stop) : Math.max(b.o, stop);
        reason = runner ? "trailing_stop" : (side === "long" ? stop >= entry : stop <= entry) ? "trailing_stop" : "stop_loss";
        mfe = Math.max(mfe, s * ((side === "long" ? b.h : b.l) - entry) / risk); break;
      }
      if (!trailing && target != null && (side === "long" ? b.h >= target : b.l <= target)) { exit = side === "long" ? Math.max(b.o, target) : Math.min(b.o, target); reason = "objectif"; mfe = Math.max(mfe, s * (exit - entry) / risk); break; }
      const ext = side === "long" ? b.h : b.l;
      mfe = Math.max(mfe, s * (ext - entry) / risk); peak = side === "long" ? Math.max(peak, ext) : Math.min(peak, ext);
      // 2) prises de bénéfices touchées pendant la bougie (le réel les juge chaque minute)
      if (trailing && (o.partialTp ?? true) && !partDone && s * (ext - entry) >= PARTIAL.atR * risk) { partDone = true; stop = beStop(side, stop, entry, o.feePct); }
      if (trailing && (o.partialTp ?? true) && (o.half ?? true) && hp.half && !halfDone && s * (ext - entry) >= hAt * risk) {
        halfDone = true; half = { px: entry + s * hAt * risk, frac: hFrac }; stop = beStop(side, stop, entry, o.feePct);
      }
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
      if (!soft && o.recul?.on && reculSignal(side, entry, risk, peak, b.c, o.recul)) soft = "recul";
      if (soft) { if (k + 1 < c.length) { exit = c[k + 1]!.o; reason = soft; k++; } break; }
    }
    if (exit == null) break; // position encore ouverte à la fin des bougies : non comptée
    out.push({ t: c[j]!.t, asset: plan.asset, family: plan.family, side, r: netR(side, entry, risk, exit, o.feePct, half), mfeR: Math.round(mfe * 1000) / 1000, reason, variant: v.id, entry, exit });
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
