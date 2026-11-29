-- 29/11 : XRP1000 (bot 1, 28/11). Achat 2,00 $ à 21 h 01 UTC, vente réelle 1,90 $ à 22 h 20 UTC : résultat réel ≈ −0,10 $.
-- Trois fausses « effondrement » (21 h 36, 21 h 39, 21 h 53) avaient été inscrites sans rien vendre (bug du seuil de 1,5 $),
-- et la vente finale avait un coût de départ faux. On retire les fausses lignes et on corrige la vraie.
delete from public.trades
where bot = 'spot' and symbol = 'XRP1000' and reason = 'effondrement'
  and created_at between '2026-11-28 21:30:00+00' and '2026-11-28 22:00:00+00';
update public.trades
set pnl_usd = round((amount_usd - 2.0)::numeric, 6),
    detail = coalesce(detail, '{}'::jsonb) || jsonb_build_object('correction', 'résultat recalculé sur la mise réelle de 2,00 $ (29/11)')
where bot = 'spot' and symbol = 'XRP1000' and reason = 'prise_totale'
  and created_at between '2026-11-28 22:15:00+00' and '2026-11-28 22:25:00+00';
