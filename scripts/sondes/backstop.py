"""Sonde 21/12 (séance ponctuelle, backstop) : voir en direct, gratuitement et sans clé, les liquidations reprises par le
coffre liquidateur (méthode « backstop », transaction `liquidate`). Vérité : Reservoir (liquidations_2026-12, CC BY 4.0).
1. Colonnes et lignes backstop de Reservoir ; txDetails de quelques tx_hash backstop (type d'action, émetteur).
2. Compte qui reçoit les positions (coffre liquidateur) : contrepartie la plus fréquente, ou émetteur de `liquidate`.
3. API publique userFillsByTime de ce compte sur décembre : rappel par trade_id, signes distinctifs, sens.
4. Explorateur userDetails de l'émetteur : les `liquidate` y sont-ils listés (même astuce que l'oracle) ?
Aucune adresse affichée (seulement des comptes et des égalités)."""
import json, io, time, urllib.request, collections
import pandas as pd
API = "https://api.hyperliquid.xyz/info"; EXP = "https://rpc.hyperliquid.xyz/explorer"
def post(url, body):
    r = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=30))
df = pd.read_parquet(io.BytesIO(urllib.request.urlopen("https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/liquidations/liquidations_2026-12.parquet", timeout=300).read()))
print("1. colonnes :", list(df.columns))
ucols = [c for c in df.columns if any(k in c.lower() for k in ("user", "address", "liquidator", "counterparty", "vault"))]
df = df[~df.coin.astype(str).str.contains(":")]
bs = df[df.liquidation_method == "backstop"].copy()
ts = pd.to_datetime(bs.timestamp, unit="ms", utc=True) if pd.api.types.is_numeric_dtype(bs.timestamp) else pd.to_datetime(bs.timestamp, utc=True)
bs["t"] = ts
print(f"   backstop (marchés principaux) : {len(bs)} lignes, {bs.tx_hash.nunique()} tx, du {bs.t.min()} au {bs.t.max()} ; market : {(df.liquidation_method == 'market').sum()}")
for c in df.columns:
    if c in ucols or c in ("tx_hash",): continue
    if df[c].dtype == object and df[c].nunique() < 12: print(f"   {c} (backstop) :", bs[c].value_counts().to_dict())
for c in ucols: print(f"   {c} : {bs[c].nunique()} valeurs distinctes en backstop ; la plus fréquente couvre {bs[c].value_counts(normalize=True).iloc[0]:.0%}")
# 2. émetteur des liquidate et contrepartie
send, acts, ex = collections.Counter(), collections.Counter(), None
for h in bs.sort_values("t").tx_hash.drop_duplicates().tail(10):
    try:
        tx = post(EXP, {"type": "txDetails", "hash": h}).get("tx", {})
        a = tx.get("action") or {}; acts[a.get("type")] += 1; send[tx.get("user")] += 1
        if ex is None: ex = {k: (type(v).__name__) for k, v in a.items()}
    except Exception as e: print("   txDetails :", str(e)[:80])
    time.sleep(1.2)
print("2. txDetails backstop : actions", dict(acts), "; émetteurs distincts", len(send), "; champs de l'action :", ex)
cands = {}
if send: cands["emetteur"] = send.most_common(1)[0][0]
for c in ucols:
    v = bs[c].value_counts()
    if len(v) and v.iloc[0] / len(bs) > 0.5: cands[c] = v.index[0]
print("   candidats coffre :", list(cands), "; émetteur = contrepartie ?", {k: v == cands.get("emetteur") for k, v in cands.items()})
# 3. exécutions publiques du coffre
tids = set(bs.trade_id.astype("int64")) if "trade_id" in bs.columns else set()
side_col = next((c for c in bs.columns if "side" in c.lower()), None)
for name, V in cands.items():
    if name == "emetteur" and len(cands) > 1 and V in [v for k, v in cands.items() if k != "emetteur"]: continue
    fills, start, end = [], int(pd.Timestamp("2026-12-01", tz="UTC").timestamp() * 1000), int(pd.Timestamp("2026-12-15", tz="UTC").timestamp() * 1000)
    calls = 0
    while start < end and calls < 40:
        try: f = post(API, {"type": "userFillsByTime", "user": V, "startTime": start, "endTime": end, "aggregateByTime": False})
        except Exception as e: print("   userFillsByTime :", str(e)[:80]); break
        calls += 1
        if not f: break
        fills += f; nxt = max(x["time"] for x in f) + 1
        if nxt <= start or len(f) < 2000: break
        start = nxt; time.sleep(1.5)
    print(f"3. [{name}] exécutions publiques 01→14/12 : {len(fills)} en {calls} appels", (f"; du {pd.to_datetime(min(x['time'] for x in fills), unit='ms')} au {pd.to_datetime(max(x['time'] for x in fills), unit='ms')}" if fills else ""))
    if not fills: continue
    print("   champs :", sorted(fills[0].keys()))
    span0, span1 = min(x["time"] for x in fills), max(x["time"] for x in fills)
    tb = bs[(bs.t.astype("int64") // 10**6 >= span0) & (bs.t.astype("int64") // 10**6 <= span1)]
    seen = {x["tid"]: x for x in fills}
    hit = [t for t in tb.trade_id.astype("int64") if t in seen]
    print(f"   rappel backstop (trade_id) sur la période couverte : {len(set(hit))}/{tb.trade_id.nunique()} ; en $ {tb[tb.trade_id.astype('int64').isin(seen)].eval('px*sz' if 'px' in tb else 'price*size').abs().sum() / max(1e-9, tb.eval('px*sz' if 'px' in tb else 'price*size').abs().sum()):.1%}")
    hs = set(bs.tx_hash)
    tab = collections.Counter()
    for x in fills:
        m = x["tid"] in tids
        tab[(m, bool(x.get("liquidation")), x.get("crossed"), x.get("dir"), x.get("hash") in hs)] += 1
    print("   (backstop?, champ liquidation, crossed, dir, hash backstop) → n :")
    for k, n in tab.most_common(14): print("     ", k, n)
    if hit and side_col:
        r = bs.set_index(bs.trade_id.astype("int64"))
        agree = collections.Counter((seen[t]["side"], r.loc[t, side_col] if not isinstance(r.loc[t, side_col], pd.Series) else r.loc[t, side_col].iloc[0]) for t in set(hit))
        print(f"   sens coffre × {side_col} Reservoir :", dict(agree))
    ex = next((seen[t] for t in hit), None)
    if ex: print("   exemple apparié (sans adresse) :", {k: v for k, v in ex.items() if k not in ("liquidation",)}, "| liquidation :", {k: (v if k != "liquidatedUser" else "…") for k, v in (ex.get("liquidation") or {}).items()})
    try:
        last = post(API, {"type": "userFills", "user": V})
        print(f"   userFills (récents) : {len(last)}, le plus récent il y a {(time.time() * 1000 - max(x['time'] for x in last)) / 60000:.0f} min, avec champ liquidation : {sum(1 for x in last if x.get('liquidation'))}")
    except Exception as e: print("   userFills :", str(e)[:80])
# 4. explorateur : transactions de l'émetteur
if "emetteur" in cands:
    try:
        r = post(EXP, {"type": "userDetails", "user": cands["emetteur"]}); txs = r.get("txs", r if isinstance(r, list) else [])
        tt = [t["time"] for t in txs] or [0]
        print(f"4. userDetails émetteur : {len(txs)} tx sur {(max(tt) - min(tt)) / 3.6e6:.1f} h, actions :", dict(collections.Counter((t.get('action') or {}).get('type') for t in txs)))
    except Exception as e: print("4. userDetails :", str(e)[:80])
print("unités : $ = prix × taille ; heures UTC")
