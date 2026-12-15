-- 15/12 (pivot P2 du directeur, go A de Ramos) : funding horaire RÉGLÉ des marchés Hyperliquid (fundingHistory), pour la famille
-- « funding relatif » (écart du funding moyen 72 h d'un marché à la médiane du panier). Nouvelle table seulement : rien d'existant
-- n'est modifié. Remplie par recordHlFunding (≤ 120 de poids Hyperliquid par passage, FUNDREL.budget), gardée 220 jours.
create table if not exists public.hl_funding (
  coin  text not null,
  t     timestamptz not null,           -- heure de règlement du funding
  r     double precision not null,      -- taux horaire réglé
  primary key (coin, t)
);
create index if not exists hl_funding_t on public.hl_funding (t desc);
grant select, insert, update, delete on public.hl_funding to service_role;
alter table public.hl_funding enable row level security;
revoke all on public.hl_funding from anon, authenticated;
