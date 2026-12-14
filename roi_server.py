from typing import Literal

from server import app, authorize
from fastapi import Header, HTTPException
from pydantic import BaseModel, Field
import secrets
import time


# ==========================================
# CONFIGURATION
# ==========================================

MAX_MANUAL_REGIONS = 32
MAX_AUTO_REGIONS = 40

BODY_TARGETS = {
    "head", "shoulders", "chest", "abdomen",
    "left_arm", "right_arm",
    "left_elbow", "right_elbow",
    "left_hand", "right_hand",
    "left_leg", "right_leg",
    "left_knee", "right_knee",
    "left_foot", "right_foot"
}


# ==========================================
# DATA MODELS
# ==========================================

class Region(BaseModel):

    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)

    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)


class ManualUpdate(BaseModel):

    region: Region


class AutoSettings(BaseModel):

    detector_mode: Literal[
        "objects", "body", "hybrid"
    ] | None = None

    enabled: bool | None = None

    targets: list[str] | None = Field(
        default=None,
        max_length=80
    )


class Detection(BaseModel):

    region: Region

    object_name: str = Field(
        min_length=1,
        max_length=80
    )

    confidence: float = Field(
        ge=0,
        le=1
    )


class AutoResult(BaseModel):

    detections: list[Detection] = Field(
        max_length=MAX_AUTO_REGIONS
    )

    inference_ms: float | None = Field(
        default=None,
        ge=0
    )

    expected_epoch: int = Field(ge=0)


# ==========================================
# SHARED ROI STATE
# ==========================================

def get_roi_state(room):

    if "roi" not in room:

        room["roi"] = {

            "manual_regions": [],

            "auto_regions": [],

            "auto_enabled": False,

            "detector_mode": "objects",

            "targets": [
                "bottle",
                "head",
                "left_hand",
                "right_hand"
            ],

            "inference_ms": None,

            "auto_epoch": 0,

            "auto_updated_at": None,

            "revision": 0

        }

    state = room["roi"]

    # Expire old automatic detections if
    # the host stops publishing new results.

    updated = state["auto_updated_at"]

    if (
        updated is not None
        and time.monotonic() - updated > 5
    ):

        state["auto_regions"] = []
        state["inference_ms"] = None
        state["auto_updated_at"] = None
        state["revision"] += 1

    return state


def public_state(state):

    # Do not expose server monotonic timestamps.

    return {
        key: value
        for key, value in state.items()
        if key != "auto_updated_at"
    }


# ==========================================
# VALIDATE ROI COORDINATES
# ==========================================

def validate_region(region):

    if (
        region.x + region.width > 1.0000001
        or region.y + region.height > 1.0000001
    ):

        raise HTTPException(
            400,
            "ROI outside video boundaries"
        )

    return region.model_dump()


# ==========================================
# GET ALL ROI REGIONS
# ==========================================

@app.get("/api/sessions/{session_id}/roi")
async def get_roi(
    session_id: str,
    authorization: str = Header(default="")
):

    room, participant = authorize(
        session_id,
        authorization
    )

    return public_state(
        get_roi_state(room)
    )


# ==========================================
# ADD A NEW MANUAL ROI
# ==========================================

@app.post("/api/sessions/{session_id}/roi/manual")
async def add_manual_roi(
    session_id: str,
    data: ManualUpdate,
    authorization: str = Header(default="")
):

    room, participant = authorize(
        session_id,
        authorization
    )

    state = get_roi_state(room)

    if (
        len(state["manual_regions"])
        >= MAX_MANUAL_REGIONS
    ):

        raise HTTPException(
            400,
            "Maximum manual ROI limit reached"
        )

    region = validate_region(data.region)

    state["manual_regions"].append({

        "id": secrets.token_hex(8),

        "region": region,

        "selected_by": participant["name"],

        "selected_by_role": participant["role"]

    })

    state["revision"] += 1

    return public_state(state)


# ==========================================
# DELETE ONE MANUAL ROI
# ==========================================

@app.delete(
    "/api/sessions/{session_id}/roi/manual/{region_id}"
)
async def delete_manual_roi(
    session_id: str,
    region_id: str,
    authorization: str = Header(default="")
):

    room, participant = authorize(
        session_id,
        authorization
    )

    state = get_roi_state(room)

    state["manual_regions"] = [

        item
        for item in state["manual_regions"]
        if item["id"] != region_id

    ]

    state["revision"] += 1

    return public_state(state)


# ==========================================
# CLEAR ALL MANUAL REGIONS
# ==========================================

@app.delete("/api/sessions/{session_id}/roi/manual")
async def clear_manual_roi(
    session_id: str,
    authorization: str = Header(default="")
):

    room, participant = authorize(
        session_id,
        authorization
    )

    state = get_roi_state(room)

    state["manual_regions"] = []

    state["revision"] += 1

    return public_state(state)


# ==========================================
# AUTOMATIC ROI SETTINGS
# ==========================================

@app.put("/api/sessions/{session_id}/roi/mode")
async def update_auto_settings(
    session_id: str,
    data: AutoSettings,
    authorization: str = Header(default="")
):

    room, participant = authorize(
        session_id,
        authorization
    )

    state = get_roi_state(room)

    enabled = (
        data.enabled
        if data.enabled is not None
        else state["auto_enabled"]
    )

    detector_mode = (
        data.detector_mode
        if data.detector_mode is not None
        else state["detector_mode"]
    )

    targets = state["targets"]

    if data.targets is not None:

        targets = sorted(set(

            item.strip().lower()

            for item in data.targets

            if item.strip()

        ))

        if any(len(item) > 80 for item in targets):

            raise HTTPException(
                400,
                "Invalid target name"
            )

        if "any" in targets:

            targets = sorted(
                {"any"} | (
                    set(targets) & BODY_TARGETS
                )
            )

    if (
        enabled != state["auto_enabled"]
        or targets != state["targets"]
        or detector_mode != state["detector_mode"]
    ):

        state.update({

            "auto_enabled": enabled,

            "detector_mode": detector_mode,

            "targets": targets,

            "auto_regions": [],

            "inference_ms": None,

            "auto_updated_at": None,

            "auto_epoch":
                state["auto_epoch"] + 1,

            "revision":
                state["revision"] + 1

        })

    return public_state(state)


# ==========================================
# PUBLISH MULTIPLE AI DETECTIONS
# ==========================================

@app.put("/api/sessions/{session_id}/roi/auto")
async def update_auto_roi(
    session_id: str,
    data: AutoResult,
    authorization: str = Header(default="")
):

    room, participant = authorize(
        session_id,
        authorization
    )

    if participant["role"] != "host":

        raise HTTPException(
            403,
            "Only host can publish AI detections"
        )

    state = get_roi_state(room)

    # Reject results from old AI settings.

    if (
        not state["auto_enabled"]

        or state["auto_epoch"]
        != data.expected_epoch
    ):

        raise HTTPException(
            409,
            "Automatic ROI settings changed"
        )

    results = []

    for detection in data.detections:

        name = detection.object_name.lower()

        is_body = name in BODY_TARGETS

        mode = state["detector_mode"]

        if is_body:

            allowed = (
                mode in ("body", "hybrid")
                and name in state["targets"]
            )

        else:

            allowed = (
                mode in ("objects", "hybrid")
                and (
                    "any" in state["targets"]
                    or name in state["targets"]
                )
            )

        if not allowed:

            raise HTTPException(
                400,
                "Detection target or model mismatch"
            )

        results.append({

            "region":
                validate_region(detection.region),

            "object_name": name,

            "confidence_kind": (
                "landmark_visibility"
                if is_body
                else "object_confidence"
            ),

            "confidence":
                detection.confidence

        })

    state["auto_regions"] = results

    state["inference_ms"] = data.inference_ms

    state["auto_updated_at"] = time.monotonic()

    state["revision"] += 1

    return public_state(state)
