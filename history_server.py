
from pathlib import Path
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

import os
import sqlite3
import hashlib
import json
import math
import re

from fastapi import Header, HTTPException, Query
from pydantic import BaseModel, Field

from roi_server import app
from server import authorize


# ==========================================
# DATABASE CONFIGURATION
# ==========================================

DATA_DIR = Path(os.environ.get("SMARTSHIELD_DATA_DIR") or (Path(__file__).resolve().parent / "data"))

DATA_DIR.mkdir(parents=True, exist_ok=True)

DB_PATH = DATA_DIR / "smartshield.db"

MAX_ROWS = 20000
MAX_BATCH = 100


def utc_now():
    return datetime.now(timezone.utc).isoformat()


# ==========================================
# DATABASE CONNECTION
# ==========================================

@contextmanager
def database():

    connection = sqlite3.connect(
        DB_PATH,
        timeout=10
    )

    connection.row_factory = sqlite3.Row

    connection.execute("PRAGMA foreign_keys = ON")

    try:

        yield connection

        connection.commit()

    except Exception:

        connection.rollback()
        raise

    finally:

        connection.close()


# ==========================================
# INITIALIZE DATABASE TABLES
# ==========================================

def initialize_database():

    with database() as db:

        db.execute("PRAGMA journal_mode = WAL")

        db.executescript("""

            CREATE TABLE IF NOT EXISTS experiments (

                id TEXT PRIMARY KEY,

                owner_hash TEXT NOT NULL,

                label TEXT NOT NULL,

                role TEXT NOT NULL,

                created_at TEXT NOT NULL,

                updated_at TEXT NOT NULL

            );

            CREATE TABLE IF NOT EXISTS records (

                experiment_id TEXT NOT NULL,

                kind TEXT NOT NULL,

                row_index INTEGER NOT NULL,

                payload TEXT NOT NULL,

                PRIMARY KEY (
                    experiment_id,
                    kind,
                    row_index
                ),

                FOREIGN KEY (experiment_id)
                    REFERENCES experiments(id)
                    ON DELETE CASCADE

            );

            CREATE INDEX IF NOT EXISTS
                idx_experiment_owner

            ON experiments(owner_hash);

        """)


initialize_database()


# ==========================================
# HISTORY ACCESS CONTROL
# ==========================================

def owner_hash(key):

    if not re.fullmatch(
        r"[0-9a-fA-F]{64}",
        key or ""
    ):

        raise HTTPException(
            401,
            "Valid history access key required"
        )

    return hashlib.sha256(
        bytes.fromhex(key)
    ).hexdigest()


def get_owned_experiment(db, experiment_id, owner):

    row = db.execute(

        """
        SELECT *
        FROM experiments

        WHERE id = ?
        AND owner_hash = ?
        """,

        (experiment_id, owner)

    ).fetchone()

    if row is None:

        raise HTTPException(
            404,
            "Experiment not found"
        )

    return row


# ==========================================
# REQUEST MODELS
# ==========================================

class ExperimentCreate(BaseModel):

    experiment_id: UUID

    session_id: str = Field(
        min_length=1,
        max_length=128
    )

    label: str = Field(
        min_length=1,
        max_length=80
    )


class RecordBatch(BaseModel):

    kind: Literal["measurements", "events"]

    start_index: int = Field(
        ge=0,
        lt=MAX_ROWS
    )

    rows: list[dict] = Field(
        min_length=1,
        max_length=MAX_BATCH
    )


# ==========================================
# ALLOWED TELEMETRY FIELDS
# ==========================================

BASE_FIELDS = set("""

    timestamp_utc
    elapsed_seconds
    tab_visibility

""".split())


MEASUREMENT_FIELDS = set("""

    sample_index
    peer_alias

    network_data_available
    connection_state
    ice_state
    media_direction
    network_interval_seconds
    bandwidth_estimate_mbps
    rtt_ms
    jitter_ms
    packet_loss_pct
    packet_loss_source
    video_fps
    video_rtp_payload_mbps
    video_payload_bytes_total
    video_frames_total
    frame_width
    frame_height
    frames_dropped_total
    codec

    roi_data_available
    auto_roi_enabled
    manual_roi_count
    auto_roi_count
    manual_roi_area_pct
    auto_roi_area_pct
    combined_roi_area_pct
    background_area_pct
    ai_confidence_avg_pct
    ai_landmark_visibility_avg_pct
    ai_detection_mode
    ai_inference_ms

    module_telemetry_source
    encrypt_average_ms
    decrypt_average_ms
    encrypted_video_frames_total
    decrypted_video_frames_total
    encrypted_audio_frames_total
    decrypted_audio_frames_total
    crypto_failures_total

    adaptive_control_mode
    adaptive_profile
    background_linear_resolution_pct
    requested_video_cap_mbps
    processing_average_ms
    processing_fps

    dashboard_risk_score
    dashboard_risk_level
    dashboard_risk_coverage
    controller_action

    rescue_state
    frame_presentation_age_ms
    frame_age_source
    current_recovery_attempts
    signaling_state

""".split())


EVENT_FIELDS = {

    "event_type",
    "recovery_trigger",
    "attempt_number"

}


# ==========================================
# VALIDATE AND FILTER RECORDS
# ==========================================

def sanitize_record(row, kind, experiment):

    allowed = BASE_FIELDS | (

        MEASUREMENT_FIELDS

        if kind == "measurements"

        else EVENT_FIELDS

    )

    cleaned = {}

    for key, value in row.items():

        # Ignore fields outside the
        # permitted telemetry schema.

        if key not in allowed:
            continue

        if value is None:

            cleaned[key] = None

        elif isinstance(value, bool):

            cleaned[key] = value

        elif isinstance(value, (int, float)):

            if not math.isfinite(value):

                raise HTTPException(
                    400,
                    "Invalid numeric measurement"
                )

            cleaned[key] = value

        elif isinstance(value, str):

            if len(value) > 160:

                raise HTTPException(
                    400,
                    "Telemetry text too long"
                )

            cleaned[key] = value

        else:

            raise HTTPException(
                400,
                "Invalid telemetry value"
            )

    # Use experiment metadata from
    # the authorized database record.

    cleaned["experiment_id"] = experiment["id"]

    cleaned["experiment_label"] = experiment["label"]

    cleaned["role"] = experiment["role"]

    return cleaned


# ==========================================
# DATABASE STATUS
# ==========================================

@app.get("/api/history/status")
def history_status():

    with database() as db:

        db.execute("SELECT 1").fetchone()

    return {

        "status": "online",

        "database": "SQLite",

        "persistent": True,

        "schema_version": 1

    }


# ==========================================
# REGISTER A NEW EXPERIMENT
# ==========================================

@app.post("/api/history/experiments")
def create_experiment(

    data: ExperimentCreate,

    authorization: str = Header(default=""),

    x_history_key: str = Header(default="")

):

    owner = owner_hash(x_history_key)

    # Verify the participant belongs
    # to an active SmartCare session.

    room, participant = authorize(

        data.session_id,

        authorization

    )

    experiment_id = str(data.experiment_id)

    role = participant["role"]

    label = data.label.strip()

    if not label:

        raise HTTPException(
            400,
            "Experiment label is required"
        )

    now = utc_now()

    with database() as db:

        db.execute("BEGIN IMMEDIATE")

        existing = db.execute(

            "SELECT * FROM experiments WHERE id = ?",

            (experiment_id,)

        ).fetchone()

        if existing is not None:

            if existing["owner_hash"] != owner:

                raise HTTPException(
                    404,
                    "Experiment not found"
                )

            if (
                existing["role"] != role
                or existing["label"] != label
            ):

                raise HTTPException(
                    409,
                    "Experiment metadata mismatch"
                )

            return {

                "experiment_id": experiment_id,

                "status": "already_registered"

            }

        db.execute(

            """
            INSERT INTO experiments (

                id,
                owner_hash,
                label,
                role,
                created_at,
                updated_at

            )

            VALUES (?, ?, ?, ?, ?, ?)
            """,

            (

                experiment_id,

                owner,

                label,

                role,

                now,

                now

            )

        )

    return {

        "experiment_id": experiment_id,

        "status": "created"

    }


# ==========================================
# SAVE BATCHES OF MEASUREMENTS
# ==========================================

@app.post(
    "/api/history/experiments/{experiment_id}/records"
)
def save_records(

    experiment_id: UUID,

    data: RecordBatch,

    x_history_key: str = Header(default="")

):

    owner = owner_hash(x_history_key)

    experiment_id = str(experiment_id)

    if data.start_index + len(data.rows) > MAX_ROWS:

        raise HTTPException(
            400,
            "Experiment storage limit exceeded"
        )

    inserted = 0

    with database() as db:

        db.execute("BEGIN IMMEDIATE")

        experiment = get_owned_experiment(

            db,

            experiment_id,

            owner

        )

        for offset, row in enumerate(data.rows):

            cleaned = sanitize_record(

                row,

                data.kind,

                experiment

            )

            index = data.start_index + offset

            payload = json.dumps(

                cleaned,

                ensure_ascii=False,

                allow_nan=False,

                sort_keys=True

            )

            existing = db.execute(

                """
                SELECT payload
                FROM records

                WHERE experiment_id = ?
                AND kind = ?
                AND row_index = ?
                """,

                (

                    experiment_id,

                    data.kind,

                    index

                )

            ).fetchone()

            if existing is not None:

                if existing["payload"] != payload:

                    raise HTTPException(
                        409,
                        "Conflicting record index"
                    )

                # Already stored successfully.
                # Prevent duplicate records.

                continue

            db.execute(

                """
                INSERT INTO records (

                    experiment_id,

                    kind,

                    row_index,

                    payload

                )

                VALUES (?, ?, ?, ?)
                """,

                (

                    experiment_id,

                    data.kind,

                    index,

                    payload

                )

            )

            inserted += 1

        db.execute(

            """
            UPDATE experiments

            SET updated_at = ?

            WHERE id = ?
            """,

            (

                utc_now(),

                experiment_id

            )

        )

    return {

        "status": "saved",

        "received": len(data.rows),

        "inserted": inserted,

        "next_index":

            data.start_index + len(data.rows)

    }


# ==========================================
# LIST PREVIOUS EXPERIMENTS
# ==========================================

@app.get("/api/history/experiments")
def list_experiments(

    x_history_key: str = Header(default=""),

    limit: int = Query(
        default=100,
        ge=1,
        le=100
    ),

    offset: int = Query(
        default=0,
        ge=0
    )

):

    owner = owner_hash(x_history_key)

    with database() as db:

        rows = db.execute(

            """
            SELECT

                e.id,

                e.label,

                e.role,

                e.created_at,

                e.updated_at,

                (
                    SELECT COUNT(*)
                    FROM records r

                    WHERE r.experiment_id = e.id
                    AND r.kind = 'measurements'

                ) AS measurement_count,

                (
                    SELECT COUNT(*)
                    FROM records r

                    WHERE r.experiment_id = e.id
                    AND r.kind = 'events'

                ) AS event_count

            FROM experiments e

            WHERE e.owner_hash = ?

            ORDER BY e.created_at DESC, e.id

            LIMIT ? OFFSET ?
            """,

            (owner, limit, offset)

        ).fetchall()

        total = db.execute(

            """
            SELECT COUNT(*)
            FROM experiments
            WHERE owner_hash = ?
            """,

            (owner,)

        ).fetchone()[0]

    return {

        "experiments": [
            dict(row) for row in rows
        ],

        "total": total,

        "offset": offset

    }


# ==========================================
# RETRIEVE SAVED MEASUREMENTS
# ==========================================

@app.get(
    "/api/history/experiments/{experiment_id}/records"
)
def get_records(

    experiment_id: UUID,

    kind: Literal["measurements", "events"]
        = "measurements",

    offset: int = Query(
        default=0,
        ge=0
    ),

    limit: int = Query(
        default=500,
        ge=1,
        le=1000
    ),

    x_history_key: str = Header(default="")

):

    owner = owner_hash(x_history_key)

    experiment_id = str(experiment_id)

    with database() as db:

        experiment = get_owned_experiment(

            db,

            experiment_id,

            owner

        )

        rows = db.execute(

            """
            SELECT payload
            FROM records

            WHERE experiment_id = ?
            AND kind = ?

            ORDER BY row_index

            LIMIT ? OFFSET ?
            """,

            (

                experiment_id,

                kind,

                limit,

                offset

            )

        ).fetchall()

        total = db.execute(

            """
            SELECT COUNT(*)
            FROM records

            WHERE experiment_id = ?
            AND kind = ?
            """,

            (experiment_id, kind)

        ).fetchone()[0]

    return {

        "experiment_id": experiment_id,

        "label": experiment["label"],

        "role": experiment["role"],

        "kind": kind,

        "total": total,

        "offset": offset,

        "records": [

            json.loads(row["payload"])

            for row in rows

        ]

    }


# ==========================================
# DELETE SAVED EXPERIMENT
# ==========================================

@app.delete(
    "/api/history/experiments/{experiment_id}"
)
def delete_experiment(

    experiment_id: UUID,

    x_history_key: str = Header(default="")

):

    owner = owner_hash(x_history_key)

    experiment_id = str(experiment_id)

    with database() as db:

        db.execute("BEGIN IMMEDIATE")

        get_owned_experiment(

            db,

            experiment_id,

            owner

        )

        db.execute(

            """
            DELETE FROM experiments

            WHERE id = ?
            AND owner_hash = ?
            """,

            (experiment_id, owner)

        )

    return {

        "status": "deleted",

        "experiment_id": experiment_id

    }
