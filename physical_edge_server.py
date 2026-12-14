"""Private-lab physical device enrollment, session assignment and ROI control.
Start this ASGI module instead of edge_server. Single worker; in-memory credentials.
"""
import hashlib
import os
import secrets
import time
from fastapi import Header, HTTPException, Response
from pydantic import BaseModel, Field
from edge_server import app
from server import (CreateSession, create_session, sessions, session_state, end_room)
from roi_server import get_roi_state
from ice_config import ice_config_for

PROTOCOL = 1
DEVICES = {}
MAX_DEVICES = 8

class Registration(BaseModel):
    name: str = Field(min_length=1, max_length=50)

class Heartbeat(BaseModel):
    revision: int = Field(ge=0)


def secret_ok(name, supplied):
    expected = os.environ.get(name, '')
    return len(expected) >= 32 and secrets.compare_digest(expected.encode(), supplied.encode())


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def require_admin(key):
    if not secret_ok('SMARTSHIELD_DEVICE_ADMIN_KEY', key):
        raise HTTPException(403, 'Device administration denied')


def purge():
    for device_id, record in list(DEVICES.items()):
        if record['session_id'] not in sessions:
            DEVICES.pop(device_id, None)


def authorized_device(device_id, authorization):
    record = DEVICES.get(device_id)
    token = authorization.removeprefix('Bearer ') if authorization.startswith('Bearer ') else ''
    if not record or not token or not secrets.compare_digest(record['digest'], digest(token)):
        raise HTTPException(403, 'Device authorization lost')
    room = sessions.get(record['session_id'])
    if room is None or room.get('physical_device_id') != device_id:
        DEVICES.pop(device_id, None)
        raise HTTPException(410, 'Assigned session ended; register again')
    return record, room


def assignment(record, room):
    host = next(p for p in room['participants'].values() if p['role'] == 'host')
    return {**session_state(room, host), 'token': host['token'],
            'ice_config': ice_config_for(host), 'protocol_version': PROTOCOL,
            'device_id': room['physical_device_id'],
            'signaling_path': '/ws/signaling/' + room['id'], 'reconnect_grace_seconds': 60}


@app.post('/api/devices/register')
async def register(data: Registration, response: Response,
                   x_edge_registration: str = Header(default='')):
    if not secret_ok('SMARTSHIELD_EDGE_REGISTRATION_KEY', x_edge_registration):
        raise HTTPException(403, 'Edge registration denied')
    purge()
    if len(DEVICES) >= MAX_DEVICES:
        raise HTTPException(409, 'Lab device limit reached')
    result = await create_session(CreateSession(name=data.name, source='jetson'), response,
                                  x_edge_registration=x_edge_registration)
    device_id = secrets.token_hex(16)
    token = secrets.token_urlsafe(32)
    room = sessions[result['session_id']]
    room['physical_device_id'] = device_id
    record = {'digest': digest(token), 'session_id': room['id'],
              'last_seen': None, 'ack_revision': None}
    DEVICES[device_id] = record
    response.headers['Cache-Control'] = 'no-store'
    return {**assignment(record, room), 'device_token': token}


@app.get('/api/devices/{device_id}/session')
async def device_session(device_id: str, response: Response, authorization: str = Header(default='')):
    record, room = authorized_device(device_id, authorization)
    response.headers['Cache-Control'] = 'no-store'
    return assignment(record, room)


@app.get('/api/devices/{device_id}/roi')
async def device_roi(device_id: str, response: Response, authorization: str = Header(default='')):
    _, room = authorized_device(device_id, authorization)
    state = get_roi_state(room)
    response.headers['Cache-Control'] = 'no-store'
    return {'protocol_version': PROTOCOL, 'revision': state['revision'],
            'manual_regions': [{'id': r['id'], 'region': r['region']} for r in state['manual_regions']],
            'auto_enabled': state['auto_enabled'], 'detector_mode': state['detector_mode'],
            'targets': state['targets'], 'auto_epoch': state['auto_epoch']}


@app.post('/api/devices/{device_id}/heartbeat')
async def device_heartbeat(device_id: str, data: Heartbeat, authorization: str = Header(default='')):
    record, room = authorized_device(device_id, authorization)
    revision = get_roi_state(room)['revision']
    previous = record['ack_revision']
    if data.revision > revision or (previous is not None and data.revision < previous):
        raise HTTPException(409, 'Invalid acknowledgement revision; fetch latest ROI')
    record['last_seen'] = time.monotonic()
    record['ack_revision'] = data.revision
    return {'protocol_version': PROTOCOL, 'ack_revision': data.revision,
            'current_revision': revision, 'synchronized': revision == data.revision}


@app.get('/api/devices/{device_id}/status')
async def device_status(device_id: str, x_device_admin: str = Header(default='')):
    require_admin(x_device_admin)
    record = DEVICES.get(device_id)
    if not record or record['session_id'] not in sessions:
        raise HTTPException(404, 'No active device')
    room = sessions[record['session_id']]
    host = next(p for p in room['participants'].values() if p['role'] == 'host')
    last = record['last_seen']
    return {'device_id': device_id, 'session_id': room['id'],
            'heartbeat_online': last is not None and time.monotonic() - last <= 10,
            'signaling_online': host['id'] in room['sockets'],
            'ack_revision': record['ack_revision'], 'current_revision': get_roi_state(room)['revision']}


@app.delete('/api/devices/{device_id}')
async def revoke(device_id: str, x_device_admin: str = Header(default='')):
    require_admin(x_device_admin)
    record = DEVICES.get(device_id)
    if record and record.get('control_v2'):
        raise HTTPException(409, 'Use v2 device revocation')
    record = DEVICES.pop(device_id, None)
    if record is None:
        raise HTTPException(404, 'No active device')
    room = sessions.get(record['session_id'])
    if room is not None:
        await end_room(room)
    return {'revoked': True}

# DEP-02: receiver network feedback, independent protocol version.
from typing import Literal
from pydantic import ConfigDict
from server import authorize as authorize_participant

FEEDBACK_VERSION = 1
FEEDBACK_TTL_MS = 3500
import math
FEEDBACK_MIN_INTERVAL_MS = int(os.environ.get("SMARTSHIELD_FEEDBACK_MIN_INTERVAL_MS", "500"))
if not 500 <= FEEDBACK_MIN_INTERVAL_MS <= 2000:
    raise RuntimeError("SMARTSHIELD_FEEDBACK_MIN_INTERVAL_MS must be 500..2000")


class NetworkFeedback(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    protocol_version: Literal[1]
    peer_id: str = Field(min_length=1, max_length=64)
    rtt_ms: float | None = Field(ge=0, allow_inf_nan=False)
    jitter_ms: float | None = Field(ge=0, allow_inf_nan=False)
    packet_loss_pct: float | None = Field(ge=0, le=100, allow_inf_nan=False)
    received_bitrate_bps: float | None = Field(ge=0, allow_inf_nan=False)
    available_incoming_bitrate_bps: float | None = Field(ge=0, allow_inf_nan=False)
    decoded_fps: float | None = Field(ge=0, allow_inf_nan=False)
    sample_window_ms: float | None = Field(gt=0, allow_inf_nan=False)


@app.post('/api/sessions/{session_id}/network-feedback')
async def submit_network_feedback(session_id: str, data: NetworkFeedback,
                                  response: Response, authorization: str = Header(default='')):
    room, viewer = authorize_participant(session_id, authorization)
    if viewer['role'] != 'viewer' or room.get('source') != 'jetson' or not room.get('physical_device_id'):
        raise HTTPException(403, 'Physical Jetson viewer only')
    host = next(p for p in room['participants'].values() if p['role'] == 'host')
    if data.peer_id != host['id']:
        raise HTTPException(409, 'Feedback peer mismatch')
    vs = room['sockets'].get(viewer['id'])
    hs = room['sockets'].get(host['id'])
    if vs is None or hs is None:
        raise HTTPException(409, 'Both signaling peers must be connected')
    now = time.monotonic()
    # One viewer per physical session. Rate state survives socket replacement;
    # it is separate from the latest accepted sample and never refreshes its TTL.
    old = room.get('network_feedback_rate')
    if old and old['viewer_id'] == viewer['id']:
        remaining = FEEDBACK_MIN_INTERVAL_MS / 1000 - (now - old['accepted_at'])
        if remaining > 0:
            raise HTTPException(429, 'Feedback rate limit', headers={
                'Retry-After': str(max(1, math.ceil(remaining))),
                'Cache-Control': 'no-store'
            })
    room['network_feedback_rate'] = {'viewer_id': viewer['id'], 'accepted_at': now}
    seq = room.get('network_feedback_sequence', 0) + 1
    room['network_feedback_sequence'] = seq
    room['network_feedback'] = {'sequence': seq, 'received_at': now,
        'viewer_id': viewer['id'], 'viewer_socket': vs, 'host_socket': hs,
        'sample': data.model_dump(exclude={'protocol_version', 'peer_id'})}
    response.headers['Cache-Control'] = 'no-store'
    return {'protocol_version': FEEDBACK_VERSION, 'sequence': seq, 'accepted': True}


@app.get('/api/devices/{device_id}/network-feedback')
async def get_network_feedback(device_id: str, response: Response, authorization: str = Header(default='')):
    _, room = authorized_device(device_id, authorization)
    response.headers['Cache-Control'] = 'no-store'
    host = next(p for p in room['participants'].values() if p['role'] == 'host')
    viewer = next((p for p in room['participants'].values() if p['role'] == 'viewer'), None)
    hs = room['sockets'].get(host['id'])
    vs = room['sockets'].get(viewer['id']) if viewer else None
    result = {'protocol_version': FEEDBACK_VERSION, 'session_id': room['id'],
              'status': 'waiting', 'sequence': None, 'age_ms': None,
              'ttl_ms': FEEDBACK_TTL_MS, 'sample': None}
    if hs is None or vs is None:
        result['status'] = 'disconnected'
        return result
    record = room.get('network_feedback')
    if not record or record['viewer_socket'] is not vs or record['host_socket'] is not hs:
        return result
    age = max(0, int((time.monotonic() - record['received_at']) * 1000))
    result.update(sequence=record['sequence'], age_ms=age)
    if age >= FEEDBACK_TTL_MS:
        result['status'] = 'stale'
    else:
        result.update(status='live', sample=record['sample'])
    return result
