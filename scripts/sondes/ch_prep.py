"""C-H étape 0 : fige le commit de Reservoir et la liste (en empreintes) des coffres à exclure.
Sortie GitHub : sha=… ; fichier <out>/coffres.json (empreintes seulement)."""
import json, os, sys, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ch_commun import REPO, get_json, empreinte, jours

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
sha = get_json(REPO)["sha"]
j = jours(sha, "fills_perp/hyperliquid")
print(f"Reservoir {sha[:10]} : fills_perp {len(j)} jours, {j[0]} → {j[-1]}", file=sys.stderr)


def adresses(x, acc):
    if isinstance(x, dict):
        for k, v in x.items():
            if k in ("vaultAddress", "leader") and isinstance(v, str) and v.startswith("0x"): acc.add(v) if k == "vaultAddress" else None
            adresses(v, acc)
    elif isinstance(x, list):
        for v in x: adresses(v, acc)


coffres = set()
try:
    adresses(get_json("https://stats-data.hyperliquid.xyz/Mainnet/vaults", 180), coffres)
except Exception as e:
    print("liste des coffres indisponible :", type(e).__name__, file=sys.stderr)
print(f"coffres connus : {len(coffres)} (exclus par empreinte)", file=sys.stderr)
json.dump(sorted(empreinte(a) for a in coffres), open(os.path.join(out, "coffres.json"), "w"))
open(os.path.join(out, "sha.txt"), "w").write(sha)
print(f"sha={sha}")
