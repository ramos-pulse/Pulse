-- 21/12 (séance ponctuelle du chasseur, backstop, proposition) : les reprises « backstop » par les coffres liquidateurs entrent
-- dans hl_liq_direct, marquées par une colonne method. Ajout de colonnes seulement : aucune ligne supprimée ni réécrite ; les
-- lignes déjà là (trades au hash d'oracle) prennent la valeur par défaut « market », qui est la leur.
alter table public.hl_liq_direct
  add column if not exists method text not null default 'market' check (method in ('market', 'backstop'));
alter table public.hl_liq_direct_runs
  add column if not exists backstop integer,       -- reprises backstop repérées dans le segment
  add column if not exists vaults integer,         -- coffres liquidateurs lus
  add column if not exists backstop_ok boolean;    -- tous les coffres lus jusqu'à la fin du segment
