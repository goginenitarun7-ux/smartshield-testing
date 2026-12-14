
from fastapi import (
    FastAPI,
    HTTPException,
    Header,
    WebSocket,
    WebSocketDisconnect
)
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from pathlib import Path
import secrets
import asyncio
from ice_config import ice_config_for
from fastapi import Response
import os
from typing import Literal

app = FastAPI(title="SmartCare Shield")

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"

app.mount(
    "/static",
    StaticFiles(directory=STATIC_DIR),
    name="static"
)

sessions = {}
PHYSICAL_RECONNECT_GRACE = 60
PHYSICAL_VIEWER_RECONNECT_GRACE = 60
BROWSER_RECONNECT_GRACE = max(1, int(os.environ.get("SMARTSHIELD_BROWSER_RECONNECT_GRACE", "86400")))


async def expire_disconnected_room(room, deadline):
    await asyncio.sleep(max(0, deadline - asyncio.get_running_loop().time()))
    if (sessions.get(room["id"]) is room
            and room.get("host_reconnect_deadline") == deadline):
        await end_room(room)



# ==========================================
# DATA MODELS
# ==========================================

class CreateSession(BaseModel):
    source: Literal["browser", "jetson"] = "browser"
    name: str = Field(min_length=1, max_length=50)


class JoinSession(BaseModel):
    source: Literal["browser", "jetson"] = "browser"
    name: str = Field(min_length=1, max_length=50)
    code: str = Field(min_length=1, max_length=20)


class SessionAction(BaseModel):
    action: str
    participant_id: str = ""


async def expire_physical_viewer(room, participant, deadline):
    await asyncio.sleep(max(0, deadline - asyncio.get_running_loop().time()))
    if (sessions.get(room["id"]) is room
            and room["participants"].get(participant["token"]) is participant
            and participant.get("reconnect_deadline") == deadline
            and participant["id"] not in room["sockets"]):
        await remove_viewer(room, participant, "left")


def retain_physical_viewer(room, participant):
    deadline = asyncio.get_running_loop().time() + PHYSICAL_VIEWER_RECONNECT_GRACE
    participant["reconnect_deadline"] = deadline
    asyncio.create_task(expire_physical_viewer(room, participant, deadline))


# ==========================================
# SESSION UTILITIES
# ==========================================

def generate_code():
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

    while True:
        code = "".join(
            secrets.choice(alphabet)
            for _ in range(8)
        )

        if not any(
            room["code"] == code
            for room in sessions.values()
        ):
            return code


def create_participant(name, role):
    name = name.strip()

    if not name:
        raise HTTPException(400, "Enter your name")

    return {
        "id": secrets.token_hex(8),
        "token": secrets.token_urlsafe(32),
        "name": name,
        "role": role
    }


def authorize(session_id, authorization):
    room = sessions.get(session_id)

    if room is None:
        raise HTTPException(404, "Session has ended")

    token = (authorization or "").removeprefix(
        "Bearer "
    )

    participant = room["participants"].get(token)

    if participant is None:
        raise HTTPException(
            403, "You are no longer authorized"
        )

    if (room.get("source") == "jetson" and participant["role"] == "viewer"
            and participant.get("reconnect_deadline") is not None
            and asyncio.get_running_loop().time() >= participant["reconnect_deadline"]):
        raise HTTPException(403, "Viewer recovery window expired")

    return room, participant


def find_participant(room, participant_id):
    return next(
        (
            person
            for person in room["participants"].values()
            if person["id"] == participant_id
        ),
        None
    )


def session_state(room, participant):
    return {
        "session_id": room["id"],
        "source": room.get("source", "browser"),
        "media_security_policy": (
            "dtls_srtp_only" if room.get("source") == "jetson"
            else "dtls_srtp_plus_app_aes_gcm"
        ),
        "self_id": participant["id"],
        "code": (
            room["code"]
            if participant["role"] == "host"
            else None
        ),
        "locked": room["locked"],
        "host_online": any(p["role"] == "host" and p["id"] in room["sockets"] for p in room["participants"].values()),
        "host_reconnect_grace_seconds": PHYSICAL_RECONNECT_GRACE if room.get("physical_device_id") else BROWSER_RECONNECT_GRACE,
        "role": participant["role"],
        "participants": [
            {
                "id": person["id"],
                "name": person["name"],
                "role": person["role"]
            }
            for person in room["participants"].values()
        ]
    }


# ==========================================
# WEBSOCKET UTILITIES
# ==========================================

async def safe_send(socket, message):
    try:
        await socket.send_json(message)
    except (RuntimeError, WebSocketDisconnect, OSError):
        pass


async def safe_close(socket):
    try:
        await socket.close()
    except (RuntimeError, WebSocketDisconnect, OSError):
        pass


async def send_to(room, participant_id, message):
    socket = room["sockets"].get(participant_id)

    if socket:
        await safe_send(socket, message)


async def broadcast(room, message):
    for socket in list(room["sockets"].values()):
        await safe_send(socket, message)


async def end_room(room):
    sessions.pop(room["id"], None)

    sockets = list(room["sockets"].values())

    room["sockets"].clear()
    room["participants"].clear()

    for socket in sockets:
        await safe_send(
            socket,
            {"type": "session_ended"}
        )

        await safe_close(socket)


async def remove_viewer(
    room,
    participant,
    reason="removed"
):
    room["participants"].pop(
        participant["token"],
        None
    )

    socket = room["sockets"].pop(
        participant["id"],
        None
    )

    if socket:
        await safe_send(
            socket,
            {"type": reason}
        )

        await safe_close(socket)

    await broadcast(
        room,
        {
            "type": "peer_left",
            "peer_id": participant["id"]
        }
    )


# ==========================================
# WEBSITE ROUTES
# ==========================================

@app.get("/")
async def home():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/status")
async def status():
    return {
        "project": "SmartCare Shield",
        "server": "online"
    }


# ==========================================
# CREATE SESSION
# ==========================================

@app.post("/api/sessions")
async def create_session(
    data: CreateSession,
    response: Response,
    x_edge_registration: str = Header(default="")
):
    if data.source == "jetson":
        expected = os.environ.get("SMARTSHIELD_EDGE_REGISTRATION_KEY", "")
        if len(expected) < 32 or not secrets.compare_digest(
            expected.encode(), x_edge_registration.encode()
        ):
            raise HTTPException(403, "Edge registration denied")

    session_id = secrets.token_hex(16)

    host = create_participant(data.name, "host")

    room = {
        "id": session_id,
        "source": data.source,
        "code": generate_code(),
        "locked": False,
        "participants": {
            host["token"]: host
        },
        "sockets": {}
    }

    sessions[session_id] = room
    if data.source == "browser":
        deadline = asyncio.get_running_loop().time() + BROWSER_RECONNECT_GRACE
        room["host_reconnect_deadline"] = deadline
        asyncio.create_task(expire_disconnected_room(room, deadline))

    response.headers["Cache-Control"] = "no-store"
    return {
        "ice_config": ice_config_for(host),
        "token": host["token"],
        **session_state(room, host)
    }


# ==========================================
# JOIN SESSION
# ==========================================

@app.post("/api/sessions/join")
async def join_session(data: JoinSession, response: Response):

    code = data.code.strip().upper()

    room = next(
        (
            room
            for room in sessions.values()
            if room["code"] == code
        ),
        None
    )

    if room is None:
        raise HTTPException(
            404, "Invalid session code"
        )

    if room["locked"]:
        raise HTTPException(
            403, "This session is locked"
        )

    if room.get("source", "browser") != data.source:
        raise HTTPException(409, "Session source mismatch")
    if data.source == "jetson" and any(
        p["role"] == "viewer" for p in room["participants"].values()
    ):
        raise HTTPException(409, "Jetson lab supports one viewer")

    viewer = create_participant(
        data.name,
        "viewer"
    )

    room["participants"][viewer["token"]] = viewer
    # Reserve the single physical viewer slot only for a bounded interval
    # until the initial signaling authentication completes.
    if room.get("source") == "jetson":
        retain_physical_viewer(room, viewer)

    response.headers["Cache-Control"] = "no-store"
    return {
        "ice_config": ice_config_for(viewer),
        "token": viewer["token"],
        **session_state(room, viewer)
    }


# ==========================================
# SESSION STATUS
# ==========================================

@app.get("/api/sessions/{session_id}")
async def get_session(
    session_id: str,
    authorization: str = Header(default="")
):

    room, participant = authorize(
        session_id,
        authorization
    )

    return session_state(room, participant)


# ==========================================
# HOST CONTROLS
# ==========================================

@app.post("/api/sessions/{session_id}/action")
async def control_session(
    session_id: str,
    data: SessionAction,
    authorization: str = Header(default="")
):

    room, participant = authorize(
        session_id,
        authorization
    )

    if data.action == "leave":

        if participant["role"] == "host":
            await end_room(room)

        else:
            await remove_viewer(
                room,
                participant,
                "left"
            )

        return {"message": "Session left"}

    if participant["role"] != "host":
        raise HTTPException(
            403, "Only the host can do this"
        )

    if data.action == "lock":

        room["locked"] = True

    elif data.action == "unlock":

        room["locked"] = False

    elif data.action == "rotate_code":

        room["code"] = generate_code()

    elif data.action == "remove":

        target = find_participant(
            room,
            data.participant_id
        )

        if target is None:
            raise HTTPException(
                404, "Participant not found"
            )

        if target["role"] == "host":
            raise HTTPException(
                400, "Cannot remove the host"
            )

        room["code"] = generate_code()

        await remove_viewer(
            room,
            target
        )

    elif data.action == "end":

        await end_room(room)

        return {"message": "Session ended"}

    else:

        raise HTTPException(
            400, "Invalid action"
        )

    return session_state(room, participant)


# ==========================================
# WEBRTC SIGNALING SERVER
# ==========================================

@app.websocket("/ws/signaling/{session_id}")
async def signaling(
    websocket: WebSocket,
    session_id: str
):

    origin = websocket.headers.get("origin")
    host = websocket.headers.get("host")

    if origin is not None and origin not in (
        f"http://{host}",
        f"https://{host}"
    ):
        await websocket.close(code=1008)
        return

    await websocket.accept()

    room = None
    participant = None

    try:

        # Authenticate the WebSocket connection

        auth = await asyncio.wait_for(
            websocket.receive_json(),
            timeout=10
        )

        if (
            not isinstance(auth, dict)
            or auth.get("type") != "auth"
            or not isinstance(auth.get("token"), str)
        ):
            await websocket.close(code=1008)
            return

        try:

            room, participant = authorize(
                session_id,
                "Bearer " + auth["token"]
            )

        except HTTPException:

            await websocket.close(code=1008)
            return

        # Only authenticated native Jetson hosts may omit Origin.
        if origin is None and not (
            room.get("source") == "jetson"
            and participant["role"] == "host"
        ):
            await websocket.close(code=1008)
            return

        participant_id = participant["id"]

        if participant_id in room["sockets"]:
            await websocket.close(code=1008)
            return

        if participant["role"] == "host":
            deadline = room.get("host_reconnect_deadline")
            if deadline is not None and asyncio.get_running_loop().time() >= deadline:
                await websocket.close(code=1008)
                return
            room.pop("host_reconnect_deadline", None)

        if participant["role"] == "viewer" and room.get("source") == "jetson":
            deadline = participant.get("reconnect_deadline")
            if deadline is not None and asyncio.get_running_loop().time() >= deadline:
                await remove_viewer(room, participant, "left")
                await websocket.close(code=1008)
                return
            participant.pop("reconnect_deadline", None)

        room["sockets"][participant_id] = websocket

        # Tell the browser which peers are connected

        connected_viewers = [
            person["id"]
            for person in room["participants"].values()
            if person["role"] == "viewer"
            and person["id"] in room["sockets"]
        ]

        await safe_send(
            websocket,
            {
                "type": "ready",
                "viewers": connected_viewers
            }
        )

        # Notify the host about a new viewer

        if participant["role"] == "viewer":

            host_participant = next(
                (
                    person
                    for person in room[
                        "participants"
                    ].values()
                    if person["role"] == "host"
                ),
                None
            )

            if host_participant:

                await send_to(
                    room,
                    host_participant["id"],
                    {
                        "type": "peer_joined",
                        "peer_id": participant_id
                    }
                )

        # Relay WebRTC signaling messages

        while True:

            message = await websocket.receive_json()

            if not isinstance(message, dict):
                continue

            # Verify authorization again

            if (
                sessions.get(session_id) is not room
                or participant["token"]
                not in room["participants"]
            ):
                break

            message_type = message.get("type")
            target_id = message.get("target")
            payload = message.get("payload")

            if message_type not in (
                "offer",
                "answer",
                "ice_candidate"
            ):
                continue

            if not isinstance(payload, dict):
                continue

            target = find_participant(
                room,
                target_id
            )

            if target is None:
                continue

            # Only host-to-viewer connections

            if target["role"] == participant["role"]:
                continue

            if (
                message_type == "offer"
                and participant["role"] != "host"
            ):
                continue

            if (
                message_type == "answer"
                and participant["role"] != "viewer"
            ):
                continue

            await send_to(
                room,
                target_id,
                {
                    "type": message_type,
                    "sender": participant_id,
                    "payload": payload
                }
            )

    except (
        WebSocketDisconnect,
        asyncio.TimeoutError,
        ValueError,
        RuntimeError
    ):
        pass

    finally:

        if room and participant:

            participant_id = participant["id"]

            if (
                room["sockets"].get(participant_id)
                is websocket
            ):

                room["sockets"].pop(
                    participant_id,
                    None
                )

                if sessions.get(session_id) is room:

                    if participant["role"] == "host":
                        grace = (PHYSICAL_RECONNECT_GRACE if room.get("physical_device_id")
                                 else BROWSER_RECONNECT_GRACE)
                        deadline = asyncio.get_running_loop().time() + grace
                        room["host_reconnect_deadline"] = deadline
                        asyncio.create_task(expire_disconnected_room(room, deadline))
                        await broadcast(room, {"type": "peer_left", "peer_id": participant_id})

                    elif room.get("source", "browser") == "browser":
                        await broadcast(room, {
                            "type": "peer_left",
                            "peer_id": participant_id
                        })
                    else:
                        # Keep the physical viewer bearer and slot temporarily.
                        # An authenticated return cancels expiry and emits peer_joined.
                        retain_physical_viewer(room, participant)
                        await broadcast(room, {
                            "type": "peer_left",
                            "peer_id": participant_id
                        })

        await safe_close(websocket)

# ==========================================
# REC-01.5 — BROWSER HOST RECOVERY
# ==========================================

import hashlib
import time
from fastapi import Request

RECOVERY_COOKIE = "smartshield_host_recovery"
RECOVERY_TTL = 24 * 60 * 60
RECOVERY_PATH = "/api/host-recovery"


def check_recovery_origin(request):
    host = request.headers.get("host", "")

    local = request.url.hostname in (
        "127.0.0.1", "localhost", "::1"
    )

    allowed = {f"https://{host}"}

    if local:
        allowed.add(f"http://{host}")

    if request.headers.get("origin") not in allowed:
        raise HTTPException(
            403, "Invalid recovery request origin"
        )

    return not local or request.url.scheme == "https"


@app.post(RECOVERY_PATH + "/enable")
async def enable_host_recovery(
    request: Request,
    response: Response,
    session_id: str,
    authorization: str = Header(default="")
):
    secure = check_recovery_origin(request)

    room, participant = authorize(
        session_id, authorization
    )

    if (
        participant["role"] != "host"
        or room.get("source") != "browser"
    ):
        raise HTTPException(403, "Browser host only")

    secret = secrets.token_urlsafe(32)

    room["browser_recovery"] = {
        "digest": hashlib.sha256(
            secret.encode()
        ).hexdigest(),

        "expires": time.time() + RECOVERY_TTL
    }

    response.set_cookie(
        RECOVERY_COOKIE,
        room["id"] + "." + secret,
        max_age=RECOVERY_TTL,
        httponly=True,
        secure=secure,
        samesite="strict",
        path=RECOVERY_PATH
    )

    response.headers["Cache-Control"] = "no-store"

    return {"enabled": True}


@app.post(RECOVERY_PATH + "/resume")
async def resume_browser_host(
    request: Request,
    response: Response
):
    check_recovery_origin(request)

    saved = request.cookies.get(
        RECOVERY_COOKIE, ""
    )

    session_id, _, secret = saved.partition(".")

    room = sessions.get(session_id)

    record = (
        room.get("browser_recovery")
        if room else None
    )

    if (
        not secret
        or not record
        or time.time() >= record["expires"]
        or not secrets.compare_digest(
            record["digest"],
            hashlib.sha256(
                secret.encode()
            ).hexdigest()
        )
    ):
        raise HTTPException(
            404, "No recoverable host session"
        )

    if room.get("source") != "browser":
        raise HTTPException(403, "Browser host only")

    deadline = room.get("host_reconnect_deadline")

    if (
        deadline is not None
        and asyncio.get_running_loop().time() >= deadline
    ):
        raise HTTPException(
            410, "Session recovery window expired"
        )

    host = next(
        p for p in room["participants"].values()
        if p["role"] == "host"
    )

    if host["id"] in room["sockets"]:
        raise HTTPException(
            409,
            "Host still connected. Close the old tab and retry."
        )

    response.headers["Cache-Control"] = "no-store"

    return {
        **session_state(room, host),
        "token": host["token"],
        "ice_config": ice_config_for(host)
    }
