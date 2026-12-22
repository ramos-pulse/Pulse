// 23/12 (T-N, brique 1, technicien, proposition) : socle commun des sources de signaux.
// Chaque source (C-J retour après cascade, D-P contre-pied, C-H consensus…) ne fait que produire un SourceSignal.
// Les règles ci-dessous sont les mêmes pour toutes : un seul circuit d'exécution décide, jamais la source.
// Fonctions pures : rien n'est branché en réel par ce fichier (aucun ordre, aucun appel réseau).

export type Side = "long" | "short";

export interface SourceSignal {
  source: string;   // id de la source, présent dans SOURCES.priority
  asset: string;    // marché Hyperliquid (ex. « BTC »)
  side: Side;
  entry: number;    // prix de référence du signal
  stop: number;     // stop au-delà de l'événement
  targetR: number;  // objectif en multiples du risque
  maxBars: number;  // barrière de temps, en bougies de l'intervalle du signal
  at: number;       // heure du signal (ms)
  event?: string;   // clé de l'événement (même pic vu par deux sources = un seul pari)
}

/** 23/12 (T-N, séance ponctuelle) : une source ne fait que lire des bougies (et ses données) et rendre un signal, ou rien. */
export interface SourceCandle { t: number; o: number; h: number; l: number; c: number; v?: number }
export interface Source {
  id: string; // présent dans SOURCES.priority
  signal(asset: string, candles: readonly SourceCandle[], data?: unknown): SourceSignal | null;
}

export const SOURCES = {
  // ordre fixé d'avance : en cas de même événement, la première source de la liste gagne. Ajouter une source = un essai compté.
  priority: ["cj", "dp", "ch"] as readonly string[],
  sideGapMs: 3_600_000, // une position par côté et par heure, toutes sources confondues
};

const finite = (x: number): boolean => typeof x === "number" && Number.isFinite(x);

/** Raison du refus d'un signal mal formé, ou null s'il est valable. */
export function signalWhy(s: SourceSignal): string | null {
  if (![s.entry, s.stop, s.targetR, s.maxBars].every(finite)) return "valeur non finie";
  if (s.entry <= 0 || s.stop <= 0) return "prix ≤ 0";
  const risk = s.side === "long" ? s.entry - s.stop : s.stop - s.entry;
  if (!(risk > 0)) return "stop du mauvais côté ou risque nul";
  if (!(s.targetR > 0)) return "objectif ≤ 0 R";
  if (!(s.maxBars >= 1)) return "barrière de temps nulle";
  return null;
}

export interface PickCtx {
  held: readonly { asset: string; side: Side }[];   // positions ouvertes (toutes sources et plans)
  lastBySide: Partial<Record<Side, number>>;        // heure de la dernière entrée de chaque côté
  now: number;
  priority?: readonly string[];
}

/** Applique les règles communes à un lot de signaux d'un même passage. */
export function pickSignals(signals: readonly SourceSignal[], ctx: PickCtx): { take: SourceSignal[]; refused: { s: SourceSignal; why: string }[] } {
  const prio = ctx.priority ?? SOURCES.priority;
  const refused: { s: SourceSignal; why: string }[] = [];
  const no = (s: SourceSignal, why: string) => { refused.push({ s, why }); };
  const rank = (s: SourceSignal) => prio.indexOf(s.source);
  const ok: SourceSignal[] = [];
  for (const s of signals) {
    const why = rank(s) < 0 ? "source inconnue" : signalWhy(s);
    if (why) no(s, why); else ok.push(s);
  }
  // deux sens opposés sur un même marché dans le lot : aucun des deux (les sources se contredisent)
  const sides = new Map<string, Set<Side>>();
  for (const s of ok) sides.set(s.asset, (sides.get(s.asset) ?? new Set<Side>()).add(s.side));
  const sorted = ok.filter((s) => {
    if (sides.get(s.asset)!.size > 1) { no(s, "signaux opposés sur ce marché"); return false; }
    return true;
  }).sort((a, b) => rank(a) - rank(b) || a.at - b.at);
  const heldAssets = new Set(ctx.held.map((h) => h.asset));
  const seenEvent = new Set<string>();
  const seenAsset = new Set<string>();
  const sideAt: Partial<Record<Side, number>> = { ...ctx.lastBySide };
  const take: SourceSignal[] = [];
  for (const s of sorted) {
    const ev = s.event != null ? `${s.asset}|${s.event}` : null;
    if (ev && seenEvent.has(ev)) { no(s, "même événement déjà pris par une source prioritaire"); continue; }
    if (heldAssets.has(s.asset)) { no(s, "marché déjà tenu"); continue; }
    if (seenAsset.has(s.asset)) { no(s, "un seul trade par marché"); continue; }
    const last = sideAt[s.side];
    if (last != null && ctx.now - last < SOURCES.sideGapMs) { no(s, "une position par côté et par heure"); continue; }
    take.push(s);
    if (ev) seenEvent.add(ev);
    seenAsset.add(s.asset);
    sideAt[s.side] = ctx.now;
  }
  return { take, refused };
}

/** Objectif fixe : entrée ± R × risque ; null si le stop est du mauvais côté. */
export function fixedTarget(side: Side, entry: number, stop: number, r: number): number | null {
  const risk = side === "long" ? entry - stop : stop - entry;
  if (!(risk > 0) || !(r > 0)) return null;
  return side === "long" ? entry + r * risk : entry - r * risk;
}

/** Sortie « fixe » : stop d'abord, puis objectif, puis barrière de temps. Pas de stop suiveur, pas de moitié. */
export function fixedExit(p: { side: Side; stop: number; target: number | null; openedAt: number }, price: number, now: number, maxBars: number, ivMs: number): "stop_loss" | "objectif" | "temps" | null {
  if (!finite(price)) return null;
  const long = p.side === "long";
  if (long ? price <= p.stop : price >= p.stop) return "stop_loss";
  if (p.target != null && (long ? price >= p.target : price <= p.target)) return "objectif";
  if (finite(p.openedAt) && maxBars >= 1 && ivMs > 0 && now - p.openedAt >= maxBars * ivMs) return "temps";
  return null;
}

/** 23/12 (T-N) : clé d'une position « fixe » (sortie fixe). Champs ajoutés à la position du bot 2. */
export interface FixedFields { exitMode?: "fixe"; target?: number; maxBars?: number; sourceId?: string }

/** 23/12 (T-N) : résultat net en R d'une sortie, frais aller et retour comptés `feeMult` fois (×2 = règle de la porte). */
export function fixedR(side: Side, entry: number, stop: number, exit: number, feePct: number, feeMult = 2): number | null {
  const risk = side === "long" ? entry - stop : stop - entry;
  if (!(risk > 0) || ![entry, exit, feePct].every(finite)) return null;
  const gross = side === "long" ? exit - entry : entry - exit;
  return (gross - feeMult * 2 * feePct * entry) / risk;
}

/** 23/12 (T-N) : sortie fixe d'une position de papier sur les bougies closes depuis son ouverture (stop d'abord si une bougie
 *  touche les deux : hypothèse prudente). Rend le prix et la raison, ou null si rien n'est encore touché. */
export function fixedExitOnCandles(p: { side: Side; stop: number; target: number; openedAt: number; maxBars: number }, candles: readonly SourceCandle[], ivMs: number): { px: number; why: "stop_loss" | "objectif" | "temps"; t: number } | null {
  const long = p.side === "long";
  const after = candles.filter((k) => k.t >= p.openedAt);
  for (let i = 0; i < after.length; i++) {
    const k = after[i]!;
    if (long ? k.l <= p.stop : k.h >= p.stop) return { px: p.stop, why: "stop_loss", t: k.t };
    if (long ? k.h >= p.target : k.l <= p.target) return { px: p.target, why: "objectif", t: k.t };
    if (i + 1 >= p.maxBars) return { px: k.c, why: "temps", t: k.t + ivMs };
  }
  return null;
}
