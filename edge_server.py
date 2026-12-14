
import hashlib
import secrets
import time

from fastapi import Header, HTTPException
from pydantic import BaseModel, Field

from history_server import app
from server import authorize, sessions
from roi_server import get_roi_state


PROTOCOL = 1


class Heartbeat(BaseModel):

    revision: int = Field(ge=0)


# ==========================================
# HOST AUTHORIZATION
# ==========================================

def host_room(session_id, authorization):

    room, participant = authorize(
        session_id,
        authorization
    )

    if participant["role"] != "host":

        raise HTTPException(403, "Host only")

    return room


# ==========================================
# EDGE DEVICE AUTHORIZATION
# ==========================================

def edge_room(session_id, token):

    room = sessions.get(session_id)

    pair = room.get("edge_lab") if room else None

    digest = hashlib.sha256(
        token.encode()
    ).hexdigest()

    if not pair or not secrets.compare_digest(
        pair["digest"], digest
    ):

        raise HTTPException(
            403,
            "Invalid edge credential"
        )

    return room, pair


# ==========================================
# PAIR EDGE DEVICE
# ==========================================

@app.post("/api/sessions/{session_id}/edge/pair")
async def pair_edge(
    session_id: str,
    authorization: str = Header(default="")
):

    room = host_room(
        session_id,
        authorization
    )

    token = secrets.token_urlsafe(32)

    room["edge_lab"] = {

        "digest": hashlib.sha256(
            token.encode()
        ).hexdigest(),

        "last_seen": None,

        "ack_revision": None

    }

    return {

        "schema_version": PROTOCOL,

        "edge_token": token,

        "simulated": True

    }


# ==========================================
# SEND SHARED ROI SETTINGS TO EDGE
# ==========================================

@app.get("/api/sessions/{session_id}/edge/roi")
async def edge_roi(
    session_id: str,
    x_edge_token: str = Header(default="")
):

    room, pair = edge_room(
        session_id,
        x_edge_token
    )

    state = get_roi_state(room)

    return {

        "schema_version": PROTOCOL,

        "revision": state["revision"],

        "manual_regions": [

            {

                "id": region["id"],

                "region": region["region"]

            }

            for region in state["manual_regions"]

        ],

        "auto_enabled": state["auto_enabled"],

        "detector_mode": state["detector_mode"],

        "targets": state["targets"]

    }


# ==========================================
# DEVICE HEARTBEAT AND ACKNOWLEDGEMENT
# ==========================================

@app.post(
    "/api/sessions/{session_id}/edge/heartbeat"
)
async def heartbeat(
    session_id: str,
    data: Heartbeat,
    x_edge_token: str = Header(default="")
):

    room, pair = edge_room(
        session_id,
        x_edge_token
    )

    if data.revision > get_roi_state(room)["revision"]:

        raise HTTPException(
            409,
            "Unknown revision"
        )

    if (

        pair["ack_revision"] is not None

        and data.revision < pair["ack_revision"]

    ):

        raise HTTPException(
            409,
            "Outdated acknowledgement"
        )

    pair["ack_revision"] = data.revision

    pair["last_seen"] = time.monotonic()

    return {

        "status": "received",

        "simulated": True

    }


# ==========================================
# EDGE CONNECTION STATUS
# ==========================================

@app.get("/api/sessions/{session_id}/edge/status")
async def edge_status(
    session_id: str,
    authorization: str = Header(default="")
):

    room = host_room(
        session_id,
        authorization
    )

    pair = room.get("edge_lab")

    last = pair["last_seen"] if pair else None

    age = (
        time.monotonic() - last
        if last is not None
        else None
    )

    return {

        "schema_version": PROTOCOL,

        "simulated": True,

        "paired": pair is not None,

        "online": age is not None and age <= 10,

        "ack_revision":
            pair["ack_revision"] if pair else None,

        "current_revision":
            get_roi_state(room)["revision"]

    }
