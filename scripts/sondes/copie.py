"""Sonde copie/flux (22/12, brainstorming, accord de Ramos). Vérifie, sans clé ni base :
1. le schéma de Reservoir fills_perp (adresse, côté preneur, identifiant de trade) ;
2. fills_perp contre l'API publique userFillsByTime sur 3 comptes et 1 jour (nombre, prix, taille, côté) ;
3. le flux acheteurs/vendeurs : part preneur, déséquilibre horaire BTC ;
4. ce que recentTrades garde (nombre, durée couverte, recouvrement entre deux appels) ;
5. clearinghouseState, portfolio (profondeur), leaderboard (accès depuis GitHub).
Aucune adresse affichée (masquées et jamais imprimées)."""
import json, os, sys, time, subprocess, collections, urllib.request, urllib.error
import pandas as pd, pyarrow.parquet as pq
API = "https://api.hyperliquid.xyz/info"
D = "https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/"
NC = collections.Counter()
def post(body):
    NC[body["type"]] += 1
    for k in range(3):
        try:
            r = urllib.request.Request(API, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
            return json.load(urllib.request.urlopen(r, timeout=30))
        except Exception:
            if k == 2: raise
            time.sleep(5)
DAY = os.environ.get("DAY", "2026-12-13")
f = "/tmp/fp.parquet"
subprocess.run(["curl", "-sfL", "--retry", "4", "-m", "900", "-o", f, D + f"fills_perp/hyperliquid/fills_perp_hyperliquid_{DAY}.parquet"], check=True)
sch = pq.read_schema(f)
print("1. colonnes fills_perp :", [(n, str(sch.field(n).type)) for n in sch.names])
t = pq.read_table(f).to_pandas(); os.remove(f)
print(f"   lignes du {DAY} : {len(t)} ; marchés : {t.coin.nunique() if 'coin' in t else '?'}")
ucol = next((c for c in ("user", "address", "user_address", "account", "wallet") if c in t.columns), None)
tcol = next((c for c in ("crossed", "is_taker", "taker", "liquidity") if c in t.columns), None)
icol = next((c for c in ("tid", "trade_id") if c in t.columns), None)
print(f"   colonne adresse : {ucol} ; colonne preneur : {tcol} ; identifiant : {icol}")
if ucol:
    for a in t[ucol].dropna().unique()[:0]: pass
    t["ms"] = pd.to_datetime(t.timestamp, utc=True).astype("int64") // 10**6
    n = t.groupby(ucol).size()
    pick = n[(n >= 30) & (n <= 400)].sample(3, random_state=1).index.tolist()
    for a in pick: print(f"::add-mask::{a}")
    d0 = int(pd.Timestamp(DAY, tz="UTC").timestamp() * 1000); d1 = d0 + 86_400_000
    for k, a in enumerate(pick):
        r = t[t[ucol] == a]
        api = post({"type": "userFillsByTime", "user": a, "startTime": d0, "endTime": d1 - 1}); time.sleep(1)
        api = [x for x in api if "@" not in x["coin"] and ":" not in x["coin"]]
        A = {x["tid"]: x for x in api}
        ok = 0; same = 0
        for _, x in r.iterrows():
            y = A.get(int(x[icol])) if icol else None
            if y is None: continue
            ok += 1
            sd = str(x.side).lower()[:1] in ("b",) and y["side"] == "B" or str(x.side).lower()[:1] in ("a", "s") and y["side"] == "A"
            tk = True if not tcol else bool(x[tcol]) == bool(y["crossed"])
            if abs(float(x.price) / float(y["px"]) - 1) < 1e-9 and abs(float(x["size"]) - float(y["sz"])) < 1e-9 and sd and tk: same += 1
        print(f"2. compte {k + 1} : Reservoir {len(r)} exécutions, API {len(api)} ; trouvées par identifiant {ok} ; identiques (prix, taille, côté, preneur) {same}")
if tcol:
    b = t[(t.coin == "BTC") & (t[tcol].astype(bool))].copy()
    print(f"3. BTC : exécutions {int((t.coin == 'BTC').sum())}, dont preneur {len(b)} ({len(b) / max(1, (t.coin == 'BTC').sum()):.1%}) — attendu ≈ 50 % si chaque trade a 2 lignes")
    b["usd"] = b.price.astype(float) * b["size"].astype(float)
    b["sg"] = b.side.astype(str).str.lower().str[0].map({"b": 1, "a": -1, "s": -1}).fillna(0)
    b["h"] = pd.to_datetime(b.timestamp, utc=True).dt.floor("h")
    h = b.groupby("h").apply(lambda g: (g.usd * g.sg).sum() / g.usd.sum())
    print("   déséquilibre preneur horaire BTC (achat − vente) / total, 6 premières heures :", [round(x, 2) for x in h.head(6)])
for c in ("BTC", "ETH", "AAVE"):
    r1 = post({"type": "recentTrades", "coin": c}); time.sleep(20); r2 = post({"type": "recentTrades", "coin": c})
    span = (max(x["time"] for x in r1) - min(x["time"] for x in r1)) / 1000 if r1 else 0
    ov = len({x["tid"] for x in r1} & {x["tid"] for x in r2})
    print(f"4. recentTrades {c} : {len(r1)} trades couvrant {span:.0f} s ; recouvrement après 20 s : {ov} ; champs {sorted(r1[0].keys()) if r1 else []}")
if ucol:
    a = pick[0]
    cs = post({"type": "clearinghouseState", "user": a})
    print("5. clearinghouseState : champs", sorted(cs.keys()))
    pf = post({"type": "portfolio", "user": a})
    for name, v in pf:
        h = v.get("accountValueHistory", [])
        if h: print(f"   portfolio {name} : {len(h)} points, du {pd.to_datetime(h[0][0], unit='ms').date()} au {pd.to_datetime(h[-1][0], unit='ms').date()}")
for u in ("https://stats-data.hyperliquid.xyz/Mainnet/leaderboard",):
    try:
        x = urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"}), timeout=60)
        j = json.load(x); rows = j.get("leaderboardRows", j)
        print(f"6. leaderboard : HTTP {x.status}, {len(rows)} lignes ; champs {sorted(rows[0].keys()) if rows else []}")
    except Exception as e:
        print("6. leaderboard : refusé ->", str(e)[:80])

# 7. BlockLiquidity (data.blockliquidity.xyz) : liquidations sans clé ? Un appel, aucun contournement si refus.
BL = "https://data.blockliquidity.xyz/v1/liquidation/token/{}/event?limit={}&start_timestamp={}&end_timestamp={}"
def bl(c, lim, s, e):
    try:
        x = urllib.request.urlopen(urllib.request.Request(BL.format(c, lim, s, e), headers={"User-Agent": "pulse-sonde"}), timeout=60)
        return x.status, json.load(x).get("data", [])
    except urllib.error.HTTPError as er: return er.code, []
    except Exception as er: return str(er)[:60], []
d0 = int(pd.Timestamp(DAY, tz="UTC").timestamp() * 1000); d1 = d0 + 86_400_000
st, rows = bl("BTC", 5, 0, int(time.time() * 1000))
print(f"7. BlockLiquidity sans clé : statut {st} ; lignes {len(rows)} ; champs {sorted(rows[0].keys()) if rows else []}")
if rows:
    print("   dernières (UTC) :", [str(pd.to_datetime(r["timestamp"], unit="ms" if r["timestamp"] > 1e11 else "s"))[:19] for r in rows][:5], "méthodes", [r.get("method") for r in rows])
    subprocess.run(["curl", "-sfL", "--retry", "4", "-m", "600", "-o", "/tmp/lq.parquet", D + "liquidations/liquidations_" + DAY[:7] + ".parquet"], check=True)
    q = pd.read_parquet("/tmp/lq.parquet", columns=["coin", "timestamp", "trade_id", "liquidation_method", "price", "size"])
    q["ms"] = pd.to_datetime(q.timestamp, utc=True).astype("int64") // 10**6
    for c in ("BTC", "ETH", "HYPE", "AAVE"):
        r = q[(q.coin == c) & (q.ms >= d0) & (q.ms < d1)]
        st, b = bl(c, 10000, d0, d1 - 1); time.sleep(1)
        T = {int(x["tid"]) for x in b}; R = set(r.trade_id.astype("int64"))
        print(f"   {c} le {DAY} : Reservoir {len(R)} lignes ; BlockLiquidity {len(T)} (statut {st}) ; communes {len(R & T)} ; seulement BL {len(T - R)}")
    st, old = bl("BTC", 1, 0, int(pd.Timestamp("2025-01-01", tz="UTC").timestamp() * 1000))
    st2, first = bl("BTC", 10000, 0, int(pd.Timestamp("2025-08-01", tz="UTC").timestamp() * 1000))
    print(f"   profondeur : avant 2025 {len(old)} ligne(s) ; avant le 01/08/2025 {len(first)} ligne(s)" + (f", la plus ancienne {str(pd.to_datetime(min(x['timestamp'] for x in first), unit='ms' if first[0]['timestamp'] > 1e11 else 's'))[:10]}" if first else ""))

# 8. Carnet et funding prédit (direct) : forme et coût
try:
    b = post({"type": "l2Book", "coin": "BTC"}); lv = b.get("levels", [[], []])
    print(f"8. l2Book BTC : niveaux {len(lv[0])}/{len(lv[1])} ; champs d'un niveau {sorted(lv[0][0].keys()) if lv[0] else []}")
    pf = post({"type": "predictedFundings"})
    ven = collections.Counter(v[0] for _, vs in pf for v in vs)
    ex = next((vs for c, vs in pf if c == "BTC"), [])
    print(f"   predictedFundings : {len(pf)} marchés ; plateformes {dict(ven)} ; BTC {ex}")
    subprocess.run(["curl", "-sfL", "--retry", "4", "-m", "900", "-o", "/tmp/ob.parquet", D + f"orderbooks_perps/orderbooks_perps_{DAY}.parquet"])
    if os.path.exists("/tmp/ob.parquet"):
        sc = pq.read_schema("/tmp/ob.parquet"); print("   Reservoir orderbooks_perps colonnes :", sc.names[:12])
    else: print("   orderbooks_perps : chemin à confirmer (fichier du jour introuvable)")
except Exception as er: print("8. erreur", str(er)[:80])
print("coût : appels", dict(NC))
