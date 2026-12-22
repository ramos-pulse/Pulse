// 23/12 (T-N, séance ponctuelle, technicien, proposition) : source « dp » (D-P du directeur), branchée EN PAPIER seulement.
// Contre-pied d'une bougie d'épuisement : pic = bougie (1 à DP_SRC.within avant la dernière close) au volume ≥ ×4 la moyenne des
// 20 précédentes ET qui donne un signal « volume » du moteur ; la dernière bougie close clôture de l'autre côté du milieu du pic
// (un seul contre-pied par pic). Stop au-delà de l'extrême depuis le pic. Même définition que la variante « dp » du rejeu (22/12).
import { setupSignal, type SetupParams } from "./setups.ts";
import type { Candle } from "./strategy.ts";
import type { Source, SourceCandle, SourceSignal } from "./sources.ts";

export const DP_SRC = { volMult: 4, within: 3, targetR: 2, maxBars: 3 } as const; // sortie fixe : 2 R, barrière de 3 bougies (echec3)

export function dpDetect(win: readonly SourceCandle[], spikeSide: (upTo: Candle[]) => "long" | "short" | null): { side: "long" | "short"; stop: number; entry: number; at: number; event: string } | null {
  const n = win.length - 1;
  if (n < 25) return null;
  const last = win[n]!;
  for (let back = 1; back <= DP_SRC.within; back++) {
    const s = n - back, k = win[s]!, prev = win.slice(s - 20, s).map((x) => x.v ?? 0);
    if (prev.length < 20 || prev.some((v) => !(v > 0))) continue;
    if (!((k.v ?? 0) >= DP_SRC.volMult * (prev.reduce((a, v) => a + v, 0) / 20))) continue;
    const side = spikeSide(win.slice(0, s + 1) as Candle[]);
    if (!side) continue;
    const up = side === "long", mid = (k.h + k.l) / 2;
    const beyond = (b: SourceCandle) => (up ? b.c < b.o && b.c < mid : b.c > b.o && b.c > mid);
    if (!beyond(last) || win.slice(s + 1, n).some(beyond)) return null; // le pic le plus récent décide ; un seul contre-pied par pic
    const seg = win.slice(s, n + 1), stop = up ? Math.max(...seg.map((b) => b.h)) : Math.min(...seg.map((b) => b.l));
    if (up ? !(stop > last.c) : !(stop < last.c)) return null;
    return { side: up ? "short" : "long", stop, entry: last.c, at: last.t, event: `pic-${k.t}` };
  }
  return null;
}

/** Source D-P sur les réglages d'un plan « volume » (ceux du moteur). */
export function dpSource(params: SetupParams): Source {
  return {
    id: "dp",
    signal(asset, candles): SourceSignal | null {
      const d = dpDetect(candles, (w) => setupSignal("volume", w, true, params, undefined, "perps").side ?? null);
      return d ? { source: "dp", asset, side: d.side, entry: d.entry, stop: d.stop, targetR: DP_SRC.targetR, maxBars: DP_SRC.maxBars, at: d.at, event: d.event } : null;
    },
  };
}
