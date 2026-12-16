import os, json, subprocess, urllib.request, numpy as np, pandas as pd, pyarrow.parquet as pq
D = "https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/"
TREE = "https://huggingface.co/api/datasets/Hydromancer/hyperliquid-reservoir/tree/main/"
def tree(p): return sorted(x["path"] for x in json.load(urllib.request.urlopen(TREE + p, timeout=120)) if x["type"] == "file" and x["path"].endswith(".parquet"))
FD = [pd.Timestamp(f[-18:-8], tz="UTC") for f in tree("fills_perp/hyperliquid")]
SN = [f[-18:-8] for f in tree("snapshots") if f.startswith("snapshots/positions_")]
C = os.environ["COINS"].split(","); T0 = pd.Timestamp(os.environ.get("T0") or "2026-11-17", tz="UTC")
T1 = pd.Timestamp(os.environ["T1"], tz="UTC") if os.environ.get("T1") else max(FD) + pd.Timedelta(days=1)
print("période reconstruite :", T0.date(), "→", T1.date(), "(exclu) ; photos publiées :", len(SN))
NH = int((T1 - T0) / pd.Timedelta(hours=1))
def dl(p):
    f = "/tmp/" + p.split("/")[-1]
    r = subprocess.run(["curl", "-sfL", "--retry", "4", "-m", "900", "-o", f, D + p])
    return f if r.returncode == 0 else None
d = {c: np.zeros(NH) for c in C}; last = {c: np.full(NH, np.nan) for c in C}; bad = np.zeros(NH, bool)
for day in pd.date_range(T0, T1 - pd.Timedelta(days=1), freq="D"):
    i0 = int((day - T0) / pd.Timedelta(hours=1))
    f = dl(f"fills_perp/hyperliquid/fills_perp_hyperliquid_{day:%Y-%m-%d}.parquet")
    if not f: bad[i0:i0 + 24] = True; print("jour manquant", day.date()); continue
    t = pq.read_table(f, columns=["timestamp", "coin", "side", "size", "start_position", "price"], filters=[("coin", "in", C)]).to_pandas(); os.remove(f)
    for k in ("size", "start_position", "price"): t[k] = t[k].astype(float)
    sg = t["size"].where(t.side.str.lower().str.startswith("b"), -t["size"])
    t["dd"] = ((t.start_position + sg).abs() - t.start_position.abs()) / 2
    t["i"] = ((pd.to_datetime(t.timestamp, utc=True) - T0) // pd.Timedelta(hours=1)).astype(int)
    t = t.sort_values("timestamp")
    for (c, i), g in t.groupby(["coin", "i"]):
        if 0 <= i < NH: d[c][i] += g.dd.sum(); last[c][i] = g.price.iloc[-1]
print("jours manquants :", int(bad.sum() // 24))
snaps = {}
for s in [x for x in SN if T0 <= pd.Timestamp(x, tz="UTC") <= T1]:
    f = dl(f"snapshots/positions_{s}.parquet")
    if not f: print("photo manquante", s); continue
    p = pq.read_table(f, columns=["market", "size"]).to_pandas(); os.remove(f); p["size"] = p["size"].astype(float)
    snaps[pd.Timestamp(s, tz="UTC")] = p[p.market.isin(C)].assign(a=lambda x: x["size"].abs() / 2).groupby("market").a.sum()
ks = sorted(k for k in snaps if T0 <= k <= T1); print("photos :", [str(k.date()) for k in ks])
rows, report = [], []
for c in C:
    cum = np.concatenate([[0.0], np.cumsum(d[c])])     # cum[j] = somme des heures < j  → OI à l'instant T0 + j h
    cb = np.concatenate([[False], np.cumsum(bad) > 0])
    oi = np.full(NH + 1, np.nan); ok = np.zeros(NH + 1, bool); drifts = []
    for n, k in enumerate(ks):
        if c not in snaps[k].index: continue
        j0 = int((k - T0) / pd.Timedelta(hours=1)); j1 = int((ks[n + 1] - T0) / pd.Timedelta(hours=1)) if n + 1 < len(ks) else NH + 1
        seg = snaps[k][c] + cum[j0:j1] - cum[j0]
        good = True
        if n + 1 < len(ks) and c in snaps[ks[n + 1]].index:
            pred = snaps[k][c] + cum[min(j1, NH)] - cum[j0]; rel = pred / snaps[ks[n + 1]][c] - 1
            drifts.append(rel); good = abs(rel) <= 0.02 and not bad[j0:min(j1, NH)].any()
        oi[j0:j1] = seg; ok[j0:j1] = good
        if n == 0:   # avant la 1re photo : à rebours, valable si le 1er mois tient
            oi[:j0] = snaps[k][c] - (cum[j0] - cum[:j0]); ok[:j0] = good and not bad[:j0].any()
    px = pd.Series(np.concatenate([[np.nan], last[c]])).ffill().bfill().values   # prix = dernière exécution avant l'instant
    for j in range(1, NH + 1):
        if ok[j] and oi[j] > 0 and px[j] > 0:
            rows.append((c, (T0 + pd.Timedelta(hours=j)).strftime("%Y-%m-%d %H:%M:%S+00"), oi[j], px[j]))
    report.append(f"{c} : dérive max {max(map(abs, drifts)) * 100 if drifts else float('nan'):.2f} % sur {len(drifts)} mois, heures retenues {int(ok[1:].sum())}")
print("\n".join(report))
pd.DataFrame(rows, columns=["coin", "t", "u", "px"]).to_csv("/tmp/oi.csv", index=False); print("lignes reconstruites :", len(rows))
if os.environ.get("LIQ") == "oui":
    out = []
    for m in pd.period_range(T0.strftime("%Y-%m"), (T1 - pd.Timedelta(days=1)).strftime("%Y-%m"), freq="M"):
        f = dl(f"liquidations/liquidations_{m}.parquet")
        if not f: print("liquidations manquantes", m); continue
        L = pq.read_table(f, columns=["timestamp", "coin", "dex", "direction", "price", "size"]).to_pandas(); os.remove(f)
        L = L[L.dex == "hyperliquid"]; L["usd"] = L.price.astype(float) * L["size"].astype(float)
        L["t"] = pd.to_datetime(L.timestamp, utc=True).dt.floor("h"); L["lg"] = L.direction.str.endswith("Long")
        g = L.groupby(["coin", "t"]).apply(lambda x: pd.Series({"long_usd": x.usd[x.lg].sum(), "short_usd": x.usd[~x.lg].sum(), "n_long": int(x.lg.sum()), "n_short": int((~x.lg).sum())}), include_groups=False)
        out.append(g.reset_index())
    Q = pd.concat(out); Q["t"] = Q.t.dt.strftime("%Y-%m-%d %H:%M:%S+00"); Q[["n_long", "n_short"]] = Q[["n_long", "n_short"]].round().astype(int);  # 15/12 : entiers (sinon « 6.0 » refusé par n_long int)
    Q.to_csv("/tmp/liq.csv", index=False); print("heures de liquidations :", len(Q))