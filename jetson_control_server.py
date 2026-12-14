"""Experimental v2 control plane. Imports v1 media/feedback API unchanged.
Single worker only. Device identities durable; active physical rooms are NOT yet durable.
Use synthetic data; do not run alongside another backend using the same registry.
"""
import hashlib
import os
import secrets
import sqlite3
import time
from contextlib import asynccontextmanager, closing, contextmanager
from pathlib import Path
from fastapi import Header, HTTPException, Response, Request
from fastapi.responses import FileResponse, JSONResponse
import asyncio
import re
from pydantic import BaseModel, Field
from typing import Literal
import physical_edge_server as physical
from server import CreateSession, SessionAction, create_session, control_session, sessions, end_room
from roi_server import get_roi_state

app = physical.app
DEV = {}
ONLINE_SECONDS = 10
LEASE_SECONDS = 10
MAX_DEVICES = 8
DB_URL = os.environ.get('SMARTSHIELD_DEVICE_DATABASE_URL', '')
DB = Path(os.environ.get('SMARTSHIELD_DEVICE_DB', str(Path(os.environ.get('LOCALAPPDATA', str(Path.home()/'.local/share')))/'SmartShield'/'device_registry.sqlite3')))
TABLE = 'smartshield_lab_device_identity_v2'

@contextmanager
def connection():
    if DB_URL:
        import psycopg
        with psycopg.connect(DB_URL, connect_timeout=15) as c:
            yield c, '%s'
    else:
        DB.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with closing(sqlite3.connect(DB)) as c, c:
            if os.name == 'posix': DB.chmod(0o600)
            yield c, '?'

def load_registry():
    with connection() as (c, _):
        c.execute(f'CREATE TABLE IF NOT EXISTS {TABLE} (id TEXT PRIMARY KEY, name TEXT NOT NULL, digest TEXT NOT NULL)')
        rows=c.execute(f'SELECT id,name,digest FROM {TABLE}').fetchall()
    return {i: fresh(n,d) for i,n,d in rows}

def fresh(name,digest):
    return dict(name=name,digest=digest,session_id=None,last_seen=None,boot_id=None,
                desired='stopped',actual='unknown',command_id=secrets.token_hex(16),ack=None)

def set_desired(d,state):
    d.update(desired=state,command_id=secrets.token_hex(16),ack=None)

def online(d):
    return d['last_seen'] is not None and time.monotonic()-d['last_seen'] <= ONLINE_SECONDS

def active(d):
    room=sessions.get(d['session_id'])
    if room is None and d['session_id'] is not None:
        physical.DEVICES.pop(next((i for i, item in DEV.items() if item is d), ''), None)
        d['session_id']=None
        set_desired(d,'stopped')
    return room

def public(i,d):
    room=active(d)
    if not online(d) and d['desired'] != 'stopped':
        set_desired(d,'stopped')
    host=next((p for p in room['participants'].values() if p['role']=='host'),None) if room else None
    return dict(device_id=i,name=d['name'],online=online(d),session_id=d['session_id'],
        code=room['code'] if room else None, locked=room['locked'] if room else None,
        signaling_online=bool(host and host['id'] in room['sockets']),
        desired_camera=d['desired'],camera_state=d['actual'] if online(d) else 'unknown',
        command_id=d['command_id'],acknowledged=d['ack']==d['command_id'] and online(d),
        viewers=[{'id':p['id'],'name':p['name']} for p in room['participants'].values() if p['role']=='viewer'] if room else [])

def get(i):
    d=DEV.get(i)
    if not d: raise HTTPException(404,'Unknown device')
    return d

def device_auth(i,auth):
    d=DEV.get(i)
    token=auth.removeprefix('Bearer ') if auth.startswith('Bearer ') else ''
    if not d or not token or not secrets.compare_digest(d['digest'],hashlib.sha256(token.encode()).hexdigest()):
        raise HTTPException(403,'Device authorization denied')
    return d

class Enroll(BaseModel):
    name: str=Field(min_length=1,max_length=50)
class Beat(BaseModel):
    boot_id: str=Field(min_length=1,max_length=128)
    camera_state: Literal['started','stopped','error','unknown']
    applied_command_id: str | None=Field(default=None,max_length=64)
class Camera(BaseModel):
    state: Literal['started','stopped']
class Invite(BaseModel):
    action: Literal['lock','unlock','rotate_code','remove']
    participant_id: str=''

@app.post('/api/control/v2/devices/enroll')
async def enroll(data:Enroll,response:Response,x_edge_registration:str=Header(default='')):
    if not physical.secret_ok('SMARTSHIELD_EDGE_REGISTRATION_KEY',x_edge_registration): raise HTTPException(403,'Enrollment denied')
    if len(DEV)>=MAX_DEVICES: raise HTTPException(409,'Device limit reached')
    name=data.name.strip()
    if not name: raise HTTPException(400,'Name required')
    i=secrets.token_hex(16); token=secrets.token_urlsafe(32); h=hashlib.sha256(token.encode()).hexdigest()
    with connection() as (c,p): c.execute(f'INSERT INTO {TABLE} (id,name,digest) VALUES ({p},{p},{p})',(i,name,h))
    DEV[i]=fresh(name,h); response.headers['Cache-Control']='no-store'
    return {'protocol_version':2,'device_id':i,'device_token':token}

@app.post('/api/control/v2/devices/{i}/heartbeat')
async def heartbeat(i:str,data:Beat,response:Response,authorization:str=Header(default='')):
    d=device_auth(i,authorization); now=time.monotonic(); was_online=online(d)
    if d['last_seen'] is not None and now-d['last_seen']<0.5:
        raise HTTPException(429,'Heartbeat rate limit',headers={'Retry-After':'1','Cache-Control':'no-store'})
    room=active(d)
    if d['boot_id']!=data.boot_id or not was_online:
        # Fail closed after a new process/expired lease. Never auto-start camera.
        d['boot_id']=data.boot_id; set_desired(d,'stopped')
    d['last_seen']=now; d['actual']=data.camera_state
    if data.applied_command_id==d['command_id'] and data.camera_state==d['desired']:
        d['ack']=d['command_id']
    else: d['ack']=None
    assignment=None
    if room:
        record=physical.DEVICES.get(i)
        if record is None: raise HTTPException(409,'Device assignment missing')
        assignment=physical.assignment(record,room)
    response.headers['Cache-Control']='no-store'
    return {'protocol_version':2,'lease_seconds':LEASE_SECONDS,'heartbeat_interval_ms':1000,
        'command':{'id':d['command_id'],'camera':d['desired']},'assignment':assignment,'adaptive_roi_enabled':False}

@app.get('/api/control/v2/devices')
async def discover(response:Response,x_device_admin:str=Header(default='')):
    physical.require_admin(x_device_admin); response.headers['Cache-Control']='no-store'
    return {'devices':[public(i,d) for i,d in DEV.items()]}

@app.post('/api/control/v2/devices/{i}/session')
async def start_session(i:str,response:Response,x_device_admin:str=Header(default='')):
    physical.require_admin(x_device_admin); d=get(i)
    response.headers['Cache-Control']='no-store'
    if active(d): return public(i,d)
    if not online(d) or d['actual']!='stopped' or d['ack']!=d['command_id']:
        raise HTTPException(409,'Device must be online and acknowledge stopped state')
    result=await create_session(CreateSession(name=d['name'],source='jetson'),response,
        x_edge_registration=os.environ.get('SMARTSHIELD_EDGE_REGISTRATION_KEY',''))
    room=sessions[result['session_id']]; room['physical_device_id']=i; room['roi']=get_roi_state(room)
    room['roi']['auto_enabled']=False
    physical.DEVICES[i]={'digest':d['digest'],'session_id':room['id'],'last_seen':None,'ack_revision':None,'control_v2':True}
    d['session_id']=room['id']; set_desired(d,'stopped'); response.headers['Cache-Control']='no-store'
    return public(i,d)

@app.post('/api/control/v2/devices/{i}/camera')
async def camera(i:str,data:Camera,response:Response,x_device_admin:str=Header(default='')):
    physical.require_admin(x_device_admin); d=get(i)
    if data.state=='started' and (not active(d) or not online(d)):
        raise HTTPException(409,'An online device and active session are required')
    if data.state == 'started' and d['desired'] == 'stopped' and (d['actual'] != 'stopped' or d['ack'] != d['command_id']):
        raise HTTPException(409, 'Wait for stopped command acknowledgement')
    if d['desired']!=data.state: set_desired(d,data.state)
    response.headers['Cache-Control']='no-store'; return public(i,d)

@app.post('/api/control/v2/devices/{i}/invitation')
async def invitation(i:str,data:Invite,response:Response,x_device_admin:str=Header(default='')):
    physical.require_admin(x_device_admin); d=get(i); room=active(d)
    if not room: raise HTTPException(404,'No active session')
    host=next(p for p in room['participants'].values() if p['role']=='host')
    await control_session(room['id'],SessionAction(action=data.action,participant_id=data.participant_id),'Bearer '+host['token'])
    response.headers['Cache-Control']='no-store'; return public(i,d)

@app.delete('/api/control/v2/devices/{i}/session')
async def terminate(i:str,response:Response,x_device_admin:str=Header(default='')):
    physical.require_admin(x_device_admin); d=get(i); room=active(d)
    set_desired(d,'stopped'); d['session_id']=None; physical.DEVICES.pop(i,None)
    if room: await end_room(room)
    response.headers['Cache-Control']='no-store'; return public(i,d)

@app.delete('/api/control/v2/devices/{i}')
async def revoke(i:str,response:Response,x_device_admin:str=Header(default='')):
    physical.require_admin(x_device_admin); d=get(i); room=active(d)
    with connection() as (c,p): c.execute(f'DELETE FROM {TABLE} WHERE id={p}',(i,))
    DEV.pop(i,None); physical.DEVICES.pop(i,None)
    if room: await end_room(room)
    response.headers['Cache-Control']='no-store'; return {'revoked':True}

@app.get('/jetson-control', include_in_schema=False)
async def host_control_page():
    return FileResponse(Path(__file__).resolve().parent / 'static' / 'jetson-control.html', headers={'Cache-Control':'no-store'})

@app.middleware('http')
async def protect_managed_roi(request: Request, call_next):
    match=re.fullmatch(r'/api/sessions/([^/]+)/roi/mode',request.url.path)
    if match and request.method == 'PUT':
        room=sessions.get(match.group(1))
        if room and room.get('physical_device_id') in DEV:
            from server import authorize
            try:
                authorize(room['id'],request.headers.get('Authorization',''))
            except HTTPException as e:
                return JSONResponse({'detail':e.detail},status_code=e.status_code)
            return JSONResponse({'detail':'Automatic ROI settings disabled during controlled baseline validation'},status_code=409,headers={'Cache-Control':'no-store'})
    response=await call_next(request)
    if request.url.path.startswith('/api/control/v2/'):
        response.headers['Cache-Control']='no-store'
    return response

original_lifespan=app.router.lifespan_context
@asynccontextmanager
async def lifespan(application):
    import asyncio
    async with original_lifespan(application) as state:
        DEV.clear(); DEV.update(await asyncio.to_thread(load_registry))
        yield state
app.router.lifespan_context=lifespan
