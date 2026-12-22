// 23/12 (T-N, séance ponctuelle, technicien, proposition) : CIRCUIT PAPIER des sources. Logique pure : les bougies sont fournies,
// aucun ordre, aucun appel réseau. Chaque passage : (1) les positions de papier ouvertes sont jugées sur les bougies closes
// (sortie fixe : stop d'abord, objectif, barrière de temps), résultat net en R (frais ×2), compteur SPRT de leur source mis à jour ;
// (2) les signaux des sources actives passent les règles communes (pickSignals) et ouvrent des positions de papier.
import { fixedExitOnCandles, fixedR, fixedTarget, pickSignals, type Side, type Source, type SourceCandle, type SourceSignal } from "./sources.ts";
import { sprtStep, type SourceActive, type SprtState } from "./selection.ts";

export interface PaperPos { source: string; asset: string; side: Side; entry: number; stop: number; target: number; maxBars: number; ivMs: number; openedAt: number; event?: string }
export interface PaperClosed extends PaperPos { exit: number; why: "stop_loss" | "objectif" | "temps"; r: number; closedAt: number }
export interface SrcPaper { open: PaperPos[]; closed: PaperClosed[]; sprt: Record<string, SprtState>; lastBySide: Partial<Record<Side, number>>; seen: Record<string, number> }
export const SRC_PAPER = { maxClosed: 100 };
export function srcPaperNew(): SrcPaper { return { open: [], closed: [], sprt: {}, lastBySide: {}, seen: {} }; }

export interface Feed { source: Source; asset: string; ivMs: number; candles: readonly SourceCandle[] } // bougies CLOSES seulement

export function paperStep(st0: SrcPaper | undefined, actives: readonly SourceActive[], feeds: readonly Feed[], held: readonly { asset: string; side: Side }[], now: number, feeOf: (asset: string) => number): { st: SrcPaper; notes: string[] } {
  const st: SrcPaper = st0 ? { ...st0, open: [...st0.open], closed: [...st0.closed], sprt: { ...st0.sprt }, lastBySide: { ...st0.lastBySide }, seen: { ...st0.seen } } : srcPaperNew();
  const notes: string[] = [];
  const candlesOf = (asset: string, ivMs: number) => feeds.find((f) => f.asset === asset && f.ivMs === ivMs)?.candles;
  // (1) positions de papier ouvertes
  for (const p of [...st.open]) {
    const c = candlesOf(p.asset, p.ivMs);
    if (!c) continue; // pas de bougies ce passage : jugée plus tard, jamais sur un trou
    const x = fixedExitOnCandles(p, c, p.ivMs);
    if (!x) continue;
    const r = fixedR(p.side, p.entry, p.stop, x.px, feeOf(p.asset));
    st.open = st.open.filter((q) => q !== p);
    if (r == null) continue;
    const rr = Math.round(r * 1000) / 1000;
    st.closed = [...st.closed, { ...p, exit: x.px, why: x.why, r: rr, closedAt: x.t }].slice(-SRC_PAPER.maxClosed);
    st.sprt[p.source] = sprtStep(st.sprt[p.source], rr, now);
    notes.push(`papier ${p.source} ${p.asset} : ${x.why}, ${rr >= 0 ? "+" : ""}${rr} R (SPRT ${st.sprt[p.source]!.verdict})`);
  }
  // (2) nouveaux signaux des sources actives, non arrêtées par le SPRT
  const ok = new Set(actives.filter((a) => st.sprt[a.id]?.verdict !== "arreter").map((a) => a.id));
  const sigs: (SourceSignal & { ivMs: number })[] = [];
  for (const f of feeds) {
    if (!ok.has(f.source.id) || f.candles.length < 2) continue;
    const key = `${f.source.id}|${f.asset}|${f.ivMs}`, lastT = f.candles.at(-1)!.t;
    if (st.seen[key] === lastT) continue; // une seule lecture par bougie close
    st.seen[key] = lastT;
    const s = f.source.signal(f.asset, f.candles);
    if (s) sigs.push({ ...s, ivMs: f.ivMs });
  }
  const pick = pickSignals(sigs, { held: [...held, ...st.open], lastBySide: st.lastBySide, now });
  for (const r of pick.refused) notes.push(`papier ${r.s.source} ${r.s.asset} refusé : ${r.why}`);
  for (const s of pick.take as (SourceSignal & { ivMs: number })[]) {
    const target = fixedTarget(s.side, s.entry, s.stop, s.targetR);
    if (target == null) continue;
    st.open.push({ source: s.source, asset: s.asset, side: s.side, entry: s.entry, stop: s.stop, target, maxBars: s.maxBars, ivMs: s.ivMs, openedAt: s.at + s.ivMs, ...(s.event ? { event: s.event } : {}) });
    st.lastBySide[s.side] = now;
    notes.push(`papier ${s.source} ${s.asset} : ${s.side} noté (pas d'ordre réel)`);
  }
  return { st, notes };
}
