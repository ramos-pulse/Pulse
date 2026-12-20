# P-A + C-F (20/12) : bougies 15m sur ~365 jours depuis Hydromancer Reservoir (candles_1m, CC BY 4.0), sans écriture en base.
#   /tmp/v/bin/python -I scripts/reservoir15m.py <cache>   (venv : python3 -I ignore les paquets installés par pip --user)
#   <cache> <sortie> <coins séparés par des virgules>
# Le commit du jeu de données (sha) est fixé au début du run : un essai est rejouable sur les mêmes données. Seul le 15m regroupé
# est gardé en cache (un CSV par marché et par mois) ; chaque jour n'est téléchargé qu'une fois. Regroupement : premier open,
# plus haut, plus bas, dernier close, somme des volumes ; les tranches sans échange sont remplies plus tard (fill15m, TypeScript).
# Données de marché publiques ; aucune adresse lue ni affichée.
import json, os, sys, urllib.request, subprocess
import pandas as pd

REPO = "https://huggingface.co/api/datasets/Hydromancer/hyperliquid-reservoir"
EPOCH = pd.Timestamp(0, tz="UTC")


def bucket15(minute):
    """Début de la tranche 15m, en millisecondes UTC, quelle que soit l'unité de la colonne (µs dans Reservoir, ns, texte).
    20/12 (tour 4, sonde du chasseur) : astype("int64") rendait des µs, donc des secondes après // 10**6 → 38 bougies au lieu de 37 632."""
    ms = (pd.to_datetime(minute, utc=True) - EPOCH) // pd.Timedelta(milliseconds=1)
    return (ms // 900_000 * 900_000).astype("int64")


def main():
    import pyarrow.parquet as pq
    cache, out, coins = sys.argv[1], sys.argv[2], [c for c in sys.argv[3].split(",") if c and c != "XMR" and not c.startswith("#")]
    os.makedirs(cache, exist_ok=True); os.makedirs(os.path.join(out, "candles"), exist_ok=True)
    sha = json.load(urllib.request.urlopen(REPO, timeout=60))["sha"]
    tree = json.load(urllib.request.urlopen(f"{REPO}/tree/{sha}/candles_1m", timeout=120))
    days = sorted(x["path"][-18:-8] for x in tree if x["type"] == "file" and x["path"].endswith(".parquet"))
    mf = os.path.join(cache, "manifest.json")
    man = json.load(open(mf)) if os.path.exists(mf) else {}
    print("Reservoir", sha[:10], ":", len(days), "jours publiés,", days[0] if days else "-", "→", days[-1] if days else "-")
    todo = [d for d in days if any(d not in man.get(c, []) for c in coins)]
    print("jours à télécharger :", len(todo))
    for d in todo:
        f = f"/tmp/c1m_{d}.parquet"
        r = subprocess.run(["curl", "-sfL", "--retry", "4", "-m", "600", "-o", f, f"https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/{sha}/candles_1m/candles_1m_{d}.parquet"])
        if r.returncode != 0: print("jour manquant", d); continue
        need = [c for c in coins if d not in man.get(c, [])]
        t = pq.read_table(f, columns=["minute", "coin", "dex", "asset_class", "open", "high", "low", "close", "volume"], filters=[("coin", "in", need)]).to_pandas(); os.remove(f)
        t = t[(t.dex == "hyperliquid")]
        if t.asset_class.astype(str).str.contains("perp", case=False).any(): t = t[t.asset_class.astype(str).str.contains("perp", case=False)]
        for k in ("open", "high", "low", "close", "volume"): t[k] = t[k].astype(float)
        t["t"] = bucket15(t.minute)
        t = t.sort_values("minute")
        g = t.groupby(["coin", "t"]).agg(o=("open", "first"), h=("high", "max"), l=("low", "min"), c=("close", "last"), v=("volume", "sum")).reset_index()
        for c in need:
            x = g[g.coin == c][["t", "o", "h", "l", "c", "v"]]
            p = os.path.join(cache, f"{c}_{d[:7]}.csv")
            x.to_csv(p, mode="a", header=not os.path.exists(p), index=False)
            man.setdefault(c, []).append(d)
        json.dump(man, open(mf, "w"))
    for c in coins:
        parts = sorted(p for p in os.listdir(cache) if p.startswith(f"{c}_") and p.endswith(".csv"))
        if not parts: print(c, ": aucune bougie Reservoir"); continue
        x = pd.concat([pd.read_csv(os.path.join(cache, p)) for p in parts]).drop_duplicates("t").sort_values("t")
        json.dump(x[["t", "o", "h", "l", "c", "v"]].values.tolist(), open(os.path.join(out, "candles", f"{c}.json"), "w"))
        print(c, ":", len(x), "bougies 15m Reservoir")
    open(os.path.join(out, "sha.txt"), "w").write(sha)


if __name__ == "__main__":
    main()
