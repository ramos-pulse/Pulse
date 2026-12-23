"""Chasseur (23/12, séance ponctuelle) : funding.csv (coin,t,rate) pour D-S (S35), fundingHistory public de Hyperliquid (sans clé).
Marchés = union des univers D-S de chaque lundi, calculés par dsUniverse du code S35 sur jours.csv (ds_prep.py, inchangé).
Débit : 1 appel toutes les 3 s au plus (≈ 20/min, bien sous 1 200 de poids/min), attente croissante sur 429.
  python -I funding_ds.py <dossier> <coins séparés par des virgules> <début AAAA-MM-JJ> <fin exclusive AAAA-MM-JJ>"""
import csv, json, sys, time, urllib.request, urllib.error
from datetime import datetime, timezone
d, coins, A, B = sys.argv[1], [c for c in sys.argv[2].split(",") if c], sys.argv[3], sys.argv[4]
ms = lambda s: int(datetime.strptime(s, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp() * 1000)
a, b, H = ms(A), ms(B), 3_600_000
last = [0.0]
def call(coin, start):
    for k in range(8):
        w = 3.0 - (time.time() - last[0])
        if w > 0: time.sleep(w)
        last[0] = time.time()
        try:
            req = urllib.request.Request("https://api.hyperliquid.xyz/info", data=json.dumps({"type": "fundingHistory", "coin": coin, "startTime": start, "endTime": b - 1}).encode(), headers={"content-type": "application/json"})
            return json.load(urllib.request.urlopen(req, timeout=30))
        except urllib.error.HTTPError as e:
            if e.code == 500 and k >= 1: print(f"  {coin} : HTTP 500 deux fois, ignoré (pas un perp ?)"); return None
            print(f"  {coin} : HTTP {e.code}, attente {15 * (k + 1)} s"); time.sleep(15 * (k + 1))
        except Exception as e:
            print(f"  {coin} : {type(e).__name__}, nouvel essai"); time.sleep(10)
    raise SystemExit(f"ERREUR : {coin} injoignable")
meta = json.load(urllib.request.urlopen(urllib.request.Request("https://api.hyperliquid.xyz/info", data=b'{"type":"meta"}', headers={"content-type": "application/json"}), timeout=30))
PERPS = {u["name"] for u in meta["universe"]}
print("hors perps Hyperliquid (aucun funding possible) :", [c for c in coins if c not in PERPS])
coins = [c for c in coins if c in PERPS]
F, calls = {}, 0
for c in coins:
    got, s = {}, a
    while s < b:
        rows = call(c, s); calls += 1
        if not rows: break
        for r in rows:
            t = int(r["time"]) // H * H
            if a <= t < b: got[t] = float(r["fundingRate"])
        nl = int(rows[-1]["time"])
        if nl <= s: break
        s = nl + 1
    F[c] = got
    print(f"{c} : {len(got)} heures de funding, {datetime.fromtimestamp(min(got)/1000, timezone.utc):%Y-%m-%d %H:%M} → {datetime.fromtimestamp(max(got)/1000, timezone.utc):%Y-%m-%d %H:%M}" if got else f"{c} : aucun funding")
with open(f"{d}/funding.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["coin", "t", "rate"])
    for c in coins:
        for t in sorted(F[c]): w.writerow([c, datetime.fromtimestamp(t / 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), repr(F[c][t])])
# couverture : heures où le marché est dans l'univers D-S (lundi → lundi + 7 j), et sur toute sa présence dans jours.csv
import os
for nom in ("univers.json", "univers-perps.json"):
  if not os.path.exists(f"{d}/{nom}"): continue
  U = json.load(open(f"{d}/{nom}"))
  exp = gotn = 0; per = {}
  for mon, uni in U.items():
    m = int(mon)
    for c in uni:
        for h in range(m, min(m + 168 * H, b), H):
            exp += 1; ok = h in F.get(c, {}); gotn += ok
            e, g = per.get(c, (0, 0)); per[c] = (e + 1, g + ok)
  print(f"COUVERTURE {nom} (heures dans l'univers D-S) : {gotn}/{exp} = {100 * gotn / max(exp, 1):.2f} %")
  low = sorted((g / e, c) for c, (e, g) in per.items() if g / e < 0.95)
  print("  marchés sous 95 % :", [(c, f"{100*x:.1f} %") for x, c in low] or "aucun")
print(f"appels fundingHistory : {calls}")
print("exemple :"); print(open(f"{d}/funding.csv").read().splitlines()[:4])
