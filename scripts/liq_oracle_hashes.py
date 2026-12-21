"""21/12 (collecteur de liquidations en direct) : derniers hash de liquidations « market » des marchés principaux dans Reservoir
(Hydromancer, CC BY 4.0), pour retrouver le compte qui publie les mises à jour d'oracle (SetGlobalAction). Écrit des HASH de
transactions seulement (aucune adresse). Usage : python -I scripts/liq_oracle_hashes.py <sortie>"""
import io, sys, datetime, urllib.request
import pandas as pd
RAW = "https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/liquidations/liquidations_{}.parquet"
today = datetime.date.today()
months = [today.strftime("%Y-%m"), (today.replace(day=1) - datetime.timedelta(days=1)).strftime("%Y-%m")]
for m in months:
    try:
        raw = urllib.request.urlopen(RAW.format(m), timeout=300).read()
    except Exception as e:
        print(f"{m} : indisponible ({str(e)[:60]})"); continue
    df = pd.read_parquet(io.BytesIO(raw), columns=["tx_hash", "liquidation_method", "timestamp", "coin"])
    df = df[~df.coin.astype(str).str.contains(":")].sort_values("timestamp")
    hs = df[df.liquidation_method == "market"].tx_hash.drop_duplicates().tail(12).tolist()
    # 21/12 (backstop) : aussi les derniers `liquidate` → coffres liquidateurs (defaultLiquidator) et leurs émetteurs
    # (12 derniers + 12 répartis sur le mois : chaque coffre a son émetteur, la sonde du 21/12 en a vu 4 en décembre)
    b = df[df.liquidation_method == "backstop"].tx_hash.drop_duplicates()
    hb = list(dict.fromkeys(b.tail(12).tolist() + b.iloc[::max(1, len(b) // 12)].tolist()))
    if hs:
        open(sys.argv[1], "w").write("\n".join(hs + hb) + "\n")
        print(f"{m} : {len(hs)} hash de liquidations market, {len(hb)} backstop"); sys.exit(0)
print("aucun hash trouvé"); sys.exit(1)
