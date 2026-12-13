# Proposition (13/12) : section « MESURES 8 rejeu des entrées » du diagnostic

**À activer seulement après le go de Ramos.** Rien n'est déployé : diag.yml vit sur la branche `diag-perps`,
et le diagnostic prend le moteur dans `src` = **main**. Il faut donc, dans l'ordre :

1. Le go de Ramos pour faire entrer `engine/rejeu.ts`, `scripts/rejeu-entrees.ts` et `tests/rejeu.test.ts` dans main
   (pipeline habituel, branche `installation/<date>` ; le moteur en marche n'appelle pas ces fichiers : aucun changement du bot).
2. Ajouter les lignes ci-dessous dans `.github/workflows/diag.yml` de `diag-perps`, juste avant `=== MESURES CSV ===`
   (étape « Requêtes », donc dans le fichier chiffré `/tmp/diag.txt`).

Lecture seule : bougies et funding publics d'Hyperliquid (aucune clé, aucun ordre) ; plans du bot 2 lus dans la base et
filtrés par jq aux seuls champs utiles (marché, famille, réglages, unité de temps). Aucun montant, aucune position, aucune adresse.
GitHub Actions a le réseau ; la session du technicien ne l'a pas (api.hyperliquid.xyz refusée le 13/12).

```yaml
          # 13/12 (go de Ramos) : MESURES 8 rejeu des entrées. Lecture seule, sortie chiffrée avec le reste.
          # Plans = stratégies du bot 2 en place + stratégies perps validées sur 30 j (40 au plus) ; champs filtrés par jq.
          echo "=== MESURES 8 rejeu des entrées ==="
          { psql "$URL" -X -At -c "select coalesce(config->'plans','[]'::jsonb) from bot_state where kind='perps'";
            psql "$URL" -X -At -c "select coalesce(json_agg(r),'[]') from (select market, family, params, interval from research where kind='perps' and verdict<>'rejetée' and created_at > now() - interval '30 days' order by created_at desc limit 40) r"; } \
            | jq -cs 'add | [.[] | {asset: (.asset // .market), family, params, interval}]' > /tmp/plans8.json 2>/dev/null || echo '[]' > /tmp/plans8.json
          echo "plans rejoués : $(jq length /tmp/plans8.json)"
          ( cd src && npm install --no-save --no-package-lock @solana/kit@^2.1.0 >/dev/null 2>&1; \
            timeout 600 node --experimental-strip-types --no-warnings scripts/rejeu-entrees.ts --plans /tmp/plans8.json --days 60 ) 2>&1 | cut -c1-300
```

Sortie : une ligne par entrée rejouée (base), `date | actif | famille | côté | R | mfe R | sortie | variante`,
puis le résumé par famille et variante (n, PF, R moyen, somme R, % gagnants), puis l'écart de chaque variante à la base.
Si `/tmp/plans8.json` est vide (`[]`), le script rejoue des plans par défaut (BTC, ETH, SOL × tendance, volume, squeeze, funding).

Ajouter une variante : une entrée dans `VARIANTS` (`engine/rejeu.ts`) — `signal` (nouveau signal), `accept` (filtre)
ou `confirm` (bougies de confirmation) — puis `--variants base,<id>` ; elle est comparée à la base sur les mêmes bougies.

## v2 (13/12, go de Ramos 09:10) : calage sur les trades réels et nouvelles variantes

Branche `proposition/2026-12-13-rejeu-v2` (scripts et `engine/rejeu.ts` seulement : le bot ne change pas). Pour la faire tourner
dans le diagnostic, remplacer le bloc MESURES 8 de `diag.yml` (diag-perps) par celui-ci. Le diagnostic doit prendre `src` sur cette
branche (ou sur main après son installation).

```yaml
          # 13/12 v2 : MESURES 8 rejeu des entrées + calage sur les trades réels des 30 derniers jours. Lecture seule, sortie chiffrée.
          echo "=== MESURES 8 rejeu des entrées ==="
          { psql "$URL" -X -At -c "select coalesce(config->'plans','[]'::jsonb) from bot_state where kind='perps'";
            psql "$URL" -X -At -c "select coalesce(json_agg(r),'[]') from (select market, family, params, interval, coalesce(validated_at, created_at) since from research where kind='perps' and verdict<>'rejetée' and created_at > now() - interval '30 days' order by created_at desc limit 40) r"; } \
            | jq -cs 'add | [.[] | {asset: (.asset // .market), family, params, interval, since}]' > /tmp/plans8.json 2>/dev/null || echo '[]' > /tmp/plans8.json
          psql "$URL" -X -At -c "select coalesce(json_agg(r),'[]') from (select (s->>'ouvert')::bigint t, asset, s->>'famille' family, s->>'sens' side, coalesce((s->>'r_atteint')::numeric, round(((s->>'sortie')::numeric-(s->>'entree')::numeric)*(case s->>'sens' when 'long' then 1 else -1 end)/nullif((s->>'risque')::numeric,0),3)) r, s->>'entree' entree, s->>'risque' risque, case when reason='fermeture_manuelle' then 'main' else 'bot' end qui, reason, s->>'iv' iv from (select *, detail->'sorties' s from trades where bot='perps' and action='close' and created_at > now() - interval '30 days' and detail ? 'sorties') c) r" > /tmp/reels8.json 2>/dev/null || echo '[]' > /tmp/reels8.json
          echo "plans rejoués : $(jq length /tmp/plans8.json 2>/dev/null) ; trades réels : $(jq length /tmp/reels8.json 2>/dev/null)"
          ( cd src && npm install --no-save --no-package-lock @solana/kit@^2.1.0 >/dev/null 2>&1; \
            timeout 900 node --experimental-strip-types --no-warnings scripts/rejeu-entrees.ts --plans /tmp/plans8.json --reels /tmp/reels8.json --days 60 \
              --variants base,nuit,ech1,tp30,tp22,confirm2,tendance4h ) 2>&1 | cut -c1-300
```

Nouvelles sections de la sortie :
- « avant / après la validation du plan » : le même plan avant et après sa date de validation (après = hors échantillon). Un PF
  qui s'effondre après la validation montre des plans choisis sur les mêmes données.
- « calage » : part des trades réels retrouvés dans le rejeu (même actif, famille, sens, à une bougie près), R réel contre R rejeu
  sur ces trades (R au prix de sortie, sans frais, des deux côtés), écart total décomposé en cinq parts (rejeu seul, réels absents,
  prix d'entrée, sorties du bot, fermetures à la main) et cause principale, puis une ligne par trade réel (R seulement, aucun prix).
