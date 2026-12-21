-- 21/12 (séance ponctuelle, décision A de Ramos 08:23, technicien, proposition) : COLLECTEUR DE LIQUIDATIONS EN DIRECT.
-- Création seulement : aucune donnée existante n'est touchée. Écrit par .github/workflows/liq-direct.yml (jamais par les bots).
-- hl_liq_direct : une ligne par exécution de liquidation repérée (trade au hash d'une mise à jour d'oracle), sans adresse ni hash.
-- hl_liq_direct_runs : chaque segment d'écoute (~9,5 min), sa validité et ses compteurs ; une heure n'est recopiée dans hl_liq
-- (format horaire existant, on conflict do nothing) que si des segments valables la couvrent à au moins 55 min.
create table if not exists public.hl_liq_direct (
  coin text not null,
  tid  bigint not null,                    -- identifiant du trade chez Hyperliquid
  time timestamptz not null,               -- heure d'exécution (UTC)
  side text not null check (side in ('long', 'short')), -- côté LIQUIDÉ
  px   double precision not null,          -- prix en dollars
  sz   double precision not null,          -- taille en pièces
  usd  double precision not null,          -- px × sz
  primary key (coin, tid)
);
create index if not exists hl_liq_direct_time on public.hl_liq_direct (time desc);
create table if not exists public.hl_liq_direct_runs (
  t0 timestamptz primary key,
  t1 timestamptz not null,
  ok boolean not null,
  why text,
  coins text[] not null,
  trades integer, liq integer, oracle integer, oracle_gap_s double precision, down_s double precision,
  reconnects integer, checks integer, confirmed integer, side_ok integer,
  created_at timestamptz not null default now()
);
grant select, insert, update, delete on public.hl_liq_direct, public.hl_liq_direct_runs to service_role;
alter table public.hl_liq_direct enable row level security;
alter table public.hl_liq_direct_runs enable row level security;
revoke all on public.hl_liq_direct, public.hl_liq_direct_runs from anon, authenticated;
