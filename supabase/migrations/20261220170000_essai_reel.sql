-- 20/12 (décision A de Ramos, 17:01 puis 17:09 ; vote des quatre) : allume l'essai réel à mise minimale des squeeze AAVE
-- #26492 et #29693, arrêt automatique à −3 $ réalisés. Création seule : ne remplace jamais un réglage existant.
-- Couper l'essai : update app_kv set value = value || '{"on": false}' where key = 'essai_reel';
insert into public.app_kv (key, value, updated_at)
values ('essai_reel', jsonb_build_object('on', true, 'plans', jsonb_build_array(26492, 29693), 'plafondUsd', 3,
        'debut', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')), now())
on conflict (key) do nothing;
