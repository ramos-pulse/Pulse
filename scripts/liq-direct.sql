-- 21/12 (collecteur de liquidations en direct, technicien, proposition) : écriture d'UN segment, lancée dans le dossier du segment
-- (events.csv + run.json) par .github/workflows/liq-direct.yml :  psql "$URL" -X -q -v run="$(cat run.json)" -f scripts/liq-direct.sql
-- Insertions seulement (on conflict do nothing) : rien d'existant n'est modifié ni supprimé. Journal : des comptes, aucun montant.
\set ON_ERROR_STOP 1
\pset footer off
begin;
create temp table e (coin text, tid bigint, time timestamptz, side text, px double precision, sz double precision, usd double precision) on commit drop;
\copy e from 'events.csv' with (format csv, header true)
create temp table r on commit drop as select :'run'::jsonb j;
insert into hl_liq_direct_runs (t0, t1, ok, why, coins, trades, liq, oracle, oracle_gap_s, down_s, reconnects, checks, confirmed, side_ok)
  select (j->>'t0')::timestamptz, (j->>'t1')::timestamptz, (j->>'ok')::boolean, j->>'why', array(select jsonb_array_elements_text(j->'coins')),
         (j->>'trades')::int, (j->>'liq')::int, (j->>'oracle')::int, (j->>'oracle_gap_s')::float8, (j->>'down_s')::float8,
         (j->>'reconnects')::int, (j->>'checks')::int, (j->>'confirmed')::int, (j->>'side_ok')::int
  from r
on conflict (t0) do nothing;
insert into hl_liq_direct (coin, tid, time, side, px, sz, usd)
  select coin, tid, time, side, px, sz, usd from e where side in ('long', 'short') and px > 0 and sz > 0
on conflict (coin, tid) do nothing;
-- Heures recopiées dans hl_liq : terminées, déjà dépassées par un segment écrit (tous leurs trades sont en base), et couvertes
-- à au moins 55 min (3 300 s) par des segments VALABLES qui écoutaient ce marché. Même format que l'import Reservoir.
create temp table h on commit drop as
  with runs as (select t0, t1, unnest(coins) coin from hl_liq_direct_runs where ok and t1 > now() - interval '3 days'),
       cov as (select coin, hh, sum(extract(epoch from least(t1, hh + interval '1 hour') - greatest(t0, hh))) s
                 from runs, generate_series(date_trunc('hour', t0), date_trunc('hour', t1 - interval '1 millisecond'), interval '1 hour') hh group by 1, 2)
  select coin, hh from cov
   where s >= 3300 and hh + interval '1 hour' <= least(now(), (select max(t1) from hl_liq_direct_runs));
with ins as (
  insert into hl_liq (coin, t, long_usd, short_usd, n_long, n_short)
    select d.coin, date_trunc('hour', d.time), coalesce(sum(d.usd) filter (where d.side = 'long'), 0), coalesce(sum(d.usd) filter (where d.side = 'short'), 0),
           count(*) filter (where d.side = 'long'), count(*) filter (where d.side = 'short')
      from hl_liq_direct d join h on h.coin = d.coin and h.hh = date_trunc('hour', d.time)
     where d.time > now() - interval '3 days'
     group by 1, 2
  on conflict (coin, t) do nothing
  returning 1)
select (select count(*) from e) liquidations_segment, (select count(*) from h) heures_couvertes, (select count(*) from ins) heures_ecrites_hl_liq;
commit;
