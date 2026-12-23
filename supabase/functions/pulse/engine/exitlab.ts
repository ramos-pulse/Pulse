// APPRENTISSAGE DES SORTIES (29/11) — pur et testable, aucune base ni réseau.
//  1. « Part des gains rendue » : sur chaque vrai trade, gain maximal atteint face au gain encaissé.
//  2. « Et si j'étais sorti autrement ? » : le trajet réel du prix est rejoué avec plusieurs façons de sortir.
//  3. L'orientation du chercheur qui en découle (quelles sorties tester plus souvent, pour quelle famille et quel bot).
// Rien n'est appliqué en réel directement : le chercheur teste davantage ces réglages, et seuls ceux qui gagnent sur
// des prix jamais vus passent ensuite chez les bots (règle habituelle).
import { atr, giveBackShare, type Candle, type Side } from "./strategy.ts";

export interface ExitTrade { kind: "spot" | "perps"; family: string; side: Side; entry: number; risk: number; peak: number | null; exit: number | null; openedAt: number; trailAtr: number;
  half?: number; hr?: number; hf?: number; tight?: number; tr?: number; tm?: number }
export interface Rule { id: string; label: string; half?: { atR: number; frac: number }; tight?: { atR: number; mult: number }; target?: number; trail?: number;
  recul?: { minPeakR: number; share: number }; // 8/12 (P7) : recul depuis le meilleur (sur clôture, sortie à l'ouverture suivante)
  be?: number; // 8/12 (C1) : stop remonté à l'entrée dès que le plus haut atteint `be` R (papier seulement)
  echec?: { bars: number; minR: number }; // 10/12 tour 2 (P2) : sortie si le plus haut n'a pas atteint minR après `bars` bougies (décidé sur la clôture, sorti à l'ouverture suivante)
  reculPx?: { minPeakR: number; share: number } } // 10/12 tour 2 (P3) : recul sur le pic des plus hauts / plus bas (comme le réel), niveau actif dès la bougie suivante
export const RULES: Rule[] = [
  { id: "serre2", label: "stop resserré dès 2 R", tight: { atR: 2, mult: 2 / 3 } },
  { id: "serre15", label: "stop resserré dès 1,5 R", tight: { atR: 1.5, mult: 2 / 3 } },
  { id: "moitie15", label: "moitié vendue à 1,5 R", half: { atR: 1.5, frac: 0.5 } },
  { id: "moitie2", label: "moitié vendue à 2 R", half: { atR: 2, frac: 0.5 } },
  { id: "tiers3", label: "un tiers vendu à 3 R", half: { atR: 3, frac: 0.33 } },
  { id: "objectif2", label: "tout vendu à 2 R", target: 2 },
];
/**
 * 7/12 (accord P2 + T2) : stop suiveur plus large, sur papier seulement. Comparé en paires à la base, par famille, sur les
 * trades ajoutés après l'installation (case `ab`). Hors de RULES : labBias ne les choisit jamais (seulement tight, half, target).
 */
export const AB_RULES: Rule[] = [
  { id: "suiv25", label: "stop suiveur 2,5 ATR", trail: 2.5 },
  { id: "suiv3", label: "stop suiveur 3 ATR", trail: 3 },
  // 8/12 (P7) : recul depuis le meilleur, comparé en paires comme suiv25/suiv3 ; hors de RULES, donc jamais choisi par labBias
  { id: "recul40", label: "recul de 40 % depuis le meilleur (après 1 R)", recul: { minPeakR: 1, share: 0.4 } },
  { id: "recul50", label: "recul de 50 % depuis le meilleur (après 1 R)", recul: { minPeakR: 1, share: 0.5 } },
  // 8/12 (C1) : stop à l'entrée dès +0,7 R, sur papier ; hors de RULES, aucun ordre réel
  { id: "be07", label: "stop à l'entrée dès 0,7 R", be: 0.7 },
];
/**
 * 10/12 tour 2 (P2, accord) : règles rejouées dans exit_retro seulement (papier, aucun ordre) : AB_RULES + « échec » (+0,3 R pas atteint
 * après 3 ou 4 bougies). Hors du labo et de labBias. 10/12 (T2 « alléger », go de Ramos) : tp1, moitie15, moitie2 et recul40_px retirés
 * (perdants au rejeu) ; les anciennes lignes qui les portent restent valables (loadRetro n'exige que les clés ci-dessous).
 */
export const RETRO_RULES: Rule[] = [
  // 13/12 (go de Ramos, 3A) : suiv25, suiv3, recul50 et be07 retirés d'exit_retro (perdants au rejeu) ; ils restent au labo (AB_RULES).
  ...AB_RULES.filter((r) => r.id === "recul40"),
  { id: "echec3", label: "sortie si +0,3 R pas atteint en 3 bougies", echec: { bars: 3, minR: 0.3 } },
  { id: "echec4", label: "sortie si +0,3 R pas atteint en 4 bougies", echec: { bars: 4, minR: 0.3 } },
];
export const EXIT_LAB = { minTrades: 5, minEdgeR: 0.2, maxBars: { "1h": 168, "15m": 384 } as Record<string, number>, giveBackHigh: 0.5, minPeakR: 1, keep: 300 };

/** Part du gain maximal rendue au marché (0 = sorti au plus haut, 1 = tout rendu). null si le trade n'a jamais atteint minPeakR.
 *  7/12 (P4 + T1) : même règle que le « rendu » des fermetures (giveBackShare), seuil en paramètre. */
export function giveBack(t: Pick<ExitTrade, "side" | "entry" | "risk" | "peak" | "exit">, minPeakR = EXIT_LAB.minPeakR): number | null {
  return giveBackShare(t, minPeakR);
}

/**
 * Rejoue un trade sur ses bougies (la première bougie est celle de l'entrée) avec une règle de sortie.
 * Base commune : stop de départ, stop suiveur trailAtr × ATR, protections habituelles du bot (spot : moitié à 1,5 R ;
 * perps : stop à l'entrée à 1,5 R). Résultat en R (multiples du risque de départ), hors frais : on compare des règles entre elles.
 */
export function replay(c: Candle[], t: ExitTrade, rule: Rule | null, maxBars: number, start = 0): number {
  const long = t.side === "long", dir = long ? 1 : -1, a = atr(c, 14);
  let stop = t.entry - dir * t.risk, best = t.entry, size = 1, done = 0, partialBase = false, half = false, reculOut = false, maxHiR = -Infinity, bestPx = t.entry;
  const R = (px: number) => ((px - t.entry) * dir) / t.risk;
  const own: Rule = { id: "actuel", label: "", ...(t.half ? { half: { atR: t.hr ?? 2, frac: t.hf ?? 0.5 } } : {}), ...(t.tight ? { tight: { atR: t.tr ?? 2, mult: t.tm ?? 2 / 3 } } : {}) };
  const r = rule ? { ...own, ...rule } : own;
  for (let i = start + 1; i < c.length && i <= start + maxBars; i++) {
    const k = c[i]!;
    if (reculOut) return done + size * R(k.o); // 8/12 (P7) : décidé sur la clôture précédente, sorti à l'ouverture (aucune donnée future)
    if (r.reculPx && R(bestPx) >= r.reculPx.minPeakR) { // P3 : niveau tiré du pic des bougies précédentes, comme un stop (jamais élargi)
      const lvl = t.entry + dir * t.risk * R(bestPx) * (1 - r.reculPx.share);
      stop = long ? Math.max(stop, lvl) : Math.min(stop, lvl);
    }
    const hit = long ? k.l <= stop : k.h >= stop;
    if (hit) return done + size * R(long ? Math.min(k.o, stop) : Math.max(k.o, stop));
    const hiR = R(long ? k.h : k.l);
    maxHiR = Math.max(maxHiR, hiR);
    bestPx = long ? Math.max(bestPx, k.h) : Math.min(bestPx, k.l);
    if (r.target != null && hiR >= r.target) return done + size * r.target;
    if (!partialBase && hiR >= 1.5) { // protections habituelles des bots
      partialBase = true;
      if (t.kind === "spot") { done += 0.5 * 1.5; size -= 0.5; }
      stop = long ? Math.max(stop, t.entry) : Math.min(stop, t.entry);
    }
    if (r.be != null && hiR >= r.be) stop = long ? Math.max(stop, t.entry) : Math.min(stop, t.entry); // C1 : effectif dès la bougie suivante
    if (r.half && !half && hiR >= r.half.atR && t.kind === "perps") { half = true; done += size * r.half.frac * r.half.atR; size *= 1 - r.half.frac; stop = long ? Math.max(stop, t.entry) : Math.min(stop, t.entry); }
    best = long ? Math.max(best, k.c) : Math.min(best, k.c);
    if (r.recul && R(best) >= r.recul.minPeakR && R(k.c) <= R(best) * (1 - r.recul.share)) reculOut = true;
    if (r.echec && i - start === r.echec.bars && maxHiR < r.echec.minR) reculOut = true; // P2 : même sortie que le recul (ouverture suivante)
    const bestR = R(best), m = r.tight ? (bestR >= r.tight.atR + 1 ? r.tight.mult * 0.75 : bestR >= r.tight.atR ? r.tight.mult : 1) : 1;
    const ch = best - dir * (r.trail ?? t.trailAtr) * m * (a[i] ?? 0);
    stop = long ? Math.max(stop, ch) : Math.min(stop, ch);
  }
  const last = c[Math.min(c.length - 1, start + maxBars)]!;
  return done + size * R(last.c);
}

export interface AbCell { n: number; base: number; r: number }
export interface LabCell { n: number; base: number; rules: Record<string, number>; giveN: number; give: number; ab?: Record<string, AbCell> }
export interface LabState { v: 1; done: string[]; cells: Record<string, LabCell>; at?: string }
export const newLab = (): LabState => ({ v: 1, done: [], cells: {} });
export function loadLab(raw: unknown): LabState {
  const o = (raw && typeof raw === "object" ? raw : {}) as Partial<LabState>;
  return { v: 1, done: Array.isArray(o.done) ? o.done.slice(-EXIT_LAB.keep).map(String) : [], cells: o.cells && typeof o.cells === "object" ? o.cells : {}, ...(o.at ? { at: o.at } : {}) };
}
export const cellKey = (t: Pick<ExitTrade, "kind" | "family">) => `${t.kind}|${t.family}`;

/** Ajoute un trade rejoué (et sa part rendue, si mesurable) à la case de sa famille. */
export function addToLab(st: LabState, id: string, t: ExitTrade, candles: Candle[] | null, iv: string, start = 0): LabState {
  if (st.done.includes(id)) return st;
  const key = cellKey(t), cell: LabCell = st.cells[key] ?? { n: 0, base: 0, rules: {}, giveN: 0, give: 0 };
  const g = giveBack(t);
  if (g != null) { cell.giveN++; cell.give += g; }
  if (candles && candles.length > start + 2) {
    const maxBars = EXIT_LAB.maxBars[iv] ?? 168;
    const base = replay(candles, t, null, maxBars, start);
    cell.n++; cell.base += base;
    for (const r of RULES) if (!(r.half && t.kind === "spot")) cell.rules[r.id] = (cell.rules[r.id] ?? 0) + replay(candles, t, r, maxBars, start);
    const ab = { ...(cell.ab ?? {}) };
    for (const r of AB_RULES) { const o = ab[r.id] ?? { n: 0, base: 0, r: 0 }; ab[r.id] = { n: o.n + 1, base: o.base + base, r: o.r + replay(candles, t, r, maxBars, start) }; }
    cell.ab = ab;
  }
  return { ...st, done: [...st.done, id].slice(-EXIT_LAB.keep), cells: { ...st.cells, [key]: cell } };
}

export interface LabView { key: string; n: number; baseR: number; best: { id: string; label: string; r: number } | null; giveN: number; give: number | null;
  ab: { id: string; label: string; n: number; baseR: number; r: number }[] }
export function labView(st: LabState): LabView[] {
  return Object.entries(st.cells).map(([key, c]) => {
    const rs = Object.entries(c.rules).filter(([id]) => RULES.some((r) => r.id === id)).map(([id, s]) => ({ id, label: RULES.find((r) => r.id === id)?.label ?? id, r: c.n ? s / c.n : 0 })).sort((x, y) => y.r - x.r);
    return { key, n: c.n, baseR: c.n ? c.base / c.n : 0, best: rs[0] ?? null, giveN: c.giveN, give: c.giveN ? c.give / c.giveN : null,
      ab: Object.entries(c.ab ?? {}).map(([id, a]) => ({ id, label: AB_RULES.find((r) => r.id === id)?.label ?? id, n: a.n, baseR: a.n ? a.base / a.n : 0, r: a.n ? a.r / a.n : 0 })) };
  }).sort((a, b) => b.n - a.n);
}

/**
 * Orientation du chercheur, par bot et famille (clé "spot|squeeze") :
 *  - une famille qui rend en moyenne plus de la moitié de ses gains (≥ 5 trades mesurés) → stop resserré tiré 3 fois sur 4 ;
 *  - une règle qui fait mieux que la sortie actuelle d'au moins 0,2 R en moyenne (≥ 5 trades rejoués) → ce type de sortie
 *    tiré 3 fois sur 4, à son niveau en R de préférence.
 */
export function labBias(st: LabState): Record<string, { tight?: number; half?: number; tr?: number; hr?: number }> {
  const out: Record<string, { tight?: number; half?: number; tr?: number; hr?: number }> = {};
  for (const v of labView(st)) {
    const b: { tight?: number; half?: number; tr?: number; hr?: number } = {};
    if (v.giveN >= EXIT_LAB.minTrades && (v.give ?? 0) > EXIT_LAB.giveBackHigh) b.tight = 0.75;
    if (v.n >= EXIT_LAB.minTrades && v.best && v.best.r >= v.baseR + EXIT_LAB.minEdgeR) {
      const r = RULES.find((x) => x.id === v.best!.id); // T2 : seulement tight, half ou target (jamais suiv25/suiv3)
      if (r?.tight) { b.tight = 0.75; b.tr = r.tight.atR; }
      if (r?.half && v.key.startsWith("perps|")) { b.half = 0.75; b.hr = r.half.atR; }
      if (r?.target != null && v.key.startsWith("perps|")) { b.half = 0.75; b.hr = r.target; }
    }
    if (Object.keys(b).length) out[v.key] = b;
  }
  return out;
}

/**
 * 6/12 (accord 9 + P2 étape 1) : fermetures à la main de Ramos, en LECTURE SEULE (aucune orientation, aucune décision).
 * Sert à compter et décrire ces fermetures avant d'en tirer une règle (étape 2, à partir de 30).
 */
export interface ManualTrade { id: number | string; reason?: string | null; created_at: string; detail?: { sorties?: Record<string, unknown> } | null }
export interface ManualView { n: number; mesurees: number; r_moy: number | null; rendu_moy: number | null;
  derniers: { id: string; at: string; r: number | null; rendu: number | null; heure: number | null; elan: number | null }[] }
export function manualView(trades: ManualTrade[], keep = 10): ManualView {
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const man = trades.filter((t) => t.reason === "fermeture_manuelle").sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const rows = man.map((t) => { const s = t.detail?.sorties ?? {}; return { id: String(t.id), at: t.created_at, r: num(s.r_atteint), rendu: num(s.rendu), heure: num(s.heure), elan: num(s.elan) }; });
  const rs = rows.filter((x) => x.r != null), gs = rows.filter((x) => x.rendu != null);
  const avg = (l: number[]) => (l.length ? Math.round((l.reduce((a, b) => a + b, 0) / l.length) * 1000) / 1000 : null);
  return { n: man.length, mesurees: rs.length, r_moy: avg(rs.map((x) => x.r!)), rendu_moy: avg(gs.map((x) => x.rendu!)), derniers: rows.slice(0, keep) };
}

// ------------------------------------------------------------------ REJEU RÉTROACTIF (8/12, accord « exit_retro », P5 du 7/12)
// Passe séparée du labo : chaque trade fermé du bot 2 (30 j) est rejoué une fois sur les bougies de son intervalle (15 min ou 1 h, 9/12), base contre chaque
// règle de AB_RULES. Papier seulement : aucun ordre, aucune orientation du chercheur. Résultats en R, hors frais.
export interface RetroRow { id: string; iv: string; family: string; side: Side; base: number; r: Record<string, number> }
export interface RetroState { v: 1; rows: RetroRow[]; skip: string[]; at?: string; essais?: Record<string, number> }
export const RETRO = { keep: 400, perCycle: 12, maxEssais: 3, rattrapage: 30, rattrapageFin: Date.UTC(2026, 11, 11, 23) }; // 10/12 tour 2 (T4) : 30 par cycle pendant le rattrapage, jusqu'au 11/12 23:00 UTC ; 9/12 (T2) : 12 trades par cycle (4 avant), lectures de bougies seulement
const r3 = (x: number) => Math.round(x * 1000) / 1000;
/** 9/12 (T1) : rejoué sur les bougies de l'intervalle du trade (iv), borné comme le labo (EXIT_LAB.maxBars[iv]). */
/** 10/12 (P1, accord) : entrée sur repli, en rejeu rétroactif seulement (aucun ordre réel, jamais dans RULES ni AB_RULES).
 *  Comparée en paires avec l'entrée immédiate (base) dans exit_retro. */
export const ENTRY_RULES = [
  // 13/12 (go de Ramos, 3A) : e_conf et e_repli retirés d'exit_retro (perdants) ; entryReplay garde ses modes conf et repli.
  { id: "e_conf_k", label: "entrée confirmée, taille réelle (perte au stop = 1 R)" }, // 10/12 tour 2 (T1)
] as const;
export const ENTRY_LAB = { pullAtr: 0.3, validBars: 4 };
/**
 * Rejoue le trade avec une entrée retardée, sortie de base (même règle que `base`), MÊME prix de stop.
 * `start` = bougie de l'entrée réelle, la première après la bougie du signal.
 * conf : cette bougie clôture au-delà de l'entrée → entrée à sa clôture ; sinon 0 R.
 * repli : limite à entrée ∓ 0,3 ATR (ATR à la bougie du signal), valable 4 bougies (start à start+3) ; exécutée au meilleur de l'ouverture et de la limite ;
 *   si la même bougie touche aussi le stop, la perte est comptée (prudent). Pas de repli, ou limite au-delà du stop → 0 R.
 * Résultat en R du risque de DÉPART (gain en prix / t.risk). Même horizon que la base (fin à start + maxBars).
 */
/** 10/12 tour 2 (T1) : conf_k = conf avec la taille réelle (hlSizing fixe la perte en $ au stop) : même prix de stop, résultat en R du
 *  NOUVEAU risque (sans le facteur risque / risque de départ). Un long confirmé puis stoppé vaut −1 R. */
export function entryReplay(c: Candle[], t: ExitTrade, start: number, maxBars: number, mode: "conf" | "repli" | "conf_k"): number {
  const long = t.side === "long", dir = long ? 1 : -1, stopPx = t.entry - dir * t.risk;
  let j = -1, px = 0;
  if (mode === "conf" || mode === "conf_k") {
    const k = c[start];
    if (k && (k.c - t.entry) * dir > 0) { j = start; px = k.c; }
  } else {
    const a = start > 0 ? atr(c.slice(0, start), 14).at(-1) ?? 0 : 0, lim = t.entry - dir * ENTRY_LAB.pullAtr * a;
    if (!(a > 0) || (lim - stopPx) * dir <= 0) return 0; // limite au-delà du stop : pas d'entrée valable
    for (let i = start; i < c.length && i < start + ENTRY_LAB.validBars; i++) {
      const k = c[i]!;
      if (long ? k.l <= lim : k.h >= lim) {
        px = long ? Math.min(k.o, lim) : Math.max(k.o, lim);
        if ((px - stopPx) * dir <= 0 || (long ? k.l <= stopPx : k.h >= stopPx)) return Math.min(0, (stopPx - px) * dir) / t.risk; // stop touché dans la bougie du repli (ouverture déjà au-delà du stop : 0)
        j = i; break;
      }
    }
  }
  if (j < 0) return 0;
  const risk = Math.abs(px - stopPx);
  if (!(risk > 0) || j - start >= maxBars) return 0;
  const r = replay(c, { ...t, entry: px, risk }, null, maxBars - (j - start), j);
  return mode === "conf_k" ? r : r * risk / t.risk;
}
export function retroRow(id: string, t: ExitTrade, candles: Candle[] | null, start: number, iv: string): RetroRow | null {
  if (!candles || candles.length <= start + 2 || !(t.risk > 0) || !(t.entry > 0)) return null;
  const maxBars = EXIT_LAB.maxBars[iv];
  if (!maxBars) return null;
  const r: Record<string, number> = {};
  for (const rule of RETRO_RULES) r[rule.id] = r3(replay(candles, t, rule, maxBars, start)); // 10/12 tour 2 (P2) : AB_RULES + échec
  r.e_conf_k = r3(entryReplay(candles, t, start, maxBars, "conf_k")); // 10/12 tour 2 (T1)
  const base = r3(replay(candles, t, null, maxBars, start));
  return { id, iv, family: t.family, side: t.side, base, r };
}
/** Trades à rejouer ce cycle : ceux pas encore vus, RETRO.perCycle au plus (lectures de bougies seulement).
 *  10/12 tour 2 (T4) : 30 tant qu'il en reste plus de 12 et avant RETRO.rattrapageFin ; ensuite 12 comme avant. */
export function retroTodo<T extends { id: number | string }>(all: T[], seen: Set<string>, now = Date.now()): T[] {
  const todo = all.filter((t) => !seen.has(String(t.id)));
  return todo.slice(0, todo.length > RETRO.perCycle && now < RETRO.rattrapageFin ? RETRO.rattrapage : RETRO.perCycle);
}
/**
 * 22/12 (S22, technicien) : un trade n'est rejoué qu'une fois tout son horizon passé (maxBars + 2 bougies après l'ouverture, comme
 * `end` dans runExitRetro). Avant, il l'était dès sa fermeture : la base (sans la règle) était coupée à « maintenant » et notée au
 * dernier prix ; pour un trade coupé tôt (D-K), le gain manqué ensuite n'était jamais vu. Sans date d'ouverture : traité tout de
 * suite (retroRow le rend null, écarté comme avant).
 */
export function retroMature(s: { ouvert?: number | null; iv?: string } | null | undefined, now: number): boolean {
  const ouvert = Number(s?.ouvert);
  if (!(ouvert > 0)) return true;
  const iv = s?.iv === "15m" ? "15m" : "1h", bar = iv === "15m" ? 900_000 : 3_600_000;
  return now >= ouvert + (EXIT_LAB.maxBars[iv]! + 2) * bar;
}
/** 22/12 (S22) : lignes et écartés de trades pas encore mûrs (rejoués trop tôt) retirés ; ils seront rejoués à maturité. Rend leurs ids. */
export function retroPurge(st: RetroState, immature: Set<string>): string[] {
  const gone = [...st.rows.filter((r) => immature.has(r.id)).map((r) => r.id), ...st.skip.filter((id) => immature.has(id))];
  if (gone.length) { st.rows = st.rows.filter((r) => !immature.has(r.id)); st.skip = st.skip.filter((id) => !immature.has(id)); }
  return gone;
}
/** 10/12 tour 2 : valeurs exigées sur chaque ligne. Une règle ajoutée → lignes rejouées ; une règle retirée → rien n'est rejoué (T2 « alléger »). */
const RETRO_KEYS = [...RETRO_RULES.map((r) => r.id), ...ENTRY_RULES.map((r) => r.id)];
export function loadRetro(raw: unknown): RetroState {
  const o = (raw && typeof raw === "object" ? raw : {}) as Partial<RetroState>;
  const rows = (Array.isArray(o.rows) ? o.rows : []).filter((x): x is RetroRow => !!x && typeof x === "object" && typeof (x as RetroRow).base === "number" && !!(x as RetroRow).r && typeof (x as RetroRow).r === "object" && !!EXIT_LAB.maxBars[(x as RetroRow).iv] && RETRO_KEYS.every((k) => typeof (x as RetroRow).r[k] === "number")); // 10/12 tour 2 : il manque une règle du rejeu (T1, P2, P3) → rejouée ; (T1) e_conf_k ; 9/12 (T1) : sans intervalle → rejouée ; 10/12 (P1) : sans entrée sur repli → rejouée
  const essais = Object.fromEntries(Object.entries(o.essais && typeof o.essais === "object" ? o.essais : {}).filter(([, n]) => Number.isInteger(n) && n > 0).slice(-RETRO.keep));
  return { v: 1, rows: rows.slice(-RETRO.keep), skip: Array.isArray(o.skip) ? o.skip.slice(-RETRO.keep).map(String) : [], ...(o.at ? { at: o.at } : {}), ...(Object.keys(essais).length ? { essais } : {}) };
}
/** 10/12 tour 2 (T2) : issue d'un trade du rejeu. Ligne → gardée. Panne de lecture (erreur réseau, 429…) → retenté au cycle suivant,
 *  écarté après RETRO.maxEssais pannes. Bougies vraiment absentes ou trop courtes → écarté tout de suite. */
export function retroRecord(st: RetroState, id: string, row: RetroRow | null, readFailed: boolean): void {
  const essais = st.essais ?? {};
  if (row) { st.rows.push(row); delete essais[id]; }
  else if (readFailed && (essais[id] ?? 0) + 1 < RETRO.maxEssais) essais[id] = (essais[id] ?? 0) + 1;
  else { st.skip.push(id); delete essais[id]; }
  if (Object.keys(essais).length) st.essais = essais; else delete st.essais;
}
export interface RetroCell { family: string; rule: string; n: number; base: number; r: number; ecart: number; mieux: number; pire: number }
/** Comparaison en paires (même trade, base contre règle), par famille puis toutes familles. */
export function retroView(rows: RetroRow[]): RetroCell[] {
  const out: RetroCell[] = [];
  for (const fam of [...new Set(rows.map((x) => x.family))].sort().concat("toutes")) {
    const rs = fam === "toutes" ? rows : rows.filter((x) => x.family === fam);
    for (const rule of [...new Set(rs.flatMap((x) => Object.keys(x.r)))].sort()) {
      const p = rs.filter((x) => typeof x.r[rule] === "number");
      if (!p.length) continue;
      const base = p.reduce((s, x) => s + x.base, 0) / p.length, r = p.reduce((s, x) => s + x.r[rule]!, 0) / p.length;
      out.push({ family: fam, rule, n: p.length, base: r3(base), r: r3(r), ecart: r3(r - base), mieux: p.filter((x) => x.r[rule]! > x.base).length, pire: p.filter((x) => x.r[rule]! < x.base).length });
    }
  }
  return out;
}

// ------------------------------------------------------------------ REGARDÉ SANS FERMER (10/12, accord P4 b)
// Quand Ramos ouvre l'écran d'une position, une trace est notée (R du moment, pic en R) : une par position et par 15 min au plus,
// anneau de 300 dans app_kv (clé `watch_log`). Sert à comparer ses fermetures à la main avec les fois où il a regardé sans fermer.
// Sans effet sur le bot.
export const WATCH = { keep: 300, everyMs: 15 * 60_000 };
export interface WatchRec { t: number; kind: "spot" | "perps"; key: string; side: Side; r: number | null; pic_r: number | null }
interface WatchPos { key: string; side: Side; entry?: number; initialRisk?: number; peak?: number; best?: number; live?: { price: number } | null }
export function watchLog(raw: unknown, kind: "spot" | "perps", positions: WatchPos[], keys: string[], now: number): { log: WatchRec[]; added: number } {
  const log = (Array.isArray(raw) ? raw : []).filter((x): x is WatchRec => !!x && typeof x === "object" && typeof (x as WatchRec).t === "number" && typeof (x as WatchRec).key === "string");
  let added = 0;
  for (const key of new Set(keys)) {
    const p = positions.find((x) => x.key === key);
    if (!p) continue; // déjà fermée
    if (log.some((x) => x.kind === kind && x.key === key && now - x.t < WATCH.everyMs)) continue;
    const dir = p.side === "long" ? 1 : -1, risk = p.initialRisk ?? 0, e = p.entry ?? 0;
    const R = (px: number | undefined) => (risk > 0 && e > 0 && px != null && Number.isFinite(px) ? r3(((px - e) * dir) / risk) : null);
    log.push({ t: now, kind, key, side: p.side, r: R(p.live?.price), pic_r: R(p.peak ?? p.best) });
    added++;
  }
  return { log: log.slice(-WATCH.keep), added };
}
