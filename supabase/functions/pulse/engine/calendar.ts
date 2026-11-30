// DESK « CALENDRIER ÉCONOMIQUE » (30/11) — pas de nouvelle entrée autour des grandes annonces américaines.
// Autour d'une publication à fort impact (inflation, Fed, emploi…), la crypto fait des mouvements brusques et sans
// direction fiable : les stops sont touchés au hasard et le glissement est fort. Les salles de marché suspendent alors les
// nouvelles positions ; les positions ouvertes gardent leurs stops chez la plateforme (rien n'est fermé).
// Source : flux public gratuit du calendrier ForexFactory (Fair Economy), semaine en cours, relu toutes les 6 h.
// Si le flux est indisponible, rien n'est bloqué (le bot continue comme avant) et l'app le signale.

export interface EcoEvent { t: number; title: string; country: string; impact: string }
export const NEWS = {
  url: "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
  windowMin: 30,                 // minutes avant ET après l'annonce
  impacts: ["High"],             // seulement les annonces à fort impact
  countries: ["USD"],            // les annonces américaines font bouger la crypto
  refreshMs: 6 * 3_600_000,
};
/** Événements du flux, nettoyés (date ISO avec fuseau → instant). Les lignes illisibles sont ignorées. */
export function parseCalendar(raw: unknown): EcoEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: EcoEvent[] = [];
  for (const x of raw as Record<string, unknown>[]) {
    const t = Date.parse(String(x?.date ?? ""));
    if (!Number.isFinite(t) || !x?.title) continue;
    out.push({ t, title: String(x.title).slice(0, 80), country: String(x.country ?? ""), impact: String(x.impact ?? "") });
  }
  return out.sort((a, b) => a.t - b.t);
}
const relevant = (e: EcoEvent) => NEWS.impacts.includes(e.impact) && NEWS.countries.includes(e.country);
/** Annonce importante à moins de NEWS.windowMin minutes (avant ou après), ou null. */
export function newsBlock(events: EcoEvent[], now: number): EcoEvent | null {
  return events.find((e) => relevant(e) && Math.abs(e.t - now) <= NEWS.windowMin * 60_000) ?? null;
}
/** Prochaines annonces importantes (pour l'app). */
export function nextEvents(events: EcoEvent[], now: number, n = 3): EcoEvent[] {
  return events.filter((e) => relevant(e) && e.t + NEWS.windowMin * 60_000 >= now).slice(0, n);
}
/** Phrase affichée par les bots quand une entrée est suspendue. */
export function newsText(e: EcoEvent, now: number): string {
  const m = Math.round((e.t - now) / 60_000);
  return `entrée suspendue : annonce américaine « ${e.title} » ${m > 0 ? `dans ${m} min` : m < 0 ? `il y a ${-m} min` : "maintenant"} (pas de nouvelle position ${NEWS.windowMin} min avant et après)`;
}
