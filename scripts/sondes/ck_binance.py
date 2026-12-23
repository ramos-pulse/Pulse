"""C-K (23/12, séance ponctuelle voulue par Ramos) : FAISABILITÉ de l'historique Binance, gratuit et sans clé.
Aucun calcul d'écart, aucun verdict : on compte, on date, on montre 3 lignes. Aucune base, aucun secret."""
import csv, io, json, re, sys, time, urllib.request, zipfile

UA = {"User-Agent": "pulse-sonde"}
S3 = "https://s3-ap-northeast-1.amazonaws.com/data.binance.vision"
DL = "https://data.binance.vision/"


def get(url, data=None, timeout=60):
    r = urllib.request.Request(url, data=data, headers={**UA, **({"Content-Type": "application/json"} if data else {})})
    with urllib.request.urlopen(r, timeout=timeout) as f:
        return f.status, f.read()


def statut(url):
    try:
        return get(url)[0]
    except urllib.error.HTTPError as e:
        return e.code
    except Exception as e:
        return type(e).__name__


def lister(prefix, delim=True):
    out, marker = [], ""
    while True:
        u = f"{S3}?prefix={prefix}" + ("&delimiter=/" if delim else "") + (f"&marker={marker}" if marker else "")
        x = get(u)[1].decode()
        keys = re.findall(r"<Prefix>([^<]+)</Prefix>", x)[1:] if delim else re.findall(r"<Key>([^<]+)</Key>", x)
        out += keys
        if "<IsTruncated>true</IsTruncated>" not in x: return out
        marker = re.findall(r"<NextMarker>([^<]+)</NextMarker>", x)[-1] if "<NextMarker>" in x else (keys[-1] if keys else "")


print("Accès depuis GitHub Actions (USA) :")
for nom, u in [("api.binance.com klines", "https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=2"),
               ("fapi.binance.com klines", "https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=2"),
               ("data-api.binance.vision klines (spot)", "https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=2"),
               ("data.binance.vision (archive)", DL + "data/futures/um/monthly/klines/BTCUSDT/1h/BTCUSDT-1h-2025-11.zip.CHECKSUM")]:
    print(f"   {nom} : {statut(u)}")
hl = json.loads(get("https://api.hyperliquid.xyz/info", json.dumps({"type": "meta"}).encode())[1])["universe"]
hl = [u["name"] for u in hl if not u.get("isDelisted")]
syms = {p.rstrip("/").split("/")[-1] for p in lister("data/futures/um/monthly/klines/")}
spot = {p.rstrip("/").split("/")[-1] for p in lister("data/spot/monthly/klines/")}


def bn(c):
    return ("1000" + c[1:] if c.startswith("k") else c) + "USDT"


com = [c for c in hl if bn(c) in syms]
print(f"Hyperliquid : {len(hl)} marchés actifs ; Binance perps USDT-M (archive) : {len(syms)} symboles ; en commun : {len(com)} ; en spot seulement : {sum(bn(c) in spot and bn(c) not in syms for c in hl)}")
print("   exemples en commun :", com[:15])
prof = {}
for c in com:
    ks = [k for k in lister(f"data/futures/um/monthly/klines/{bn(c)}/1h/", delim=False) if k.endswith(".zip")]
    if ks: prof[c] = (ks[0][-11:-4], ks[-1][-11:-4], len(ks))
    time.sleep(0.05)
d = sorted(v[0] for v in prof.values())
print(f"   profondeur 1 h (mensuel) : {len(prof)} marchés ; début le plus ancien {d[0] if d else '-'} ; dernier mois publié {max(v[1] for v in prof.values()) if prof else '-'}")
print(f"   marchés en commun avec 1 h depuis ≤ 2025-11 (couvre Reservoir) : {sum(v[0] <= '2025-11' for v in prof.values())}")
print("   BTC, ETH, SOL :", {c: prof.get(c) for c in ("BTC", "ETH", "SOL")})
z = zipfile.ZipFile(io.BytesIO(get(DL + "data/futures/um/monthly/klines/BTCUSDT/1h/BTCUSDT-1h-2025-11.zip")[1]))
rows = list(csv.reader(io.TextIOWrapper(z.open(z.namelist()[0]))))
print(f"BTCUSDT 1h 2025-11 : {len(rows)} lignes ; colonnes : {rows[0] if not rows[0][0].isdigit() else 'sans en-tête'}")
for r in rows[1:4]: print("   ", r[:7])
dj = [k for k in lister("data/futures/um/daily/klines/BTCUSDT/1h/", delim=False) if k.endswith(".zip")]
print(f"Fichiers quotidiens BTCUSDT 1h : dernier {dj[-1][-14:-4] if dj else '-'} (latence de mise en ligne)")
mk = [k for k in lister("data/futures/um/monthly/markPriceKlines/BTCUSDT/1h/", delim=False) if k.endswith(".zip")]
print(f"markPriceKlines BTCUSDT 1h : {len(mk)} mois, {mk[0][-11:-4] if mk else '-'} → {mk[-1][-11:-4] if mk else '-'}")
c = json.loads(get("https://api.hyperliquid.xyz/info", json.dumps({"type": "candleSnapshot", "req": {"coin": "BTC", "interval": "1h",
                "startTime": int(time.time() * 1000 - 3 * 3600e3)}}).encode())[1])
print("Convention HL candleSnapshot 1 h (t = ouverture, ms) :", [(k["t"], k["c"]) for k in c[-2:]])
