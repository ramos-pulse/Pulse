-- 22/12 (Ramos : « règle ce problème ») : la table research a beaucoup grossi depuis le chercheur sur Actions.
-- Les lectures par date (dernière recherche, 3 derniers jours, ménage des rejetées) et par marché faisaient un
-- parcours complet de la table : délais dépassés, appli inaccessible, chercheur en échec. Ajout d'index seulement.
-- La table est grosse : pas de limite de durée pour cette seule session de migration.
set statement_timeout = 0;
create index if not exists research_created_at on public.research (created_at desc);
create index if not exists research_market on public.research (product, kind, interval);
