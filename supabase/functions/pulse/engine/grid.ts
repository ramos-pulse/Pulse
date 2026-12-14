// GRILLE (29/11, bot 2) — pur et testable.
// Quand un marché fait du surplace (le prix revient sans cesse dans sa zone), une échelle d'ordres « faiseur » est posée
// autour du prix : achats sous le prix, ventes au-dessus. Chaque ordre exécuté est revendu (ou racheté) un cran plus loin.
// Protections : stop si le prix sort de l'échelle d'un écart de plus (cassure), durée maximale, cran minimum pour couvrir
// les frais. Pour l'instant : testée par le chercheur et suivie À BLANC (aucun ordre réel).
import { atr, type BacktestResult, type Candle, summarize } from "./strategy.ts";

export interface GridParams { n: number; stepAtr: number; look: number; maxDrift: number; stopAtr: number; holdH: number }
export const GRID = { makerFee: 0.0002, minStepPct: 0.003, leverage: 2, cooldownBars: 6, crossPct: 0.0005 }; // 14/12 : un ordre au repos ne s'exécute que si le prix traverse son niveau de 0,05 %

/**
 * 14/12 : version du rejeu des grilles, écrite dans test.gridV. Une grille jugée avec un rejeu plus ancien (gridV absent ou
 * différent) est rejugée en premier par la revalidation, avec la même porte (GATE) : ses résultats d'avant étaient trop beaux.
 */
export const GRID_REPLAY_V = 3; // 3 (14/12 soir) : un seul côté chargé à la fois, comme le réel
export const gridStale = (family: string, test: { gridV?: number } | null | undefined): boolean => family === "grille" && test?.gridV !== GRID_REPLAY_V;

export function sanitizeGrid(x: unknown): GridParams | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>, num = (k: string, lo: number, hi: number) => { const v = Number(o[k]); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null; };
  const n = num("n", 1, 4), s = num("stepAtr", 0.2, 3), l = num("look", 12, 240), d = num("maxDrift", 0.1, 1), st = num("stopAtr", 0.5, 4), h = num("holdH", 6, 168);
  return n && s && l && d && st && h ? { n: Math.round(n), stepAtr: s, look: Math.round(l), maxDrift: d, stopAtr: st, holdH: Math.round(h) } : null;
}

/** Marché « en surplace » : sur `look` bougies, le déplacement net est petit devant la largeur de la zone. */
export function isRanging(c: Candle[], i: number, P: GridParams): boolean {
  if (i < P.look) return false;
  let hi = -Infinity, lo = Infinity;
  for (let k = i - P.look; k <= i; k++) { hi = Math.max(hi, c[k]!.h); lo = Math.min(lo, c[k]!.l); }
  return hi > lo && Math.abs(c[i]!.c - c[i - P.look]!.c) / (hi - lo) <= P.maxDrift;
}

interface Unit { side: "long" | "short"; entry: number; tp: number; level: number; t: number }
/**
 * Rejoue la grille bougie par bougie. Un ordre posé à un niveau s'exécute quand la bougie touche ce niveau ; sa revente
 * (un cran plus loin) n'est possible qu'à partir de la bougie SUIVANTE (prudent : on ignore l'ordre des mouvements dans une
 * bougie). Chaque niveau engage 1/n du capital × levier 2. Frais : faiseur à l'entrée et à la sortie normale, preneur au stop.
 * 14/12 (S1 du directeur, go A de Ramos) : un ordre (entrée ou revente) ne s'exécute que si la bougie TRAVERSE son niveau de
 * GRID.crossPct (un simple contact ne suffit pas) ; sur la bougie de cassure, les niveaux du côté cassé que la bougie traverse
 * sont comptés exécutés puis stoppés (avant : la cassure passait avant les ordres, un krach à travers l'échelle coûtait 0).
 * 14/12 soir (relecture du directeur) : un seul côté chargé à la fois, comme le réel (planGrid annule les entrées de l'autre côté
 * tant que l'inventaire n'est pas revenu à plat). Côté tenu au début de la bougie → seuls ses niveaux s'exécutent (cassure comprise) ;
 * à plat, une bougie qui traverse des deux côtés n'ouvre que le côté dont le premier niveau traversé est le plus près de l'ouverture.
 */
export function backtestGrid(c: Candle[], P: GridParams, o: { feePct: number; hourlyCost?: number; barHours?: number }): BacktestResult {
  const a = atr(c, 14), log: BacktestResult["log"] = [], unitW = GRID.leverage / P.n, bh = o.barHours ?? 1;
  let eq = 1, peak = 1, dd = 0, grid: { center: number; step: number; start: number; i0: number } | null = null, units: Unit[] = [], cool = 0;
  const book = (u: Unit, exit: number, reason: string, t: number, taker: boolean) => {
    const move = u.side === "long" ? exit / u.entry - 1 : u.entry / exit - 1;
    const cost = GRID.makerFee + (taker ? o.feePct : GRID.makerFee) + (o.hourlyCost ?? 0) * ((t - u.t) / 3_600_000);
    const pnl = (move - cost) * unitW;
    eq *= 1 + pnl; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak);
    log.push({ side: u.side, entry: u.entry, exit, pnlPct: pnl * 100, reason, t, t0: u.t });
  };
  for (let i = Math.max(P.look, 15); i < c.length; i++) {
    const k = c[i]!;
    if (!grid) {
      if (i < cool || !isRanging(c, i, P)) continue;
      const step = P.stepAtr * (a[i] ?? 0);
      if (!(step / k.c >= GRID.minStepPct)) continue; // le cran doit couvrir largement les frais
      grid = { center: k.c, step, start: k.t, i0: i }; units = [];
      continue;
    }
    const { center, step } = grid, edge = P.n * step + P.stopAtr * (a[grid.i0] ?? step);
    const below = (lvPx: number) => k.l <= lvPx * (1 - GRID.crossPct), above = (lvPx: number) => k.h >= lvPx * (1 + GRID.crossPct);
    const held = units[0]?.side ?? null; // côté chargé au début de la bougie (un seul à la fois)
    // 1. cassure : les niveaux traversés du côté cassé sont exécutés, puis tout est fermé au prix d'ouverture ou au seuil (preneur)
    if (k.l <= center - edge || k.h >= center + edge) {
      const down = k.l <= center - edge, px = down ? Math.min(k.o, center - edge) : Math.max(k.o, center + edge);
      for (let lv = 1; lv <= P.n; lv++) {
        const lvPx = down ? center - lv * step : center + lv * step, side = down ? "long" as const : "short" as const;
        if ((!held || held === side) && (down ? below(lvPx) : above(lvPx)) && !units.some((u) => u.side === side && u.level === lv)) units.push({ side, entry: lvPx, tp: down ? lvPx + step : lvPx - step, level: lv, t: k.t });
      }
      for (const u of units) book(u, px, "grille_cassure", k.t, true);
      grid = null; units = []; cool = i + GRID.cooldownBars; continue;
    }
    // 2. reventes (unités ouvertes avant cette bougie)
    units = units.filter((u) => {
      const hit = u.side === "long" ? above(u.tp) : below(u.tp);
      if (hit && u.t < k.t) { book(u, u.tp, "grille_cran", k.t, false); return false; }
      return true;
    });
    // 3. nouveaux ordres exécutés (un seul par niveau à la fois), du seul côté chargé ; à plat, le côté traversé le plus près de l'ouverture
    let open: "long" | "short" | null = held;
    if (!open) {
      const b = below(center - step), s = above(center + step);
      open = b && s ? (k.o - (center - step) <= center + step - k.o ? "long" : "short") : b ? "long" : s ? "short" : null;
    }
    for (let lv = 1; lv <= P.n; lv++) {
      const buy = center - lv * step, sell = center + lv * step;
      if (open === "long" && below(buy) && !units.some((u) => u.side === "long" && u.level === lv)) units.push({ side: "long", entry: buy, tp: buy + step, level: lv, t: k.t });
      if (open === "short" && above(sell) && !units.some((u) => u.side === "short" && u.level === lv)) units.push({ side: "short", entry: sell, tp: sell - step, level: lv, t: k.t });
    }
    // 4. durée maximale : tout est fermé à la clôture, la grille sera reposée autour du nouveau prix
    if ((i - grid.i0) * bh >= P.holdH) { for (const u of units) book(u, k.c, "grille_temps", k.t, true); grid = null; units = []; }
  }
  const last = c.at(-1);
  if (last) for (const u of units) book(u, last.c, "grille_fin", last.t, true);
  return summarize(log, { maxDd: dd, equity: eq }, c[0], last);
}

export function describeGrid(P: GridParams): string {
  const v = (x: number) => String(Math.round(x * 100) / 100).replace(".", ",");
  return `grille : ${P.n} niveau${P.n > 1 ? "x" : ""} de chaque côté, cran ${v(P.stepAtr)} ATR, posée quand le prix fait du surplace sur ${P.look} bougies, coupée si cassure (${v(P.stopAtr)} ATR au-delà) ou après ${P.holdH} h`;
}
