-- 16/12 (choix A de Ramos 12:00, proposition technicien) : bougies Hyperliquid des marchés du panier multi-marché, gardées en base
-- pour qu'une instance neuve du serveur retrouve le panier de 12 sans tout recharger chez Hyperliquid (limite 600 de poids par cycle).
-- Une ligne par marché et intervalle (1h, 15m) : candles = [[t, o, h, l, c, v], …], les n dernières bougies closes (n ≤ 5 000).
-- Lue en une requête avant Hyperliquid, complétée par les dernières bougies, réécrite seulement si elle change ; une ligne non
-- relue depuis 7 jours est effacée (marché sorti du panier). Aucune adresse, aucun montant. Création seulement.
create table if not exists public.hl_candles_cache (
  coin       text not null,
  iv         text not null check (iv in ('1h', '15m')),
  n          integer not null,                 -- nombre de bougies demandé (une autre valeur → rechargement complet)
  t_last     bigint not null,                  -- ouverture de la dernière bougie (ms)
  candles    jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (coin, iv)
);
create index if not exists hl_candles_cache_updated on public.hl_candles_cache (updated_at);
grant select, insert, update, delete on public.hl_candles_cache to service_role;
alter table public.hl_candles_cache enable row level security;
revoke all on public.hl_candles_cache from anon, authenticated;
