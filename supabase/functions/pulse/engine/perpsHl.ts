// Serveur uniquement : BOT 2 sur HYPERLIQUID — perps long ET short sur les marchés les plus échangés.
// Même cerveau que la version Jupiter (stratégies du chercheur, stop suiveur, risque plafonné), avec trois différences :
//  - les ordres sont exécutés immédiatement (pas d'attente de « keepers ») ;
//  - le stop est posé CHEZ Hyperliquid (ordre déclencheur) et déplacé quand le stop suiveur monte : la position reste
//    protégée même si le serveur tombe ;
//  - minimum 10 $ de TAILLE (et non 10 $ de collatéral) : plusieurs petites positions possibles avec peu de capital.
// Marge ISOLÉE : chaque position a sa propre marge ; levier plafonné pour que la liquidation reste 3 fois plus loin que le stop.
import { liveRegimeOf, regimeFitLabel } from "./math.ts";
import { diversify } from "./trader.ts";
import { hlMakerEntry, hlPlaceTakeProfit, hlOrderStatus, roundSize, hlBook, hlPlaceLimit, hlReserve, isBotEntryCloid } from "./hyperliquid.ts";
import { gridCloseAll, gridRiskUsd, runGridTick, type GridIo } from "./grilleReel.ts";
import type { BotState, Store } from "../store.ts";
import { isBenched, learn, mindset, newBrain, riskPerTrade } from "./brain.ts";
import { candles as getCandles, lastClosedCandle } from "./candles.ts";
import { fundingHistory } from "./funding.ts";
import { EL, elDist, elVerdict, pushElLog, type ElPending } from "./entreeLong.ts";
import { LIGNE_ROUGE, liqBeyondStop, redLineFloor, redLineHit, redLineRoom } from "./ligneRouge.ts";
import {
  hlAccount, hlAsset, hlCancel, hlCredentials, hlFills, hlMarketOrder, hlMids, hlOpenOrders, hlPlaceStop, hlSetLeverage, hlTransfers, HL_RULES,
  type HlAccount, type HlAsset, type HlPosition,
} from "./hyperliquid.ts";
import { isSetup, setupExit, setupSignal, trailParams, TRAILING, type Extra, type SetupParams, extendOnTime, EDGE, EDGE_FAMILIES, FAMILY_NAMES, expectedMove, needsFunding, needsOi, needsFundBasket, runnerStop, keepStop, RUNNER, type FundingParams } from "./setups.ts";
import { planTag, riskUsdOf, sourcesActives } from "./selection.ts";
import { fixedExit } from "./sources.ts"; // 23/12 (T-N)
import { INTERVAL_MS } from "./strategy.ts";
import { dpSource } from "./sourceDp.ts";
import { paperStep, type Feed } from "./sourcesPapier.ts";
import { ESSAI, essaiActive, essaiRecord, essaiSizing, essaiSync, isEssai } from "./essai.ts";
import { multiBlocked, multiMark } from "./multimarche.ts";
import { ECHEC, echecApplies, echecDue, echecFamily, echecLate, echecSignal } from "./echec.ts"; // 21/12 (D-K) ; S21 : familles mesurées
import { alerteRDue, alerteRText } from "./alerteR.ts"; // 22/12 (S26)
import { addToVault, applyTransfer, beStop, btcWind, windBlocks, WIND, exitRecord, snapPush, trackPeak, trackTrough, coolAggr, COOL_DOWN, dayLock, SAME_SIDE, sameSideRisk, AGGR_AGGRESSIVE, AGGR_LEVELS, atr, conviction, cooldownMs, DEFAULT_PARAMS, effectiveAggr, exitCheck, EXTRA_SOFT, floorOf, LIQ, loadMemory, loadPerpsConfig, migratePositions, reculR, reculSignal, missionEnd, PARTIAL, HALF, pruneSignal, perpsChange, perpsMarkets, PRESETS, riskFactor, riskGate, RULES, sampleCurve, sideMult, TOTAL_RISK, tradable, trailStop, trendSignal, volScale, type Interval, type Memory, type Params, type PerpsConfig, type PerpsPlan, type Position, lossPause, stopProtects, extraSoftMult, brainMult } from "./strategy.ts";
import { glisseEntree, glisseR } from "./glissement.ts"; // 22/12 (S27)

type Admin = Store;
type PerpsRow = BotState;
const FLOOR_USD = 5;

// ---------------------------------------------------------------------------------------------------
// Règles de taille propres à Hyperliquid (testées dans tests/perpsHl.test.ts)
// ---------------------------------------------------------------------------------------------------
/** 30/11 (soir) : en réel, tout trade funding EN GAIN à la fin de sa durée est laissé courir (stop au moins à l'entrée, puis suiveur),
 *  même si sa stratégie n'a pas le réglage « run ». */
export const FUNDING_RUN_LIVE = true;
/** Levier sans risque de liquidation avant le stop : marge de maintien Hyperliquid = moitié de la marge initiale au levier max. */
export function hlSafeLeverage(dist: number, maxLeverage: number): number {
  const maintenance = 1 / (2 * Math.max(1, maxLeverage));
  return 1 / (dist / LIQ.safety + maintenance + 2 * HL_RULES.takerFee + HL_RULES.fundingBuffer);
}

/**
 * Taille d'une position : risque voulu → taille (USD) = capital × risque / (distance du stop + frais + glissement).
 * Levier ADAPTÉ AU STOP (28/11) : le plus haut levier du marché qui garde la liquidation 3 fois plus loin que le stop.
 * Le levier ne change pas la perte au stop (fixée par la taille) : il réduit seulement la marge bloquée, pour laisser
 * de la place aux autres positions. Garde-fous : frais et glissement comptés dans le risque, taille ≤ 10 × le capital.
 * Hyperliquid exige 10 $ de taille : on monte à 10 $ seulement si le risque reste sous le plafond.
 * La marge (taille / levier) doit tenir dans les USDC disponibles.
 */
export function hlSizing(equity: number, available: number, price: number, stop: number, risk: number, maxLev: number, maxRisk: number, szDecimals?: number) {
  const dist = Math.abs(price - stop) / price;
  if (!(dist > 0) || !(equity > 0) || !(price > 0)) return null;
  const loss = dist + 2 * HL_RULES.takerFee + HL_RULES.expectedSlip; // perte réelle au stop, pour 1 $ de taille
  const lev = Math.max(1, Math.min(maxLev, Math.floor(hlSafeLeverage(dist, maxLev))));
  let notional = Math.min((equity * risk) / loss, equity * HL_RULES.maxExposure);
  if (notional < HL_RULES.minNotionalUsd) {
    if ((HL_RULES.minNotionalUsd * loss) / equity > maxRisk + 1e-9 || equity * HL_RULES.maxExposure < HL_RULES.minNotionalUsd * 1.02) return null;
    notional = HL_RULES.minNotionalUsd * 1.02; // petite marge : l'arrondi de la taille ne doit pas repasser sous 10 $
  }
  const margin = notional / lev;
  if (margin > available * 0.95) { notional = available * 0.95 * lev; if (notional < HL_RULES.minNotionalUsd * 1.02) return null; }
  // 30/11 : la taille est arrondie AU PAS du marché (XMR : 0,01 = environ 4 $). Arrondie vers le bas, 10,2 $ devenaient 8 $ et
  // Hyperliquid refusait l'ordre (« minimum value of $10 »). On monte au pas suivant si besoin, en revérifiant risque et marge.
  let coins = notional / price;
  if (szDecimals != null) {
    const step = 10 ** -szDecimals;
    coins = roundSize(coins, szDecimals);
    // 30/11 (relecture) : marge pour le prix réel de l'ordre (jusqu'à 1 % sous le prix moyen pour une vente au marché) + 0,5 %
    const floor = HL_RULES.minNotionalUsd * (1 + HL_RULES.slippage + 0.005);
    if (coins * price < floor) coins = roundSize(Math.ceil(floor / price / step - 1e-9) * step, szDecimals);
    notional = coins * price;
    if (!(coins > 0) || (notional * loss) / equity > maxRisk + 1e-9 || notional / lev > available * 0.95 || notional > equity * HL_RULES.maxExposure * 1.05) return null;
  }
  return { notional, margin: notional / lev, leverage: lev, coins, risk: (notional * loss) / equity };
}

/**
 * Stop de secours d'une position reprise sans mémoire : ±4 %, mais toujours au tiers de la distance de liquidation
 * (avec le levier adapté au stop, une position à x25 serait liquidée vers −2 %, avant un stop à −4 %).
 */
export function resumeStopDist(o: { entryPx: number; liqPx: number | null; leverage: number }): number {
  const liq = o.liqPx && o.liqPx > 0 ? Math.abs(o.entryPx - o.liqPx) / o.entryPx : 1 / Math.max(1, o.leverage) / 2;
  return Math.max(0.001, Math.min(0.04, liq / 3));
}

/** Perte si le stop de chaque position est touché, en part du capital. */
/**
 * Perte si le stop de chaque position est touché, en part du capital, MESURÉE DEPUIS LE PRIX D'ENTRÉE (28/11) :
 * avant, elle partait du prix actuel, si bien qu'une position gagnante (stop resté loin) semblait de plus en plus risquée
 * et bloquait toute nouvelle entrée. Un gain rendu n'est pas une perte du capital engagé. Frais et glissement compris.
 */
export function openRisk(positions: Position[], valueUsd: number) {
  if (!(valueUsd > 0)) return 0;
  return positions.reduce((s, p) => {
    const entry = p.entry ?? p.live?.price ?? 0, stop = p.stop ?? entry;
    if (!(entry > 0)) return s;
    const notional = p.coinSize ? p.coinSize * entry : (p.sizeUsd ?? 0);
    const adverse = p.side === "long" ? entry - stop : stop - entry;
    return s + Math.max(0, adverse / entry + 2 * HL_RULES.takerFee + HL_RULES.expectedSlip) * notional;
  }, 0) / valueUsd;
}

export async function getHlAddress(): Promise<string | null> {
  try { return hlCredentials().account; } catch { return null; }
}
export async function currentHlValue() {
  const { account } = hlCredentials();
  const a = await hlAccount(account);
  return { address: account, valueUsd: a.valueUsd, positions: a.positions };
}

/** Résultat réel d'une fermeture : gains réalisés moins frais, d'après les exécutions Hyperliquid depuis l'ouverture. */
/** Coût par côté compté par le chercheur pour Hyperliquid (frais + glissement) : sert au filtre « ça vaut les frais ». */
export const HL_RESEARCH_FEE = 0.0007;
/** 10/12 (C2, décision de Ramos) : familles du bot 2 suivies sur PAPIER seulement. Leurs signaux sont notés
 *  (mémoire `paperSignals`, anneau de PAPER_SIGNALS.max) et ne passent aucun ordre réel. Positions déjà ouvertes : inchangées. */
export const PERPS_PAPER_ONLY: readonly string[] = ["squeeze"];
export const paperOnlyPerps = (family: string | null | undefined): boolean => !!family && PERPS_PAPER_ONLY.includes(family);
/** Repli « extra souple » : jamais une grille, ni une famille perps sur papier (sinon elle reviendrait par ce chemin). */
/** 11/12 (T-A) : choix des marchés du pilote. Les familles papier (squeeze) passaient dans le même classement que les autres :
 *  une place « squeeze » bloquait le marché (une stratégie par marché) sans jamais passer d'ordre réel. Désormais les
 *  familles réelles prennent les places d'abord ; les familles papier ne complètent que les places restées libres. */
export function livePlansFirst<T>(ranked: T[], max: number, keyOf: (x: T) => string, familyOf: (x: T) => string, already: T[] = []): T[] {
  const live = (x: T) => !paperOnlyPerps(familyOf(x));
  const filled = diversify(ranked.filter(live), max, keyOf, familyOf, already.filter(live));
  return diversify(ranked.filter((x) => !live(x)), max, keyOf, familyOf, filled);
}
export const softFallbackOk = (kind: "spot" | "perps", family: string): boolean => family !== "grille" && !(kind === "perps" && paperOnlyPerps(family));
export const PAPER_SIGNALS = { max: 100 };
export function pushPaper<T>(list: T[] | undefined, rec: T, max = PAPER_SIGNALS.max): T[] { return [...(list ?? []), rec].slice(-max); }


export async function realizedPnl(account: string, coin: string, since: number, opts: { tries?: number; waitMs?: number } = {}): Promise<number | null> {
  return (await realizedClose(account, coin, since, opts))?.pnl ?? null;
}

/** 6/12 (accord n° 2) : résultat réel ET prix de sortie réel (moyenne des exécutions « Close » pondérée par la taille). */
export async function realizedClose(account: string, coin: string, since: number, opts: { tries?: number; waitMs?: number } = {}): Promise<{ pnl: number; exitPx: number | null; closedSz?: number } | null> {
  const tries = opts.tries ?? 4, waitMs = opts.waitMs ?? 2_000;
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, waitMs));
    const fills = await hlFills(account, Math.max(0, since - 60_000)).catch(() => null);
    if (!fills) continue;
    // 28/11 (bug XMR) : on part de la PREMIÈRE exécution d'ouverture de cette position. Avant, tout ce qui précédait l'ouverture
    // d'une minute était compté : la fermeture d'une position précédente sur le même marché était comptée une seconde fois.
    const mine = fills.filter((f) => f.coin === coin).sort((a, b) => a.time - b.time);
    const open = mine.find((f) => /^Open/.test(f.dir) && f.time >= since - 60_000);
    if (!open) continue;
    const after = mine.filter((f) => f.time >= open.time);
    // 28/11 : les exécutions arrivent avec du retard chez Hyperliquid. Juste après notre ordre de fermeture, la fermeture peut
    // manquer : le trade serait noté « −0,02 $ » (frais d'ouverture seuls). On attend que tout ce qui a été ouvert soit fermé.
    const openSz = after.filter((f) => /^Open/.test(f.dir)).reduce((s, f) => s + f.sz, 0);
    const closeSz = after.filter((f) => /^Close/.test(f.dir)).reduce((s, f) => s + f.sz, 0);
    if (closeSz < openSz * 0.99) continue;
    const pnl = after.reduce((s, f) => s + f.closedPnl - f.fee, 0); // frais d'ouverture inclus (closedPnl = 0 à l'ouverture)
    const closes = after.filter((f) => /^Close/.test(f.dir) && f.px > 0 && f.sz > 0), csz = closes.reduce((s, f) => s + f.sz, 0);
    return { pnl, exitPx: csz > 0 ? closes.reduce((s, f) => s + f.px * f.sz, 0) / csz : null, closedSz: csz }; // 6/12 (P4) : taille fermée, vente de la moitié comprise
  }
  return null; // illisible : résultat estimé à partir de la valeur de la position
}

/** 6/12 (T1) : fermeture refusée → une alerte au 1er refus, puis une toutes les 30 min au plus. Renvoie le nombre d'essais si on alerte. */
/**
 * 20/12 : reste d'une fermeture au marché. L'ordre est un IOC à 1 % de glissement au plus : sur un carnet mince, une partie
 * seulement est exécutée et le reste est annulé SANS erreur. Un reste > 0 veut dire que la position n'est PAS fermée.
 */
export function closeRest(asked: number, filled: number | null | undefined, szDecimals: number): number {
  return roundSize(Math.max(0, asked - (filled ?? 0)), szDecimals);
}
export const CLOSE_FAIL = { everyMs: 30 * 60_000 };
/**
 * 20/12 (technicien) : stop refusé à l'entrée puis position refermée par sécurité. Le marché attend `waitMs` avant une nouvelle
 * entrée : un refus a souvent une cause qui dure (prix de déclenchement refusé, marché agité), et chaque nouvel essai coûte un
 * aller-retour de frais et de glissement. Avant, le même marché pouvait rouvrir à chaque bougie, sans rien inscrire.
 */
export const STOP_REFUSED = { waitMs: 6 * 3_600_000 };
export const stopRefusedWait = (m: Record<string, number> | undefined, asset: string, now: number): boolean => now - (m?.[asset] ?? -Infinity) < STOP_REFUSED.waitMs;
export function closeFailAlert(p: { closeFailAt?: number; closeFails?: number }, now: number): number | null {
  p.closeFails = (p.closeFails ?? 0) + 1;
  if (p.closeFailAt != null && now - p.closeFailAt < CLOSE_FAIL.everyMs) return null;
  p.closeFailAt = now;
  return p.closeFails;
}

/** 6/12 (P4) : prix de sortie du RESTE de la position, la vente de la moitié retirée de la moyenne Hyperliquid. Données seulement. */
export function exitPxAfterHalf(avgPx: number | null | undefined, closedSz: number | null | undefined, halfPx: number | null | undefined, halfSz: number | null | undefined): number | null {
  if (avgPx == null) return null;
  if (!(halfPx! > 0) || !(halfSz! > 0) || !(closedSz! > 0)) return avgPx;
  const rest = closedSz! - halfSz!;
  if (rest <= closedSz! * 1e-6) return avgPx; // tailles incohérentes : on garde la moyenne
  const px = (avgPx * closedSz! - halfPx! * halfSz!) / rest;
  return px > 0 && Number.isFinite(px) ? px : avgPx;
}

/** 6/12 (accord n° 5) : distance du stop en ATR, arrondie à 0,01 (null si l'ATR manque). */
export function stopAtr(entry: number, stop: number, atr: number): number | null {
  if (!(atr > 0) || !Number.isFinite(entry) || !Number.isFinite(stop)) return null;
  return Math.round((Math.abs(entry - stop) / atr) * 100) / 100;
}

/** 16/12 : positions dont le stop suivi (stopOid) n'est plus dans les ordres ouverts de Hyperliquid. */
export function lostStops<P extends { stopOid?: number }>(positions: readonly P[], orders: readonly { oid: number }[]): P[] {
  const open = new Set(orders.map((o) => o.oid));
  return positions.filter((p) => p.stopOid != null && !open.has(p.stopOid));
}

/**
 * Ordres à annuler au nettoyage (toutes les 10 min, ou au passage suivant une entrée interrompue). Hors grilles :
 * - un ordre « réduire seulement » (stop ou objectif) qui n'appartient à aucune position suivie, sauf les stops d'un marché
 *   dont la position n'a pas de stop connu (peut-être sa seule protection) ;
 * - 20/12 : une entrée « faiseur » du bot (cloid marqué) restée sur le carnet après une annulation ratée. Le nettoyage passe
 *   avant les entrées, donc aucune entrée en cours n'est visée. Un ordre manuel n'est jamais annulé.
 */
export function strayOrders<O extends { coin: string; oid: number; isTrigger: boolean; reduceOnly: boolean; cloid?: string }>(orders: readonly O[],
  ctx: { tracked: ReadonlySet<number>; unprotected: ReadonlySet<string>; onGrid: (coin: string) => boolean }): O[] {
  return orders.filter((od) => !ctx.onGrid(od.coin) && !ctx.tracked.has(od.oid) &&
    (od.reduceOnly ? (!od.isTrigger || !ctx.unprotected.has(od.coin)) : (!od.isTrigger && isBotEntryCloid(od.cloid))));
}

/** Pose (ou déplace) le stop chez Hyperliquid : le nouveau d'abord, l'ancien annulé ensuite (jamais sans stop). */
async function syncStop(key: string, asset: HlAsset, p: Position, real: HlPosition): Promise<string | null> {
  if (p.stop == null) return null;
  // 28/11 : seuil 0,02 % (0,1 % avant) : avec un levier x20, 0,1 % de prix = 2 % de la mise laissés en route
  const moved = p.stopPx == null || Math.abs(p.stop - p.stopPx) / p.stop > 0.0002 || Math.abs((p.coinSize ?? 0) - real.size) / real.size > 0.001;
  if (p.stopOid && !moved) return null;
  const oid = await hlPlaceStop(key, asset, p.side, real.size, p.stop);
  const old = p.stopOid;
  p.stopOid = oid; p.stopPx = p.stop; p.coinSize = real.size;
  if (old && old !== oid) await hlCancel(key, asset, old).catch(() => null); // un ancien stop resté en place ne peut que réduire la position (« reduce only »)
  return `${p.key} : stop posé chez Hyperliquid à ${fmt(p.stop)} $`;
}

/**
 * 29/11 : l'objectif d'une stratégie à objectif (rebond, VWAP, ORB, range, funding) est posé CHEZ Hyperliquid en ordre
 * « faiseur » réduction seulement : sortie au prix exact, frais 3 fois plus bas. Déplacé si l'objectif ou la taille change.
 */
async function syncTarget(key: string, asset: HlAsset, p: Position, real: HlPosition, now: number): Promise<string | null> {
  if (!HL_RULES.makerTp || p.target == null) return null;
  const moved = p.tpPx == null || Math.abs(p.target - p.tpPx) / p.target > 0.0002 || Math.abs((p.coinSize ?? real.size) - real.size) / real.size > 0.001;
  if (p.tpOid && !moved) return null;
  if (!p.tpOid && p.tpFailAt && now - p.tpFailAt < 5 * 60_000 && !moved) return null;
  if (p.tpOid) { await hlCancel(key, asset, p.tpOid); p.tpOid = undefined; } // erreur → exception : on ne pose pas un 2e objectif
  const oid = await hlPlaceTakeProfit(key, asset, p.side, real.size, p.target);
  p.tpPx = p.target;
  if (oid) { p.tpOid = oid; p.tpFailAt = undefined; return `${p.key} : objectif posé chez Hyperliquid à ${fmt(p.target)} $ (ordre faiseur)`; }
  p.tpFailAt = now; // prix déjà au-delà de l'objectif : la sortie au marché du bot prend le relais
  return null;
}

export async function runHlTick(admin: Admin): Promise<string> {
  const bot = admin.bot("perps");
  const mem: Memory = loadMemory(bot.price_history);
  const mine = migratePositions(mem, bot);
  for (const k of admin.closeRequests ?? []) if (!mine[k]) admin.closeDone?.(k); // demande pour une position déjà fermée
  const paused = bot.status === "paused";
  if (!(bot.status === "running" || paused)) return "idle";
  const now = Date.now();
  const cfg = loadPerpsConfig(bot.config);
  const level = effectiveAggr(cfg), cooled = false, L = AGGR_LEVELS[level]!; // 21/12 (Ramos) : plus de retour à « Normal » après des pertes d'affilée ; // 29/11 : « Normal » après 3 pertes d'affilée
  const aggressive = level >= AGGR_AGGRESSIVE;
  const patch: Partial<PerpsRow> = {};
  // 20/12 (décision A) : essai réel à mise minimale (app_kv « essai_reel ») ; état dans la mémoire, remis à zéro à chaque nouveau début
  const essCfg = admin.essai?.cfg ?? null;
  mem.essai = essaiSync(mem.essai, essCfg);

  // 1. Données : compte (positions réelles) et prix. Sans elles on ne touche à rien : les stops sont chez Hyperliquid.
  let creds: ReturnType<typeof hlCredentials>, acct: HlAccount, mids: Record<string, number>;
  try {
    creds = hlCredentials();
    [acct, mids] = await Promise.all([hlAccount(creds.account), hlMids()]);
  } catch (e) {
    errStreak(admin, mem, "Bot perps", (e as Error).message);
    await save(admin, mem, { last_message: `Données Hyperliquid indisponibles (${(e as Error).message.slice(0, 90)}). Les stops posés chez Hyperliquid protègent les positions.` });
    return "data_unavailable";
  }
  const prevErr = mem.errStreak ?? 0;
  mem.errStreak = 0;
  const value = acct.valueUsd;
  patch.wallet_address = creds.account;
  mem.brain = mem.brain ?? newBrain(value);
  const brain = mem.brain;
  let message = "";
  // Premier passage sur Hyperliquid : l'argent vient d'être transféré depuis Jupiter (frais de pont compris) ;
  // ce n'est ni un gain ni une perte : point de départ, courbe et perte du jour repartent de la valeur actuelle.
  if (mem.venue !== "hyperliquid") {
    mem.venue = "hyperliquid";
    if (bot.start_value_usd != null && value > 0) patch.start_value_usd = value;
    mem.curve = []; mem.dayStartValue = value; mem.lastCandleBy = {}; mem.hlLedgerAt = now; mem.lastUsdc = undefined; mem.lastSol = undefined;
    brain.equityHigh = value;
    message = `Bot perps passé sur Hyperliquid : compte de ${value.toFixed(2)} $, point de départ remis à cette valeur (ni gain ni perte).`;
  }
  // 20/12 : une position réelle du sens OPPOSÉ à celle du bot (retournée à la main sur le même compte) n'est pas la sienne :
  // jamais gérée avec le sens du bot (stop du mauvais côté, fermeture « réduire seulement » refusée), mais reprise dans son vrai sens.
  const realOf = (coin: string) => { const o = acct.positions.find((p) => p.coin === coin) ?? null, p = mine[coin]; return o && p && o.side !== p.side ? null : o; };
  const flipped = (p: Position) => acct.positions.some((o) => o.coin === p.key && o.side !== p.side);
  const gridCoins = new Set((mem.grids ?? []).map((g) => g.coin)); // 14/12 (grille en réel) : ces marchés appartiennent à une grille, jamais au bot 2
  const onGrid = (coin: string) => gridCoins.has(coin) || (mem.grids ?? []).some((g) => g.coin === coin); // + grille posée pendant ce passage
  // 20/12 (essai) : un marché d'essai absent de hl_markets (AAVE) est tradé quand même, bougies Hyperliquid et frais réels (~0,06 %)
  const essaiCoins = new Set([...(admin.essai?.plans ?? []).filter((x) => isEssai(x.source)).map((x) => x.asset), ...Object.values(mine).filter((p) => isEssai(p.source)).map((p) => p.key)]);
  const marketOf = (coin: string) => perpsMarkets().find((m) => m.asset === coin) ?? (essaiCoins.has(coin) ? { asset: coin, candles: `hl:${coin}`, feePct: ESSAI.feePct } : undefined);

  // 2. Dépôts et retraits (registre Hyperliquid) : ni gain ni perte.
  let ledgerOk = true; // 14/12 : registre lu à ce passage (sinon la ligne rouge ne ferme pas tout sur un retrait non vu)
  if (mem.hlLedgerAt == null) mem.hlLedgerAt = now;
  else {
    const moves = await hlTransfers(creds.account, mem.hlLedgerAt + 1).catch(() => null);
    ledgerOk = moves != null;
    for (const t of moves ?? []) {
      if (bot.start_value_usd != null) patch.start_value_usd = Math.max(0.01, Number(patch.start_value_usd ?? bot.start_value_usd) + t.usd);
      applyTransfer(mem, t.usd, t.time);
      mem.redLineAdj = (mem.redLineAdj ?? 0) + t.usd; // 13/12 : ligne rouge décalée d'autant (ni gain ni perte)
      admin.addTrade("perps", { action: t.usd > 0 ? "deposit" : "withdraw", asset: "USDC", collateral_usd: Math.abs(t.usd), reason: t.kind,
        detail: { pourquoi: `${t.usd > 0 ? "Dépôt" : "Retrait"} de ${Math.abs(t.usd).toFixed(2)} $ sur Hyperliquid : point de départ, perte du jour et courbe ajustés, ce n'est ni un gain ni une perte.` } });
      message = `${t.usd > 0 ? "Dépôt" : "Retrait"} de ${Math.abs(t.usd).toFixed(2)} $ détecté : compteurs ajustés (ni gain ni perte).`;
      mem.hlLedgerAt = Math.max(mem.hlLedgerAt ?? 0, t.time);
    }
  }
  if (acct.spotUsdc > 1 && acct.withdrawable < HL_RULES.minNotionalUsd) message ||= `${acct.spotUsdc.toFixed(2)} $ d'USDC sont côté « Spot » sur Hyperliquid : transfère-les vers « Perps » pour que le bot puisse les utiliser.`;

  // 3. Réconciliation : position fermée par son stop Hyperliquid (ou liquidée), ou position trouvée sans mémoire.
  for (const p of Object.values(mine)) {
    if (realOf(p.key)) { p.missing = 0; continue; }
    const flip = flipped(p); // un sens opposé n'est jamais une réponse vide : inscrite tout de suite
    p.missing = (p.missing ?? 0) + 1;
    if (p.missing < 2 && !flip) continue; // une réponse vide isolée ne doit pas faire oublier une position
    const rc = await realizedClose(creds.account, p.key, p.openedAt ?? now - 86_400_000, flip ? { tries: 1 } : {}), pnl = rc?.pnl ?? null; // retournée : l'ouverture du nouveau sens fausse le calcul, résultat estimé sans attendre
    // 29/11 : fermée par l'objectif faiseur ou par le stop ? L'ordre restant (l'autre) est annulé tout de suite.
    const tpHit = p.tpOid ? (await hlOrderStatus(creds.account, p.tpOid)) === "filled" : false;
    const leftover = tpHit ? p.stopOid : p.tpOid;
    if (leftover) await hlCancel(creds.key, await hlAsset(p.key), leftover).catch(() => null);
    if (flip && p.stopOid && p.stopOid !== leftover) await hlCancel(creds.key, await hlAsset(p.key), p.stopOid).catch(() => null); // 20/12 : stop de l'ancien sens
    message = recordClose(admin, mem, cfg, p.key, value, pnl, tpHit ? "objectif_faiseur" : p.stopOid && !flip ? "stop_hl" : "fermee_ailleurs", exitPxAfterHalf(rc?.exitPx, rc?.closedSz, p.halfPx, p.halfSz));
  }
  for (const o of acct.positions) {
    if (mine[o.coin] || gridCoins.has(o.coin)) continue; // 14/12 : la position d'une grille n'est pas « trouvée » (elle a son stop global)
    const d = resumeStopDist(o);
    const fallback = o.side === "long" ? o.entryPx * (1 - d) : o.entryPx * (1 + d);
    const pct = (d * 100).toFixed(1).replace(".", ",");
    mine[o.coin] = { key: o.coin, symbol: o.coin, side: o.side, entry: o.entryPx, stop: fallback, best: o.entryPx, initialRisk: Math.abs(o.entryPx - fallback), openedAt: now,
      collateralUsd: o.marginUsd, sizeUsd: o.size * o.entryPx, lastValueUsd: o.valueUsd, coinSize: o.size, source: "position trouvée sur Hyperliquid", why: `reprise d'une position existante (stop de sécurité ±${pct} %)` };
    message = `Position ${o.side} ${o.coin} trouvée : je reprends sa gestion (stop de sécurité ±${pct} %).`;
  }
  for (const p of Object.values(mine)) { const o = realOf(p.key); if (o) { p.lastValueUsd = o.valueUsd; p.sizeUsd = o.size * (mids[o.coin] ?? o.entryPx); p.collateralUsd = o.marginUsd > 0 ? o.marginUsd : p.collateralUsd; if (o.entryPx > 0) p.entry = o.entryPx; } } // 28/11 : marge et prix d'entrée réels (ex. après un doublon)
  sampleCurve(mem, value, now);

  // 3 bis. 13/12 LIGNE ROUGE (c) (go de Ramos, consigne 2 du défi) : capital ≤ seuil → tout fermer et arrêter le bot, MÊME EN PAUSE.
  const redFloor = redLineFloor(cfg.redLineUsd, mem.redLineAdj);
  const red = redLineHit(value, redFloor, mem.redLineWatch ?? 0, ledgerOk);
  mem.redLineWatch = red === "watch" ? (mem.redLineWatch ?? 0) + 1 : 0;
  if (red === "close") {
    const why = `Ligne rouge : capital ${value.toFixed(2)} $ ≤ ${redFloor.toFixed(2)} $. Toutes les positions sont fermées et le bot est arrêté.`;
    if (!(now - (mem.redLineAlertAt ?? 0) < LIGNE_ROUGE.alertMs)) { mem.redLineAlertAt = now; admin.alert?.(`⚠ Bot perps : ${why}`); }
    await save(admin, mem, { ...patch, ...mirror(mine), last_value_usd: value });
    await liquidateHl(admin, { ...bot, ...patch, price_history: mem } as PerpsRow, "stopped", why); // échec d'une fermeture → reste « running », nouvel essai au passage suivant
    return "red_line";
  }

  // 4. Fin de mission (objectif, date limite, plancher).
  const end = missionEnd({ now, endAt: RULES.destroyAtDeadline && bot.end_at ? Date.parse(bot.end_at) : Infinity,
    goalUsd: Number(bot.goal_usd), valueUsd: value, floorUsd: floorOf(bot.start_value_usd, FLOOR_USD), complete: true });
  if (end && !paused) {
    const outcome = end === "success" ? "success" : end === "destroyed" ? "destroyed" : "stopped";
    await save(admin, mem, { ...patch, ...mirror(mine), last_value_usd: value });
    await liquidateHl(admin, { ...bot, ...patch, price_history: mem } as PerpsRow, outcome,
      end === "success" ? "Mission réussie ! Objectif atteint, gains sécurisés." : end === "destroyed" ? "Date limite atteinte." : `Capital sous ${floorOf(bot.start_value_usd, FLOOR_USD).toFixed(2)} $ (30 % du départ) : je protège ce qui reste.`);
    return outcome;
  }

  try {
    // 5. Positions ouvertes : stop suiveur à chaque bougie (déplacé chez Hyperliquid), sorties logicielles chaque minute.
    for (const p of Object.values(mine)) {
      const o = realOf(p.key), M = marketOf(p.key);
      if (!o) continue;
      const asset = await hlAsset(p.key);
      const price = mids[p.key] ?? o.entryPx;
      const entry = p.entry ?? o.entryPx;
      const iv: Interval = p.posInterval ?? "1h";
      const closed = lastClosedCandle(now, iv);
      const fam = p.strategy && isSetup(p.strategy) ? p.strategy : null;
      const isRangePos = !!fam && !TRAILING.includes(fam);
      const fixe = p.exitMode === "fixe" && p.target != null; // 23/12 (T-N) : sortie fixe, ni stop suiveur, ni moitié, ni recul
      const params = fam ? trailParams(p.posParams as SetupParams) : (p.posParams as Params | undefined) ?? cfg.trend ?? PRESETS[brain.preset[p.key] ?? "standard"] ?? DEFAULT_PARAMS;
      const candles = M?.candles ?? `hl:${p.key}`;
      let rangeOut: string | null = null;
      if (isRangePos && p.runner && p.stopCandle !== closed) { // 29/11 : funding gagnant laissé courir
        const c = await getCandles(candles, iv, 40, now).catch(() => []);
        const FP = p.posParams as FundingParams, bar = iv === "15m" ? 900_000 : 3_600_000;
        if (c.length > 20) {
          p.best = p.side === "long" ? Math.max(p.best ?? entry, c.at(-1)!.c) : Math.min(p.best ?? entry, c.at(-1)!.c);
          p.stop = runnerStop(p.side, p.stop ?? entry, p.best, atr(c, 14).at(-1)!, FP.stopAtr, entry);
          p.stopCandle = closed;
          if (Math.round((now - (p.runnerSince ?? now)) / bar) >= RUNNER.maxHolds * FP.hold) rangeOut = "funding_suiveur_temps";
        }
      } else if (isRangePos && p.stopCandle !== closed) {
        const c = await getCandles(candles, iv, 260, now).catch(() => []);
        if (c.length > 40) {
          const since = p.holdSince ?? p.openedAt ?? now;
          rangeOut = setupExit(fam!, c, p.side, p.posParams as SetupParams, Math.round((now - since) / (iv === "15m" ? 900_000 : 3_600_000)), since);
          p.stopCandle = closed;
          // durée maximale atteinte mais signal toujours valable dans le même sens : on prolonge (28/11)
          if (rangeOut?.endsWith("_temps")) {
            const extra: Extra | undefined = needsFunding(fam, p.posParams) ? { funding: await fundingHistory(p.key, c[0]!.t - 86_400_000).catch(() => []) } : needsOi(fam) ? { oi: await admin.oiOf?.(p.key, now - 6 * 3_600_000).catch(() => []) ?? [] }
              : needsFundBasket(fam) ? { fundBasket: await admin.fundBasketOf?.(p.key, now).catch(() => []) ?? [] } : undefined; // 15/12 : prolongation (pivots P1, P2)
            const ext = extendOnTime(rangeOut, fam!, c, p.side, sideMult(cfg.bias, "short") > 0, p.posParams as SetupParams, extra);
            if (ext) {
              p.holdSince = now; p.stop = keepStop(p.side, p.stop, ext.stop + (price - ext.price)); if (ext.target != null) p.target = ext.target + (price - ext.price); // 28/11 : stop et objectif décalés pareil (bougies d'une autre source que le prix Hyperliquid) ; 1/12 : le stop ne s'éloigne jamais
              p.prolongs = (p.prolongs ?? 0) + 1; if (p.initialRisk) p.worstStopR = Math.max(p.worstStopR ?? 0, (p.side === "long" ? entry - p.stop : p.stop - entry) / p.initialRisk); // 1/12 : mesure (technicien)
              message = `${p.key} : durée maximale atteinte mais le signal est toujours valable : position prolongée (pas de frais de sortie et de re-entrée).`;
              rangeOut = null;
            } else if (rangeOut === "funding_temps" && (FUNDING_RUN_LIVE || (p.posParams as FundingParams | undefined)?.run) && (p.side === "long" ? price > entry : price < entry)) {
              // 29/11 : en gain à la fin de la durée : on laisse courir avec un stop suiveur (au moins à l'entrée) au lieu de fermer
              p.runner = true; p.runnerSince = now; p.best = price;
              p.stop = runnerStop(p.side, p.stop ?? entry, price, atr(c, 14).at(-1)!, (p.posParams as FundingParams).stopAtr, entry);
              message = `${p.key} : funding en gain à la fin de sa durée : je laisse courir, stop suiveur à ${fmt(p.stop)} $ (au moins à l'entrée).`;
              rangeOut = null;
            }
          }
        }
      } else if (!isRangePos && !fixe && p.stopCandle !== closed) {
        const c = await getCandles(candles, iv, 40, now).catch(() => []);
        if (c.length > 20) {
          const last = c.at(-1)!.c;
          p.best = p.side === "long" ? Math.max(p.best ?? entry, last) : Math.min(p.best ?? entry, last);
          p.stop = trailStop(p.side, p.stop ?? entry, p.best, atr(c, 14).at(-1)!, params, p.initialRisk ? { entry, risk: p.initialRisk } : undefined); // 29/11 : « tight » resserre après 2 R
          p.stopCandle = closed;
        }
      }
      const r = p.initialRisk ? (p.side === "long" ? price - entry : entry - price) / p.initialRisk : 0;
      if (alerteRDue(cfg.alerteR ?? null, p.alerteR, r)) { p.alerteR = now; admin.alert?.(alerteRText(p.key, p.side, r)); } // 22/12 (S26) : une notification, aucune décision
      if (cfg.partialTp && !isRangePos && !fixe && !p.partialDone && r >= PARTIAL.atR) {
        p.stop = beStop(p.side, p.stop ?? entry, entry, marketOf(p.key)?.feePct ?? HL_RESEARCH_FEE); // 29/11 : entrée + frais
        p.partialDone = true;
        message = `${p.key} : gain de +${String(PARTIAL.atR).replace(".", ",")} fois le risque atteint, stop remonté au prix d'entrée.`;
      }
      // 29/11 : stratégie réglée « half » (validée par le chercheur) : la moitié vendue à 2 R, le reste continue avec le stop suiveur
      const hp = (p.posParams ?? {}) as { half?: number; hr?: number; hf?: number }, hAt = hp.hr ?? HALF.atR, hFrac = hp.hf ?? HALF.fraction; // 29/11 : niveau et part appris
      if (cfg.partialTp && cfg.half && !isRangePos && !fixe && !p.halfDone && hp.half && r >= hAt) {
        const halfSz = o.size * hFrac;
        if (halfSz * price < HL_RULES.minNotionalUsd) { // 1/12 : moitié trop petite pour Hyperliquid (< 10 $) : on ne vend rien, mais le stop monte quand même à l'entrée
          p.halfDone = true;
          p.stop = beStop(p.side, p.stop ?? entry, entry, marketOf(p.key)?.feePct ?? HL_RESEARCH_FEE);
          message = `${p.key} : +${hAt} R atteint, la moitié vaut moins de 10 $ (minimum Hyperliquid) : rien n'est vendu, mais le stop est remonté au prix d'entrée.`;
        } else {
          let f: Awaited<ReturnType<typeof hlMarketOrder>> | null = null;
          try { f = await hlMarketOrder(creds.key, asset, p.side === "short", halfSz, price, true); }
          catch (e) { // 1/12 : ordre refusé → halfDone reste faux, nouvel essai au passage suivant (3 essais au plus), les autres positions sont gérées normalement
            p.halfTries = (p.halfTries ?? 0) + 1;
            if (p.halfTries >= 3) { p.halfDone = true; p.stop = beStop(p.side, p.stop ?? entry, entry, marketOf(p.key)?.feePct ?? HL_RESEARCH_FEE); } // 6/12 (accord n° 4) : abandon → stop à l'entrée + frais, comme sous 10 $
            message = `${p.key} : vente de la moitié refusée (${(e as Error).message.slice(0, 80)})${p.halfTries >= 3 ? ", abandonnée après 3 essais, stop remonté au prix d'entrée" : ", nouvel essai au prochain passage"}.`;
          }
          if (f) {
          p.halfDone = true; // 1/12 : seulement APRÈS l'ordre réussi (avant, un ordre refusé faisait perdre la vente pour toujours)
          const gross = (p.side === "long" ? f.avgPx - entry : entry - f.avgPx) * f.size, fee = f.size * f.avgPx * HL_RULES.takerFee;
          const pnl = Math.round((gross - fee) * 1e6) / 1e6;
          p.halfPnl = (p.halfPnl ?? 0) + pnl;
          p.halfPx = f.avgPx; p.halfSz = f.size; // 6/12 (P4) : prix et taille de la moitié, pour séparer le prix de sortie final
          p.stop = beStop(p.side, p.stop ?? entry, entry, marketOf(p.key)?.feePct ?? HL_RESEARCH_FEE); // 29/11 : entrée + frais
          mem.vault = addToVault(mem.vault, pnl, cfg.vaultPct);
          admin.addTrade("perps", { action: "partial", asset: p.key, side: p.side, collateral_usd: 0, price: f.avgPx, pnl_usd: pnl, reason: "prise de bénéfices partielle", source: p.source,
            detail: { pourquoi: `gain de +${hAt} fois le risque de départ : ${hFrac < 0.45 ? "un tiers" : "la moitié"} de la position est vendue, le reste continue avec le stop suiveur (au moins au prix d'entrée)`, entree: entry, strategie: p.source, plateforme: "Hyperliquid" } });
          message = `${p.key} : +${hAt} R atteint, ${hFrac < 0.45 ? "un tiers vendu" : "la moitié vendue"} (${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} $), le reste court avec le stop suiveur.`;
          // 20/12 : stop chez Hyperliquid monté tout de suite (entrée + frais, taille restante) ; avant, il restait à l'ancien prix jusqu'au passage suivant
          const restSz = roundSize(o.size - f.size, asset.szDecimals);
          if (restSz > 0) { const sn = await syncStop(creds.key, asset, p, { ...o, size: restSz }).catch((e) => `${p.key} : stop Hyperliquid non déplacé (${(e as Error).message.slice(0, 80)}), je réessaie`); if (sn?.includes("non déplacé")) message += ` ${sn}.`; }
          await save(admin, mem, { ...patch, ...mirror(mine), last_value_usd: value, last_message: message });
          return "partial";
          }
        }
      }
      // le stop chez Hyperliquid suit le stop calculé ici (posé s'il manque, déplacé s'il a bougé)
      const stopNote = await syncStop(creds.key, asset, p, o).catch((e) => `${p.key} : stop Hyperliquid non posé (${(e as Error).message.slice(0, 80)}), je réessaie`);
      if (stopNote && !message) message = stopNote;
      if (isRangePos || fixe) { const tpNote = await syncTarget(creds.key, asset, p, o, now).catch(() => null); if (tpNote && !message) message = tpNote; }
      p.live = { price, pnlPct: perpsChange(p.side, entry, price) * 100, at: now };
      p.peak = trackPeak(p.side, p.peak, entry, price); // 29/11 : gain maximal atteint (apprentissage des sorties)
      p.trough = trackTrough(p.side, p.trough, entry, price); // 29/11 : pire prix atteint (le creux)
      p.snaps = snapPush(p.snaps, now, price); // 6/12 (accord 9 + P2 étape 1) : instantanés, observation seulement
      const hitTarget = p.target != null && (p.side === "long" ? price >= p.target : price <= p.target);
      const manual = admin.closeRequests?.has(p.key) ? "fermeture_manuelle" : null; // 29/11 : bouton « Fermer ce trade »
      // 21/12 (D-K) : sortie « échec 3 », jugée une seule fois, à la clôture de la 3e bougie après celle de l'entrée (echec.ts)
      const dk = cfg.echec && echecApplies(p.source) && echecFamily(p.strategy); // séance 21/12 07:48 : jamais sur une position d'essai ; S21 : familles mesurées par le rejeu seulement
      if (dk && !p.echec && echecLate(p.openedAt, now, iv)) p.echec = "garder"; // trop tard ou date inconnue : on garde
      if (dk && !p.echec && !manual && echecDue(p.openedAt, now, iv)) {
        const ce = await getCandles(candles, iv, ECHEC.bars + 8, now).catch(() => []);
        const d = echecSignal(p.side, entry, p.initialRisk, ce, p.openedAt, iv);
        if (d != null) p.echec = d ? "sortir" : "garder"; // null (donnée manquante) : rejugé au passage suivant, jamais de fermeture sur un trou
      }
      const exit = manual ?? (fixe ? fixedExitOf(p, price, now, iv) : isRangePos
        ? ((p.side === "long" ? price <= (p.stop ?? 0) : price >= (p.stop ?? Infinity)) ? (p.runner ? "trailing_stop" : "stop_loss") : hitTarget ? "objectif" : rangeOut)
        : exitCheck({ side: p.side, entry, price, stop: p.stop ?? entry, initialRisk: p.initialRisk ?? entry * 0.03, openedAt: p.openedAt ?? now, interval: iv }, now))
        ?? (dk && p.echec === "sortir" ? "echec" : null) // 21/12 (D-K) : retentée tant que la fermeture échoue
        ?? (!fixe && reculSignal(p.side, entry, p.initialRisk, p.peak, price, cfg.recul) ? "recul" : null); // 8/12 (P7) : en dernier, après les autres sorties
      if (exit) {
        const tpGone = p.tpOid ? await hlCancel(creds.key, asset, p.tpOid).then(() => true, () => false) : false; // 29/11 : l'objectif faiseur d'abord (sinon il resterait seul)
        try {
          const f = await hlMarketOrder(creds.key, asset, p.side === "short", o.size, price, true);
          const rest = closeRest(o.size, f.size, asset.szDecimals);
          if (rest > 0) throw new Error(`fermeture partielle, reste ${rest} ${p.key}`); // 20/12 : le reste garde son stop et reste suivi
        }
        catch (e) { // 6/12 (accord n° 3) : fermeture refusée → position suivie, stop chez Hyperliquid laissé en place, demande manuelle gardée, les autres positions sont gérées
          if (tpGone) p.tpOid = undefined; // objectif annulé : reposé au passage suivant
          const why = (e as Error).message.slice(0, 80);
          const tries = closeFailAlert(p, now); // 6/12 (T1) : une alerte au 1er refus, puis une toutes les 30 min
          if (tries != null) admin.alert?.(`⚠ Bot perps : fermeture de ${p.key} refusée par Hyperliquid (${why}), ${tries} essai(s). Position suivie, stop en place, nouvel essai au prochain passage.`);
          message = `⚠ ${p.key} : fermeture refusée (${why}), position suivie avec son stop, nouvel essai au prochain passage.`;
          continue;
        }
        if (exit === "recul") { const x = reculR(p.side, entry, p.initialRisk, p.peak, price); if (x) p.recul = { pic_R: Math.round(x.pic_R * 1000) / 1000, r_sortie: Math.round(x.r * 1000) / 1000 }; } // 8/12 (P7) : trace
        if (p.stopOid) await hlCancel(creds.key, asset, p.stopOid).catch(() => null);
        if (fixe && p.tpOid && !tpGone) await hlCancel(creds.key, asset, p.tpOid).catch(() => null); // 23/12 (T-N) : jamais d'objectif orphelin (annulation ratée avant la fermeture → retentée après)
        const rc = await realizedClose(creds.account, p.key, p.openedAt ?? now - 86_400_000);
        message = recordClose(admin, mem, cfg, p.key, value, rc?.pnl ?? null, exit, exitPxAfterHalf(rc?.exitPx, rc?.closedSz, p.halfPx, p.halfSz), price); // 22/12 (S27) : prix vu à la décision = référence du glissement de sortie
        if (manual) admin.closeDone?.(p.key);
        await save(admin, mem, { ...patch, ...mirror(mine), last_value_usd: value, last_message: message });
        return "close";
      }
    }
    // 5 bis. 14/12 GRILLE EN RÉEL (v2, go A de Ramos) : coupée par défaut (config.gridLive). Grilles ouvertes pilotées à chaque
    // passage (stops globaux d'abord), même en pause ; nouvelle grille hors pause seulement. gridLive coupé → grilles fermées.
    if (cfg.gridLive || mem.grids?.length) {
      const io = (coin: string): GridIo => ({
        stop: async (px, sz, isBuy) => hlPlaceStop(creds.key, await hlAsset(coin), isBuy ? "short" : "long", sz, px),
        place: async (o, isBuy, reduceOnly, slPx) => hlPlaceLimit(creds.key, await hlAsset(coin), isBuy, o.sz, o.px, reduceOnly, o.cloid, slPx),
        cancel: async (oid) => { await hlCancel(creds.key, await hlAsset(coin), oid); },
        closeAll: async () => { // 20/12 : entrées et reventes annulées, fermeture au marché ; stops annulés seulement si tout est fermé (gridCloseAll)
          const asset = await hlAsset(coin);
          let refPx = mids[coin];
          await gridCloseAll(coin, asset.szDecimals, {
            openOrders: () => hlOpenOrders(creds.account),
            cancel: async (oid) => { await hlCancel(creds.key, asset, oid); },
            position: async () => { const pos = (await hlAccount(creds.account)).positions.find((x) => x.coin === coin); if (pos) refPx = refPx ?? pos.entryPx; return pos ?? null; },
            marketClose: async (sz, side) => hlMarketOrder(creds.key, asset, side === "short", sz, refPx!, true),
          });
        },
      });
      const T = tradable(value, acct.withdrawable, mem.vault);
      const gt = await runGridTick({ grids: mem.grids ?? [], hist: mem.gridHist ?? [], tries: mem.gridTries ?? {}, ...(mem.gridDemoted ? { demoted: mem.gridDemoted } : {}) }, {
        now, live: cfg.gridLive, paused, capital: value, freeMargin: T.usdc, // marge libre hors coffre
        redRoomUsd: Math.max(0, value - redFloor - LIGNE_ROUGE.slip * (openRisk(Object.values(mine), value) * value + gridRiskUsd(mem.grids))),
        plans: admin.gridPlans ?? [], botCoins: Object.keys(mine),
        mid: (c) => mids[c], szi: (c) => { const o = realOf(c); return o ? (o.side === "long" ? o.size : -o.size) : 0; },
        openOrders: () => hlOpenOrders(creds.account), io,
        candles: (c, iv) => getCandles(marketOf(c)?.candles ?? `hl:${c}`, iv, 300, now),
        spreadPct: async (c) => { const b = await hlBook(c); return b && b.bid > 0 && b.ask > b.bid ? (b.ask - b.bid) / ((b.ask + b.bid) / 2) : null; },
        reserve: () => hlReserve(creds.account),
        asset: (c) => hlAsset(c), setLeverage: async (c, lev) => { await hlSetLeverage(creds.key, await hlAsset(c), lev); },
        realized: (c, since) => realizedPnl(creds.account, c, since),
        record: (t) => admin.addTrade("perps", { action: "close", asset: t.coin, side: t.grid.side ?? undefined, collateral_usd: 0, price: mids[t.coin], pnl_usd: t.pnlUsd ?? undefined, reason: t.reason,
          source: `grille #${t.grid.planId ?? "?"}`, detail: { pourquoi: label(t.reason), ...(t.grid.planId != null ? { plan_id: t.grid.planId } : {}), grille: { centre: t.grid.center, cran: t.grid.step, bord: t.grid.edge, n: t.grid.n }, ...(t.detail ?? {}) } }),
        alert: (m) => admin.alert?.(m),
      }).catch((e) => { // une panne de grille ne bloque jamais le bot 2 : état inchangé, repris au passage suivant
        if (!message) message = `Grilles : erreur (${(e as Error).message.slice(0, 80)}), reprise au prochain passage`;
        return null;
      });
      if (gt) { mem.grids = gt.st.grids; mem.gridHist = gt.st.hist; mem.gridTries = gt.st.tries; if (gt.st.demoted) mem.gridDemoted = gt.st.demoted; }
      if (gt?.note && !message) message = `Grilles : ${gt.note}`;
    }
    // stops orphelins (position fermée, ordre resté) : nettoyés pour ne pas encombrer le compte
    // 28/11 : toutes les 10 min, TOUT stop « fermeture seulement » qui n'est le stop d'aucune position suivie est annulé
    // (avant : seulement sans position ouverte ; un vieux stop resté après une annulation ratée pouvait fermer une
    // nouvelle position du même sens sur le même marché)
    if (now - (mem.hlOrphanAt ?? 0) > 10 * 60_000) {
      mem.hlOrphanAt = now;
      const orders = await hlOpenOrders(creds.account).catch(() => null); // 16/12 : illisible → rien n'est conclu (ni reposé ni annulé)
      // 16/12 : un stop suivi qui n'est plus chez Hyperliquid (annulé à la main, reduceOnlyCanceled, scheduledCancel…) est reposé.
      // Avant : syncStop ne regardait que p.stopOid, la position restait sans stop tant que le stop ne bougeait pas.
      for (const p of orders ? lostStops(Object.values(mine).filter((x) => realOf(x.key) && !onGrid(x.key)), orders) : []) {
        const st = await hlOrderStatus(creds.account, p.stopOid!);
        if (st === "filled" || st === "triggered" || st === "open") continue; // exécuté (réconciliation au passage suivant) ou encore là
        const was = p.stopOid; p.stopOid = undefined;
        const note = await syncStop(creds.key, await hlAsset(p.key), p, realOf(p.key)!).catch((e) => { p.stopOid = was; return `échec (${(e as Error).message.slice(0, 80)}), nouvel essai dans 10 min`; });
        admin.alert?.(`⚠ Bot perps : stop ${p.key} disparu chez Hyperliquid (${st ?? "introuvable"}) : ${note ?? "reposé"}.`);
        if (note && !message) message = note;
      }
      const tracked = new Set(Object.values(mine).flatMap((p) => [p.stopOid, p.tpOid]).filter((x): x is number => x != null)); // après le repos d'un stop
      // sécurité : une position suivie SANS stop connu garde tous les stops de son marché (ils sont peut-être sa seule protection)
      const unprotected = new Set(Object.values(mine).filter((p) => !p.stopOid).map((p) => p.key));
      // 29/11 : aussi les objectifs « faiseur » (ordres limites réduction seulement) qui ne sont plus suivis
      for (const od of strayOrders(orders ?? [], { tracked, unprotected, onGrid })) await hlCancel(creds.key, await hlAsset(od.coin), od.oid).catch(() => null); // 20/12 : + entrées du bot restées sur le carnet
    }
    const held = Object.values(mine);
    const posText = held.map((p) => `${p.side === "long" ? "long" : "short"} ${p.key} ${p.live ? `${p.live.pnlPct >= 0 ? "+" : ""}${p.live.pnlPct.toFixed(2)} %` : ""}`).join(", ");
    const essNote = essCfg?.on && mem.essai ? ` · essai ${mem.essai.stoppedAt ? "ARRÊTÉ" : "en cours"} : ${mem.essai.pnlUsd >= 0 ? "+" : ""}${mem.essai.pnlUsd.toFixed(2)} $ / −${essCfg.plafondUsd} $` : ""; // 20/12 (essai) : visible dans l'app et le diagnostic
    const hold = async (msg: string, blocked: string | null = null) => {
      mem.mindset = mindset({ ...brain, riskMult: 1, streak: Math.max(brain.streak, -2) }, { /* 21/12 (Ramos) : plus de « je réduis mon risque » */ inPosition: held.length > 0, blocked, goalPct: (value / Number(bot.goal_usd)) * 100 });
      await save(admin, mem, { ...patch, ...mirror(mine), last_value_usd: value, last_message: (message || (held.length ? `${msg} · ${posText}` : msg)) + essNote });
      return "hold";
    };
    // 23/12 (T-N) : circuit PAPIER des sources actives (réglage `sources`, vide par défaut → rien, aucune requête). Jamais d'ordre réel.
    const srcAct = sourcesActives((bot.config as { sources?: unknown } | null)?.sources);
    if (srcAct.length) {
      try {
        const feeds: Feed[] = [];
        for (const f of sourceFeedsOf(srcAct, cfg.plans)) {
          const M = marketOf(f.asset); if (!M) continue;
          const closedT = lastClosedCandle(now, f.iv);
          const fresh = mem.srcPaper?.seen[`${f.source.id}|${f.asset}|${INTERVAL_MS[f.iv]}`] !== closedT, open = mem.srcPaper?.open.some((q) => q.asset === f.asset) ?? false;
          if (!fresh && !open) continue; // poids Hyperliquid : bougies relues seulement à une nouvelle bougie close ou pour juger un papier ouvert
          const c = (await getCandles(M.candles, f.iv, 120, now).catch(() => [])).filter((k) => k.t <= closedT);
          if (c.length) feeds.push({ source: f.source, asset: f.asset, ivMs: INTERVAL_MS[f.iv], candles: c });
        }
        const r = paperStep(mem.srcPaper, srcAct, feeds, held.map((p) => ({ asset: p.key, side: p.side })), now, (a) => marketOf(a)?.feePct ?? HL_RESEARCH_FEE);
        mem.srcPaper = r.st;
      } catch { /* une panne du papier ne bloque jamais le bot 2 : état inchangé, repris au passage suivant */ }
    }
    if (paused) return await hold("En pause : aucune nouvelle entrée.");

    // 6. Entrées : une par marché, sur les stratégies validées par le chercheur.
    const plans = [...cfg.plans, ...(admin.extraPlans ?? []).filter((x) => !cfg.plans.some((q) => q.asset === x.asset))]; // 29/11 : + carrousel du funding
    // 20/12 (essai) : plans d'essai ajoutés seulement si l'essai est allumé et pas arrêté (sinon rien ne change)
    const essOn = essaiActive(essCfg, mem.essai);
    if (essOn) plans.push(...(admin.essai?.plans ?? []).filter((x) => isEssai(x.source) && !plans.some((q) => q.asset === x.asset)));
    mem.signal = pruneSignal(mem.signal, plans.map((x) => x.asset));
    if (mem.elPending) for (const k of Object.keys(mem.elPending)) if (!plans.some((x) => x.asset === k)) delete mem.elPending[k]; // 10/12 (P1) : marché retiré
    if (!plans.length) return await hold(cfg.autopilot ? "Pilote automatique : j'attends que le chercheur valide une stratégie perps." : "Aucune stratégie perps choisie.");
    if (held.length >= cfg.maxPositions) return await hold(`${held.length} position(s) ouverte(s), maximum atteint`);
    const blocked = riskGate(mem, value, now, cfg.dailyStop ? L.dailyLoss : Infinity, cfg.lossPause);
    if (blocked) return await hold(blocked, blocked);
    const notes: string[] = cooled && (mem.brain?.streak ?? 0) <= -COOL_DOWN.losses ? [`agressivité ramenée à « Normal » après ${-(mem.brain?.streak ?? 0)} pertes d'affilée (retour au prochain gain)`] : []; // 30/11 : pas de « -1 pertes » après un gain dans le même passage
    let wind: number | null | undefined; // variation du BTC sur 4 h, lue une seule fois par passage et seulement si un signal arrive
    for (const plan of plans as PerpsPlan[]) {
      const M = marketOf(plan.asset);
      if (!M || mine[plan.asset] || onGrid(plan.asset)) continue; // 14/12 : une seule position nette par marché chez Hyperliquid
      const essai = isEssai(plan.source); // 20/12 (essai) : une seule position d'essai à la fois, jamais si l'essai est coupé ou arrêté
      if (essai && (!essOn || Object.values(mine).some((p) => isEssai(p.source)))) continue;
      const setup = plan.family && isSetup(plan.family) ? plan.family : null;
      const params = plan.params as Params;
      const iv: Interval = plan.interval ?? "1h";
      const closed = lastClosedCandle(now, iv);
      mem.lastCandleBy ??= {};
      if (mem.lastCandleBy[plan.asset] === closed) continue;
      const benched = aggressive ? (brain.benched[plan.asset] ?? 0) > now : isBenched(brain, plan.asset, now);
      if (benched) { mem.lastCandleBy[plan.asset] = closed; notes.push(`${plan.asset} sur le banc après une série difficile`); continue; }
      if (stopRefusedWait(mem.stopRefused, plan.asset, now)) { mem.lastCandleBy[plan.asset] = closed; notes.push(`${plan.asset} : en attente après un stop refusé par Hyperliquid (nouvel essai ${Math.round(STOP_REFUSED.waitMs / 3_600_000)} h après le refus)`); continue; } // 20/12
      const c = await getCandles(M.candles, iv, 400, now);
      mem.lastCandleBy[plan.asset] = closed;
      const extra: Extra = needsFunding(setup, plan.params) ? { funding: await fundingHistory(plan.asset, now - 2 * 86_400_000, now).catch(() => []) } : {};
      if (needsOi(setup)) extra.oi = await admin.oiOf?.(plan.asset, now - 6 * 3_600_000).catch(() => []) ?? []; // 15/12 (pivot P1) : table hl_oi ; absente → aucun signal
      if (needsFundBasket(setup)) extra.fundBasket = await admin.fundBasketOf?.(plan.asset, now).catch(() => []) ?? []; // 15/12 (pivot P2) : table hl_funding ; absente → aucun signal
      // 10/12 tour 2 (P1, E-L) : un long en attente est jugé sur sa bougie de confirmation, désormais close (entreeLong.ts)
      let el: ElPending | null = null;
      const pend = mem.elPending?.[plan.asset];
      if (pend) {
        const v = pend.iv === iv ? elVerdict(pend, c, closed) : { d: "expire" as const, close: undefined };
        if (v.d !== "attente") {
          delete mem.elPending![plan.asset];
          mem.elLog = pushElLog(mem.elLog, { t: now, asset: plan.asset, iv: pend.iv, px: pend.px, stop: pend.stop, d: v.d, ...(v.close != null ? { close: v.close } : {}) });
          if (v.d === "confirme") el = pend;
          else notes.push(`${plan.asset} : long ${v.d === "refuse" ? "non confirmé (la bougie a clôturé sous le prix du signal)" : "abandonné (confirmation manquée)"}`);
        }
      }
      const fresh = setup ? setupSignal(setup, c, sideMult(cfg.bias, "short") > 0, plan.params as SetupParams, extra, "perps") : trendSignal(c, sideMult(cfg.bias, "short") > 0, params, "perps");
      if (el && fresh.side === "short") { notes.push(`${plan.asset} : long confirmé abandonné, le marché donne maintenant un signal short`); el = null; } // prudence : jamais contre un signal opposé
      const sig = el ? (el.sig as unknown as typeof fresh) : fresh;
      const mult = sig.side ? sideMult(cfg.bias, sig.side) : 0;
      if (!sig.side || mult === 0) { notes.push(sig.side ? `${plan.asset} : ${sig.side} désactivé par ta barre longs/shorts` : `${plan.asset} : ${sig.reason}`); continue; }
      // 29/11 : positions dans le même sens — les protégées (stop à l'entrée ou mieux) ne comptent pas ; la 3e prend la moitié du risque
      const ss = sameSideRisk(held, sig.side), sideTxt = sig.side === "long" ? "longues" : "courtes";
      if (ss.mult === 0) { notes.push(`${plan.asset} : ${sig.side} ignoré, déjà ${ss.open} position(s) ${sideTxt} non protégées (maximum ${SAME_SIDE.hardMax})`); continue; }
      // 29/11 vent du marché : pas de long sur un altcoin quand le BTC chute franchement sur 4 h (et l'inverse pour les shorts)
      if (wind === undefined) { const m = marketOf("BTC"); wind = btcWind(await getCandles(m?.candles ?? "hl:BTC", "1h", WIND.hours + 3, now).catch(() => [])); }
      const windWhy = windBlocks(plan.asset, sig.side, plan.family, wind);
      if (windWhy) { notes.push(`${plan.asset} : ${windWhy}`); continue; }
      if (admin.news) { notes.push(`${plan.asset} : ${admin.news}`); continue; } // 30/11 : desk calendrier économique
      const price = mids[plan.asset] ?? 0;
      if (!(price > 0)) { notes.push(`${plan.asset} : prix indisponible`); continue; }
      if (paperOnlyPerps(setup) && !essai) { // 10/12 (C2) : signal noté sur papier, aucun ordre réel
        mem.paperSignals = pushPaper(mem.paperSignals, { t: now, candle: closed, asset: plan.asset, family: setup!, side: sig.side, price, stop: sig.side === "long" ? price - Math.abs(sig.price - sig.stop) : price + Math.abs(sig.price - sig.stop), source: plan.source || "" });
        notes.push(`${plan.asset} : signal ${sig.side} ${FAMILY_NAMES[setup!] ?? setup} noté sur papier (pas d'ordre réel)`); continue;
      }
      // 28/11 : rebond — l'objectif doit valoir 4 fois l'aller-retour Hyperliquid (même règle que le chercheur)
      const fee = M.feePct ?? HL_RESEARCH_FEE; // même coût que le chercheur pour ce marché
      if (EDGE_FAMILIES.includes(setup ?? "") && expectedMove(sig) < EDGE.mult * 2 * fee) { notes.push(`${plan.asset} : ${FAMILY_NAMES[setup!] ?? setup} ignoré, objectif à ${(expectedMove(sig) * 100).toFixed(2)} % < ${(EDGE.mult * 2 * fee * 100).toFixed(2)} % (4 × les frais)`); continue; }
      if (EL.on && sig.side === "long" && !el) { // 10/12 (P1, E-L) : pas d'entrée tout de suite, on attend la clôture de la bougie en cours
        const stopPx = price - Math.abs(sig.price - sig.stop);
        mem.elPending = { ...(mem.elPending ?? {}), [plan.asset]: { t: now, candle: closed, iv, px: price, stop: stopPx, sig: JSON.parse(JSON.stringify(sig)) } };
        mem.elLog = pushElLog(mem.elLog, { t: now, asset: plan.asset, iv, px: price, stop: stopPx, d: "signal" });
        notes.push(`${plan.asset} : signal long en attente de confirmation (clôture au-dessus de ${fmt(price)} $)`); continue;
      }
      const elD = el ? elDist(el, price) : null;
      if (el && elD == null) { notes.push(`${plan.asset} : long confirmé, mais le prix est retombé près du stop du signal (moins de la moitié de la distance) : pas d'entrée`); continue; }
      // 13/12 tour 2 (correction 2) : un plan multi n'ouvre pas 2 positions du même côté dans l'heure (même mouvement, marchés corrélés)
      if (multiBlocked(mem.multiOpen, plan, sig.side, now)) { notes.push(`${plan.asset} : signal ${sig.side} ignoré, ce plan multi-marché a déjà ouvert une position ${sideTxt === "longues" ? "longue" : "courte"} il y a moins d'1 h`); continue; }
      const asset = await hlAsset(plan.asset);
      const dist = elD ?? Math.abs(sig.price - sig.stop); // E-L : stop au prix de stop du signal
      const stop = sig.side === "long" ? price - dist : price + dist;
      const conv = conviction(plan.score);
      const confidence = riskFactor(plan.confidence) * (plan.form ?? 1) * extraSoftMult(cfg.extraSoft, plan); // 29/11 : × la forme en réel ; 30/11 : extra souple ÷2 seulement pour les stratégies qui ne passent que grâce à lui
      const vol = volScale(c);
      const wanted = Math.min(L.maxRisk, Math.min(L.maxRisk, riskPerTrade({ ...brain, riskMult: brainMult(1, plan) }) /* 21/12 (Ramos) : plus de risque réduit après des pertes */ * L.riskMult * conv) /* 30/11 : plancher du cerveau pour une bonne stratégie */ * mult * confidence * vol) * dayLock(mem.dayStartValue, value) * ss.mult; // 29/11 : × cliquet de journée × 3e position du même sens (moitié) // 29/11 : la forme ne dépasse jamais le plafond par trade
      const room = L.maxRisk * TOTAL_RISK.perpsMult - openRisk(held, value);
      const T = tradable(value, acct.withdrawable, mem.vault);
      // 13/12 LIGNE ROUGE (a) : capital − 1,5 × risque ouvert − 1,5 × risque de la nouvelle position ≥ seuil (taille réduite ou refus)
      const redRoom = redLineRoom({ value, equity: T.equity, openRiskUsd: openRisk(held, value) * value + gridRiskUsd(mem.grids), floor: redFloor }); // 14/12 : + cassure complète des grilles ouvertes
      if (redRoom < 0.002) { notes.push(`${plan.asset} : signal ${sig.side} refusé — ligne rouge (${redFloor.toFixed(2)} $) trop proche avec le risque déjà ouvert`); continue; }
      const risk = Math.min(wanted, room, redRoom);
      if (!essai && risk < 0.002) { notes.push(`${plan.asset} : risque total des positions déjà au plafond`); continue; }
      // 20/12 (essai) : taille = ordre minimum de Hyperliquid, levier au plus celui du bot ; refusé si son risque dépasse la place restante ou la ligne rouge
      const size = essai ? essaiSizing(price, dist, asset.szDecimals, T.equity, T.usdc, hlSafeLeverage(dist / price, asset.maxLeverage), cfg.maxLev, asset.maxLeverage)
        : hlSizing(T.equity, T.usdc, price, stop, risk, asset.maxLeverage, Math.min(L.maxRisk, room, redRoom), asset.szDecimals); // levier adapté au stop, jusqu'au maximum du marché
      if (essai && size && size.risk > Math.min(room, redRoom)) { notes.push(`${plan.asset} : essai refusé — risque total ou ligne rouge`); continue; }
      if (!size) { notes.push(`${plan.asset} : signal ${sig.side} refusé — la position minimale de Hyperliquid (10 $) dépasserait ton plafond de risque${redRoom < L.maxRisk ? " ou la ligne rouge" : ""}, ou pas assez d'USDC disponibles`); continue; }
      // 13/12 LIGNE ROUGE (b) : liquidation estimée au-delà du stop (× 1,5), sinon refus (aucun ordre envoyé)
      if (!liqBeyondStop(dist / price, size.leverage, asset.maxLeverage)) { notes.push(`${plan.asset} : signal ${sig.side} refusé — ligne rouge : la liquidation à x${size.leverage} serait avant le stop`); continue; }
      // levier (marge isolée), ordre au marché, puis stop chez Hyperliquid ; si le stop ne peut pas être posé, on referme aussitôt
      const lev = await hlSetLeverage(creds.key, asset, size.leverage);
      // 28/11 : aucun vieux stop ne doit traîner sur ce marché avant d'entrer (il pourrait fermer la nouvelle position)
      for (const od of await hlOpenOrders(creds.account).catch(() => [])) if (od.coin === asset.name && od.reduceOnly) await hlCancel(creds.key, asset, od.oid).catch(() => null); // stops ET objectifs restés
      // 28/11 : entrée « faiseur » d'abord (frais ~3 fois plus bas), complétée au marché si besoin
      // 11/12 (T-B) : entrée interrompue (réponse perdue, complément au marché refusé…) après une exécution partielle ou totale.
      // Avant : l'exception sortait du passage, la position restait SANS stop jusqu'au passage suivant, puis était reprise avec le
      // stop de secours. Maintenant : on relit le compte ; si la position est là, dans le bon sens, on pose le stop de la stratégie
      // sur la taille réelle, au même passage. Sinon (rien d'ouvert ou compte illisible), même comportement qu'avant.
      const fill = await hlMakerEntry(creds.key, creds.account, asset, sig.side === "long", size.coins, price).catch(async (e) => {
        const got = await hlAccount(creds.account).then((a) => a.positions.find((x) => x.coin === plan.asset) ?? null, () => null);
        mem.hlOrphanAt = 0; // 20/12 : une entrée restée sur le carnet (annulation ratée) est annulée dès le passage suivant
        if (!got || got.side !== sig.side || !(got.size > 0) || !(got.entryPx > 0)) throw e;
        admin.alert?.(`Bot perps : entrée ${plan.asset} interrompue (${(e as Error).message.slice(0, 80)}), mais la position est ouverte chez Hyperliquid : stop de la stratégie posé sur la taille réelle.`);
        return { size: got.size, avgPx: got.entryPx, oid: 0, makerSize: 0 };
      });
      mem.multiOpen = multiMark(mem.multiOpen, plan, sig.side, now); // position ouverte (même si le stop échoue ensuite) : compte pour l'heure
      const fillStop = sig.side === "long" ? fill.avgPx - dist : fill.avgPx + dist;
      const source = plan.source || "réglages de l'app";
      const pos: Position = {
        key: plan.asset, symbol: plan.asset, side: sig.side, entry: fill.avgPx, stop: fillStop, best: fill.avgPx, initialRisk: dist, openedAt: now, stopCandle: closed,
        posParams: plan.params, posInterval: iv, source, ...(setup ? { strategy: setup } : {}),
        ...((): Partial<Position> => { const regime = liveRegimeOf(c); return regime ? { regime, regimeFit: regimeFitLabel(setup ?? plan.family ?? "tendance", regime) } : {}; })(), ...("target" in sig && sig.target != null ? { target: (sig.target as number) + (fill.avgPx - sig.price) } : {}),
        collateralUsd: (fill.size * fill.avgPx) / lev, sizeUsd: fill.size * fill.avgPx, coinSize: fill.size, riskUsd: Math.round(dist * fill.size * 1e6) / 1e6, /* 23/12 (D-M) */
        why: `${sig.reason}${el ? " · long confirmé par la clôture suivante (E-L)" : ""} · stratégie : ${source}${ss.mult < 1 ? ` · 3e position ${sig.side === "long" ? "longue" : "courte"} non protégée : mise ÷2` : ""} · ${L.name.toLowerCase()}, risque ${(size.risk * 100).toFixed(1)} %, levier x${lev} (marge isolée)${conv !== 1 ? `, confiance ×${conv}` : ""}${vol < 1 ? `, taille réduite (marché agité ×${vol})` : ""}${mem.vault ? ` (coffre de ${mem.vault.toFixed(2)} $ exclu)` : ""}`,
      };
      try {
        pos.stopOid = await hlPlaceStop(creds.key, asset, sig.side, fill.size, fillStop);
        pos.stopPx = fillStop;
      } catch (e) {
        const closeErr = await hlMarketOrder(creds.key, asset, sig.side === "short", fill.size, fill.avgPx, true).then(
          (f) => { const rest = closeRest(fill.size, f.size, asset.szDecimals); return rest > 0 ? `fermeture partielle, reste ${rest} ${plan.asset}` : null; }, // 20/12
          (x) => (x as Error).message);
        if (closeErr) { // 1/12 (directeur + technicien) : l'échec de la fermeture de secours n'est plus avalé en silence
          mine[plan.asset] = pos; // la position reste SUIVIE : stop retenté et sorties logicielles à chaque passage
          admin.addTrade("perps", { action: "open", asset: plan.asset, side: sig.side, collateral_usd: pos.collateralUsd, price: fill.avgPx, reason: sig.reason, source,
            detail: { pourquoi: pos.why, stop: fillStop, ...planTag(source) /* 21/12 : plan_id (porte v2) ou v1_id (porte v1) */ /* 13/12 : id du plan du chercheur */, strategie: source, levier: lev, plateforme: "Hyperliquid", alerte: "stop et fermeture de secours refusés" } });
          admin.alert?.(`⚠ Bot perps : ${plan.asset} ouvert, stop refusé (${(e as Error).message.slice(0, 80)}) ET fermeture de secours refusée (${closeErr.slice(0, 80)}). Position suivie, stop retenté à chaque passage : vérifie-la sur Hyperliquid.`);
          message = `⚠ ${plan.asset} : stop et fermeture de secours refusés par Hyperliquid, position suivie, stop retenté à chaque passage.`;
          await save(admin, mem, { ...patch, ...mirror(mine), last_message: message });
          return "open";
        }
        // 20/12 (technicien) : l'aller-retour est inscrit (ouverture + fermeture, résultat réel frais compris) et le marché attend
        // STOP_REFUSED.waitMs. Avant : rien d'inscrit (perte invisible pour le déclassement) et nouvel essai dès la bougie suivante.
        mem.stopRefused = Object.fromEntries([...Object.entries(mem.stopRefused ?? {}).filter(([, t]) => now - t < STOP_REFUSED.waitMs), [plan.asset, now]]);
        const pid = planTag(source); // 21/12 : plan_id ou v1_id
        admin.addTrade("perps", { action: "open", asset: plan.asset, side: sig.side, collateral_usd: pos.collateralUsd, price: fill.avgPx, reason: sig.reason, source,
          detail: { pourquoi: pos.why, stop: fillStop, ...pid, strategie: source, levier: lev, plateforme: "Hyperliquid", alerte: "stop refusé, position refermée aussitôt" } });
        const rc = await realizedClose(creds.account, plan.asset, now, { tries: 2 });
        const estPnl = -(fill.size * fill.avgPx) * 2 * HL_RULES.takerFee; // illisible : estimation = deux frais preneur
        admin.addTrade("perps", { action: "close", asset: plan.asset, side: sig.side, collateral_usd: pos.collateralUsd, price: rc?.exitPx ?? fill.avgPx, pnl_usd: rc?.pnl ?? estPnl, reason: "stop_refuse", source,
          detail: { pourquoi: label("stop_refuse"), entree: fill.avgPx, stop: fillStop, ...pid, strategie: source, plateforme: "Hyperliquid", ...(rc ? {} : { estimation: "résultat estimé (exécutions Hyperliquid illisibles)" }) } });
        // 20/12 (vote S13, réserve du directeur) : un aller-retour d'essai compte aussi dans la somme de l'essai (arrêt à −plafond)
        if (isEssai(source) && mem.essai && essaiRecord(mem.essai, rc?.pnl ?? estPnl, admin.essai?.cfg ?? null, now)) admin.alert?.(`⚠ Bot perps : essai réel arrêté, somme des trades d'essai ${mem.essai.pnlUsd.toFixed(2)} $ (plafond −${admin.essai?.cfg?.plafondUsd ?? ESSAI.plafondUsd} $). Plus aucune entrée d'essai.`);
        admin.alert?.(`Bot perps : ${plan.asset} ouvert mais stop refusé par Hyperliquid (${(e as Error).message.slice(0, 100)}) : position refermée aussitôt par sécurité.`);
        message = `${plan.asset} : stop refusé par Hyperliquid, position refermée par sécurité.`; // prioritaire sur tout autre message
        return await hold(message);
      }
      mine[plan.asset] = pos;
      admin.addTrade("perps", { action: "open", asset: plan.asset, side: sig.side, collateral_usd: pos.collateralUsd, price: fill.avgPx, reason: sig.reason, source,
        detail: { pourquoi: pos.why, stop: fillStop, ...planTag(source) /* 21/12 : plan_id (porte v2) ou v1_id (porte v1) */ /* 13/12 : id du plan du chercheur */, ...((): { stop_atr?: number } => { const k = stopAtr(fill.avgPx, fillStop, sig.atr); return k != null ? { stop_atr: k } : {}; })() /* 6/12 (accord n° 5) */, strategie: source, levier: lev, plateforme: "Hyperliquid", entree_faiseur_pct: Math.round((fill.makerSize / fill.size) * 100),
          arrivee: price, signal_px: sig.price, ...((g) => (g ? { glissement: g } : {}))(glisseEntree(sig.side, price, sig.price, fill.avgPx, fillStop)) /* 22/12 (S27) : coût de l'entrée en R */, ...(el ? { el: { px_signal: el.px, stop_signal: el.stop, attente_min: Math.round((now - el.t) / 60_000) } } : {}) /* 10/12 (P1) : garde-fou E-L */, /* 30/11 analyste des coûts : prix du marché à la décision, et clôture de la bougie du signal */ } });
      mem.signal = `${plan.asset} : ${sig.reason}`;
      await save(admin, mem, { ...patch, ...mirror(mine), last_value_usd: value,
        last_message: `${sig.side === "long" ? "Long" : "Short"} ${plan.asset} ouvert à ${fmt(fill.avgPx)} $ (${L.name.toLowerCase()}) : ${pos.sizeUsd!.toFixed(2)} $ x${lev}, risque ${(size.risk * 100).toFixed(1)} %, stop ${fmt(fillStop)} $ posé chez Hyperliquid.` });
      return "open";
    }
    if (notes.length) mem.signal = notes.join(" · ");
    return await hold(notes.length ? `Pas d'entrée : ${notes.join(" · ")}.` : mem.signal || "En attente de la prochaine bougie.");
  } catch (e) {
    mem.errStreak = prevErr;
    errStreak(admin, mem, "Bot perps", (e as Error).message);
    await save(admin, mem, { ...patch, ...mirror(mine), last_value_usd: value, last_message: `Erreur : ${(e as Error).message}`.slice(0, 300) + " — je réessaie au prochain tick." });
    return "error";
  }
}

/** Fermeture : résultat réel (gains réalisés − frais) ; sinon dernière valeur connue. Une part du gain va au coffre. */
/** 23/12 (T-N) : sortie fixe d'une position du bot 2 (stop, objectif, barrière de temps « temps_fixe »). */
function fixedExitOf(p: Position, price: number, now: number, iv: Interval): string | null {
  const x = fixedExit({ side: p.side, stop: p.stop ?? p.entry ?? 0, target: p.target ?? null, openedAt: p.openedAt ?? NaN }, price, now, p.maxBars ?? 0, INTERVAL_MS[iv]);
  return x === "temps" ? "temps_fixe" : x;
}
/** 23/12 (T-N) : quelles sources lisent quels marchés. « dp » = D-P sur les plans « volume » du bot (mêmes pics que le moteur). */
export function sourceFeedsOf(actives: readonly { id: string }[], plans: readonly PerpsPlan[]): { source: ReturnType<typeof dpSource>; asset: string; iv: Interval }[] {
  const out: { source: ReturnType<typeof dpSource>; asset: string; iv: Interval }[] = [];
  for (const a of actives) {
    if (a.id === "dp") for (const p of plans) if (p.family === "volume") out.push({ source: dpSource(p.params as SetupParams), asset: p.asset, iv: p.interval ?? "1h" });
  }
  return out;
}

function recordClose(admin: Admin, mem: Memory, cfg: PerpsConfig, coin: string, value: number, pnlUsd: number | null, reason: string, exitPx?: number | null, refPx?: number | null) {
  // 22/12 (S27) : glissement de sortie en R, seulement sur un prix réellement exécuté. Référence : le stop pour un stop déclenché
  // chez Hyperliquid, sinon le prix vu par le bot au moment de fermer.
  const pRef = mem.positions?.[coin], gRef = reason === "stop_hl" ? pRef?.stop : refPx;
  const gSortie = exitPx != null && pRef?.side ? glisseR(pRef.side === "short", gRef, exitPx, pRef.initialRisk) : null;
  const p = mem.positions?.[coin];
  const px = exitPx ?? p?.live?.price; // 6/12 (accord n° 2) : prix réel d'exécution ; à défaut, dernier prix vu par le bot
  // 29/11 : le résultat Hyperliquid compte TOUTES les exécutions depuis l'ouverture, vente de la moitié comprise : on la retire
  // (déjà inscrite à part) ; l'estimation, elle, ne porte que sur ce qui reste ouvert.
  const pnl = pnlUsd != null ? pnlUsd - (p?.halfPnl ?? 0) : ((p?.lastValueUsd ?? 0) - (p?.collateralUsd ?? 0));
  const whole = pnl + (p?.halfPnl ?? 0); // la mémoire du bot juge la position entière
  const pnlPct = value > 0 ? (pnl / value) * 100 : 0;
  mem.vault = addToVault(mem.vault, pnl, cfg.vaultPct);
  // 20/12 (essai) : résultat réalisé ajouté à la somme de l'essai ; arrêt dès −plafond (inscrit dans le trade, alerte)
  const essStop = isEssai(p?.source) && mem.essai ? essaiRecord(mem.essai, whole, admin.essai?.cfg ?? null, Date.now()) : false;
  if (essStop) admin.alert?.(`⚠ Bot perps : essai réel arrêté, somme des trades d'essai ${mem.essai!.pnlUsd.toFixed(2)} $ (plafond −${admin.essai?.cfg?.plafondUsd ?? ESSAI.plafondUsd} $). Plus aucune entrée d'essai.`);
  admin.addTrade("perps", { action: "close", asset: coin, side: p?.side, collateral_usd: (p?.collateralUsd ?? 0) + pnl, price: px, pnl_usd: pnl, reason, source: p?.source,
    detail: { pourquoi: label(reason), ...(gSortie != null ? { glissement_sortie_R: gSortie } : {}) /* 22/12 (S27) */, entree: p?.entry, stop: p?.stop, strategie: p?.source, ...planTag(p?.source) /* 13/12 */, ...((ru) => (ru != null ? { risque_usd: ru } : {}))(riskUsdOf(p)) /* 23/12 (D-M) : R réel frais compris */, duree_h: p?.openedAt ? Math.round((Date.now() - p.openedAt) / 360_000) / 10 : null, entree_pourquoi: p?.why, coffre: mem.vault, plateforme: "Hyperliquid", note: "résultat hors financement horaire (funding), qui s'ajoute ou se retire du compte à part",
      ...(pnlUsd == null ? { estimation: "résultat estimé (exécutions Hyperliquid illisibles)" } : {}),
      ...(isEssai(p?.source) && mem.essai ? { essai: { somme_usd: mem.essai.pnlUsd, trades: mem.essai.trades, plafond_usd: admin.essai?.cfg?.plafondUsd ?? ESSAI.plafondUsd, ...(mem.essai.stoppedAt ? { arret: mem.essai.stoppedAt } : {}) } } : {}),
      ...(p?.regimeFit ? { regime: p.regime, regime_accord: p.regimeFit } : {}), ...(p?.alerteR ? { alerte_r: new Date(p.alerteR).toISOString() } : {}) /* 22/12 (S26) : mesure du semi-automatique */, ...exitRecord(p, px), ...(p?.iaP != null ? { ia_p: p.iaP } : {}) } });
  learn(mem.brain ?? newBrain(value), coin, value > 0 ? (whole / value) * 100 : pnlPct, value, Date.now(), stopProtects(p) && /stop/.test(String(reason ?? "")));
  if (lossPause(whole, stopProtects(p) && /stop/.test(String(reason ?? "")))) mem.cooldownUntil = Date.now() + cooldownMs(p?.posInterval); // sortie à l'équilibre par le stop : pas de pause
  if (mem.positions) delete mem.positions[coin];
  return `${essStop ? "⚠ Essai réel arrêté (plafond atteint). " : ""}Position ${coin} fermée (${label(reason)}) : ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} $ (${pnlPct.toFixed(1)} % du capital).${pnl > 0 && cfg.vaultPct ? ` ${cfg.vaultPct} % du gain mis au coffre.` : ""}`;
}

/** Ferme toutes les positions Hyperliquid (arrêt d'urgence, fin de mission) et annule les stops. */
export async function liquidateHl(admin: Admin, bot: PerpsRow, outcome: "success" | "destroyed" | "stopped", message: string) {
  const mem = loadMemory(bot.price_history);
  const mine = migratePositions(mem, bot);
  const failures: string[] = [];
  const left = new Set<string>(); // 20/12 : marchés encore ouverts après l'essai (refus ou fermeture partielle) : leurs stops restent
  try {
    const { account, key } = hlCredentials();
    const [acct, mids] = await Promise.all([hlAccount(account), hlMids()]);
    const cfg = loadPerpsConfig(bot.config);
    for (const o of acct.positions) {
      try {
        const asset = await hlAsset(o.coin);
        const f = await hlMarketOrder(key, asset, o.side === "short", o.size, mids[o.coin] ?? o.entryPx, true);
        const rest = closeRest(o.size, f.size, asset.szDecimals);
        if (rest > 0) throw new Error(`fermeture partielle, reste ${rest}`); // 20/12 : pas inscrite, pas effacée, stop gardé
        const p = mine[o.coin];
        if (p) { // 23/12 (S33) : position suivie → recordClose, comme toute fermeture : plan_id (déclassement), entrée, stop, coffre, somme de l'essai
          const rc = await realizedClose(account, o.coin, p.openedAt ?? Date.now() - 86_400_000);
          if (rc == null) { p.lastValueUsd = o.valueUsd; p.collateralUsd = o.marginUsd > 0 ? o.marginUsd : p.collateralUsd; } // illisible : estimation sur la valeur vue à l'instant
          recordClose(admin, mem, cfg, o.coin, acct.valueUsd, rc?.pnl ?? null, outcome, exitPxAfterHalf(rc?.exitPx ?? f.avgPx, rc?.closedSz, p.halfPx, p.halfSz));
          delete mine[o.coin];
          continue;
        }
        const pnl0 = await realizedPnl(account, o.coin, Date.now() - 86_400_000); // position non suivie : inscrite comme avant
        admin.addTrade("perps", { action: "close", asset: o.coin, side: o.side, collateral_usd: o.valueUsd, pnl_usd: pnl0 ?? o.pnlUsd, reason: outcome, source: undefined, detail: { pourquoi: message, plateforme: "Hyperliquid" } });
      } catch (e) { failures.push(`${o.coin} : ${(e as Error).message}`); left.add(o.coin); }
    }
    // 20/12 : position suivie déjà absente chez Hyperliquid (fermée par son stop juste avant, souvent la cause même de la ligne
    // rouge) : inscrite avec son résultat réel. Avant, elle restait « ouverte » dans la mémoire et l'app, sa perte jamais inscrite.
    const real = new Set(acct.positions.map((o) => o.coin));
    for (const p of Object.values(mine)) {
      if (real.has(p.key)) continue;
      const rc = await realizedClose(account, p.key, p.openedAt ?? Date.now() - 86_400_000);
      recordClose(admin, mem, cfg, p.key, acct.valueUsd, rc?.pnl ?? null, p.stopOid ? "stop_hl" : "fermee_ailleurs", exitPxAfterHalf(rc?.exitPx, rc?.closedSz, p.halfPx, p.halfSz));
    }
    const gridCoins = new Set((mem.grids ?? []).map((g) => g.coin)); // 14/12 : ordres d'entrée des grilles (non « réduire seulement ») annulés aussi
    for (const od of await hlOpenOrders(account).catch(() => [])) if ((od.reduceOnly && !left.has(od.coin)) || (gridCoins.has(od.coin) && !od.reduceOnly)) await hlCancel(key, await hlAsset(od.coin), od.oid).catch(() => null);
    if (!failures.length) mem.grids = [];
  } catch (e) { failures.push((e as Error).message); }
  admin.update("perps", {
    status: failures.length ? "running" : outcome, price_history: mem as never, last_tick_at: new Date().toISOString(), ...mirror(mine),
    last_message: (failures.length ? `${message} Fermeture impossible (${failures.join(", ")}) : je garde la main.` : message).slice(0, 300),
  });
}

function mirror(mine: Record<string, Position>): Partial<PerpsRow> {
  const p = Object.values(mine)[0];
  return { position_pubkey: null, position_asset: p?.key ?? null, position_side: p?.side ?? null, entry_price: p?.entry ?? null };
}
async function save(admin: Admin, mem: Memory, fields: Partial<PerpsRow>) {
  admin.update("perps", { price_history: mem, last_tick_at: new Date().toISOString(), ...fields });
}
const fmt = (n: number) => (n >= 100 ? n.toFixed(2) : n >= 1 ? n.toFixed(4) : n.toPrecision(4));
function label(reason?: string) {
  return reason === "stop_hl" ? "stop posé chez Hyperliquid" : reason === "fermee_ailleurs" ? "fermée hors du bot (ou liquidée)" : reason === "objectif" ? "objectif atteint"
    : reason === "trailing_stop" ? "stop suiveur, gain protégé" : reason === "stop_loss" ? "stop loss" : reason === "time_stop" ? "position sans élan"
    : reason === "orb_temps" ? "ORB : objectif non atteint à temps" : reason === "vwap_atteint" ? "retour au prix moyen du jour (VWAP) atteint" : reason === "vwap_temps" ? "VWAP : fin de journée sans retour"
    : reason === "funding_temps" ? "funding : délai écoulé" : reason === "objectif_faiseur" ? "objectif atteint (ordre faiseur chez Hyperliquid)" : reason === "rebond_temps" ? "rebond : délai écoulé" : reason === "retournement_temps" ? "retournement en V : délai écoulé" : reason === "arrondi_temps" ? "fond arrondi : délai écoulé" : reason === "tasse_temps" ? "tasse avec anse : délai écoulé" : reason === "bump_temps" ? "bump-and-run : délai écoulé" : reason === "desendettement_temps" ? "désendettement : délai écoulé (12 h)" : reason === "fundrel_temps" ? "funding relatif : délai écoulé (24 h)" : reason === "funding_suiveur_temps" ? "funding laissé courir : durée maximale" : reason === "fermeture_manuelle" ? "fermée à ta demande" : reason === "range_temps" ? "range : pas de retour à la moyenne à temps" : reason === "recul" ? "recul depuis le meilleur gain (règle P7)" : reason === "echec" ? "pas de +0,3 R en 3 bougies : sortie « échec 3 » (règle D-K)" : reason === "stop_refuse" ? "stop refusé par Hyperliquid à l'entrée : position refermée aussitôt" : reason === "temps_fixe" ? "sortie fixe : barrière de temps atteinte (T-N)"
    : reason === "stopped" ? "bot arrêté (ligne rouge ou plancher) : tout fermé" : reason === "success" ? "mission réussie : tout fermé" : reason === "destroyed" ? "date limite atteinte : tout fermé" : reason ?? "sortie"; // 23/12 (S33)
}
function errStreak(admin: Admin, mem: Memory, who: string, msg: string) {
  mem.errStreak = (mem.errStreak ?? 0) + 1;
  if (mem.errStreak === 5 || mem.errStreak % 60 === 0) admin.alert?.(`${who} : la même panne se répète depuis ${mem.errStreak} minutes (${msg.slice(0, 120)}). Les positions restent protégées par leurs stops chez Hyperliquid ; vérifie l'app.`);
}
