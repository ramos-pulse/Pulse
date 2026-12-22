-- 22/12 (séance ponctuelle, technicien, proposition) : CHERCHEUR LÉGER, après la saturation de la base (nuit du 21 au 22/12).
-- Création seulement, idempotente : aucune donnée existante n'est modifiée ni supprimée.
-- 1. Les deux index créés à la main le 22/12 (le dépôt reflète la base ; sans concurrently, « if not exists » = sans effet s'ils existent).
create index if not exists research_created_at on public.research (created_at desc);
create index if not exists research_market on public.research (product, kind, interval);
-- 2. research_seen : hash (left(md5(key), 16)) de chaque réglage jugé par le chercheur Actions, pour ne jamais le rejuger.
--    Les réglages tirés au hasard et rejetés n'entrent plus dans research (lignes jsonb effacées 3 jours après par Supabase).
--    Gardé 30 jours (ménage dans .github/workflows/chercheur.yml). Écrit et lu par le workflow seulement, jamais par les bots.
create table if not exists public.research_seen (
  key_h   text not null primary key,
  product text not null,
  at      timestamptz not null default now()
);
create index if not exists research_seen_product on public.research_seen (product);
create index if not exists research_seen_at on public.research_seen (at);
grant select, insert, update, delete on public.research_seen to service_role;
alter table public.research_seen enable row level security;
-- 3. Reprise : les réglages gha déjà présents dans research y sont recopiés (hash seulement), pour que le nombre d'essais vus
--    (trialsFor) ne baisse jamais à l'installation. Insertion seule.
insert into public.research_seen (key_h, product, at)
  select left(md5(key), 16), product, created_at from public.research where key like 'gha|%'
on conflict do nothing;
