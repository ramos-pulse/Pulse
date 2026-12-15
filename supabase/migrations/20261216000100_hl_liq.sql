-- 16/12 (proposition chasseur de données) : liquidations Hyperliquid par heure et par marché, agrégées depuis le jeu
-- public Hydromancer Reservoir (CC BY 4.0, crédit : Hydromancer, https://hydromancer.xyz). Aucune adresse.
-- Création seulement : aucune donnée existante n'est touchée.
create table if not exists public.hl_liq (
  coin      text not null,
  t         timestamptz not null,           -- début de l'heure
  long_usd  double precision not null,      -- longs liquidés (prix × taille)
  short_usd double precision not null,      -- shorts liquidés
  n_long    integer not null,
  n_short   integer not null,
  primary key (coin, t)
);
create index if not exists hl_liq_t on public.hl_liq (t desc);
grant select, insert, update, delete on public.hl_liq to service_role;
alter table public.hl_liq enable row level security;
revoke all on public.hl_liq from anon, authenticated;
