import json, urllib.request, subprocess, pyarrow.parquet as pq
R = "https://huggingface.co/api/datasets/Hydromancer/hyperliquid-reservoir"
sha = json.load(urllib.request.urlopen(R, timeout=60))["sha"]
tree = json.load(urllib.request.urlopen(f"{R}/tree/{sha}/candles_1m", timeout=120))
files = [x["path"] for x in tree if x["type"] == "file"]
dirs = [x["path"] for x in tree if x["type"] != "file"]
print("sha", sha[:10], "| fichiers", len(files), "| dossiers", len(dirs), "| premier", files[:1], "| dernier", files[-1:])
f = files[-1]
subprocess.run(["curl", "-sfL", "-o", "/tmp/x.parquet", f"https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/{sha}/{f}"], check=True)
t = pq.read_table("/tmp/x.parquet"); print(t.schema)
d = t.to_pandas(); print("lignes", len(d))
for k in ("dex", "asset_class"):
    if k in d: print(k, d[k].astype(str).value_counts().head(8).to_dict())
print("minute", d["minute"].dtype, d["minute"].iloc[0])
print(d[d.coin == "BTC"].head(3).to_string())
