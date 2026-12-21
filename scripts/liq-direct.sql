-- 21/12 (collecteur de liquidations en direct, technicien, proposition) : écriture d'UN segment, lancée dans le dossier du segment
-- (events.csv + run.json) par .github/workflows/liq-direct.yml :  psql "$URL" -X -q -v run="$(cat run.json)" -f scripts/liq-direct.sql
-- Insertions seulement (on conflict do nothing) : rien d'existant n'est modifié ni supprimé. Journal : des comptes, aucun montant.
\set ON_ERROR_STOP 1
\pset footer off
begin;
create temp table e (coin text, tid bigint, time timestamptz, side text, px double precision, sz double precision, usd double precision, method text) on commit drop;
\copy e from 'events.csv' with (format csv, header true)
create temp table r on commit drop as select :'run'::jsonb j;
insert into hl_liq_direct_runs (t0, t1, ok, why, coins, trades, liq, oracle, oracle_gap_s, down_s, reconnects, checks, confirmed, side_ok, backstop, vaults, backstop_ok)
  select (j->>'t0')::timestamptz, (j->>'t1')::timestamptz, (j->>'ok')::boolean, j->>'why', array(select jsonb_array_elements_text(j->'coins')),
         (j->>'trades')::int, (j->>'liq')::int, (j->>'oracle')::int, (j->>'oracle_gap_s')::float8, (j->>'down_s')::float8,
         (j->>'reconnects')::int, (j->>'checks')::int, (j->>'confirmed')::int, (j->>'side_ok')::int,
         (j->>'backstop')::int, (j->>'vaults')::int, (j->>'backstop_ok')::boolean
  from r
on conflict (t0) do nothing;
-- 21/12 (backstop) : method = market (trade au hash d'oracle) ou backstop (reprise par un coffre liquidateur)
insert into hl_liq_direct (coin, tid, time, side, px, sz, usd, method)
  select coin, tid, time, side, px, sz, usd, coalesce(method, 'market') from e
  where side in ('long', 'short') and px > 0 and sz > 0 and coalesce(method, 'market') in ('market', 'backstop')
on conflict (coin, tid) do nothing;
-- 21/12 (vote du chasseur et du directeur) : PAS de copie dans hl_liq. hl_liq reste l'historique complet de Reservoir (avec le
-- backstop) ; le direct se lit dans hl_liq_direct.
select (select count(*) from e) liquidations_segment, (select count(*) from e where method = 'backstop') dont_backstop;
commit;
