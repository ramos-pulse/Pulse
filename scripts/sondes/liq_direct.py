"""Sonde (20/12) : peut-on voir les liquidations Hyperliquid EN DIRECT, gratuitement et sans clé ?
Hypothèse : dans le flux public des trades, les exécutions générées par le moteur (liquidations) ont un hash tout à zéro.
Preuve : chaque trade à hash nul est contrôlé dans les exécutions publiques des deux comptes (userFillsByTime),
où le champ `liquidation` fait foi. Aucune clé, aucun secret. N'affiche aucune adresse (dépôt public)."""
import asyncio, json, time, sys, urllib.request, collections
import websockets

API = "https://api.hyperliquid.xyz/info"
ZERO = "0x" + "0" * 64
DUREE = int(sys.argv[1]) if len(sys.argv) > 1 else 1200

def info(body):
    req = urllib.request.Request(API, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=20))

def top_coins(n=60):
    meta, ctx = info({"type": "metaAndAssetCtxs"})
    rows = [(u["name"], float(c["openInterest"]) * float(c["markPx"] or 0)) for u, c in zip(meta["universe"], ctx) if not u.get("isDelisted")]
    return [r[0] for r in sorted(rows, key=lambda r: -r[1])[:n]]

async def ecoute(coins, duree):
    trades = []
    async with websockets.connect("wss://api.hyperliquid.xyz/ws", max_size=2**24) as ws:
        for c in coins:
            await ws.send(json.dumps({"method": "subscribe", "subscription": {"type": "trades", "coin": c}}))
        fin = time.time() + duree
        while time.time() < fin:
            try:
                m = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
            except asyncio.TimeoutError:
                await ws.send(json.dumps({"method": "ping"})); continue
            if m.get("channel") == "trades":
                trades.extend(m["data"])
    return trades

def main():
    coins = top_coins()
    print(f"marchés écoutés : {len(coins)} ; durée : {DUREE} s")
    t0 = int(time.time() * 1000)
    trades = asyncio.run(ecoute(coins, DUREE))
    zero = [t for t in trades if t.get("hash") == ZERO]
    print(f"trades reçus : {len(trades)} ; à hash nul : {len(zero)} ; champs : {sorted(trades[0].keys()) if trades else '-'}")
    # contrôle : exécutions publiques de chaque compte présent dans un trade à hash nul
    users = collections.Counter(u for t in zero for u in t.get("users", []))
    fills = {}
    for i, u in enumerate(list(users)[:60]):
        try:
            fills[u] = info({"type": "userFillsByTime", "user": u, "startTime": t0 - 60_000, "endTime": int(time.time() * 1000)})
        except Exception as e:
            print("lecture refusée :", str(e)[:80])
        time.sleep(1.5)
    by_tid = {}
    for u, fs in fills.items():
        for f in fs:
            by_tid.setdefault(f["tid"], []).append(f)
    zl = zn = 0; exemples = []
    for t in zero:
        fs = by_tid.get(t["tid"], [])
        liq = [f for f in fs if f.get("liquidation")]
        if liq:
            zl += 1
            if len(exemples) < 3:
                l = liq[0]["liquidation"]
                exemples.append({"coin": t["coin"], "px": t["px"], "sz": t["sz"], "time": t["time"], "method": l.get("method"), "markPx": l.get("markPx")})
        elif fs:
            zn += 1
    # sens inverse : liquidations vues dans les exécutions des comptes contrôlés, avec un hash NON nul ?
    liq_fills = [f for fs in fills.values() for f in fs if f.get("liquidation")]
    liq_nonzero = [f for f in liq_fills if f.get("hash") != ZERO]
    print(f"trades à hash nul contrôlés : {zl + zn} ; liquidation confirmée : {zl} ; autre chose : {zn} ; sans exécution retrouvée : {len(zero) - zl - zn}")
    print(f"exécutions de liquidation chez les comptes contrôlés : {len(liq_fills)} ; dont hash non nul : {len(liq_nonzero)}")
    print("méthodes :", dict(collections.Counter(f['liquidation'].get('method') for f in liq_fills)))
    print("marchés :", dict(collections.Counter(t['coin'] for t in zero).most_common(10)))
    print("exemples :", json.dumps(exemples, ensure_ascii=False))
    print("unités : px en dollars, sz en pièces, time en ms UTC (heure d'exécution)")

main()
