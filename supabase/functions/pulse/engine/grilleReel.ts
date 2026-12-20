// 14/12 GRILLE EN RÉEL — version 1 (fonctions pures) + version 2 (runGridTick, branché dans runHlTick derrière config.gridLive,
// coupé par défaut ; go A de Ramos du 14/12, étape 3).
// Conditions chiffrées du directeur (« grilles en réel : risque », 14/12) codées en constantes (GRID_LIVE), plan du technicien :
//  - une seule grille ouverte pendant les 20 premières, puis 2 au plus sur 2 marchés différents ; n ≤ 3 par côté ;
//  - taille par niveau u = 0,02 × capital ÷ ((Σ distances des niveaux au stop + n × 1 ATR) ÷ prix), plafonnée à 2/n × capital ;
//  - stop global chez Hyperliquid au bord (centre ± (n·cran + stopAtr·ATR)), sur tout l'inventaire, posé AVANT toute autre action ;
//  - un seul côté chargé à la fois (Hyperliquid tient UNE position nette par marché) ;
//  - cloid déterministe par ordre, ordre noté avant l'envoi : jamais doublé ; état incertain 2 passages de suite → tout fermer.
// Fonctions pures (planGrid, gridSize, gridEligible…) + exécuteur à dépendances injectées (execGrid). Testé dans tests/grilleReel.test.ts.
import { HL_RULES, roundSize } from "./hyperliquid.ts";
import { LIGNE_ROUGE, liqBeyondStop } from "./ligneRouge.ts";
import { GRID, gridStale, isRanging, sanitizeGrid, type GridParams } from "./grid.ts";
import { gatePassed, paperOk } from "./selection.ts";
import { atr, type Candle } from "./strategy.ts";

type Side = "long" | "short";
const H = 3_600_000;

export const GRID_LIVE = {
  maxN: 3,                       // niveaux par côté au plus
  breakPct: 0.02,                // une cassure complète (trou d'1 ATR compris) coûte au plus 2 % du capital
  gapAtr: 1,                     // trou pris en compte à la cassure, en ATR par niveau
  capPerLevel: 2,                // u ≤ capPerLevel / n × capital
  firstGrids: 20, maxOpenFirst: 1, maxOpenAfter: 2,
  maxTestDd: 0.15,               // pire baisse au test, à cette taille
  banned: ["ENA", "ZEC"] as readonly string[], // glissement mesuré 0,18 et 0,13 %
  maxSpreadPct: 0.0005,          // écart achat / vente au carnet, à la pose
  unmeasured: ["XTEN", "VVV", "TRUMP", "LIT"] as readonly string[], unmeasuredMult: 0.5, // demi-taille pendant leurs 20 premières grilles
  breakCoolMs: 24 * H,           // après une cassure : plus de grille sur ce marché
  dayMs: 24 * H, dayBreaks: 2, dayLossPct: 0.04, // 2 cassures ou −4 % en 24 h (tous marchés) → plus de grille pendant 24 h
  demoteBreakPct: 0.03,          // une cassure qui coûte plus de 3 % du capital → retour au papier (taille mal calculée)
  minReserve: 300,               // réserve d'actions de l'adresse sous laquelle aucune grille n'est posée (les stops du bot 2 d'abord)
  maxActions: 6,                 // actions d'échange par passage (stop, puis reventes, puis entrées)
  unsureTicks: 2,                // passages incertains de suite avant de tout fermer
  tolUnit: 0.5,                  // écart toléré entre position réelle et inventaire attendu, en unités
  marginUse: 0.9,                // part de la marge libre engagée au plus
};

// ---------------------------------------------------------------------------------------------------
// Pose : éligibilité, bord, taille, levier
// ---------------------------------------------------------------------------------------------------
export interface GridHistory { coin: string; t: number; kind: "open" | "break" | "end"; pnlUsd?: number }
export interface EligibleIn {
  coin: string; gatePassed: boolean; paperOk: boolean; testMaxDd: number | null; ranging: boolean; spreadPct: number | null;
  open: { coin: string }[]; history: GridHistory[]; capital: number; botHasPosition: boolean; reserve: number | null; now: number;
}
/** Conditions 1, 2, 5, 6 et 8 du directeur. */
export function gridEligible(o: EligibleIn): { ok: boolean; why: string } {
  const no = (why: string) => ({ ok: false, why });
  if (!o.gatePassed || !o.paperOk) return no("porte v2 ou papier (15 trades, frais ×2) non passés");
  if (o.testMaxDd == null || !(o.testMaxDd <= GRID_LIVE.maxTestDd)) return no(`pire baisse au test inconnue ou > ${GRID_LIVE.maxTestDd * 100} %`);
  if (GRID_LIVE.banned.includes(o.coin)) return no(`${o.coin} exclu (glissement trop élevé)`);
  if (!o.ranging) return no("le marché n'est pas en surplace");
  if (o.spreadPct == null || o.spreadPct > GRID_LIVE.maxSpreadPct) return no("écart achat / vente trop large ou illisible");
  if (o.botHasPosition) return no("le bot 2 a déjà une position sur ce marché");
  if (o.reserve == null || o.reserve < GRID_LIVE.minReserve) return no("réserve d'actions Hyperliquid basse ou illisible");
  const done = o.history.filter((h) => h.kind === "open").length;
  const maxOpen = done < GRID_LIVE.firstGrids ? GRID_LIVE.maxOpenFirst : GRID_LIVE.maxOpenAfter;
  if (o.open.length >= maxOpen) return no(`déjà ${o.open.length} grille(s) ouverte(s) (au plus ${maxOpen})`);
  if (o.open.some((g) => g.coin === o.coin)) return no("une grille est déjà ouverte sur ce marché");
  const day = o.history.filter((h) => o.now - h.t < GRID_LIVE.dayMs);
  if (day.some((h) => h.kind === "break" && h.coin === o.coin && o.now - h.t < GRID_LIVE.breakCoolMs)) return no("cassure sur ce marché depuis moins de 24 h");
  if (day.filter((h) => h.kind === "break").length >= GRID_LIVE.dayBreaks) return no(`${GRID_LIVE.dayBreaks} cassures en 24 h : grilles en pause`);
  const loss = -day.reduce((a, h) => a + (h.pnlUsd ?? 0), 0);
  if (o.capital > 0 && loss >= GRID_LIVE.dayLossPct * o.capital) return no("perte des grilles ≥ 4 % du capital sur 24 h : grilles en pause");
  return { ok: true, why: "conditions remplies" };
}

/** Distance du centre au stop global : n·cran + stopAtr·ATR. */
export const gridEdge = (step: number, n: number, stopAtr: number, atr: number) => n * step + stopAtr * atr;

export interface SizeIn { capital: number; center: number; step: number; n: number; edge: number; atr: number; coin: string; gridsDone: number; szDecimals: number; redRoomUsd: number }
/** Condition 3 : taille d'une unité (en jetons) et perte d'une cassure complète, ou la raison du refus. */
export function gridSize(o: SizeIn): { unitSz: number; unitUsd: number; breakLossUsd: number } | { why: string } {
  if (!(o.capital > 0 && o.center > 0 && o.step > 0 && o.atr > 0) || o.n < 1 || o.n > GRID_LIVE.maxN || !(o.edge > o.n * o.step)) return { why: "paramètres de grille invalides" };
  let dist = 0;
  for (let lv = 1; lv <= o.n; lv++) dist += o.edge - lv * o.step;
  const lossPerUsd = (dist + o.n * GRID_LIVE.gapAtr * o.atr) / o.center; // perte par $ engagé à chaque niveau, cassure complète
  let unitUsd = Math.min((GRID_LIVE.breakPct * o.capital) / lossPerUsd, (GRID_LIVE.capPerLevel / o.n) * o.capital);
  if (GRID_LIVE.unmeasured.includes(o.coin) && o.gridsDone < GRID_LIVE.firstGrids) unitUsd *= GRID_LIVE.unmeasuredMult;
  const unitSz = roundSize(unitUsd / o.center, o.szDecimals);
  const lowPx = o.center - o.n * o.step; // le niveau le moins cher (achat le plus bas) fixe le minimum
  if (!(unitSz * lowPx >= HL_RULES.minNotionalUsd * 1.02)) return { why: "unité sous le minimum d'ordre de Hyperliquid (10 $)" };
  const breakLossUsd = unitSz * o.center * lossPerUsd;
  if (LIGNE_ROUGE.slip * breakLossUsd > o.redRoomUsd) return { why: "ligne rouge trop proche pour une cassure complète" };
  return { unitSz, unitUsd: unitSz * o.center, breakLossUsd };
}

/** Levier en marge isolée pour n unités ; null si la marge libre ne suffit pas ou si la liquidation tomberait avant le bord. */
export function gridLeverage(unitSz: number, center: number, step: number, n: number, edge: number, freeMargin: number, maxLev: number): number | null {
  const notional = n * unitSz * (center + n * step);
  if (!(freeMargin > 0)) return null;
  const lev = Math.max(1, Math.ceil(notional / (GRID_LIVE.marginUse * freeMargin)));
  if (lev > maxLev) return null;
  return liqBeyondStop(edge / center, lev, maxLev) ? lev : null;
}

// ---------------------------------------------------------------------------------------------------
// Idempotence : cloid déterministe (128 bits, hexadécimal) — FNV-1a 64 bits sur deux graines
// ---------------------------------------------------------------------------------------------------
function fnv64(s: string, seed: bigint): bigint {
  let h = 0xcbf29ce484222325n ^ seed;
  for (const ch of new TextEncoder().encode(s)) { h ^= BigInt(ch); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
  return h;
}
export function gridCloid(id: string, role: "entry" | "tp", side: Side, level: number, gen: number): string {
  const k = `${id}|${role}|${side}|${level}|${gen}`;
  return "0x" + fnv64(k, 0n).toString(16).padStart(16, "0") + fnv64(k, 0x9e3779b97f4a7c15n).toString(16).padStart(16, "0");
}

// ---------------------------------------------------------------------------------------------------
// État et plan d'un passage
// ---------------------------------------------------------------------------------------------------
export interface GridOrder { cloid: string; role: "entry" | "tp"; side: Side; level: number; px: number; sz: number; oid?: number; canceling?: 1 }
export interface GridLive {
  id: string; coin: string; center: number; step: number; edge: number; n: number; unitSz: number; startedAt: number; holdMs: number;
  gen: number; side: Side | null; filled: number[]; orders: GridOrder[]; unsure?: number; planId?: number;
  // 14/12 v2 : stops globaux « réduire seulement » au bord, n unités chacun ; « sell » protège un long (bas), « buy » un short (haut)
  stops?: { sell?: { oid: number; sz: number }; buy?: { oid: number; sz: number } };
  attached?: 1; // 14/12 soir : stop « réduire seulement » refusé à plat → repli : chaque entrée porte son stop attaché (normalTpsl)
  breakLossUsd?: number; crans?: number; cranPnl?: number; // v2 : perte d'une cassure complète (à la pose), crans encaissés et leur gain estimé
}
export interface GridObs {
  mid: number; szi: number; // position nette réelle (signée)
  open: { cloid?: string; oid: number; sz: number; origSz?: number; isTrigger: boolean }[] | null; // null = illisible
}
export type GridEnd = "grille_cassure" | "grille_temps" | "grille_incertaine" | "grille_arret";
export type GridAction =
  | { kind: "stop"; px: number; sz: number; isBuy: boolean; flat?: boolean } // flat : aucune position (stop « en attente »)
  | { kind: "cancel"; oid: number; cloid?: string }
  | { kind: "place"; order: GridOrder; isBuy: boolean; reduceOnly: boolean; slPx?: number } // slPx : stop attaché (repli)
  | { kind: "closeAll"; reason: GridEnd };

export function newGrid(o: { coin: string; center: number; step: number; edge: number; n: number; unitSz: number; holdH: number; now: number; planId?: number }): GridLive {
  return { id: `${o.coin}-${o.now}`, coin: o.coin, center: o.center, step: o.step, edge: o.edge, n: o.n, unitSz: o.unitSz, startedAt: o.now, holdMs: o.holdH * H,
    gen: 0, side: null, filled: [], orders: [], ...(o.planId != null ? { planId: o.planId } : {}) };
}
const sgn = (s: Side) => (s === "long" ? 1 : -1);
const levelPx = (g: GridLive, side: Side, lv: number) => g.center - sgn(side) * lv * g.step;

/**
 * Un passage de la grille : relit l'état observé, met l'inventaire à jour, puis renvoie les actions dans l'ordre
 * (stop global d'abord, puis annulations, reventes, entrées), au plus GRID_LIVE.maxActions hors stop et fermeture.
 * Ne modifie pas `g0` : renvoie le nouvel état.
 */
export function planGrid(g0: GridLive, obs: GridObs, now: number): { g: GridLive; actions: GridAction[]; end?: GridEnd; note: string } {
  const g: GridLive = { ...g0, filled: [...g0.filled], orders: g0.orders.map((o) => ({ ...o })) };
  const close = (reason: GridEnd, note: string) => ({ g, actions: [{ kind: "closeAll", reason } as GridAction], end: reason, note });
  // 1. état illisible : on attend un passage, puis on ferme tout
  if (obs.open == null || !(obs.mid > 0)) {
    g.unsure = (g.unsure ?? 0) + 1;
    return g.unsure >= GRID_LIVE.unsureTicks ? close("grille_incertaine", "ordres ou prix illisibles deux fois de suite : tout est fermé") : { g, actions: [], note: "ordres ou prix illisibles : on attend le passage suivant" };
  }
  // 2. cassure et durée maximale
  if (obs.mid <= g.center - g.edge || obs.mid >= g.center + g.edge) return close("grille_cassure", "prix sorti de la grille : tout est fermé");
  if (now - g.startedAt >= g.holdMs) return close("grille_temps", "durée maximale atteinte : tout est fermé");
  // 3. inventaire : un ordre CONFIRMÉ (oid) absent des ordres ouverts a été exécuté ; un ordre jamais confirmé est oublié
  const byCloid = new Map(obs.open.filter((o) => o.cloid).map((o) => [o.cloid!, o]));
  let partial = 0;
  const kept: GridOrder[] = [];
  for (const o of g.orders) {
    const live = byCloid.get(o.cloid);
    if (live) { kept.push({ ...o, oid: live.oid }); if (o.role === "entry") partial += sgn(o.side) * Math.max(0, (live.origSz ?? live.sz) - live.sz); continue; }
    if (o.oid == null || o.canceling) continue; // jamais posé, ou annulé par nous (exécuté juste avant : l'écart de position le dira)
    if (o.role === "entry") { if (!g.filled.includes(o.level)) g.filled.push(o.level); g.side = o.side; }
    else { g.filled = g.filled.filter((lv) => lv !== o.level); g.crans = (g.crans ?? 0) + 1; } // revente exécutée : un cran encaissé
  }
  g.orders = kept;
  if (g.filled.length === 0) g.side = null;
  const expected = (g.side ? sgn(g.side) * g.filled.length * g.unitSz : 0) + partial;
  if (Math.abs(obs.szi - expected) > GRID_LIVE.tolUnit * g.unitSz) {
    g.unsure = (g.unsure ?? 0) + 1;
    return g.unsure >= GRID_LIVE.unsureTicks ? close("grille_incertaine", "position différente de l'inventaire deux fois de suite : tout est fermé")
      : { g, actions: [], note: "position différente de l'inventaire : on relit au passage suivant" };
  }
  g.unsure = 0;
  const actions: GridAction[] = [];
  // 4. stop global : toujours d'abord. 14/12 v2 : dimensionné à n unités (pas à l'inventaire du moment) — dans un krach, les
  // achats encore au repos s'exécutent AVANT que le prix n'atteigne le bord ; Hyperliquid ramène un ordre « réduire seulement »
  // à la position réelle. À plat, un stop de chaque côté (les deux côtés ont des entrées au repos) ; côté chargé, le sien seul.
  const full = g.n * g.unitSz, stops = { ...(g.stops ?? {}) };
  for (const k of ["sell", "buy"] as const) { const x = stops[k]; if (x && !obs.open.some((o) => o.isTrigger && o.oid === x.oid)) delete stops[k]; } // disparu (déclenché ou annulé)
  // 14/12 soir (repli « stop attaché ») : à plat, aucun stop global (Hyperliquid l'a refusé) ; dès qu'une position existe, même
  // partielle (une entrée à moitié exécutée n'a PAS encore son stop attaché), le stop global de son côté est posé d'abord.
  const flat = Math.abs(obs.szi) <= 1e-12, held: Side | null = g.side ?? (flat ? null : obs.szi > 0 ? "long" : "short");
  const want = (g.attached ? (held === "long" ? ["sell"] : held === "short" ? ["buy"] : [])
    : g.side === "long" ? ["sell"] : g.side === "short" ? ["buy"] : ["sell", "buy"]) as ("sell" | "buy")[];
  for (const k of want) if (!stops[k]) actions.push({ kind: "stop", px: k === "sell" ? g.center - g.edge : g.center + g.edge, sz: full, isBuy: k === "buy", ...(flat ? { flat: true } : {}) });
  for (const k of ["sell", "buy"] as const) if (!want.includes(k) && stops[k]) { actions.push({ kind: "cancel", oid: stops[k]!.oid }); delete stops[k]; }
  g.stops = stops;
  const others: GridAction[] = [];
  // 5. un seul côté chargé : les entrées de l'autre côté sont annulées
  if (g.side) for (const o of g.orders) if (o.role === "entry" && o.side !== g.side && o.oid != null) { o.canceling = 1; others.push({ kind: "cancel", oid: o.oid, cloid: o.cloid }); }
  // 6. reventes : un cran plus loin, réduction seulement
  if (g.side) for (const lv of g.filled) {
    if (g.orders.some((o) => o.role === "tp" && o.level === lv)) continue;
    const order: GridOrder = { cloid: gridCloid(g.id, "tp", g.side, lv, ++g.gen), role: "tp", side: g.side, level: lv, px: levelPx(g, g.side, lv) + sgn(g.side) * g.step, sz: g.unitSz };
    others.push({ kind: "place", order, isBuy: g.side === "short", reduceOnly: true });
  }
  // 7. entrées : un ordre par niveau libre, du côté chargé (ou des deux côtés à plat)
  for (const side of (g.side ? [g.side] : ["long", "short"]) as Side[]) for (let lv = 1; lv <= g.n; lv++) {
    if ((g.side === side && g.filled.includes(lv)) || g.orders.some((o) => o.role === "entry" && o.side === side && o.level === lv)) continue;
    const order: GridOrder = { cloid: gridCloid(g.id, "entry", side, lv, ++g.gen), role: "entry", side, level: lv, px: levelPx(g, side, lv), sz: g.unitSz };
    others.push({ kind: "place", order, isBuy: side === "long", reduceOnly: false, ...(g.attached ? { slPx: side === "long" ? g.center - g.edge : g.center + g.edge } : {}) });
  }
  const chosen = others.slice(0, GRID_LIVE.maxActions);
  for (const a of chosen) if (a.kind === "place") g.orders.push(a.order); // noté AVANT l'envoi (idempotence)
  return { g, actions: [...actions, ...chosen], note: `${g.filled.length}/${g.n} niveau(x) ${g.side ?? "à plat"}, ${chosen.length} action(s)` };
}

// ---------------------------------------------------------------------------------------------------
// Exécution (dépendances injectées : vrais appels Hyperliquid en réel, faux dans les tests)
// ---------------------------------------------------------------------------------------------------
export interface GridIo {
  stop(px: number, sz: number, isBuy: boolean): Promise<number>;           // oid du stop ; exception = refus
  place(o: GridOrder, isBuy: boolean, reduceOnly: boolean, slPx?: number): Promise<number | null>; // oid posé, null = refus net ; exception = état inconnu ; slPx = stop attaché
  cancel(oid: number): Promise<void>;
  closeAll(): Promise<void>;                                                // ferme tout (gridCloseAll) ; exception = pas fermé, grille suivie
}
/** 20/12 : appels injectés de la fermeture complète d'une grille (vrais appels Hyperliquid en réel, faux dans les tests). */
export interface GridCloseIo {
  openOrders(): Promise<{ coin: string; oid: number; isTrigger: boolean }[]>;
  cancel(oid: number): Promise<void>;
  position(): Promise<{ size: number; side: "long" | "short" } | null>;
  marketClose(sz: number, side: "long" | "short"): Promise<{ size: number | null }>; // IOC réduction seulement ; size = taille exécutée
}
/**
 * 20/12 (tour 3, condition du directeur avant tout allumage de gridLive) : fermeture complète d'une grille.
 * Avant : TOUS les ordres annulés (stops compris), puis fermeture au marché. Un refus laissait la position sans stop jusqu'au
 * passage suivant ; une exécution partielle (IOC sur carnet mince, reste annulé sans erreur) passait pour « fermée » : la grille
 * était oubliée et le reste n'avait plus ni stop ni suivi. Désormais : entrées et reventes annulées, fermeture au marché, reste
 * mesuré ; reste > 0 ou refus → exception (stops gardés, grille suivie, nouvel essai et alerte via runGridTick) ; les stops ne sont
 * annulés qu'une fois la position fermée.
 */
export async function gridCloseAll(coin: string, szDecimals: number, io: GridCloseIo): Promise<void> {
  const mine = (await io.openOrders()).filter((o) => o.coin === coin);
  for (const o of mine.filter((x) => !x.isTrigger)) await io.cancel(o.oid);
  const pos = await io.position();
  if (pos && pos.size > 0) {
    const f = await io.marketClose(pos.size, pos.side);
    const rest = roundSize(Math.max(0, pos.size - (f.size ?? 0)), szDecimals);
    if (rest > 0) throw new Error(`fermeture partielle, reste ${rest} ${coin}`);
  }
  for (const o of mine.filter((x) => x.isTrigger)) await io.cancel(o.oid);
}
/**
 * Exécute les actions dans l'ordre. Stop refusé → tout est fermé (comme le bot 2). Ordre refusé net → oublié (reposé plus tard).
 * 14/12 soir : stop refusé À PLAT (aucune position à protéger) → repli « stop attaché » (g.attached) : les entrées au repos, posées
 * sans stop attaché, sont annulées et la suite du passage est abandonnée ; au passage suivant, chaque entrée part avec son stop.
 * Une annulation qui échoue → tout est fermé (jamais d'entrée au repos sans protection).
 * Exception sur un ordre (réponse perdue, état illisible) → l'ordre reste noté sans oid, on s'arrête là pour ce passage.
 */
export async function execGrid(g: GridLive, actions: GridAction[], io: GridIo): Promise<{ g: GridLive; end?: GridEnd | "stop_refuse"; error?: string }> {
  for (const a of actions) {
    if (a.kind === "closeAll") { await io.closeAll(); return { g, end: a.reason }; }
    if (a.kind === "stop") {
      try { const oid = await io.stop(a.px, a.sz, a.isBuy); g.stops = { ...(g.stops ?? {}), [a.isBuy ? "buy" : "sell"]: { oid, sz: a.sz } }; }
      catch (e) {
        if (a.flat && !g.attached) {
          g.attached = 1;
          const sent = new Set(actions.flatMap((x) => (x.kind === "place" ? [x.order.cloid] : [])));
          g.orders = g.orders.filter((o) => !sent.has(o.cloid)); // prévues dans ce passage, jamais envoyées
          try { for (const o of g.orders.filter((x) => x.role === "entry" && x.oid != null)) { await io.cancel(o.oid!); g.orders = g.orders.filter((x) => x !== o); } }
          catch (e2) { await io.closeAll(); return { g, end: "stop_refuse", error: (e2 as Error).message }; }
          return { g, error: `stop à plat refusé (${(e as Error).message.slice(0, 60)}) : repli, chaque entrée portera son stop` };
        }
        await io.closeAll(); return { g, end: "stop_refuse", error: (e as Error).message };
      }
      continue;
    }
    if (a.kind === "cancel") {
      try { await io.cancel(a.oid); } catch (e) { return { g, error: (e as Error).message }; }
      if (a.cloid) g.orders = g.orders.filter((o) => o.cloid !== a.cloid);
      continue;
    }
    try {
      const oid = a.slPx != null ? await io.place(a.order, a.isBuy, a.reduceOnly, a.slPx) : await io.place(a.order, a.isBuy, a.reduceOnly);
      if (oid == null) g.orders = g.orders.filter((o) => o.cloid !== a.order.cloid);
      else g.orders = g.orders.map((o) => (o.cloid === a.order.cloid ? { ...o, oid } : o));
    } catch (e) { return { g, error: (e as Error).message }; }
  }
  return { g };
}

/** Condition 7 : retour au papier si une cassure a coûté plus de 3 % du capital. */
export const gridBreakTooBig = (lossUsd: number, capital: number) => capital > 0 && lossUsd > GRID_LIVE.demoteBreakPct * capital;

// ---------------------------------------------------------------------------------------------------
// Version 2 (14/12) : un passage complet des grilles, appelé par runHlTick. Tous les appels sont injectés (env) :
// vrais appels Hyperliquid en réel, simulateur d'ordres au repos dans les tests (tests/grilleV2.test.ts).
// ---------------------------------------------------------------------------------------------------
export interface GridOpenOrder { coin: string; oid: number; sz: number; origSz?: number; isTrigger: boolean; cloid?: string }
export interface GridPlanIn { id: number; coin: string; interval: "1h" | "15m"; params: GridParams; gatePassed: boolean; paperOk: boolean; testMaxDd: number | null }
export interface GridTickState { grids: GridLive[]; hist: GridHistory[]; tries: Record<string, number>; demoted?: number[] }
export interface GridTrade { coin: string; reason: string; pnlUsd: number | null; grid: GridLive; detail?: Record<string, unknown> }
export interface GridTickEnv {
  now: number; live: boolean; paused: boolean; capital: number; redRoomUsd: number; freeMargin: number;
  plans: GridPlanIn[]; botCoins: string[];
  mid(coin: string): number | undefined; szi(coin: string): number;
  openOrders(): Promise<GridOpenOrder[] | null>;               // tous marchés, une seule lecture ; null = illisible
  io(coin: string): GridIo;
  candles(coin: string, iv: "1h" | "15m"): Promise<Candle[]>; spreadPct(coin: string): Promise<number | null>; reserve(): Promise<number | null>;
  asset(coin: string): Promise<{ szDecimals: number; maxLeverage: number }>; setLeverage(coin: string, lev: number): Promise<void>;
  realized(coin: string, since: number): Promise<number | null>; // résultat réel (exécutions Hyperliquid) depuis la pose
  record(t: GridTrade): void; alert?(msg: string): void;
}
export const GRID_TICK = { tryMs: 15 * 60_000, histMax: 200, minCandles: 60 };
const HIST_KEEP_MS = 30 * 86_400_000;

/** Gain estimé d'un cran (revente un cran plus loin, frais faiseur à l'aller et au retour). */
const cranUsd = (g: GridLive, px: number) => g.unitSz * g.step - 2 * GRID.makerFee * g.unitSz * px;

/**
 * Un passage : (1) gridLive coupé → chaque grille est fermée ; sinon chaque grille ouverte est relue et pilotée (planGrid puis
 * execGrid, stop global d'abord) ; une fin (cassure, durée, état incertain, stop refusé) est inscrite avec le résultat réel ;
 * (2) au plus une nouvelle grille par passage, hors pause, si toutes les conditions du directeur sont remplies.
 * Une fermeture refusée garde la grille suivie (nouvel essai au passage suivant) et lance une alerte.
 */
export async function runGridTick(st0: GridTickState, env: GridTickEnv): Promise<{ st: GridTickState; note: string }> {
  const st: GridTickState = { grids: [...st0.grids], hist: st0.hist.filter((h) => env.now - h.t < HIST_KEEP_MS).slice(-GRID_TICK.histMax), tries: { ...st0.tries }, ...(st0.demoted ? { demoted: [...st0.demoted] } : {}) };
  const notes: string[] = [];
  let orders: GridOpenOrder[] | null | undefined;
  const readOrders = async () => (orders === undefined ? (orders = await env.openOrders().catch(() => null)) : orders);
  const kept: GridLive[] = [];
  for (const g0 of st.grids) {
    let planned: { g: GridLive; actions: GridAction[]; end?: GridEnd; note: string };
    if (!env.live) planned = { g: g0, actions: [{ kind: "closeAll", reason: "grille_arret" }], end: "grille_arret", note: "grille en réel coupée : tout est fermé" };
    else {
      const open = await readOrders();
      planned = planGrid(g0, { mid: env.mid(g0.coin) ?? 0, szi: env.szi(g0.coin), open: open ? open.filter((o) => o.coin === g0.coin) : null }, env.now);
    }
    let res: Awaited<ReturnType<typeof execGrid>>;
    try { res = await execGrid(planned.g, planned.actions, env.io(g0.coin)); }
    catch (e) { // la fermeture a échoué : la grille reste suivie, nouvel essai au passage suivant
      kept.push(planned.g);
      env.alert?.(`⚠ Grille ${g0.coin} : fermeture refusée (${(e as Error).message.slice(0, 80)}). Grille suivie, nouvel essai au prochain passage.`);
      notes.push(`${g0.coin} : fermeture refusée, nouvel essai`); continue;
    }
    const g = res.g;
    const newCrans = (g.crans ?? 0) - (g0.crans ?? 0);
    for (let k = 0; k < newCrans; k++) {
      const pnl = Math.round(cranUsd(g, env.mid(g.coin) ?? g.center) * 1e6) / 1e6;
      g.cranPnl = (g.cranPnl ?? 0) + pnl;
      env.record({ coin: g.coin, reason: "grille_cran", pnlUsd: pnl, grid: g, detail: { estimation: "gain d'un cran estimé (cran × taille − frais faiseur), le total réel est inscrit à la fin de la grille" } });
    }
    const end = res.end ?? planned.end;
    if (end) {
      const reason = end === "stop_refuse" ? "grille_stop_refuse" : end;
      const total = await env.realized(g.coin, g.startedAt).catch(() => null);
      const pnl = total != null ? Math.round((total - (g.cranPnl ?? 0)) * 1e6) / 1e6 : null;
      const detail: Record<string, unknown> = { crans: g.crans ?? 0, ...(total != null ? { total_grille: total } : { estimation: "exécutions Hyperliquid illisibles" }) };
      if (end === "grille_cassure" && total != null && gridBreakTooBig(-total, env.capital) && g.planId != null) {
        st.demoted = [...new Set([...(st.demoted ?? []), g.planId])];
        detail.declasse = true;
        env.alert?.(`⚠ Grille ${g.coin} : la cassure a coûté ${(-total).toFixed(2)} $ (> ${GRID_LIVE.demoteBreakPct * 100} % du capital). Plan #${g.planId} déclassé : il ne sera plus posé en réel.`);
      }
      env.record({ coin: g.coin, reason, pnlUsd: pnl, grid: g, detail });
      st.hist.push({ coin: g.coin, t: env.now, kind: end === "grille_cassure" || end === "stop_refuse" ? "break" : "end", ...(total != null ? { pnlUsd: total } : {}) });
      notes.push(`${g.coin} : ${planned.note}`);
      continue;
    }
    if (res.error) notes.push(`${g.coin} : ${res.error.slice(0, 60)}, repris au passage suivant`);
    kept.push(g);
  }
  st.grids = kept;
  if (!env.live || env.paused) return { st, note: notes.join(" · ") };

  // 2. pose d'une nouvelle grille (une au plus par passage)
  for (const p of env.plans) {
    if (st.demoted?.includes(p.id) || st.grids.some((g) => g.coin === p.coin) || env.botCoins.includes(p.coin)) continue;
    if (env.now - (st.tries[p.coin] ?? 0) < GRID_TICK.tryMs) continue;
    st.tries[p.coin] = env.now;
    const n = Math.min(Math.round(p.params.n), GRID_LIVE.maxN), mid = env.mid(p.coin);
    if (!(mid && mid > 0) || n < 1) continue;
    const c = await env.candles(p.coin, p.interval).catch(() => [] as Candle[]);
    if (c.length < Math.max(GRID_TICK.minCandles, p.params.look + 20)) continue;
    const a = atr(c, 14).at(-1) ?? 0, step = p.params.stepAtr * a;
    if (!(a > 0) || !(step / mid >= GRID.minStepPct)) continue;
    const ranging = isRanging(c, c.length - 1, p.params), edge = gridEdge(step, n, p.params.stopAtr, a);
    const quick = gridEligible({ coin: p.coin, gatePassed: p.gatePassed, paperOk: p.paperOk, testMaxDd: p.testMaxDd, ranging, spreadPct: 0, open: st.grids, history: st.hist, capital: env.capital, botHasPosition: env.szi(p.coin) !== 0, reserve: GRID_LIVE.minReserve, now: env.now });
    if (!quick.ok) { notes.push(`${p.coin} : ${quick.why}`); continue; }
    const [spreadPct, reserve] = await Promise.all([env.spreadPct(p.coin).catch(() => null), env.reserve().catch(() => null)]);
    const el = gridEligible({ coin: p.coin, gatePassed: p.gatePassed, paperOk: p.paperOk, testMaxDd: p.testMaxDd, ranging, spreadPct, open: st.grids, history: st.hist, capital: env.capital, botHasPosition: env.szi(p.coin) !== 0, reserve, now: env.now });
    if (!el.ok) { notes.push(`${p.coin} : ${el.why}`); continue; }
    const asset = await env.asset(p.coin);
    const size = gridSize({ capital: env.capital, center: mid, step, n, edge, atr: a, coin: p.coin, gridsDone: st.hist.filter((h) => h.kind === "open").length, szDecimals: asset.szDecimals, redRoomUsd: env.redRoomUsd });
    if ("why" in size) { notes.push(`${p.coin} : ${size.why}`); continue; }
    const lev = gridLeverage(size.unitSz, mid, step, n, edge, env.freeMargin, asset.maxLeverage);
    if (lev == null) { notes.push(`${p.coin} : marge libre insuffisante ou liquidation avant le bord`); continue; }
    await env.setLeverage(p.coin, lev);
    const g = { ...newGrid({ coin: p.coin, center: mid, step, edge, n, unitSz: size.unitSz, holdH: p.params.holdH, now: env.now, planId: p.id }), breakLossUsd: size.breakLossUsd };
    const open = await readOrders();
    const planned = planGrid(g, { mid, szi: env.szi(p.coin), open: open ? open.filter((o) => o.coin === p.coin) : null }, env.now);
    if (planned.end) continue; // état illisible : pas de pose
    const res = await execGrid(planned.g, planned.actions, env.io(p.coin)).catch((e) => ({ g: planned.g, error: (e as Error).message }));
    st.grids.push(res.g);
    st.hist.push({ coin: p.coin, t: env.now, kind: "open" });
    notes.push(`grille posée sur ${p.coin} (plan #${p.id}) : ${n} niveaux de chaque côté, cassure complète ≤ ${size.breakLossUsd.toFixed(2)} $, x${lev}`);
    break;
  }
  return { st, note: notes.join(" · ") };
}

/** Risque des grilles ouvertes pour la ligne rouge : perte d'une cassure complète de chacune. */
export const gridRiskUsd = (grids: GridLive[] | undefined) => (grids ?? []).reduce((a, g) => a + (g.breakLossUsd ?? 0), 0);

/** Carte « Grille en réel » de l'appli (aucune adresse, aucun ordre : niveaux, inventaire, stop, perte maximale, résultat). */
export function gridLiveView(on: boolean, mem: { grids?: GridLive[]; gridHist?: GridHistory[] } | null | undefined) {
  const grids = (mem?.grids ?? []).map((g) => ({ coin: g.coin, planId: g.planId ?? null, center: g.center, low: g.center - g.edge, high: g.center + g.edge, n: g.n, side: g.side,
    filled: g.filled.length, stopPx: g.side ? g.center - sgn(g.side) * g.edge : null, stops: Object.keys(g.stops ?? {}).length, breakLossUsd: g.breakLossUsd ?? null, crans: g.crans ?? 0, cranPnl: g.cranPnl ?? 0,
    startedAt: g.startedAt, endsAt: g.startedAt + g.holdMs }));
  return { on, grids, last: (mem?.gridHist ?? []).slice(-8).reverse() };
}

/** 14/12 v2 : une grille du chercheur peut passer en réel si sa ligne a passé la porte v2 ET le papier, avec le rejeu corrigé (gridV),
 *  revalidée depuis moins de `maxAgeDays` jours et non déclassée. Sinon null. La pire baisse au test est rendue en fraction. */
export const GRID_PLAN = { maxAgeDays: 10 };
export function gridPlanOf(r: { id: number; kind: string; family: string; product: string; interval?: string | null; params: unknown; verdict: string; test: Record<string, unknown>;
  live?: { failed?: boolean; demoted?: boolean } | null; validated_at?: string | null; created_at: string }, now: number): GridPlanIn | null {
  if (r.family !== "grille" || r.kind !== "perps" || !r.product.startsWith("hl:")) return null;
  if (!gatePassed(r) || gridStale(r.family, r.test as { gridV?: number })) return null;
  if (now - Date.parse(r.validated_at ?? r.created_at) > GRID_PLAN.maxAgeDays * 86_400_000) return null;
  const params = sanitizeGrid(r.params);
  if (!params) return null;
  const dd = Number(r.test.maxDrawdownPct);
  return { id: r.id, coin: r.product.slice(3), interval: r.interval === "15m" ? "15m" : "1h", params, gatePassed: true,
    paperOk: paperOk(r.test.paper as { trades?: number; meanPct?: number } | null), testMaxDd: r.test.maxDrawdownPct != null && Number.isFinite(dd) ? dd / 100 : null };
}
