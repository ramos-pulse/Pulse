// 21/12 (séance ponctuelle, décision A de Ramos 08:23, technicien, proposition) : COLLECTEUR DE LIQUIDATIONS EN DIRECT.
// Source trouvée par le chasseur (donnees/2026-12-20-liq-direct, sondes 4 et 5) : une liquidation au marché s'exécute dans la
// mise à jour des oracles (action SetGlobalAction, ~toutes les 3 s) et en porte le hash. Un trade du flux public dont le hash
// est celui d'une mise à jour d'oracle est donc une liquidation (14/14 confirmées le 20/12 ; 80/80 sur Reservoir le 21/12).
// Les hash d'oracle se lisent avec userDetails de l'explorateur public pour le compte qui envoie SetGlobalAction.
// Limite : les liquidations « backstop » (reprises par le coffre liquidateur, transaction `liquidate`) ne sont PAS vues :
// 0,9 % du nombre, 9,7 % des dollars sur Reservoir, concentrées sur les krachs (61 % le 10/10/2025).
// Ce module ne contient que des fonctions pures (testées) ; l'écoute est dans scripts/liq-direct.ts, lancée par
// .github/workflows/liq-direct.yml. Aucune adresse n'est écrite ni journalisée, aucun ordre, aucun effet sur les bots.

export const LIQ_DIRECT = {
  segmentMs: 570_000,          // un segment d'écoute ≈ 9,5 min, puis écriture en base pendant que le suivant écoute
  oracleMaxGapMs: 15_000,      // mises à jour d'oracle ~toutes les 3 s : un trou > 15 s = hash manquants → segment non valable
  maxDownMs: 10_000,           // flux des trades coupé plus de 10 s au total → segment non valable
  minChecks: 3,                // contrôle par les exécutions publiques (champ liquidation) à partir de 3 trades contrôlés
  minPrecision: 0.8,           // en dessous de 80 % de liquidations confirmées (ou de bons sens) → segment non valable
  checksPerSegment: 3,         // au plus 3 contrôles par segment (userFillsByTime, poids 20 chacun, IP de GitHub)
  hourMinCoveredS: 3_300,      // une heure n'est écrite dans hl_liq que si ≥ 55 min sont couvertes par des segments valables
  vaultPollMs: 60_000,         // 21/12 (backstop) : exécutions publiques des coffres liquidateurs lues chaque minute
  vaultMaxPages: 5,            // au plus 5 pages de 2 000 exécutions par coffre et par lecture (le coffre revend beaucoup un jour de krach)
} as const;

/** Trade du flux public Hyperliquid (canal « trades ») : users = [acheteur, vendeur], gardés en mémoire seulement. */
export interface HlTrade { coin: string; side: string; px: string | number; sz: string | number; time: number; hash: string; tid: number; users?: [string, string] }
/** Liquidation repérée. side = côté LIQUIDÉ : un short liquidé rachète (trade « B »), un long liquidé vend (trade « A »). */
export interface LiqEvent { coin: string; tid: number; time: number; side: "long" | "short"; px: number; sz: number; usd: number; method?: "market" | "backstop" }

const ZERO_HASH = /^0x0+$/;

/** Hash des mises à jour d'oracle dans une réponse userDetails de l'explorateur (txs ou liste brute). */
export function oracleHashes(resp: unknown): Map<string, number> {
  const txs = Array.isArray(resp) ? resp : Array.isArray((resp as { txs?: unknown })?.txs) ? (resp as { txs: unknown[] }).txs : [];
  const out = new Map<string, number>();
  for (const t of txs as { hash?: unknown; time?: unknown; action?: { type?: unknown } }[]) {
    if (t?.action?.type !== "SetGlobalAction" || typeof t.hash !== "string" || ZERO_HASH.test(t.hash)) continue;
    out.set(t.hash, Number(t.time));
  }
  return out;
}

/** Côté liquidé d'après le sens du trade (le liquidé est le preneur : ordre au marché). null si le sens est inconnu. */
export const liquidatedSide = (side: string): "long" | "short" | null => (side === "B" ? "short" : side === "A" ? "long" : null);

/**
 * Liquidations parmi les trades : hash = mise à jour d'oracle connue, marché de Pulse (si `coins` est donné), pas de marché tiers
 * (« xyz:… »), prix et taille valables. Une seule fois par (marché, tid), même si le trade est reçu deux fois.
 */
export function liqEvents(trades: HlTrade[], oracle: Map<string, number> | Set<string>, coins?: Set<string>): LiqEvent[] {
  const seen = new Set<string>(), out: LiqEvent[] = [];
  for (const t of trades) {
    if (!t || typeof t.hash !== "string" || ZERO_HASH.test(t.hash) || !oracle.has(t.hash)) continue;
    if (typeof t.coin !== "string" || t.coin.includes(":") || (coins && !coins.has(t.coin))) continue;
    const side = liquidatedSide(t.side), px = Number(t.px), sz = Math.abs(Number(t.sz));
    if (!side || !(px > 0) || !(sz > 0) || !Number.isFinite(t.time) || !Number.isFinite(t.tid)) continue;
    const k = `${t.coin}|${t.tid}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ coin: t.coin, tid: t.tid, time: t.time, side, px, sz, usd: px * sz });
  }
  return out.sort((a, b) => a.time - b.time || a.tid - b.tid);
}

/** Plus grand trou entre mises à jour d'oracle connues dans [t0, t1], bords compris (aucune connue → toute la fenêtre). */
export function oracleMaxGap(times: Iterable<number>, t0: number, t1: number): number {
  const ts = [...times].filter((x) => x >= t0 && x <= t1).sort((a, b) => a - b);
  let prev = t0, gap = 0;
  for (const x of ts) { gap = Math.max(gap, x - prev); prev = x; }
  return Math.max(gap, t1 - prev);
}

/** Contrôle d'un trade repéré par les exécutions publiques d'un de ses deux comptes (userFillsByTime). */
export interface FillCheck { liq: boolean; sideOk: boolean | null }
export function checkFills(fills: unknown, trade: HlTrade): FillCheck | null {
  if (!Array.isArray(fills)) return null;
  const f = (fills as { tid?: unknown; liquidation?: { liquidatedUser?: unknown } | null }[]).find((x) => x?.tid === trade.tid);
  if (!f) return null;
  const who = f.liquidation?.liquidatedUser;
  const want = liquidatedSide(trade.side);
  const sideOk = typeof who === "string" && trade.users ? (who.toLowerCase() === trade.users[0]?.toLowerCase() ? "short" : who.toLowerCase() === trade.users[1]?.toLowerCase() ? "long" : null) === want : null;
  return { liq: !!f.liquidation, sideOk };
}

export interface SegmentStats { t0: number; t1: number; downMs: number; oracleGapMs: number; checks: FillCheck[] }
/** Segment valable : flux des trades et hash d'oracle complets, et contrôles cohérents (s'il y en a assez). */
export function segmentOk(s: SegmentStats): { ok: boolean; why: string } {
  if (!(s.t1 > s.t0)) return { ok: false, why: "fenêtre vide" };
  if (s.downMs > LIQ_DIRECT.maxDownMs) return { ok: false, why: `flux des trades coupé ${Math.round(s.downMs / 1000)} s` };
  if (s.oracleGapMs > LIQ_DIRECT.oracleMaxGapMs) return { ok: false, why: `mises à jour d'oracle manquantes (trou de ${Math.round(s.oracleGapMs / 1000)} s)` };
  const n = s.checks.length;
  if (n >= LIQ_DIRECT.minChecks) {
    const liq = s.checks.filter((c) => c.liq).length / n;
    if (liq < LIQ_DIRECT.minPrecision) return { ok: false, why: `précision ${Math.round(liq * 100)} % sur ${n} contrôles` };
    const sides = s.checks.filter((c) => c.sideOk != null);
    if (sides.length >= LIQ_DIRECT.minChecks && sides.filter((c) => c.sideOk).length / sides.length < LIQ_DIRECT.minPrecision) return { ok: false, why: "sens liquidé contredit par les contrôles" };
  }
  return { ok: true, why: "ok" };
}

const iso = (ms: number) => new Date(ms).toISOString();
/** CSV des liquidations (colonnes de la table hl_liq_direct) : aucune adresse, aucun hash. method = market (défaut) ou backstop. */
export function eventsCsv(ev: LiqEvent[]): string {
  return ["coin,tid,time,side,px,sz,usd,method", ...ev.map((e) => `${e.coin},${e.tid},${iso(e.time)},${e.side},${e.px},${e.sz},${e.usd},${e.method ?? "market"}`)].join("\n") + "\n";
}

// ─── 21/12 (séance ponctuelle du chasseur, backstop) ────────────────────────────────────────────────────────────────────────
// Une liquidation « backstop » n'est pas un trade au hash d'oracle : la position est reprise par un coffre liquidateur
// (transaction `liquidate`, champ action.defaultLiquidator). Les exécutions publiques du coffre (userFillsByTime, sans clé)
// portent alors le champ liquidation (méthode backstop) et dir « Liquidated … Long|Short ». Sonde donnees/2026-12-21-backstop
// (run 50807763239) : 4 coffres en décembre ; 427/427 reprises de Reservoir retrouvées (100 % des dollars), 0 fausse.
// Les coffres se retrouvent (et se redécouvrent) par les transactions `liquidate` (txDetails, userDetails de l'explorateur).

const ADDR = /^0x[0-9a-fA-F]{40}$/;
/** Coffres liquidateurs et émetteurs cités par des transactions `liquidate` (réponse txDetails, userDetails, ou liste de tx). */
export function liquidateRefs(resp: unknown): { vaults: Set<string>; senders: Set<string> } {
  const r = resp as { tx?: unknown; txs?: unknown } | unknown[];
  const txs = Array.isArray(r) ? r : Array.isArray((r as { txs?: unknown })?.txs) ? (r as { txs: unknown[] }).txs : (r as { tx?: unknown })?.tx ? [(r as { tx: unknown }).tx] : [];
  const vaults = new Set<string>(), senders = new Set<string>();
  for (const t of txs as { user?: unknown; action?: { type?: unknown; defaultLiquidator?: unknown } }[]) {
    if (t?.action?.type !== "liquidate") continue;
    const v = t.action.defaultLiquidator;
    if (typeof v === "string" && ADDR.test(v)) vaults.add(v.toLowerCase());
    if (typeof t.user === "string" && ADDR.test(t.user)) senders.add(t.user.toLowerCase());
  }
  return { vaults, senders };
}

/** Côté liquidé d'une reprise backstop, lu dans dir (« Liquidated Isolated Long » → long). null si illisible. */
export const backstopSide = (dir: unknown): "long" | "short" | null =>
  typeof dir !== "string" || !/^Liquidated\b/.test(dir) ? null : /Long$/.test(dir) ? "long" : /Short$/.test(dir) ? "short" : null;

/**
 * Reprises backstop parmi les exécutions publiques d'un coffre : champ liquidation de méthode backstop et dir « Liquidated … ».
 * Marchés de Pulse (si `coins`), pas de marché tiers, fenêtre [t0, t1) si donnée, une fois par (marché, tid).
 */
export function backstopEvents(fills: unknown, coins?: Set<string>, t0 = -Infinity, t1 = Infinity): LiqEvent[] {
  if (!Array.isArray(fills)) return [];
  const seen = new Set<string>(), out: LiqEvent[] = [];
  for (const f of fills as { coin?: unknown; px?: unknown; sz?: unknown; time?: unknown; tid?: unknown; dir?: unknown; liquidation?: { method?: unknown } | null }[]) {
    if (!f || f.liquidation?.method !== "backstop") continue;
    if (typeof f.coin !== "string" || f.coin.includes(":") || (coins && !coins.has(f.coin))) continue;
    const side = backstopSide(f.dir), px = Number(f.px), sz = Math.abs(Number(f.sz)), time = Number(f.time), tid = Number(f.tid);
    if (!side || !(px > 0) || !(sz > 0) || !Number.isFinite(time) || !Number.isFinite(tid) || time < t0 || time >= t1) continue;
    const k = `${f.coin}|${tid}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ coin: f.coin, tid, time, side, px, sz, usd: px * sz, method: "backstop" });
  }
  return out.sort((a, b) => a.time - b.time || a.tid - b.tid);
}

/** Prochain début de lecture d'un coffre après une page d'exécutions (pages de 2 000 au plus ; jamais en arrière ni sur place). */
export function nextFillCursor(fills: unknown, start: number): number | null {
  if (!Array.isArray(fills) || fills.length < 2000) return null;
  const m = Math.max(...(fills as { time?: unknown }[]).map((f) => Number(f?.time)).filter(Number.isFinite));
  return Number.isFinite(m) ? Math.max(m, start + 1) : null;
}

/** Heures (début, ms) couvertes à au moins `minS` secondes par des segments valables, terminées avant `now`. Miroir du SQL du workflow. */
export function coveredHours(runs: { t0: number; t1: number; ok: boolean }[], now: number, minS: number = LIQ_DIRECT.hourMinCoveredS): number[] {
  const H = 3_600_000, cov = new Map<number, number>();
  for (const r of runs) {
    if (!r.ok || !(r.t1 > r.t0)) continue;
    for (let h = Math.floor(r.t0 / H) * H; h < r.t1; h += H) cov.set(h, (cov.get(h) ?? 0) + Math.max(0, Math.min(r.t1, h + H) - Math.max(r.t0, h)));
  }
  return [...cov].filter(([h, ms]) => h + H <= now && ms >= minS * 1000).map(([h]) => h).sort((a, b) => a - b);
}

/** Lignes horaires au format de hl_liq (début de l'heure UTC ; $ = prix × taille ; n = exécutions). Miroir du SQL du workflow. */
export function hourly(ev: LiqEvent[], hours?: Set<number>): { coin: string; t: number; long_usd: number; short_usd: number; n_long: number; n_short: number }[] {
  const H = 3_600_000, m = new Map<string, { coin: string; t: number; long_usd: number; short_usd: number; n_long: number; n_short: number }>();
  for (const e of ev) {
    const t = Math.floor(e.time / H) * H;
    if (hours && !hours.has(t)) continue;
    const k = `${e.coin}|${t}`, r = m.get(k) ?? { coin: e.coin, t, long_usd: 0, short_usd: 0, n_long: 0, n_short: 0 };
    if (e.side === "long") { r.long_usd += e.usd; r.n_long++; } else { r.short_usd += e.usd; r.n_short++; }
    m.set(k, r);
  }
  return [...m.values()].sort((a, b) => a.t - b.t || a.coin.localeCompare(b.coin));
}
