-- 21/12 (décision A de Ramos, 06:58, contre l'avis du directeur) : allume le mode « porte v1 » du pilote (règles de sélection
-- d'avant le 13/12). Création seule : ne remplace jamais un réglage existant. Le chercheur garde ses verdicts v2.
-- Revenir à la porte v2 : update app_kv set value = '"v2"', updated_at = now() where key = 'porte_mode';
insert into public.app_kv (key, value, updated_at)
values ('porte_mode', '"v1"'::jsonb, now())
on conflict (key) do nothing;
