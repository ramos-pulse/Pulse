// Serveur uniquement : client Hyperliquid (perps) — lecture du compte, marchés, bougies, ordres et stops.
// Sécurité : le bot signe avec un « portefeuille API » (agent) créé par Ramos sur app.hyperliquid.xyz/API.
// Un agent peut ouvrir et fermer des positions, mais NE PEUT PAS retirer d'argent : même volée, sa clé ne vide pas le compte.
// Secrets Supabase : HL_ACCOUNT_ADDRESS (adresse du compte principal, où sont les USDC) et HL_AGENT_PRIVATE_KEY (clé de l'agent).
import { addressOf, signL1Action } from "./evm.ts";
import { env } from "./solana.ts";
import type { Candle, Interval } from "./strategy.ts";

const API = "https://api.hyperliquid.xyz";
export const HL_RULES = {
  minNotionalUsd: 10,     // Hyperliquid refuse un ordre de moins de 10 $ de valeur (taille × prix)
  takerFee: 0.00045,      // 0,045 % par côté (niveau de départ)
  slippage: 0.01,         // ordre « au marché » = ordre limite IOC 1 % au-delà du prix moyen
  stopSlippage: 0.03,     // stop « au marché » déclenché : prix limite 3 % au-delà du déclencheur
  expectedSlip: 0.0005,   // glissement moyen attendu à la sortie (0,05 %) : compté dans le risque d'un trade
  maxExposure: 10,
  fundingBuffer: 0.005,
  makerTp: true,          // 29/11 : objectif posé à l'avance chez Hyperliquid en ordre « faiseur » (0,015 % au lieu de 0,045 %, sans glissement)
  makerWaitMs: 15_000,    // 28/11 : entrée « faiseur » (3 fois moins de frais) : 15 s par essai
  makerRounds: 3,         // 29/11 : jusqu'à 3 essais (45 s), l'ordre est reposé au nouveau meilleur prix entre deux essais
  makerChase: 0.003,      // 29/11 : on ne court pas après le prix au-delà de 0,3 % du prix du signal (sinon : au marché)
  makerPollMs: 3_000,   // réserve de 0,5 % : en marge isolée, le funding payé ronge la marge et rapproche la liquidation        // taille d'une position plafonnée à 10 × le capital, même avec un stop très serré
};

// ---------------------------------------------------------------------------------------------------
// Appels
// ---------------------------------------------------------------------------------------------------
/** 10/12 (T3) : réponse HTTP d'erreur. Sous 500, le serveur a répondu et refusé : rien n'a été posé. */
export class HlHttpError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }
async function post<T>(path: "/info" | "/exchange", body: unknown, tries = 3): Promise<T> {
  for (let i = 0; ; i++) {
    const res = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    if (res.status === 429 && i < tries - 1) { await new Promise((r) => setTimeout(r, 700 * (i + 1))); continue; }
    const text = await res.text();
    if (!res.ok) throw new HlHttpError(res.status, `Hyperliquid ${path} : ${res.status} ${text.slice(0, 120)}`);
    try { return JSON.parse(text) as T; } catch { throw new Error(`Hyperliquid ${path} : réponse illisible (${text.slice(0, 80)})`); }
  }
}
const info = <T>(body: Record<string, unknown>) => post<T>("/info", body);

// ---------------------------------------------------------------------------------------------------
// Marchés
// ---------------------------------------------------------------------------------------------------
export interface HlAsset { index: number; name: string; szDecimals: number; maxLeverage: number; onlyIsolated?: boolean; isDelisted?: boolean }
export interface HlMarketStats extends HlAsset { markPx: number; dayVolume: number; openInterest: number; funding: number }

let META: { at: number; list: HlAsset[] } | null = null;
/** Liste des perps (index = numéro d'actif utilisé dans les ordres). Gardée 10 minutes en mémoire. */
export async function hlMeta(): Promise<HlAsset[]> {
  if (META && Date.now() - META.at < 600_000) return META.list;
  const m = await info<{ universe: Omit<HlAsset, "index">[] }>({ type: "meta" });
  const list = (m.universe ?? []).map((u, index) => ({ ...u, index }));
  if (!list.length) throw new Error("Hyperliquid : liste des marchés vide");
  META = { at: Date.now(), list };
  return list;
}
export async function hlAsset(name: string): Promise<HlAsset> {
  const a = (await hlMeta()).find((x) => x.name === name);
  if (!a) throw new Error(`Hyperliquid : marché ${name} inconnu`);
  if (a.isDelisted) throw new Error(`Hyperliquid : ${name} n'est plus coté`);
  return a;
}

/** Tous les perps avec leur volume 24 h, l'intérêt ouvert et le funding (pour choisir les marchés à trader). */
export async function hlMarkets(): Promise<HlMarketStats[]> {
  const [m, ctx] = await info<[{ universe: Omit<HlAsset, "index">[] }, { markPx: string; dayNtlVlm: string; openInterest: string; funding: string }[]]>({ type: "metaAndAssetCtxs" });
  return (m.universe ?? []).map((u, index) => {
    const c = ctx[index];
    return { ...u, index, markPx: Number(c?.markPx) || 0, dayVolume: Number(c?.dayNtlVlm) || 0, openInterest: (Number(c?.openInterest) || 0) * (Number(c?.markPx) || 0), funding: Number(c?.funding) || 0 };
  });
}

/** Prix moyens (milieu du carnet) de tous les perps. */
export async function hlMids(): Promise<Record<string, number>> {
  const r = await info<Record<string, string>>({ type: "allMids" });
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)]).filter(([, v]) => (v as number) > 0));
}

/** Bougies clôturées (5000 maximum par appel : on enchaîne les pages). */
export async function hlCandles(coin: string, interval: Interval, count: number, end: number): Promise<Candle[]> {
  const step = interval === "1h" ? 3_600_000 : 900_000, all = new Map<number, Candle>();
  for (let to = end; to > end - count * step; to -= 5000 * step) {
    const from = Math.max(end - count * step, to - 5000 * step);
    const rows = await info<{ t: number; o: string; h: string; l: string; c: string; v: string }[]>({ type: "candleSnapshot", req: { coin, interval, startTime: from, endTime: to - 1 } });
    for (const r of rows ?? []) all.set(r.t, { t: r.t, o: +r.o, h: +r.h, l: +r.l, c: +r.c, v: +r.v });
    if (!rows?.length) break;
  }
  return [...all.values()].filter((c) => c.t + step <= end).sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------------------------------------------
// Compte
// ---------------------------------------------------------------------------------------------------
export interface HlPosition { coin: string; side: "long" | "short"; size: number; entryPx: number; valueUsd: number; marginUsd: number; pnlUsd: number; leverage: number; liqPx: number | null }
export interface HlAccount { address: string; valueUsd: number; perpValueUsd: number; spotUsdc: number; withdrawable: number; positions: HlPosition[] }

export function hlCredentials() {
  const account = env("HL_ACCOUNT_ADDRESS")?.trim().toLowerCase();
  const key = env("HL_AGENT_PRIVATE_KEY")?.trim();
  if (!account || !/^0x[0-9a-f]{40}$/.test(account)) throw new Error("secret HL_ACCOUNT_ADDRESS absent ou invalide");
  if (!key || !/^(0x)?[0-9a-fA-F]{64}$/.test(key)) throw new Error("secret HL_AGENT_PRIVATE_KEY absent ou invalide");
  const k = key.startsWith("0x") ? key : "0x" + key;
  return { account, key: k, agent: addressOf(k) };
}

/** Valeur du compte = perps (marge + gains latents) + USDC restés côté « spot » (un dépôt peut y arriver). */
export async function hlAccount(address: string): Promise<HlAccount> {
  const [st, spot] = await Promise.all([
    info<{ marginSummary?: { accountValue: string }; withdrawable?: string; assetPositions?: { position: { coin: string; szi: string; entryPx: string; positionValue: string; unrealizedPnl: string; marginUsed: string; leverage?: { value: number }; liquidationPx: string | null } }[] }>({ type: "clearinghouseState", user: address }),
    info<{ balances?: { coin: string; total: string; hold: string }[] }>({ type: "spotClearinghouseState", user: address }).catch(() => ({ balances: [] })),
  ]);
  if (!st?.marginSummary) throw new Error("Hyperliquid : état du compte illisible");
  const positions = (st.assetPositions ?? []).map(({ position: p }) => {
    const szi = Number(p.szi), size = Math.abs(szi), entryPx = Number(p.entryPx), lev = Math.max(1, p.leverage?.value ?? 1), pnl = Number(p.unrealizedPnl) || 0;
    const margin = (size * entryPx) / lev; // marge engagée à l'ouverture (indépendante de la façon dont Hyperliquid présente « marginUsed »)
    return { coin: p.coin, side: szi > 0 ? "long" as const : "short" as const, size, entryPx, valueUsd: margin + pnl,
      marginUsd: margin, pnlUsd: pnl, leverage: lev, liqPx: p.liquidationPx ? Number(p.liquidationPx) : null };
  }).filter((p) => p.size > 0 && p.entryPx > 0);
  const perp = Number(st.marginSummary.accountValue) || 0;
  const usdc = Number(spot.balances?.find((b) => b.coin === "USDC")?.total) || 0;
  return { address, valueUsd: perp + usdc, perpValueUsd: perp, spotUsdc: usdc, withdrawable: Number(st.withdrawable) || 0, positions };
}

/** Soldes du côté « Spot » du compte Hyperliquid (USDC et autres jetons), pour la section Wallets. */
export async function hlSpotBalances(address: string): Promise<{ coin: string; total: number; hold: number }[]> {
  const r = await info<{ balances?: { coin: string; total: string; hold: string }[] }>({ type: "spotClearinghouseState", user: address });
  return (r.balances ?? []).map((b) => ({ coin: b.coin, total: +b.total, hold: +b.hold })).filter((b) => b.total > 0);
}

export interface HlFill { coin: string; px: number; sz: number; side: "B" | "A"; time: number; closedPnl: number; fee: number; oid: number; dir: string }
export async function hlFills(address: string, startTime: number): Promise<HlFill[]> {
  const rows = await info<{ coin: string; px: string; sz: string; side: "B" | "A"; time: number; closedPnl: string; fee: string; oid: number; dir: string }[]>({ type: "userFillsByTime", user: address, startTime });
  return (rows ?? []).map((f) => ({ coin: f.coin, px: +f.px, sz: +f.sz, side: f.side, time: f.time, closedPnl: +f.closedPnl, fee: +f.fee, oid: f.oid, dir: f.dir }));
}

/** 30/11 SÉCURITÉ : agents (clés de trading) autorisés sur le compte. Normalement un seul : celui de Pulse. */
export async function hlAgents(address: string): Promise<{ name: string; address: string }[]> {
  const rows = await info<{ name?: string; address: string }[]>({ type: "extraAgents", user: address });
  return (rows ?? []).map((a) => ({ name: a.name ?? "", address: String(a.address).toLowerCase() }));
}

/** Dépôts et retraits (en USDC, + = arrivé sur le compte) depuis un instant donné. */
export async function hlTransfers(address: string, startTime: number): Promise<{ time: number; usd: number; kind: string }[]> {
  const rows = await info<{ time: number; delta: { type: string; usdc?: string; usdcValue?: string; amount?: string; token?: string; destination?: string; user?: string; netWithdrawnUsd?: string } }[]>({ type: "userNonFundingLedgerUpdates", user: address, startTime });
  const out: { time: number; usd: number; kind: string }[] = [];
  for (const r of rows ?? []) {
    // 14/12 : sortie d'un coffre (vault) : montant net reçu dans « netWithdrawnUsd » (pas de champ « usdc »)
    if (r.delta.type === "vaultWithdraw") { const net = Number(r.delta.netWithdrawnUsd); if (Number.isFinite(net) && net !== 0) out.push({ time: r.time, usd: Math.abs(net), kind: "sortie de coffre" }); continue; }
    // 30/11 : un envoi d'un AUTRE jeton (ex. du SOL « USOL » depuis ton autre compte) a sa valeur dans « usdcValue » :
    // avant, il était ignoré et le dépôt passait pour un gain (+39 $ le 30/11 à 0 h 47).
    const d = r.delta, usd = Number(d.usdc ?? (d.token === "USDC" ? d.amount : d.usdcValue ?? NaN));
    if (!Number.isFinite(usd) || usd === 0) continue;
    // mouvement entre les soldes d'un MÊME compte (Spot → Perps, d'une plateforme à l'autre) : la valeur totale ne change pas
    if (d.user && d.destination && d.user.toLowerCase() === d.destination.toLowerCase()) continue;
    if (d.type === "deposit") out.push({ time: r.time, usd: Math.abs(usd), kind: "dépôt" });
    else if (d.type === "withdraw") out.push({ time: r.time, usd: -Math.abs(usd), kind: "retrait" });
    else if (d.type === "vaultDeposit") out.push({ time: r.time, usd: -Math.abs(usd), kind: "dépôt dans un coffre" }); // 14/12 : l'argent quitte le compte
    else if (d.type === "send" || d.type === "spotTransfer" || d.type === "internalTransfer" || d.type === "subAccountTransfer") // envoi entre comptes (14/12 : sous-comptes compris) : signe selon le sens
      out.push({ time: r.time, usd: (d.destination ?? "").toLowerCase() === address ? Math.abs(usd) : -Math.abs(usd), kind: d.type });
    // accountClassTransfer (spot ⇄ perps du même compte) : la valeur totale ne change pas, on l'ignore
  }
  return out;
}

export interface HlOrder { coin: string; oid: number; isTrigger: boolean; triggerPx: number; reduceOnly: boolean; side: "B" | "A"; sz: number; orderType: string; cloid?: string; origSz?: number; limitPx?: number }
export async function hlOpenOrders(address: string): Promise<HlOrder[]> {
  const rows = await info<{ coin: string; oid: number; isTrigger: boolean; triggerPx: string; reduceOnly: boolean; side: "B" | "A"; sz: string; orderType: string; cloid?: string | null; origSz?: string; limitPx?: string }[]>({ type: "frontendOpenOrders", user: address });
  return (rows ?? []).map((o) => ({ coin: o.coin, oid: o.oid, isTrigger: o.isTrigger, triggerPx: +o.triggerPx, reduceOnly: o.reduceOnly, side: o.side, sz: +o.sz, orderType: o.orderType,
    ...(o.cloid ? { cloid: String(o.cloid).toLowerCase() } : {}), ...(o.origSz != null ? { origSz: +o.origSz } : {}), ...(o.limitPx != null ? { limitPx: +o.limitPx } : {}) })); // 14/12 : grille (cloid, exécution partielle)
}

/** 14/12 (grille) : réserve d'actions de l'adresse (ordres, annulations) = plafond − déjà utilisées. null si illisible. Poids 20. */
export async function hlReserve(address: string): Promise<number | null> {
  const r = await info<{ nRequestsUsed?: number; nRequestsCap?: number }>({ type: "userRateLimit", user: address }).catch(() => null);
  const used = Number(r?.nRequestsUsed), cap = Number(r?.nRequestsCap);
  return Number.isFinite(used) && Number.isFinite(cap) ? cap - used : null;
}

// ---------------------------------------------------------------------------------------------------
// Arrondis imposés par Hyperliquid
// ---------------------------------------------------------------------------------------------------
/** Nombre → texte comme le SDK officiel (8 décimales max, sans zéros inutiles). */
export function floatToWire(x: number): string {
  const r = x.toFixed(8);
  if (Math.abs(Number(r) - x) >= 1e-12) throw new Error(`arrondi impossible : ${x}`);
  const s = r.replace(/\.?0+$/, "");
  return s === "-0" ? "0" : s;
}
/** Taille arrondie VERS LE BAS au pas du marché (jamais plus que voulu). */
export const roundSize = (sz: number, szDecimals: number) => Math.floor(sz * 10 ** szDecimals + 1e-9) / 10 ** szDecimals;
/** Prix : 5 chiffres significatifs au plus et (6 − szDecimals) décimales au plus, comme l'exige Hyperliquid. */
export function roundPrice(px: number, szDecimals: number): number {
  if (!(px > 0)) throw new Error("prix invalide");
  const sig = Number(px.toPrecision(5));
  const dec = Math.max(0, 6 - szDecimals);
  return Number(sig.toFixed(dec));
}

// ---------------------------------------------------------------------------------------------------
// Actions signées
// ---------------------------------------------------------------------------------------------------
let lastNonce = 0;
const nonce = () => (lastNonce = Math.max(Date.now(), lastNonce + 1));

type Status = { filled?: { totalSz: string; avgPx: string; oid: number }; resting?: { oid: number }; error?: string } | string;
/** 10/12 (T3) : refus NET de Hyperliquid (réponse lue, action non exécutée). Toute autre erreur d'envoi (coupure, délai,
 *  réponse illisible, erreur 5xx) laisse un doute : l'ordre a peut-être été posé. */
export class HlRefused extends Error {}
/** 10/12 (T3) : après une coupure, l'état de l'ordre n'a pas pu être relu. Ne rien renvoyer : la reprise des positions prend le relais. */
export class HlUnknownOrder extends Error {}
async function exchange(key: string, action: Record<string, unknown>): Promise<{ statuses: Status[] }> {
  const n = nonce();
  const signature = await signL1Action(key, action, n, true);
  const r = await post<{ status: string; response?: { type?: string; data?: { statuses?: Status[] } } | string }>("/exchange", { action, nonce: n, signature, vaultAddress: null, expiresAfter: null }, 1)
    .catch((e) => { throw e instanceof HlHttpError && e.status < 500 ? new HlRefused(e.message) : e; });
  if (r.status !== "ok") throw new HlRefused(`Hyperliquid a refusé : ${typeof r.response === "string" ? r.response : JSON.stringify(r.response).slice(0, 150)}`);
  return { statuses: typeof r.response === "object" ? r.response?.data?.statuses ?? [] : [] };
}
const firstError = (s: Status[]) => s.map((x) => (typeof x === "string" ? null : x.error)).find(Boolean);

/**
 * 10/12 (T3) — ORDRES IDEMPOTENTS. Chaque ordre porte un identifiant client (`cloid`, 128 bits en hexadécimal) tiré au hasard.
 * Si la réponse se perd (coupure, délai de 10 s, réponse illisible), on ne devine plus : on relit l'ordre par ce cloid
 * (`orderStatus` accepte un cloid à la place de l'oid). Posé ou exécuté → on rend son vrai état, sans 2e ordre. Inconnu deux fois
 * → l'erreur d'origine (l'ordre n'est pas arrivé). Illisible → HlUnknownOrder : l'appelant n'envoie rien de plus.
 */
export const RECOVER = { delaysMs: [2_000, 3_000], sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };
export function newCloid(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
/**
 * 20/12 : cloid des entrées « faiseur » du bot 2 = marque fixe (« pulse » en hexadécimal) + 88 bits aléatoires. Si l'annulation
 * d'une entrée échoue, l'ordre peut rester sur le carnet et s'exécuter plus tard sans stop : la marque permet au nettoyage du bot
 * de le reconnaître et de l'annuler, sans jamais toucher un ordre manuel (sans cloid ou avec un autre cloid).
 */
const ENTRY_MARK = "70756c7365";
export function entryCloid(): string { return "0x" + ENTRY_MARK + newCloid().slice(2 + ENTRY_MARK.length); }
export function isBotEntryCloid(c: string | null | undefined): boolean { return typeof c === "string" && /^0x[0-9a-f]{32}$/.test(c.toLowerCase()) && c.toLowerCase().startsWith("0x" + ENTRY_MARK); }
async function sendOrder(key: string, order: Record<string, unknown>, name: string, c = newCloid(), children: Record<string, unknown>[] = []): Promise<Status[]> { // 14/12 : cloid imposé (grille) ; enfants = stop attaché (normalTpsl)
  try { return (await exchange(key, { type: "order", orders: [{ ...order, c }, ...children], grouping: children.length ? "normalTpsl" : "na" })).statuses; } // `c` en dernier, comme le SDK officiel
  catch (e) {
    if (e instanceof HlRefused) throw e;
    const st = await recoverByCloid(c, name);
    if (st === "absent") throw e;
    return [st];
  }
}
async function recoverByCloid(cloid: string, name: string): Promise<Status | "absent"> {
  const account = env("HL_ACCOUNT_ADDRESS")?.trim().toLowerCase();
  if (!account || !/^0x[0-9a-f]{40}$/.test(account)) throw new HlUnknownOrder(`ordre ${name} : réponse perdue, compte illisible pour le relire`);
  type W = { status?: string; order?: { status?: string; order?: { oid?: number; origSz?: string; sz?: string; limitPx?: string } } };
  let unreadable = false;
  for (const ms of RECOVER.delaysMs) {
    await RECOVER.sleep(ms);
    const r = await info<W>({ type: "orderStatus", user: account, oid: cloid }).catch(() => null);
    if (r?.status === "unknownOid") { unreadable = false; continue; } // peut-être encore en route : on relit une fois
    const w = r?.order, o = w?.order;
    if (r?.status !== "order" || !w || !o || !Number.isFinite(Number(o.oid))) { unreadable = true; continue; }
    const oid = Number(o.oid), filled = Math.max(0, Number(o.origSz) - (w.status === "filled" ? 0 : Number(o.sz)));
    if (w.status === "open" || w.status === "triggered") return { resting: { oid } };
    if (filled > 0) {
      const fs = (await hlFills(account, Date.now() - 300_000).catch(() => [] as HlFill[])).filter((f) => f.oid === oid);
      const fsz = fs.reduce((s, f) => s + f.sz, 0), avg = fsz > 0 ? fs.reduce((s, f) => s + f.sz * f.px, 0) / fsz : Number(o.limitPx); // exécutions en retard → prix limite (le pire possible)
      return { filled: { totalSz: String(filled), avgPx: String(avg), oid } };
    }
    return { error: `ordre ${w.status ?? "?"} (relu par cloid après une coupure)` };
  }
  if (unreadable) throw new HlUnknownOrder(`ordre ${name} : réponse perdue et état illisible, rien de plus n'est envoyé`);
  return "absent";
}

/** Levier en marge ISOLÉE : chaque position a sa propre marge, une liquidation ne touche qu'elle. */
export async function hlSetLeverage(key: string, asset: HlAsset, leverage: number) {
  const lev = Math.max(1, Math.min(asset.maxLeverage, Math.floor(leverage)));
  await exchange(key, { type: "updateLeverage", asset: asset.index, isCross: false, leverage: lev });
  return lev;
}

export interface HlFillResult { size: number; avgPx: number; oid: number }
/** Ordre au marché (limite IOC avec 1 % de marge). Renvoie ce qui a réellement été exécuté. */
export async function hlMarketOrder(key: string, asset: HlAsset, isBuy: boolean, size: number, refPx: number, reduceOnly = false): Promise<HlFillResult> {
  const sz = roundSize(size, asset.szDecimals);
  if (!(sz > 0)) throw new Error(`taille trop petite pour ${asset.name}`);
  const px = roundPrice(refPx * (isBuy ? 1 + HL_RULES.slippage : 1 - HL_RULES.slippage), asset.szDecimals);
  const statuses = await sendOrder(key, { a: asset.index, b: isBuy, p: floatToWire(px), s: floatToWire(sz), r: reduceOnly, t: { limit: { tif: "Ioc" } } }, asset.name);
  const err = firstError(statuses);
  if (err) throw new Error(`ordre ${asset.name} refusé : ${err}`);
  const f = statuses.map((x) => (typeof x === "string" ? undefined : x.filled)).find(Boolean);
  if (!f) throw new Error(`ordre ${asset.name} non exécuté (pas de contrepartie à moins de 1 %)`);
  return { size: Number(f.totalSz), avgPx: Number(f.avgPx), oid: f.oid };
}

/** Meilleurs prix du carnet (achat, vente). */
export async function hlBook(coin: string): Promise<{ bid: number; ask: number } | null> {
  const r = await info<{ levels?: { px: string }[][] }>({ type: "l2Book", coin });
  const bid = Number(r.levels?.[0]?.[0]?.px), ask = Number(r.levels?.[1]?.[0]?.px);
  return bid > 0 && ask > 0 ? { bid, ask } : null;
}
/**
 * ENTRÉE « FAISEUR » (28/11) : ordre posé au meilleur prix de son côté du carnet (« ajout de liquidité seulement » :
 * jamais exécuté comme preneur), frais ~3 fois plus bas. 29/11 : jusqu'à HL_RULES.makerRounds essais de makerWaitMs, reposé au
 * nouveau meilleur prix entre deux essais ; ce qui reste à la fin est complété au marché. Si l'annulation échoue, on n'envoie RIEN de plus (pas de risque de position doublée) : la reprise des positions
 * trouvées sur Hyperliquid prend le relais avec un stop de secours.
 */
export async function hlMakerEntry(key: string, account: string, asset: HlAsset, isBuy: boolean, size: number, refPx: number,
  wait = HL_RULES.makerWaitMs, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)), rounds = HL_RULES.makerRounds): Promise<HlFillResult & { makerSize: number }> {
  const sz = roundSize(size, asset.szDecimals);
  if (!(sz > 0)) throw new Error(`taille trop petite pour ${asset.name}`);
  // 28/11 (bug XRP) : la liste des exécutions arrive avec quelques secondes de retard. La quantité exécutée est lue dans
  // l'ÉTAT DE L'ORDRE (taille d'origine − reste), qui est à jour tout de suite ; illisible → exception, rien de plus envoyé.
  const filledOf = async (oid: number): Promise<{ filled: number; px: number }> => {
    const r = await info<{ status?: string; order?: { status?: string; order?: { origSz?: string; sz?: string; limitPx?: string } } }>({ type: "orderStatus", user: account, oid });
    const o = r.order?.order;
    if (r.status !== "order" || !o) throw new Error(`état de l'ordre ${asset.name} illisible`);
    return { filled: Math.max(0, Number(o.origSz) - Number(r.order?.status === "filled" ? 0 : o.sz)), px: Number(o.limitPx) };
  };
  // 29/11 : jusqu'à `rounds` essais ; entre deux essais, ce qui reste est reposé au NOUVEAU meilleur prix (sans dépasser
  // makerChase au-delà du prix du signal). Chaque essai est annulé et sa quantité exécutée relue avant le suivant.
  let makerSize = 0, makerCost = 0, lastOid: number | null = null;
  for (let k = 0; k < rounds; k++) {
    const want = roundSize(sz - makerSize, asset.szDecimals);
    if (want <= 0 || want * refPx < HL_RULES.minNotionalUsd) break;
    const book = await hlBook(asset.name).catch(() => null);
    if (!book) break;
    const px = roundPrice(isBuy ? book.bid : book.ask, asset.szDecimals);
    if (isBuy ? px > refPx * (1 + HL_RULES.makerChase) : px < refPx * (1 - HL_RULES.makerChase)) break; // le prix s'est trop éloigné
    // 10/12 (T3) : seul un refus NET permet un nouvel essai. Avant, une coupure passait pour un refus : un 2e ordre partait alors
    // que le 1er pouvait être posé (taille jusqu'à doublée). Doute non levé → exception, rien de plus n'est envoyé.
    const statuses = await sendOrder(key, { a: asset.index, b: isBuy, p: floatToWire(px), s: floatToWire(want), r: false, t: { limit: { tif: "Alo" } } }, asset.name, entryCloid())
      .catch((e) => { if (e instanceof HlRefused) return [] as Status[]; throw e; });
    const st = statuses[0];
    if (typeof st === "object" && st.filled) { const f = Number(st.filled.totalSz); makerSize += f; makerCost += f * Number(st.filled.avgPx); lastOid = st.filled.oid; continue; }
    const oid = typeof st === "object" ? st.resting?.oid ?? null : null;
    if (oid == null) continue; // refusé (le prix a bougé pendant l'envoi) : nouvel essai au nouveau prix
    for (let waited = 0; waited < wait; waited += HL_RULES.makerPollMs) {
      await sleep(HL_RULES.makerPollMs);
      if (((await filledOf(oid).catch(() => ({ filled: 0, px }))).filled) >= want * 0.999) break;
    }
    await hlCancel(key, asset, oid); // erreur → exception : rien de plus n'est envoyé
    const got = await filledOf(oid); // après l'annulation : quantité définitive (exception si illisible)
    const f = roundSize(got.filled, asset.szDecimals);
    makerSize = roundSize(makerSize + f, asset.szDecimals); makerCost += f * (got.px || px); // un ordre « faiseur » s'exécute à son prix limite
    lastOid = oid;
  }
  let rest = roundSize(sz - makerSize, asset.szDecimals);
  if (rest <= 0 || rest * refPx < HL_RULES.minNotionalUsd) {
    // 1/12 (technicien + directeur) : une position faiseur partielle SOUS 10 $ ne doit jamais rester seule — son stop et sa
    // fermeture risquent d'être refusés par Hyperliquid (ordre minimum 10 $). On complète au marché d'au moins 10,2 $.
    if (makerSize > 0 && makerSize * refPx >= HL_RULES.minNotionalUsd) return { size: makerSize, avgPx: makerCost / makerSize, oid: lastOid!, makerSize };
    if (makerSize > 0) rest = Math.max(rest, minOrderSize(refPx, asset.szDecimals));
    else if (rest <= 0) throw new Error(`entrée ${asset.name} : rien d'exécuté`);
  }
  const m = rest * refPx >= HL_RULES.minNotionalUsd || makerSize === 0 ? await hlMarketOrder(key, asset, isBuy, rest, refPx) : null;
  const size2 = makerSize + (m?.size ?? 0);
  return { size: size2, avgPx: (makerCost + (m ? m.size * m.avgPx : 0)) / size2, oid: m?.oid ?? lastOid!, makerSize };
}

/** 1/12 : plus petite taille (arrondie AU-DESSUS au pas du marché) dont la valeur dépasse 10,2 $ : un ordre accepté par Hyperliquid. */
export function minOrderSize(px: number, szDecimals: number): number {
  const step = 10 ** -szDecimals;
  return Number((Math.ceil((HL_RULES.minNotionalUsd * 1.02) / px / step - 1e-9) * step).toFixed(szDecimals));
}

/** Stop posé CHEZ Hyperliquid (déclencheur « au marché », réduction seulement) : il protège même si le serveur tombe. */
export async function hlPlaceStop(key: string, asset: HlAsset, side: "long" | "short", size: number, triggerPx: number): Promise<number> {
  const isBuy = side === "short"; // on ferme un short en achetant
  const trig = roundPrice(triggerPx, asset.szDecimals);
  const limit = roundPrice(trig * (isBuy ? 1 + HL_RULES.stopSlippage : 1 - HL_RULES.stopSlippage), asset.szDecimals);
  const statuses = await sendOrder(key, { a: asset.index, b: isBuy, p: floatToWire(limit), s: floatToWire(roundSize(size, asset.szDecimals)), r: true,
    t: { trigger: { isMarket: true, triggerPx: floatToWire(trig), tpsl: "sl" } } }, asset.name);
  const err = firstError(statuses);
  if (err) throw new Error(`stop ${asset.name} refusé : ${err}`);
  const s = statuses[0];
  const oid = typeof s === "object" ? s.resting?.oid ?? s.filled?.oid : undefined;
  if (!oid) throw new Error(`stop ${asset.name} : numéro d'ordre absent`);
  return oid;
}

/**
 * 29/11 : OBJECTIF « FAISEUR » — ordre limite « ajout de liquidité seulement » et « réduction seulement » posé au prix
 * objectif : quand le prix l'atteint, la position se ferme à ce prix exact, au tarif faiseur. Refusé (prix déjà au-delà) → null :
 * la sortie au marché du bot prend le relais.
 */
export async function hlPlaceTakeProfit(key: string, asset: HlAsset, side: "long" | "short", size: number, px: number): Promise<number | null> {
  const sz = roundSize(size, asset.szDecimals), lim = roundPrice(px, asset.szDecimals);
  if (!(sz > 0) || !(lim > 0)) return null;
  const statuses = await sendOrder(key, { a: asset.index, b: side === "short", p: floatToWire(lim), s: floatToWire(sz), r: true, t: { limit: { tif: "Alo" } } }, asset.name);
  const st = statuses[0];
  return typeof st === "object" && !st.error ? st.resting?.oid ?? null : null;
}

/**
 * 14/12 (grille en réel) : ordre limite « faiseur seul » (Alo) avec un cloid IMPOSÉ (déterministe, noté avant l'envoi).
 * Posé → son oid ; refusé net (prix déjà franchi, marge…) → null ; réponse perdue et état illisible → HlUnknownOrder.
 */
export async function hlPlaceLimit(key: string, asset: HlAsset, isBuy: boolean, size: number, px: number, reduceOnly: boolean, cloid: string, slPx?: number): Promise<number | null> {
  const sz = roundSize(size, asset.szDecimals), lim = roundPrice(px, asset.szDecimals);
  if (!(sz > 0) || !(lim > 0)) return null;
  // 14/12 soir (repli de la grille) : stop attaché à l'entrée (regroupement normalTpsl). Hyperliquid ne le pose que quand l'entrée
  // est ENTIÈREMENT exécutée : une exécution partielle reste sans lui (la grille pose alors son stop global au passage suivant).
  let children: Record<string, unknown>[] = [];
  if (slPx != null) {
    const trig = roundPrice(slPx, asset.szDecimals), limit = roundPrice(trig * (isBuy ? 1 - HL_RULES.stopSlippage : 1 + HL_RULES.stopSlippage), asset.szDecimals);
    if (!(trig > 0) || (isBuy ? trig >= lim : trig <= lim)) return null; // stop du mauvais côté de l'entrée : rien n'est envoyé
    children = [{ a: asset.index, b: !isBuy, p: floatToWire(limit), s: floatToWire(sz), r: true, t: { trigger: { isMarket: true, triggerPx: floatToWire(trig), tpsl: "sl" } } }];
  }
  const statuses = await sendOrder(key, { a: asset.index, b: isBuy, p: floatToWire(lim), s: floatToWire(sz), r: reduceOnly, t: { limit: { tif: "Alo" } } }, asset.name, cloid, children)
    .catch((e) => { if (e instanceof HlRefused) return [] as Status[]; throw e; });
  const st = statuses[0];
  const oid = typeof st === "object" && !st.error ? st.resting?.oid ?? null : null;
  if (oid != null && children.length && (statuses.length < 2 || statuses.slice(1).some((x) => typeof x === "object" && x.error))) {
    await hlCancel(key, asset, oid); // entrée posée mais stop attaché refusé ou absent : l'entrée est retirée (exception = état inconnu)
    return null;
  }
  return oid;
}

/** État d'un ordre (« open », « filled », « canceled »…), null si illisible. */
export async function hlOrderStatus(account: string, oid: number): Promise<string | null> {
  const r = await info<{ status?: string; order?: { status?: string } }>({ type: "orderStatus", user: account, oid }).catch(() => null);
  return r?.status === "order" ? r.order?.status ?? null : null;
}

export async function hlCancel(key: string, asset: HlAsset, oid: number) {
  const { statuses } = await exchange(key, { type: "cancel", cancels: [{ a: asset.index, o: oid }] });
  const err = firstError(statuses);
  if (err && !/already|never placed|not found/i.test(err)) throw new Error(`annulation ${asset.name} : ${err}`);
}
