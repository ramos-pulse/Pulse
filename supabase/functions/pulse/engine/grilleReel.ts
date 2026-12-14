// 14/12 GRILLE EN RÉEL — version 1 (proposition, désactivée : config.gridLive = false par défaut, pas encore branchée dans runHlTick).
// Conditions chiffrées du directeur (« grilles en réel : risque », 14/12) codées en constantes (GRID_LIVE), plan du technicien :
//  - une seule grille ouverte pendant les 20 premières, puis 2 au plus sur 2 marchés différents ; n ≤ 3 par côté ;
//  - taille par niveau u = 0,02 × capital ÷ ((Σ distances des niveaux au stop + n × 1 ATR) ÷ prix), plafonnée à 2/n × capital ;
//  - stop global chez Hyperliquid au bord (centre ± (n·cran + stopAtr·ATR)), sur tout l'inventaire, posé AVANT toute autre action ;
//  - un seul côté chargé à la fois (Hyperliquid tient UNE position nette par marché) ;
//  - cloid déterministe par ordre, ordre noté avant l'envoi : jamais doublé ; état incertain 2 passages de suite → tout fermer.
// Fonctions pures (planGrid, gridSize, gridEligible…) + exécuteur à dépendances injectées (execGrid). Testé dans tests/grilleReel.test.ts.
import { HL_RULES, roundSize } from "./hyperliquid.ts";
import { LIGNE_ROUGE, liqBeyondStop } from "./ligneRouge.ts";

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
  gen: number; side: Side | null; filled: number[]; orders: GridOrder[]; stopOid?: number; stopSz?: number; unsure?: number; planId?: number;
}
export interface GridObs {
  mid: number; szi: number; // position nette réelle (signée)
  open: { cloid?: string; oid: number; sz: number; origSz?: number; isTrigger: boolean }[] | null; // null = illisible
}
export type GridEnd = "grille_cassure" | "grille_temps" | "grille_incertaine";
export type GridAction =
  | { kind: "stop"; px: number; sz: number; isBuy: boolean }
  | { kind: "cancel"; oid: number; cloid?: string }
  | { kind: "place"; order: GridOrder; isBuy: boolean; reduceOnly: boolean }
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
    else g.filled = g.filled.filter((lv) => lv !== o.level);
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
  // 4. stop global : toujours d'abord, sur toute la taille réelle
  const inv = Math.abs(obs.szi), stopLive = g.stopOid != null && obs.open.some((o) => o.isTrigger && o.oid === g.stopOid);
  const stopOk = stopLive && Math.abs((g.stopSz ?? 0) - inv) <= 1e-9;
  const oldStop = g.stopOid != null && (!inv || !stopOk) && stopLive ? g.stopOid : null;
  if (inv > 0 && !stopOk) {
    const long = obs.szi > 0;
    actions.push({ kind: "stop", px: long ? g.center - g.edge : g.center + g.edge, sz: inv, isBuy: !long }); // le nouveau stop AVANT d'annuler l'ancien
  }
  if (!stopOk) { g.stopOid = undefined; g.stopSz = undefined; }
  if (oldStop != null) actions.push({ kind: "cancel", oid: oldStop });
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
    others.push({ kind: "place", order, isBuy: side === "long", reduceOnly: false });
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
  place(o: GridOrder, isBuy: boolean, reduceOnly: boolean): Promise<number | null>; // oid posé, null = refus net ; exception = état inconnu
  cancel(oid: number): Promise<void>;
  closeAll(): Promise<void>;                                                // annule tout et ferme au marché (reduceOnly)
}
/**
 * Exécute les actions dans l'ordre. Stop refusé → tout est fermé (comme le bot 2). Ordre refusé net → oublié (reposé plus tard).
 * Exception sur un ordre (réponse perdue, état illisible) → l'ordre reste noté sans oid, on s'arrête là pour ce passage.
 */
export async function execGrid(g: GridLive, actions: GridAction[], io: GridIo): Promise<{ g: GridLive; end?: GridEnd | "stop_refuse"; error?: string }> {
  for (const a of actions) {
    if (a.kind === "closeAll") { await io.closeAll(); return { g, end: a.reason }; }
    if (a.kind === "stop") {
      try { g.stopOid = await io.stop(a.px, a.sz, a.isBuy); g.stopSz = a.sz; }
      catch (e) { await io.closeAll(); return { g, end: "stop_refuse", error: (e as Error).message }; }
      continue;
    }
    if (a.kind === "cancel") {
      try { await io.cancel(a.oid); } catch (e) { return { g, error: (e as Error).message }; }
      if (a.cloid) g.orders = g.orders.filter((o) => o.cloid !== a.cloid);
      continue;
    }
    try {
      const oid = await io.place(a.order, a.isBuy, a.reduceOnly);
      if (oid == null) g.orders = g.orders.filter((o) => o.cloid !== a.order.cloid);
      else g.orders = g.orders.map((o) => (o.cloid === a.order.cloid ? { ...o, oid } : o));
    } catch (e) { return { g, error: (e as Error).message }; }
  }
  return { g };
}

/** Condition 7 : retour au papier si une cassure a coûté plus de 3 % du capital. */
export const gridBreakTooBig = (lossUsd: number, capital: number) => capital > 0 && lossUsd > GRID_LIVE.demoteBreakPct * capital;
