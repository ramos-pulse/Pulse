// 23/12 (séance groupée, technicien, proposition) : REJEU de la source C-J sur l'historique (hl_liq + bougies 1 h), APPARIÉ à un
// témoin : à la même heure, les marchés SANS cascade candidate, même sens, même construction d'entrée, de stop et de sortie.
// Règles communes appliquées (pickSignals : un trade par marché, une position par côté et par heure). Frais ×2 (fixedR).
// Critère du directeur, écrit avant le run : ≥ 50 trades de test, PF ≥ 1,2, ≥ +0,1 R par trade de mieux que le témoin,
// positif en haussier ET en baissier (BTC au-dessus / en dessous de sa moyenne des 720 h), ≥ 3 signaux par semaine.
import { fixedExitOnCandles, fixedR, fixedTarget, pickSignals, type Side, type SourceCandle, type SourceSignal } from "./sources.ts";
import { atrAt, CJ, cjScan, HOUR, type LiqHour } from "./sourceCj.ts";

export const CJ_GATE = { minTrades: 50, minPf: 1.2, minEdgeR: 0.1, minPerWeek: 3, regimeHours: 720 } as const;

export interface CjTrade { asset: string; side: Side; at: number; r: number; witness: number | null; nWitness: number; regime: "haussier" | "baissier" | "?"; why: string }
export interface CjMarket { candles: SourceCandle[]; liq: LiqHour[] }

/** R d'une position à sortie fixe ouverte à la clôture de la bougie i (stop au-delà de l'extrême, comme C-J). null si non jouable. */
export function fixedTradeR(c: readonly SourceCandle[], i: number, side: Side, fee: number): { r: number; why: string } | null {
  const k = c[i]!, atr = atrAt(c, i); if (atr == null) return null;
  const stop = side === "long" ? k.l - CJ.stopAtr * atr : k.h + CJ.stopAtr * atr;
  const target = fixedTarget(side, k.c, stop, CJ.targetR); if (target == null) return null;
  const after = c.slice(i + 1, i + 1 + CJ.maxBars);
  if (after.length < CJ.maxBars || after.some((b, j) => b.t !== k.t + (j + 1) * HOUR)) return null; // trou dans les bougies : non jugé
  const x = fixedExitOnCandles({ side, stop, target, openedAt: k.t + HOUR, maxBars: CJ.maxBars }, after, HOUR);
  if (!x) return null;
  const r = fixedR(side, k.c, stop, x.px, fee);
  return r == null ? null : { r, why: x.why };
}

function regimeAt(btc: readonly SourceCandle[] | undefined, idx: Map<number, number> | undefined, t: number): "haussier" | "baissier" | "?" {
  const i = idx?.get(t); if (btc == null || i == null || i < CJ_GATE.regimeHours) return "?";
  let s = 0; for (let k = i - CJ_GATE.regimeHours; k < i; k++) s += btc[k]!.c;
  return btc[i]!.c >= s / CJ_GATE.regimeHours ? "haussier" : "baissier";
}

export function replayCj(markets: Record<string, CjMarket>, fee: number, until = Infinity): CjTrade[] {
  const idx: Record<string, Map<number, number>> = {}, cand: Record<string, Set<number>> = {};
  const sigs: (SourceSignal & { ratio: number })[] = [];
  for (const [asset, m] of Object.entries(markets)) {
    idx[asset] = new Map(m.candles.map((k, i) => [k.t, i]));
    cand[asset] = new Set<number>();
    for (const s of cjScan(m.candles, m.liq, cand[asset])) if (s.at < until)
      sigs.push({ source: "cj", asset, side: s.side, entry: s.entry, stop: s.stop, targetR: CJ.targetR, maxBars: CJ.maxBars, at: s.at, event: s.event, ratio: s.ratio });
  }
  const hours = [...new Set(sigs.map((s) => s.at))].sort((a, b) => a - b);
  const busy = new Map<string, { side: Side; until: number }>(), lastBySide: Partial<Record<Side, number>> = {};
  const out: CjTrade[] = [];
  for (const t of hours) {
    for (const [a, b] of busy) if (b.until <= t + HOUR) busy.delete(a);
    const batch = sigs.filter((s) => s.at === t).sort((a, b) => b.ratio - a.ratio); // à la même heure : la plus forte cascade d'abord
    const { take } = pickSignals(batch.map((s, j) => ({ ...s, at: s.at + j })), { held: [...busy].map(([asset, b]) => ({ asset, side: b.side })), lastBySide, now: t + HOUR });
    for (const s of take) {
      const m = markets[s.asset]!, i = idx[s.asset]!.get(t)!;
      const tr = fixedTradeR(m.candles, i, s.side, fee); if (!tr) continue;
      busy.set(s.asset, { side: s.side, until: t + HOUR * (1 + CJ.maxBars) }); lastBySide[s.side] = t + HOUR;
      // témoin : marchés sans cascade candidate à cette heure (aucun côté), même sens, même construction
      const ws: number[] = [];
      for (const [a, mm] of Object.entries(markets)) {
        if (a === s.asset || cand[a]!.has(t)) continue;
        const j = idx[a]!.get(t); if (j == null) continue;
        const w = fixedTradeR(mm.candles, j, s.side, fee); if (w) ws.push(w.r);
      }
      out.push({ asset: s.asset, side: s.side, at: t, r: tr.r, witness: ws.length ? ws.reduce((x, y) => x + y, 0) / ws.length : null, nWitness: ws.length, regime: regimeAt(markets.BTC?.candles, idx.BTC, t), why: tr.why });
    }
  }
  return out;
}

export interface CjVerdict { n: number; pf: number; meanR: number; edge: number | null; paired: number; bull: { n: number; sumR: number }; bear: { n: number; sumR: number }; perWeek: number; ok: Record<string, boolean>; pass: boolean }

export function cjVerdict(ts: readonly CjTrade[]): CjVerdict {
  const n = ts.length, pos = ts.filter((x) => x.r > 0).reduce((a, x) => a + x.r, 0), neg = -ts.filter((x) => x.r < 0).reduce((a, x) => a + x.r, 0);
  const pf = neg > 0 ? pos / neg : pos > 0 ? Infinity : 0, meanR = n ? ts.reduce((a, x) => a + x.r, 0) / n : 0;
  const pr = ts.filter((x) => x.witness != null), edge = pr.length ? pr.reduce((a, x) => a + x.r - x.witness!, 0) / pr.length : null;
  const reg = (g: string) => { const xs = ts.filter((x) => x.regime === g); return { n: xs.length, sumR: xs.reduce((a, x) => a + x.r, 0) }; };
  const bull = reg("haussier"), bear = reg("baissier");
  const span = n > 1 ? (ts[n - 1]!.at - ts[0]!.at) / (7 * 86_400_000) : 0, perWeek = span > 0 ? n / span : 0;
  const ok = {
    trades: n >= CJ_GATE.minTrades, pf: pf >= CJ_GATE.minPf, temoin: edge != null && edge >= CJ_GATE.minEdgeR,
    haussier: bull.n > 0 && bull.sumR > 0, baissier: bear.n > 0 && bear.sumR > 0, frequence: perWeek >= CJ_GATE.minPerWeek,
  };
  return { n, pf, meanR, edge, paired: pr.length, bull, bear, perWeek, ok, pass: Object.values(ok).every(Boolean) };
}
