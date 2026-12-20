# Info: (20261220 - Luphia) 只嵌入 borg-testnet 的 rpc-filter。此服務只能讀取公開創世檔，不能掛載出塊節點的資料卷。
import hashlib
import hmac
import http.client
import json
import re
import select
import socket
import threading
import time

ORIGINS = {"production": "a1txikal.caloud.tw", "staging": "lmgebfuy56gh.caloud.tw"}
SLOTS = {env: threading.Lock() for env in ORIGINS}
NEXT_CHECK = dict.fromkeys(ORIGINS, 0)
PROTOCOL = "borgchain-p2p"


def genesis(handler):
    try:
        with open("/join/genesis.json", "rb") as file:
            raw = file.read(1048577)
        doc = json.loads(raw)
        if len(raw) > 1048576 or doc["config"]["chainId"] != 28222 or not doc["alloc"]:
            raise ValueError()
        if set(doc) - {"alloc", "config", "dev", "devTeeRoot", "devValidators", "extraData", "timestamp"}:
            raise ValueError()
        if any(set(v) - {"blsPubkey", "feeRecipient", "name", "owner", "proofOfPossession", "stakeNanite"}
               for v in doc["devValidators"]):
            raise ValueError()
    except (OSError, ValueError, TypeError, KeyError):
        return handler.reply(503, {"error": "genesis unavailable"})
    return handler.reply(200, raw)


def confirmed(env, nonce):
    # Info: (20261220 - Luphia) 只向固定的 HTTPS 網域查詢短效摘要，不轉送憑證、不接受重新導向。
    conn = http.client.HTTPSConnection(ORIGINS[env], timeout=4)
    try:
        conn.request("GET", "/api/rpc/peer", headers={"Cache-Control": "no-store"})
        res = conn.getresponse()
        if res.status != 200:
            return False
        proof = json.loads(res.read(512))["proof"]
        return hmac.compare_digest(hashlib.sha256(nonce.encode()).hexdigest(), proof)
    except (OSError, http.client.HTTPException, ValueError, TypeError, KeyError):
        return False
    finally:
        conn.close()


def join(handler):
    handler.close_connection = True
    headers = handler.headers
    env = headers.get("X-CAFECA-Env")
    token = re.fullmatch(r"Bearer ([0-9a-f]{64})", headers.get("Authorization", ""))
    if (env not in ORIGINS or not token or headers.get("Upgrade", "").lower() != PROTOCOL
            or "upgrade" not in [s.strip().lower() for s in headers.get("Connection", "").split(",")]
            or headers.get("Content-Length", "0") != "0" or "Transfer-Encoding" in headers):
        return handler.reply(403, {"error": "peer required"})
    if not SLOTS[env].acquire(blocking=False):
        return handler.reply(429, {"error": "peer busy"})
    try:
        if time.monotonic() < NEXT_CHECK[env]:
            return handler.reply(429, {"error": "retry later"})
        NEXT_CHECK[env] = time.monotonic() + 2
        if not confirmed(env, token.group(1)):
            return handler.reply(403, {"error": "peer required"})
        try:
            peer = socket.create_connection(("node", 4720), timeout=5)
        except OSError:
            return handler.reply(503, {"error": "node unavailable"})
        with peer:
            client = handler.connection
            for stream in (client, peer):
                stream.settimeout(30)
                stream.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            handler.send_response(101)
            handler.send_header("Connection", "Upgrade")
            handler.send_header("Upgrade", PROTOCOL)
            handler.end_headers()
            handler.wfile.flush()
            while True:
                ready, _, _ = select.select([client, peer], [], [], 90)
                if not ready:
                    return
                for source in ready:
                    data = source.recv(65536)
                    if not data:
                        return
                    (peer if source is client else client).sendall(data)
    except OSError:
        return
    finally:
        SLOTS[env].release()
