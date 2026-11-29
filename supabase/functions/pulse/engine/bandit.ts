// BANDIT SUR PAPIER (29/11) — apprentissage « prendre ou passer » à partir des trades réels, SANS jamais décider.
// Pour chaque trade fermé, il donne d'abord son avis (avec ce qu'il a appris des trades précédents), puis apprend du
// résultat. On compte ce qu'il aurait évité (pertes) ou raté (gains) s'il avait pu refuser les trades qu'il voulait passer.
// Pur et testable : aucune base, aucun réseau.

export interface BanditCtx { bot: string; family: string; regime: string; session: string }
export interface Arm { n: number; mean: number; m2: number } // moyenne et dispersion (algorithme de Welford), oubli progressif
export interface BanditDecision { at: string; bot: string; symbol: string; key: string; avis: "prendre" | "passer"; pnl: number; n: number; mean: number }
export interface BanditState {
  v: 1;
  arms: Record<string, Arm>;
  lastAt: string | null;           // dernier trade fermé traité
  seen: number;                    // trades fermés vus
  skipped: { n: number; pnl: number; losses: number; wins: number }; // trades que le bandit aurait passés
  taken: { n: number; pnl: number };
  recent: BanditDecision[];        // 20 derniers avis
}
export const BANDIT = { minN: 3, decay: 0.97, recent: 20 };

export const newBandit = (): BanditState => ({ v: 1, arms: {}, lastAt: null, seen: 0, skipped: { n: 0, pnl: 0, losses: 0, wins: 0 }, taken: { n: 0, pnl: 0 }, recent: [] });

/** Séance (UTC) de l'ouverture du trade. */
export function sessionOf(t: number): string {
  const h = new Date(t).getUTCHours();
  return h < 8 ? "asie" : h < 14 ? "europe" : h < 21 ? "us" : "nuit";
}

/** Clés du plus précis au plus général : on utilise la plus précise qui a assez d'exemples. */
export const banditKeys = (c: BanditCtx) => [`${c.bot}|${c.family}|${c.regime}|${c.session}`, `${c.bot}|${c.family}|${c.regime}`, `${c.bot}|${c.family}`];

/** Nombre pseudo-aléatoire reproductible (même trade → même tirage). */
function seeded(s: string) { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0) / 4294967296); }
function gauss(rnd: () => number) { const u = Math.max(1e-12, rnd()), v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

/** Avis : tirage de Thompson sur le gain moyen ($) de la clé la plus précise qui a assez d'exemples ; sans exemple → « prendre ». */
export function advise(st: BanditState, c: BanditCtx, seed: string): { avis: "prendre" | "passer"; key: string; n: number; mean: number } {
  for (const key of banditKeys(c)) {
    const a = st.arms[key];
    if (!a || a.n < BANDIT.minN) continue;
    const sd = Math.sqrt(a.m2 / Math.max(1, a.n - 1)) || Math.abs(a.mean) || 0.1;
    const draw = a.mean + gauss(seeded(seed)) * sd / Math.sqrt(a.n);
    return { avis: draw >= 0 ? "prendre" : "passer", key, n: a.n, mean: a.mean };
  }
  return { avis: "prendre", key: banditKeys(c).at(-1)!, n: 0, mean: 0 };
}

/** Apprend le résultat ($, frais compris) d'un trade sur toutes ses clés, avec oubli progressif des anciens trades. */
export function learnArm(st: BanditState, c: BanditCtx, pnl: number) {
  for (const key of banditKeys(c)) {
    const a = st.arms[key] ?? { n: 0, mean: 0, m2: 0 };
    a.n *= BANDIT.decay; a.m2 *= BANDIT.decay;
    a.n += 1;
    const d = pnl - a.mean;
    a.mean += d / a.n;
    a.m2 += d * (pnl - a.mean);
    st.arms[key] = a;
  }
}

/** Un trade fermé : avis d'abord (sans connaître son résultat), puis apprentissage. */
export function observe(st: BanditState, c: BanditCtx, t: { at: string; symbol: string; pnl: number; id: string }): BanditDecision {
  const a = advise(st, c, t.id);
  const d: BanditDecision = { at: t.at, bot: c.bot, symbol: t.symbol, key: a.key, avis: a.avis, pnl: Math.round(t.pnl * 1000) / 1000, n: Math.round(a.n * 10) / 10, mean: Math.round(a.mean * 1000) / 1000 };
  if (a.avis === "passer") { st.skipped.n++; st.skipped.pnl += t.pnl; if (t.pnl < 0) st.skipped.losses++; else st.skipped.wins++; }
  else { st.taken.n++; st.taken.pnl += t.pnl; }
  learnArm(st, c, t.pnl);
  st.seen++;
  st.lastAt = t.at;
  st.recent = [d, ...st.recent].slice(0, BANDIT.recent);
  return d;
}

/** Contextes que le bandit a appris à éviter (gain moyen négatif, assez d'exemples), pour l'app. */
export function toAvoid(st: BanditState, max = 5) {
  return Object.entries(st.arms).filter(([k, a]) => a.n >= BANDIT.minN && a.mean < 0 && k.split("|").length === 3)
    .sort((x, y) => x[1].mean - y[1].mean).slice(0, max).map(([k, a]) => ({ key: k, n: Math.round(a.n * 10) / 10, mean: Math.round(a.mean * 1000) / 1000 }));
}
