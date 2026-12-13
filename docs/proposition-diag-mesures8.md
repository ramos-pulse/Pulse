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
