#!/usr/bin/env python3
"""
Synapse CAM Protect v3.0 — Serveur Relais (Jumelage 6 chiffres façon AlfredCamera + Disque Dur PC + Soirée)
============================================================================================================
- 100 % Python 3 stdlib (asyncio uniquement, zéro pip install).
- Jumelage ultra-simple : chaque caméra reçoit un Code à 6 chiffres (ex. 482-915) + token permanent.
  Le téléphone ne saisit le code qu'UNE seule fois (ou scanne le QR) puis se reconnecte automatiquement
  à toutes ses caméras (illimitées) en Wi-Fi ou en 4G/5G !
- Enregistrement continu streaming zéro-RAM sur Disque Dur PC / Cloud WebDAV avec SHA-256.
- Salons « Retour de Soirée / Entre Amis » éphémères (auto-effacés, GPS coupé à l'arrivée).
"""
import argparse
import asyncio
import base64
import hashlib
import json
import math
import mimetypes
import os
import re
import secrets
import socket
import ssl
import struct
import subprocess
import time
import urllib.request
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_HTTP_BODY = 12 * 1024 * 1024
MAX_WS_PAYLOAD = 4 * 1024 * 1024
START_TIME = time.time()

BASE_DIR = Path(__file__).resolve().parent
CONFIG_FILE = BASE_DIR / "storage_config.json"
WWW_CANDIDATES = [
    BASE_DIR / "www",
    BASE_DIR,
    BASE_DIR.parent / "sources" / "assets" / "www",
]

# Index en RAM (100 % privé, zéro trace)
clients_by_id = {}       # clientId -> ClientConn
cameras_by_token = {}    # camToken -> ClientConn
cameras_by_code = {}     # 6-digit pairCode -> camToken
monitors_by_token = {}   # camToken -> set(monitor clientId)
share_tokens = {}        # token -> { camTokens: list[str], allowTalk, label, ownerId, expiresAt }
party_rooms = {}         # partyCode -> dict
active_recs = {}         # recId -> dict

storage_cfg = {
    "recordDir": str(BASE_DIR / "enregistrements"),
    "webdavUrl": "",
    "webdavUser": "",
    "webdavPass": "",
}


def load_storage_config():
    if CONFIG_FILE.is_file():
        try:
            d = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            if isinstance(d, dict):
                storage_cfg.update({k: v for k, v in d.items() if k in storage_cfg})
        except Exception:
            pass
    Path(storage_cfg["recordDir"]).mkdir(parents=True, exist_ok=True)


def save_storage_config():
    try:
        Path(storage_cfg["recordDir"]).mkdir(parents=True, exist_ok=True)
        CONFIG_FILE.write_text(json.dumps(storage_cfg, indent=2, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def find_www_dir() -> Path:
    for p in WWW_CANDIDATES:
        if p.is_dir() and (p / "index.html").is_file():
            return p
    return WWW_CANDIDATES[0]


def get_local_ips():
    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip and ip not in ips:
            ips.append(ip)
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith("127.") and ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    return ips or ["127.0.0.1"]


def sanitize_filename(name: str) -> str:
    clean = re.sub(r"[^a-zA-Z0-9._-]+", "_", name or "SynapseCAM_rec.webm")
    return clean.strip("._")[:100] or "SynapseCAM_rec.webm"


def gen_pair_code() -> str:
    for _ in range(50):
        code = f"{secrets.randbelow(900000) + 100000}"
        if code not in cameras_by_code:
            return code
    return f"{secrets.randbelow(900000) + 100000}"


def haversine_m(lat1, lon1, lat2, lon2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


class ClientConn:
    def __init__(self, writer: asyncio.StreamWriter):
        self.writer = writer
        self.client_id = secrets.token_hex(8)
        self.role = None  # "camera" | "monitor" | "guest" | "party"
        self.cam_token = None
        self.pair_code = None
        self.watched_tokens = set()
        self.share_token = None
        self.allow_talk = True
        self.party_code = None
        self.party_guest_id = None
        self.name = "Appareil"
        self.zone = "Sécurité"
        self.mode = "security"
        self.meta = {}
        self.connected_at = time.time()
        self.closed = False
        self._lock = asyncio.Lock()

    def public_camera_info(self):
        return {
            "id": self.client_id,
            "camToken": self.cam_token,
            "pairCode": self.pair_code,
            "name": self.name,
            "zone": self.zone,
            "mode": self.mode,
            "meta": self.meta,
            "online": not self.closed,
            "connectedAt": int(self.connected_at * 1000),
        }

    async def send_json(self, obj: dict):
        if self.closed:
            return
        await self.send_ws_frame(0x1, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    async def send_ws_frame(self, opcode: int, payload: bytes):
        if self.closed:
            return
        async with self._lock:
            if self.closed:
                return
            try:
                self.writer.write(ws_build_frame(opcode, payload))
                await self.writer.drain()
            except Exception:
                self.closed = True

    async def close(self):
        if self.closed:
            return
        self.closed = True
        try:
            self.writer.write(ws_build_frame(0x8, b""))
            await self.writer.drain()
        except Exception:
            pass
        try:
            self.writer.close()
        except Exception:
            pass


def ws_build_frame(opcode: int, payload: bytes) -> bytes:
    header = bytearray([0x80 | (opcode & 0x0F)])
    n = len(payload)
    if n < 126:
        header.append(n)
    elif n < 65536:
        header.append(126)
        header.extend(struct.pack("!H", n))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", n))
    return bytes(header) + payload


async def ws_read_frame(reader: asyncio.StreamReader):
    try:
        hdr = await reader.readexactly(2)
    except (asyncio.IncompleteReadError, ConnectionError, OSError):
        return None, None
    b0, b1 = hdr[0], hdr[1]
    opcode = b0 & 0x0F
    masked = (b1 & 0x80) != 0
    length = b1 & 0x7F
    try:
        if length == 126:
            length = struct.unpack("!H", await reader.readexactly(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", await reader.readexactly(8))[0]
        if length > MAX_WS_PAYLOAD:
            return None, None
        mask_key = await reader.readexactly(4) if masked else None
        payload = await reader.readexactly(length) if length > 0 else b""
    except (asyncio.IncompleteReadError, ConnectionError, OSError):
        return None, None
    if masked and mask_key:
        arr = bytearray(payload)
        for i in range(len(arr)):
            arr[i] ^= mask_key[i & 3]
        payload = bytes(arr)
    return opcode, payload


def prune_expired():
    now = time.time()
    for t in [k for k, v in share_tokens.items() if v["expiresAt"] <= now]:
        share_tokens.pop(t, None)
    for c in [k for k, v in party_rooms.items() if v["expiresAt"] <= now]:
        party_rooms.pop(c, None)


def get_monitor_cameras(conn: ClientConn):
    cams = []
    for tok in conn.watched_tokens:
        cam = cameras_by_token.get(tok)
        if cam and not cam.closed:
            cams.append(cam.public_camera_info())
    cams.sort(key=lambda x: x["name"].lower())
    return cams


async def notify_monitors_of_camera(cam_token: str, msg: dict = None):
    mids = list(monitors_by_token.get(cam_token, set()))
    for mid in mids:
        mon = clients_by_id.get(mid)
        if not mon or mon.closed:
            continue
        if msg is not None:
            await mon.send_json(msg)
        else:
            await mon.send_json({"type": "camera-list", "cameras": get_monitor_cameras(mon)})


def party_public_payload(room: dict) -> dict:
    guests = list(room["guests"].values())
    guests.sort(key=lambda g: g.get("updatedAt", 0), reverse=True)
    return {
        "type": "party-state",
        "code": room["code"],
        "title": room["title"],
        "hostName": room["hostName"],
        "expiresAt": int(room["expiresAt"] * 1000),
        "guests": guests,
    }


async def broadcast_party_state(code: str):
    room = party_rooms.get(code)
    if not room:
        return
    payload = party_public_payload(room)
    sent = set()
    for cl in list(room["subscribers"].values()):
        if not cl.closed and cl.client_id not in sent:
            sent.add(cl.client_id)
            await cl.send_json(payload)


async def remove_client(conn: ClientConn):
    clients_by_id.pop(conn.client_id, None)
    if conn.party_code and conn.party_code in party_rooms:
        party_rooms[conn.party_code]["subscribers"].pop(conn.client_id, None)

    if conn.role == "camera" and conn.cam_token:
        if cameras_by_token.get(conn.cam_token) is conn:
            cameras_by_token.pop(conn.cam_token, None)
            if conn.pair_code and cameras_by_code.get(conn.pair_code) == conn.cam_token:
                cameras_by_code.pop(conn.pair_code, None)
            print(f"[CAM-] {conn.name} code={conn.pair_code} online={len(cameras_by_token)}")
            await notify_monitors_of_camera(conn.cam_token)
            await notify_monitors_of_camera(conn.cam_token, {
                "type": "camera-offline",
                "cameraId": conn.client_id,
                "camToken": conn.cam_token,
                "cameraName": conn.name,
                "zone": conn.zone,
                "ts": int(time.time() * 1000),
            })
    elif conn.role in ("monitor", "guest"):
        for tok in list(conn.watched_tokens):
            s = monitors_by_token.get(tok)
            if s:
                s.discard(conn.client_id)
                if not s:
                    monitors_by_token.pop(tok, None)
            cam = cameras_by_token.get(tok)
            if cam and not cam.closed:
                await cam.send_json({"type": "peer-left", "peerId": conn.client_id})
    await conn.close()


async def handle_ws_message(conn: ClientConn, msg: dict):
    mtype = msg.get("type")

    if mtype == "ping":
        await conn.send_json({"type": "pong", "ts": int(time.time() * 1000)})
        return

    # ========== 1. ENREGISTREMENT CAMÉRA (CODE 6 CHIFFRES FAÇON ALFRED) ==========
    if mtype == "register-camera":
        tok = (msg.get("camToken") or "").strip()
        if len(tok) < 8:
            tok = "cam_" + secrets.token_hex(12)
        # Fermer ancienne session éventuelle de la même caméra
        old = cameras_by_token.get(tok)
        if old and old is not conn:
            if old.pair_code:
                cameras_by_code.pop(old.pair_code, None)
            await old.close()

        conn.role = "camera"
        conn.cam_token = tok
        req_code = re.sub(r"[^0-9]", "", str(msg.get("pairCode") or ""))
        if len(req_code) == 6 and (req_code not in cameras_by_code or cameras_by_code.get(req_code) == tok):
            conn.pair_code = req_code
        else:
            conn.pair_code = gen_pair_code()
        conn.name = (msg.get("name") or "Caméra").strip()[:64]
        conn.zone = (msg.get("zone") or "Sécurité").strip()[:32]
        conn.mode = (msg.get("mode") or "security").strip()[:24]
        conn.meta = msg.get("meta") if isinstance(msg.get("meta"), dict) else {}

        cameras_by_token[tok] = conn
        cameras_by_code[conn.pair_code] = tok
        print(f"[CAM+] {conn.name} code={conn.pair_code} online={len(cameras_by_token)}")

        await conn.send_json({
            "type": "camera-ready",
            "clientId": conn.client_id,
            "camToken": tok,
            "pairCode": conn.pair_code,
        })
        await notify_monitors_of_camera(tok)
        return

    # ========== 2. ENREGISTREMENT MONITEUR (ZÉRO PIN, RECONNEXION AUTO) ==========
    if mtype == "register-monitor":
        conn.role = "monitor"
        conn.name = (msg.get("name") or "Moniteur").strip()[:48]
        conn.allow_talk = True
        tokens = msg.get("camTokens") if isinstance(msg.get("camTokens"), list) else []
        for t in tokens:
            ts = str(t).strip()
            if len(ts) >= 8:
                conn.watched_tokens.add(ts)
                monitors_by_token.setdefault(ts, set()).add(conn.client_id)

        await conn.send_json({
            "type": "monitor-ready",
            "clientId": conn.client_id,
            "role": "monitor",
            "allowTalk": True,
            "cameras": get_monitor_cameras(conn),
            "storageDir": storage_cfg["recordDir"],
        })
        return

    # ========== 3. JUMELAGE 1 CLIC PAR CODE 6 CHIFFRES (OU TOKEN DIRECT WI-FI) ==========
    if mtype == "pair-by-code":
        if conn.role != "monitor":
            conn.role = "monitor"
            conn.allow_talk = True
        raw_code = re.sub(r"[^0-9]", "", str(msg.get("pairCode") or ""))
        direct_tok = (msg.get("camToken") or "").strip()
        tok = direct_tok if direct_tok in cameras_by_token else cameras_by_code.get(raw_code)
        cam = cameras_by_token.get(tok) if tok else None
        if not cam or cam.closed:
            print(f"[PAIR-MISS] code={raw_code} online={len(cameras_by_token)}")
            await conn.send_json({
                "type": "pair-error",
                "error": "Code introuvable ou caméra hors ligne. Vérifiez que la caméra affiche bien ce code.",
            })
            return
        conn.watched_tokens.add(cam.cam_token)
        monitors_by_token.setdefault(cam.cam_token, set()).add(conn.client_id)
        print(f"[PAIR-OK] code={raw_code} -> {cam.name}")
        await conn.send_json({
            "type": "pair-ok",
            "camera": cam.public_camera_info(),
            "cameras": get_monitor_cameras(conn),
        })
        return

    if mtype == "unpair-camera" and conn.role == "monitor":
        tok = (msg.get("camToken") or "").strip()
        conn.watched_tokens.discard(tok)
        s = monitors_by_token.get(tok)
        if s:
            s.discard(conn.client_id)
        cam = cameras_by_token.get(tok)
        if cam and not cam.closed:
            await cam.send_json({"type": "peer-left", "peerId": conn.client_id})
        await conn.send_json({"type": "camera-list", "cameras": get_monitor_cameras(conn)})
        return

    # ========== 4. ACCÈS INVITÉ PAR LIEN DE PARTAGE TEMPORAIRE ==========
    if mtype == "auth-share":
        prune_expired()
        tok = (msg.get("shareToken") or "").strip()
        info = share_tokens.get(tok)
        if not info or info["expiresAt"] <= time.time():
            await conn.send_json({"type": "auth-error", "error": "Lien de partage expiré ou révoqué."})
            return
        conn.role = "guest"
        conn.name = info.get("label") or "Invité"
        conn.share_token = tok
        conn.allow_talk = bool(info.get("allowTalk", False))
        for ct in info.get("camTokens", []):
            conn.watched_tokens.add(ct)
            monitors_by_token.setdefault(ct, set()).add(conn.client_id)
        await conn.send_json({
            "type": "monitor-ready",
            "clientId": conn.client_id,
            "role": "guest",
            "allowTalk": conn.allow_talk,
            "cameras": get_monitor_cameras(conn),
        })
        return

    # ========== 5. MODE RETOUR DE SOIRÉE / ENTRE AMIS ==========
    if mtype == "party-create":
        prune_expired()
        title = str(msg.get("title") or "Retour de soirée").strip()[:48]
        host_name = str(msg.get("hostName") or "Hôte").strip()[:32]
        hours = max(1, min(int(msg.get("hours", 12)), 48))
        code = secrets.token_hex(3).upper()
        party_rooms[code] = {
            "code": code,
            "title": title,
            "hostName": host_name,
            "hostId": conn.client_id,
            "expiresAt": time.time() + hours * 3600,
            "guests": {},
            "subscribers": {conn.client_id: conn},
        }
        conn.party_code = code
        await conn.send_json(party_public_payload(party_rooms[code]))
        return

    if mtype == "party-close":
        code = (msg.get("code") or "").strip().upper()
        room = party_rooms.get(code)
        if room and room.get("hostId") == conn.client_id:
            party_rooms.pop(code, None)
            await conn.send_json({"type": "party-closed", "code": code})
        return

    if mtype == "party-join":
        prune_expired()
        code = (msg.get("code") or "").strip().upper()
        room = party_rooms.get(code)
        if not room:
            await conn.send_json({"type": "party-error", "error": "Salon Soirée introuvable ou terminé."})
            return
        conn.party_code = code
        room["subscribers"][conn.client_id] = conn
        guest_name = (msg.get("name") or "").strip()[:40]
        if guest_name:
            gid = (msg.get("guestId") or conn.client_id)[:32]
            conn.party_guest_id = gid
            existing = room["guests"].get(gid, {})
            room["guests"][gid] = {
                "id": gid,
                "name": guest_name,
                "status": existing.get("status", "at_party"),
                "battery": msg.get("battery", existing.get("battery")),
                "lat": existing.get("lat"),
                "lng": existing.get("lng"),
                "note": existing.get("note", "À la soirée"),
                "departedAt": existing.get("departedAt"),
                "arrivedAt": existing.get("arrivedAt"),
                "lastMoveAt": existing.get("lastMoveAt", int(time.time() * 1000)),
                "updatedAt": int(time.time() * 1000),
            }
            await broadcast_party_state(code)
        else:
            await conn.send_json(party_public_payload(room))
        return

    if mtype == "party-update":
        prune_expired()
        code = (msg.get("code") or conn.party_code or "").strip().upper()
        room = party_rooms.get(code)
        if not room:
            await conn.send_json({"type": "party-error", "error": "Salon Soirée expiré."})
            return
        gid = (msg.get("guestId") or conn.party_guest_id or conn.client_id)[:32]
        conn.party_code = code
        conn.party_guest_id = gid
        room["subscribers"][conn.client_id] = conn
        g = room["guests"].get(gid, {"id": gid, "name": "Invité"})
        if msg.get("name"):
            g["name"] = str(msg["name"]).strip()[:40]
        status = msg.get("status", g.get("status", "en_route"))
        now_ms = int(time.time() * 1000)
        if status == "en_route" and g.get("status") != "en_route":
            g["departedAt"] = now_ms
            g["lastMoveAt"] = now_ms
            g["stillAlerted"] = False
        if "battery" in msg and msg["battery"] is not None:
            g["battery"] = msg["battery"]
        if "note" in msg:
            g["note"] = str(msg["note"])[:120]

        host = clients_by_id.get(room.get("hostId"))
        if status == "arrived":
            g["status"] = "arrived"
            g["arrivedAt"] = now_ms
            g["lat"] = None
            g["lng"] = None
            g["note"] = msg.get("note") or "Bien rentré(e) !"
            if host and not host.closed:
                await host.send_json({
                    "type": "alert",
                    "cameraId": "party-" + gid,
                    "cameraName": f"🎉 {room['title']}",
                    "kind": "party_arrived",
                    "severity": "info",
                    "message": f"✅ {g['name']} est bien rentré(e) !",
                    "ts": now_ms,
                })
        else:
            g["status"] = status
            new_lat, new_lng = msg.get("lat"), msg.get("lng")
            if new_lat is not None and new_lng is not None:
                if g.get("lat") is not None and g.get("lng") is not None:
                    if haversine_m(g["lat"], g["lng"], new_lat, new_lng) > 30:
                        g["lastMoveAt"] = now_ms
                        g["stillAlerted"] = False
                else:
                    g["lastMoveAt"] = now_ms
                g["lat"] = float(new_lat)
                g["lng"] = float(new_lng)
            if status == "sos" and host and not host.closed:
                await host.send_json({
                    "type": "alert",
                    "cameraId": "party-" + gid,
                    "cameraName": f"🎉 {g['name']} ({room['title']})",
                    "kind": "sos",
                    "severity": "critical",
                    "message": f"🆘 PROBLÈME SUR LA ROUTE : {g['name']} demande de l'aide !",
                    "lat": g.get("lat"),
                    "lng": g.get("lng"),
                    "ts": now_ms,
                })
        g["updatedAt"] = now_ms
        room["guests"][gid] = g
        await broadcast_party_state(code)
        return

    # ========== 6. MISES À JOUR CAMÉRA, SIGNALISATION WEBRTC & COMMANDES ==========
    if conn.role == "guest":
        info = share_tokens.get(conn.share_token)
        if not info or info["expiresAt"] <= time.time():
            await conn.send_json({"type": "revoked", "reason": "Accès partagé expiré ou révoqué."})
            await remove_client(conn)
            return

    if mtype == "camera-update" and conn.role == "camera" and conn.cam_token:
        if isinstance(msg.get("name"), str) and msg["name"].strip():
            conn.name = msg["name"].strip()[:64]
        if isinstance(msg.get("zone"), str):
            conn.zone = msg["zone"].strip()[:32]
        if isinstance(msg.get("mode"), str):
            conn.mode = msg["mode"].strip()[:24]
        if isinstance(msg.get("meta"), dict):
            conn.meta.update(msg["meta"])
        await notify_monitors_of_camera(conn.cam_token)
        return

    if mtype == "telemetry" and conn.role == "camera" and conn.cam_token:
        meta = msg.get("meta") if isinstance(msg.get("meta"), dict) else {}
        conn.meta.update(meta)
        await notify_monitors_of_camera(conn.cam_token, {
            "type": "telemetry",
            "cameraId": conn.client_id,
            "camToken": conn.cam_token,
            "meta": meta,
        })
        return

    if mtype in ("watch-request", "webrtc-offer", "webrtc-answer", "ice-candidate", "talk-state"):
        target = clients_by_id.get(msg.get("to"))
        if not target or target.closed:
            return
        # Sécurité : un moniteur/invité ne peut parler qu'aux caméras auxquelles il est jumelé
        if conn.role in ("monitor", "guest") and target.role == "camera":
            if target.cam_token not in conn.watched_tokens:
                return
            if mtype == "talk-state" and not conn.allow_talk:
                return
        forwarded = dict(msg)
        forwarded["from"] = conn.client_id
        forwarded["fromName"] = conn.name
        forwarded["fromRole"] = conn.role
        forwarded["allowTalk"] = conn.allow_talk
        await target.send_json(forwarded)
        return

    if mtype == "cmd":
        target = clients_by_id.get(msg.get("to"))
        if not target or target.closed or target.role != "camera":
            return
        if target.cam_token not in conn.watched_tokens:
            return
        action = msg.get("action")
        if conn.role == "guest" and action not in ("quality-set", "quality-boost", "quality-mosaic"):
            return
        await target.send_json({
            "type": "cmd",
            "from": conn.client_id,
            "action": action,
            "payload": msg.get("payload", {}),
        })
        return

    if mtype == "alert":
        if conn.role == "camera" and conn.cam_token:
            alert_msg = {
                "type": "alert",
                "cameraId": conn.client_id,
                "camToken": conn.cam_token,
                "cameraName": conn.name,
                "kind": msg.get("kind", "motion"),
                "severity": msg.get("severity", "warning"),
                "message": str(msg.get("message", "Alerte détectée"))[:260],
                "lat": msg.get("lat", conn.meta.get("lat")),
                "lng": msg.get("lng", conn.meta.get("lng")),
                "ts": int(time.time() * 1000),
            }
            await notify_monitors_of_camera(conn.cam_token, alert_msg)
        return

    if mtype == "create-share" and conn.role == "monitor":
        prune_expired()
        ttl = max(60, min(int(msg.get("ttlSec", 3600)), 7 * 86400))
        req_tok = (msg.get("camToken") or "*").strip()
        cam_list = list(conn.watched_tokens) if req_tok == "*" else ([req_tok] if req_tok in conn.watched_tokens else [])
        if not cam_list:
            await conn.send_json({"type": "share-error", "error": "Aucune caméra jumelée à partager."})
            return
        token = secrets.token_urlsafe(16)
        now = time.time()
        share_tokens[token] = {
            "camTokens": cam_list,
            "allowTalk": bool(msg.get("allowTalk", False)),
            "label": str(msg.get("label", "Proche invité")).strip()[:40] or "Proche invité",
            "ownerId": conn.client_id,
            "expiresAt": now + ttl,
        }
        await conn.send_json({
            "type": "share-created",
            "token": token,
            "allowTalk": share_tokens[token]["allowTalk"],
            "label": share_tokens[token]["label"],
            "expiresAt": int((now + ttl) * 1000),
        })
        return

    if mtype == "list-shares" and conn.role == "monitor":
        prune_expired()
        items = [
            {"token": tok, "allowTalk": info["allowTalk"], "label": info["label"], "expiresAt": int(info["expiresAt"] * 1000)}
            for tok, info in share_tokens.items()
            if info.get("ownerId") == conn.client_id
        ]
        await conn.send_json({"type": "share-list", "shares": items})
        return

    if mtype == "revoke-share" and conn.role == "monitor":
        tok = (msg.get("token") or "").strip()
        info = share_tokens.get(tok)
        if info and info.get("ownerId") == conn.client_id:
            share_tokens.pop(tok, None)
            for cl in list(clients_by_id.values()):
                if cl.share_token == tok:
                    await cl.send_json({"type": "revoked", "reason": "Lien révoqué par le propriétaire."})
                    await remove_client(cl)
            await conn.send_json({"type": "share-revoked", "token": tok})
        return


def upload_to_webdav(file_path: Path, remote_name: str, url_base: str, user: str, pwd: str):
    if not url_base:
        return False, "non configuré"
    try:
        dest = url_base.rstrip("/") + "/" + remote_name
        req = urllib.request.Request(dest, data=file_path.read_bytes(), method="PUT")
        if user:
            req.add_header("Authorization", "Basic " + base64.b64encode(f"{user}:{pwd}".encode("utf-8")).decode("ascii"))
        req.add_header("Content-Type", "application/octet-stream")
        with urllib.request.urlopen(req, timeout=45) as resp:
            return (200 <= resp.status < 300), f"HTTP {resp.status}"
    except Exception as e:
        return False, str(e)


async def send_http_response(writer: asyncio.StreamWriter, status: int, reason: str,
                             body: bytes, content_type: str = "application/json; charset=utf-8"):
    headers = (
        f"HTTP/1.1 {status} {reason}\r\n"
        f"Content-Type: {content_type}\r\n"
        f"Content-Length: {len(body)}\r\n"
        f"Access-Control-Allow-Origin: *\r\n"
        f"Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS\r\n"
        f"Access-Control-Allow-Headers: Content-Type\r\n"
        f"Cache-Control: no-store\r\n"
        f"Connection: close\r\n\r\n"
    ).encode("ascii")
    writer.write(headers + body)
    await writer.drain()


async def handle_http_or_ws(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, port: int, scheme: str):
    try:
        raw_head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=15.0)
    except Exception:
        try:
            writer.close()
        except Exception:
            pass
        return

    try:
        lines = raw_head.decode("iso-8859-1").split("\r\n")
        req_line = lines[0].split(" ")
        if len(req_line) < 2:
            writer.close()
            return
        method, target = req_line[0].upper(), req_line[1]
        headers = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()

        parsed = urlparse(target)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/ws" and headers.get("upgrade", "").lower() == "websocket":
            ws_key = headers.get("sec-websocket-key")
            if not ws_key:
                await send_http_response(writer, 400, "Bad Request", b"Missing Sec-WebSocket-Key", "text/plain")
                writer.close()
                return
            accept = base64.b64encode(hashlib.sha1((ws_key + WS_MAGIC).encode("ascii")).digest()).decode("ascii")
            writer.write((
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
            ).encode("ascii"))
            await writer.drain()

            conn = ClientConn(writer)
            clients_by_id[conn.client_id] = conn
            try:
                while not conn.closed:
                    opcode, payload = await ws_read_frame(reader)
                    if opcode is None or opcode == 0x8:
                        break
                    elif opcode == 0x9:
                        await conn.send_ws_frame(0xA, payload)
                    elif opcode == 0x1:
                        try:
                            msg = json.loads(payload.decode("utf-8"))
                            if isinstance(msg, dict):
                                await handle_ws_message(conn, msg)
                        except Exception:
                            pass
            finally:
                await remove_client(conn)
            return

        if method == "OPTIONS":
            await send_http_response(writer, 200, "OK", b"")
            writer.close()
            return

        content_len = int(headers.get("content-length", "0") or "0")
        body = b""
        if content_len > 0:
            if content_len > MAX_HTTP_BODY:
                await send_http_response(writer, 413, "Payload Too Large", b'{"error":"too_large"}')
                writer.close()
                return
            body = await asyncio.wait_for(reader.readexactly(content_len), timeout=30.0)

        if path == "/health":
            payload = json.dumps({
                "ok": True,
                "service": "synapse-cam-protect",
                "version": "3.7.0",
                "camerasOnline": len(cameras_by_token),
                "activeParties": len(party_rooms),
                "recordDir": storage_cfg["recordDir"],
                "uptimeSec": int(time.time() - START_TIME),
            }).encode("utf-8")
            await send_http_response(writer, 200, "OK", payload)
            writer.close()
            return

        if path == "/api/info":
            ips = get_local_ips()
            await send_http_response(writer, 200, "OK", json.dumps({
                "ok": True,
                "port": port,
                "scheme": scheme,
                "localUrls": [f"{scheme}://{ip}:{port}" for ip in ips],
                "localhostUrl": f"{scheme}://localhost:{port}",
                "recordDir": storage_cfg["recordDir"],
            }).encode("utf-8"))
            writer.close()
            return

        if path == "/api/storage-config" and method == "POST":
            data = json.loads(body.decode("utf-8")) if body else {}
            if isinstance(data.get("recordDir"), str) and data["recordDir"].strip():
                storage_cfg["recordDir"] = data["recordDir"].strip()
            for k in ("webdavUrl", "webdavUser", "webdavPass"):
                if isinstance(data.get(k), str):
                    storage_cfg[k] = data[k].strip() if k != "webdavPass" else data[k]
            save_storage_config()
            await send_http_response(writer, 200, "OK", json.dumps({"ok": True, "recordDir": storage_cfg["recordDir"]}).encode("utf-8"))
            writer.close()
            return

        # ---- Streaming Disque Dur PC + Cloud WebDAV ----
        if path == "/api/rec/start" and method == "POST":
            data = json.loads(body.decode("utf-8")) if body else {}
            rec_dir = Path(data.get("customDir") or storage_cfg["recordDir"])
            rec_dir.mkdir(parents=True, exist_ok=True)
            filename = sanitize_filename(data.get("filename") or f"SynapseCAM_{int(time.time())}.webm")
            rec_id = secrets.token_hex(10)
            fpath = rec_dir / filename
            active_recs[rec_id] = {
                "file": open(fpath, "wb"),
                "path": fpath,
                "filename": filename,
                "sha256": hashlib.sha256(),
                "size": 0,
                "camName": str(data.get("camName") or "Caméra")[:64],
                "startTs": int(time.time() * 1000),
                "address": str(data.get("address") or ""),
                "insurance": str(data.get("insurance") or ""),
                "webdavUrl": str(data.get("webdavUrl") or storage_cfg.get("webdavUrl") or ""),
                "webdavUser": str(data.get("webdavUser") or storage_cfg.get("webdavUser") or ""),
                "webdavPass": str(data.get("webdavPass") or storage_cfg.get("webdavPass") or ""),
            }
            await send_http_response(writer, 200, "OK", json.dumps({"ok": True, "recId": rec_id, "path": str(fpath)}).encode("utf-8"))
            writer.close()
            return

        if path == "/api/rec/chunk" and method == "POST":
            rec = active_recs.get((qs.get("id") or [""])[0])
            if not rec:
                await send_http_response(writer, 404, "Not Found", b'{"error":"rec_not_found"}')
                writer.close()
                return
            if body:
                rec["file"].write(body)
                rec["file"].flush()
                rec["sha256"].update(body)
                rec["size"] += len(body)
            await send_http_response(writer, 200, "OK", json.dumps({"ok": True, "size": rec["size"]}).encode("utf-8"))
            writer.close()
            return

        if path == "/api/rec/finish" and method == "POST":
            rec = active_recs.pop((qs.get("id") or [""])[0], None)
            if not rec:
                await send_http_response(writer, 404, "Not Found", b'{"error":"rec_not_found"}')
                writer.close()
                return
            try:
                rec["file"].close()
            except Exception:
                pass
            digest = rec["sha256"].hexdigest()
            dur = max(1, (int(time.time() * 1000) - rec["startTs"]) // 1000)
            proof = "\n".join([
                "============================================================",
                "  SYNAPSE CAM PROTECT v3.0 — CERTIFICAT D'INTÉGRITÉ SHA-256",
                "============================================================",
                f"Fichier vidéo      : {rec['filename']}",
                f"Caméra             : {rec['camName']}",
                f"Stockage Disque PC : {rec['path']}",
                f"Durée              : {dur} s",
                f"Taille exacte      : {rec['size']} octets",
                f"Empreinte SHA-256  : {digest}",
                f"Adresse            : {rec['address'] or 'Non renseignée'}",
                f"Assurance          : {rec['insurance'] or 'Non renseignée'}",
                "============================================================",
            ])
            proof_path = rec["path"].with_name(rec["filename"] + ".preuve-sha256.txt")
            proof_path.write_text(proof, encoding="utf-8")
            cloud_status = None
            if rec["webdavUrl"]:
                ok_c, msg_c = await asyncio.to_thread(upload_to_webdav, rec["path"], rec["filename"], rec["webdavUrl"], rec["webdavUser"], rec["webdavPass"])
                await asyncio.to_thread(upload_to_webdav, proof_path, proof_path.name, rec["webdavUrl"], rec["webdavUser"], rec["webdavPass"])
                cloud_status = f"Cloud WebDAV {'OK' if ok_c else 'Erreur'} ({msg_c})"
            await send_http_response(writer, 200, "OK", json.dumps({
                "ok": True, "filename": rec["filename"], "savedPath": str(rec["path"]),
                "sizeBytes": rec["size"], "sha256": digest, "proofText": proof, "cloudStatus": cloud_status,
            }, ensure_ascii=False).encode("utf-8"))
            writer.close()
            return

        if path == "/api/rec/list":
            rec_dir = Path(storage_cfg["recordDir"])
            rec_dir.mkdir(parents=True, exist_ok=True)
            items = []
            for p in sorted(rec_dir.glob("SynapseCAM*"), key=lambda x: x.stat().st_mtime, reverse=True):
                if p.suffix.lower() in (".webm", ".mp4", ".mkv"):
                    proof_p = p.with_name(p.name + ".preuve-sha256.txt")
                    proof_txt = proof_p.read_text(encoding="utf-8", errors="ignore") if proof_p.is_file() else ""
                    m = re.search(r"Empreinte SHA-256\s*:\s*([a-f0-9]{64})", proof_txt)
                    items.append({
                        "filename": p.name, "sizeKb": max(1, p.stat().st_size // 1024),
                        "mtime": int(p.stat().st_mtime * 1000), "sha256": m.group(1) if m else "",
                        "proofText": proof_txt, "savedPath": str(p), "source": "💾 Disque Dur PC",
                        "downloadUrl": f"/api/rec/file/{p.name}",
                    })
            await send_http_response(writer, 200, "OK", json.dumps({"ok": True, "items": items[:60]}, ensure_ascii=False).encode("utf-8"))
            writer.close()
            return

        if path.startswith("/api/rec/file/"):
            fname = sanitize_filename(unquote(path[len("/api/rec/file/"):]))
            target_f = Path(storage_cfg["recordDir"]) / fname
            if target_f.is_file():
                ctype, _ = mimetypes.guess_type(str(target_f))
                await send_http_response(writer, 200, "OK", target_f.read_bytes(), ctype or "application/octet-stream")
            else:
                await send_http_response(writer, 404, "Not Found", b"Not Found", "text/plain")
            writer.close()
            return

        # ---- Webhook Montre Wear OS / Bouton SOS Externe ----
        if path == "/api/sos" and method == "POST":
            data = json.loads(body.decode("utf-8")) if body else {}
            cam_tok = (data.get("camToken") or "").strip()
            if not cam_tok and data.get("pairCode"):
                cam_tok = cameras_by_code.get(re.sub(r"[^0-9]", "", str(data["pairCode"])), "")
            if not cam_tok or cam_tok not in monitors_by_token:
                await send_http_response(writer, 404, "Not Found", b'{"error":"no_monitor_online"}')
                writer.close()
                return
            dev_name = str(data.get("deviceName") or "Montre Wear OS")[:48]
            reason = str(data.get("reason") or "sos")[:24]
            await notify_monitors_of_camera(cam_tok, {
                "type": "alert",
                "cameraId": "external-sos",
                "camToken": cam_tok,
                "cameraName": dev_name,
                "kind": "fall" if reason == "fall" else "sos",
                "severity": "critical",
                "message": str(data.get("message") or f"🆘 ALERTE {reason.upper()} ({dev_name})")[:200],
                "lat": data.get("lat"),
                "lng": data.get("lng"),
                "ts": int(time.time() * 1000),
            })
            await send_http_response(writer, 200, "OK", b'{"ok":true,"dispatched":true}')
            writer.close()
            return

        # ---- Fichiers statiques Client Web PC Sécurisé ----
        www_dir = find_www_dir()
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        target_file = (www_dir / rel).resolve()
        if not str(target_file).startswith(str(www_dir.resolve())) or not target_file.is_file():
            target_file = www_dir / "index.html"
        if target_file.is_file():
            ctype, _ = mimetypes.guess_type(str(target_file))
            ctype = ctype or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
                ctype += "; charset=utf-8"
            await send_http_response(writer, 200, "OK", target_file.read_bytes(), ctype)
        else:
            await send_http_response(writer, 404, "Not Found", b"UI not found", "text/plain")
        writer.close()
    except Exception:
        try:
            writer.close()
        except Exception:
            pass


async def party_watchdog_loop():
    while True:
        await asyncio.sleep(60)
        prune_expired()
        now_ms = int(time.time() * 1000)
        for room in list(party_rooms.values()):
            host = clients_by_id.get(room.get("hostId"))
            for g in list(room["guests"].values()):
                if g.get("status") == "en_route" and not g.get("stillAlerted"):
                    last_move = g.get("lastMoveAt") or g.get("departedAt") or now_ms
                    if now_ms - last_move > 15 * 60 * 1000:
                        g["stillAlerted"] = True
                        if host and not host.closed:
                            await host.send_json({
                                "type": "alert",
                                "cameraId": "party-" + g["id"],
                                "cameraName": f"🎉 {g['name']}",
                                "kind": "party_delay",
                                "severity": "warning",
                                "message": f"⏳ {g['name']} immobile depuis 15+ min sur la route.",
                                "lat": g.get("lat"),
                                "lng": g.get("lng"),
                                "ts": now_ms,
                            })
                        await broadcast_party_state(room["code"])


async def udp_lan_beacon_loop(port: int):
    """Permet aux téléphones sur le même Wi-Fi de détecter automatiquement ce serveur PC en 1 clic."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    while True:
        try:
            ips = get_local_ips()
            if ips and cameras_by_token:
                for cam in list(cameras_by_token.values()):
                    if cam.closed:
                        continue
                    pkt = json.dumps({
                        "svc": "synapse-cam-v3",
                        "url": f"http://{ips[0]}:{port}",
                        "camToken": cam.cam_token,
                        "pairCode": cam.pair_code,
                        "name": cam.name,
                        "zone": cam.zone,
                    }, ensure_ascii=False).encode("utf-8")
                    sock.sendto(pkt, ("255.255.255.255", 8781))
        except Exception:
            pass
        await asyncio.sleep(2.5)


async def run_server(host: str, port: int, cert: str = None, key: str = None):
    load_storage_config()
    ssl_ctx = None
    scheme = "http"
    if cert and key and os.path.isfile(cert) and os.path.isfile(key):
        ssl_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ssl_ctx.load_cert_chain(certfile=cert, keyfile=key)
        scheme = "https"

    asyncio.create_task(party_watchdog_loop())
    if not os.environ.get("RENDER"):
        asyncio.create_task(udp_lan_beacon_loop(port))
    server = await asyncio.start_server(lambda r, w: handle_http_or_ws(r, w, port, scheme), host, port, ssl=ssl_ctx)
    ips = get_local_ips()
    print("=" * 72)
    print("  SYNAPSE CAM PROTECT v3.0 — JUMELAGE 6 CHIFFRES + DISQUE PC + SOIRÉE")
    print("=" * 72)
    print(f"  Lien Web PC sécurisé     : {scheme}://localhost:{port}")
    for ip in ips:
        print(f"  Wi-Fi local (auto-dét.)  : {scheme}://{ip}:{port}")
    print(f"  Dossier Disque Dur PC    : {storage_cfg['recordDir']}")
    print("=" * 72)
    async with server:
        await server.serve_forever()


def main():
    parser = argparse.ArgumentParser(description="Synapse CAM Protect v3.0 Server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8780")))
    parser.add_argument("--record-dir", default=os.environ.get("SYNAPSE_RECORD_DIR"))
    parser.add_argument("--cert", default=os.environ.get("TLS_CERT"))
    parser.add_argument("--key", default=os.environ.get("TLS_KEY"))
    args = parser.parse_args()
    if args.record_dir:
        storage_cfg["recordDir"] = args.record_dir
        save_storage_config()
    try:
        asyncio.run(run_server(args.host, args.port, args.cert, args.key))
    except KeyboardInterrupt:
        print("\nArrêt propre de Synapse CAM Protect v3.0.")


if __name__ == "__main__":
    main()
