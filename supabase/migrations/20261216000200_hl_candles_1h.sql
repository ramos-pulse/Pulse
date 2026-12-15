-- 15/12 (spécification 2 du directeur, proposition technicien) : bougies 1h Hyperliquid reconstruites depuis les exécutions
-- publiques Hydromancer Reservoir (CC BY 4.0, crédit : Hydromancer, https://hydromancer.xyz), 18/11/2025 → 17/11/2026.
-- Remplie une fois par le workflow import-bougies (contrôle avant écriture contre candleSnapshot) ; lue par le chercheur (reservoir.ts),
-- qui refait le contrôle marché par marché. Aucune adresse. Création seulement : aucune donnée existante n'est touchée.
create table if not exists public.hl_candles_1h (
  coin text not null,
  t    timestamptz not null,           -- ouverture de l'heure
  o    double precision not null,
  h    double precision not null,
  l    double precision not null,
  c    double precision not null,
  v    double precision not null,      -- volume en pièces, chaque trade compté une fois
  primary key (coin, t)
);
grant select, insert, update, delete on public.hl_candles_1h to service_role;
alter table public.hl_candles_1h enable row level security;
revoke all on public.hl_candles_1h from anon, authenticated;
