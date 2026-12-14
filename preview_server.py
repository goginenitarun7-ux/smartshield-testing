"""Restricted, single-worker research preview. Not a clinical/public production service."""
import asyncio
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from collections import defaultdict
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse

ORIGIN = os.environ.get('SMARTSHIELD_PUBLIC_ORIGIN', '')
LOCAL = os.environ.get('SMARTSHIELD_PREVIEW_LOCAL_TEST') == '1'
url = urlsplit(ORIGIN)
if (not url.hostname or url.username or url.password or url.path or url.query or url.fragment
        or ORIGIN != f'{url.scheme}://{url.netloc}'
        or (LOCAL and not (url.scheme == 'http' and url.hostname == '127.0.0.1' and url.port))
        or (not LOCAL and url.scheme != 'https')):
    raise RuntimeError('Set SMARTSHIELD_PUBLIC_ORIGIN to the exact HTTPS origin (or explicit loopback test origin).')
KEY = os.environ.get('SMARTSHIELD_PREVIEW_ACCESS_KEY', '')
REG = os.environ.get('SMARTSHIELD_EDGE_REGISTRATION_KEY', '')
ADMIN = os.environ.get('SMARTSHIELD_DEVICE_ADMIN_KEY', '')
if min(map(len, (KEY, REG, ADMIN))) < 32 or len({KEY, REG, ADMIN}) != 3:
    raise RuntimeError('Preview, registration and administration keys must be distinct and at least 32 characters.')
if not os.environ.get('SMARTSHIELD_DATA_DIR') or not Path(os.environ['SMARTSHIELD_DATA_DIR']).is_absolute():
    raise RuntimeError('Set SMARTSHIELD_DATA_DIR to an absolute data directory; persistent disk required for durable history.')

from jetson_control_server import app as backend  # after config validation
from server import sessions, end_room

COOKIE = 'smartshield_preview'
TTL = 12 * 3600
MAX_BODY = 512 * 1024
MAX_ROOMS = 16
MAX_PARTICIPANTS = 4
MAX_SOCKETS = 64
STATIC = frozenset('jetson-control.html jetson-control.js index.html style.css app.js adaptive.js adaptive-worker.js body-detector.mjs crypto-worker.js edge.js encryption.js history.js ice-route.js jetson-receiver.js metrics.js navigation.css navigation.js rescue.js research.js risk.js roi.js vendor/coco-ssd.min.js vendor/tf.min.js vendor/coco/model.json vendor/coco/group1-shard1of5 vendor/coco/group1-shard2of5 vendor/coco/group1-shard3of5 vendor/coco/group1-shard4of5 vendor/coco/group1-shard5of5 vendor/mediapipe/pose_landmarker_lite.task vendor/mediapipe/vision_bundle.mjs vendor/mediapipe/wasm/vision_wasm_internal.js vendor/mediapipe/wasm/vision_wasm_internal.wasm vendor/mediapipe/wasm/vision_wasm_nosimd_internal.js vendor/mediapipe/wasm/vision_wasm_nosimd_internal.wasm'.split())
DEVICE = re.compile(r'/api/devices/[0-9a-f]{32}(?:/(?:session|roi|heartbeat|status|network-feedback))?\Z')
CONTROL_ENROLL = '/api/control/v2/devices/enroll'
CONTROL_HEARTBEAT = re.compile(r'/api/control/v2/devices/[0-9a-f]{32}/heartbeat\Z')
CONTROL_SESSION = re.compile(r'/api/control/v2/devices/[0-9a-f]{32}/session\Z')
SIGNAL = re.compile(r'/ws/signaling/[0-9a-f]{32}\Z')
LOGIN = '''<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SmartCare Shield | Restricted research preview</title><main style="max-width:420px;margin:12vh auto;padding:24px;font:16px system-ui"><h1>SmartCare Shield</h1><p>Restricted research preview. Use synthetic or consented nonclinical test video only.</p><form method="post" action="/preview/login"><label>Preview access key <input name="key" type="password" required maxlength="256" autocomplete="current-password" style="display:block;width:100%;margin:12px 0;padding:10px;box-sizing:border-box"></label><button>Enter preview</button></form><p>No patient data or clinical use.</p></main></html>'''


def sign(payload):
    return hmac.new(KEY.encode(), ('preview-cookie-v1:'+payload).encode(), hashlib.sha256).hexdigest()


def make_cookie():
    payload = str(int(time.time())+TTL)+'.'+secrets.token_hex(16)
    return payload+'.'+sign(payload)


def valid_cookie(headers):
    try:
        c = SimpleCookie(); c.load(headers.get('cookie',''))
        token = c[COOKIE].value
        if len(token)>160: return False
        exp, nonce, tag = token.split('.')
        now=int(time.time())
        return now < int(exp) <= now+TTL and len(nonce)==32 and hmac.compare_digest(sign(exp+'.'+nonce),tag)
    except (KeyError, ValueError, TypeError, CookieError):
        return False


class Preview:
    def __init__(self):
        self.minute = -1
        self.counts = defaultdict(int)
        self.sockets = 0
        self.creation_lock = asyncio.Lock()
        self.idle_since = {}

    def allowed(self, kind, limit):
        minute = int(time.monotonic()//60)
        if minute != self.minute:
            self.minute=minute; self.counts.clear()
        self.counts[kind]+=1
        return self.counts[kind]<=limit

    async def __call__(self, scope, receive, send):
        if scope['type']=='lifespan':
            return await backend(scope,receive,send)
        typ=scope['type']; path=scope['path']
        headers={k.decode('latin1').lower():v.decode('latin1') for k,v in scope['headers']}
        trusted=headers.get('host','').lower()==url.netloc.lower()
        origin=headers.get('origin')
        origin_ok=origin is None or origin==ORIGIN
        browser=valid_cookie(headers)
        async def protected_send(msg):
            if msg['type']=='http.response.start':
                existing=[(k,v) for k,v in msg.get('headers',[]) if k.lower() not in {b'cache-control',b'x-content-type-options',b'x-frame-options',b'referrer-policy',b'content-security-policy'}]
                existing.extend([(b'cache-control',b'no-store'),(b'x-content-type-options',b'nosniff'),(b'x-frame-options',b'DENY'),(b'referrer-policy',b'strict-origin' if path=='/' and scope.get('method')=='GET' and not browser else b'no-referrer'),(b'content-security-policy',b"frame-ancestors 'none'; base-uri 'self'; form-action 'self'")])
                if not LOCAL: existing.append((b'strict-transport-security',b'max-age=86400'))
                msg={**msg,'headers':existing}
            await send(msg)
        async def reply(response):
            await response(scope,receive,protected_send)
        async def error(status,detail):
            headers_out = {'Retry-After': str(max(1, 60 - int(time.monotonic() % 60)))} if status == 429 else None
            await reply(JSONResponse({'detail':detail},status_code=status,headers=headers_out))
        if typ=='websocket':
            if not trusted or not origin_ok or not SIGNAL.fullmatch(path) or (origin is not None and not browser) or self.sockets>=MAX_SOCKETS or not self.allowed('ws',120):
                await send({'type':'websocket.close','code':1008}); return
            # Origin-less connections remain subject to native Jetson host token checks in server.py.
            self.sockets+=1
            messages=[]
            closed=False
            async def limited_send(msg):
                nonlocal closed
                if closed: return
                if msg['type']=='websocket.close': closed=True
                await send(msg)
            async def limited_receive():
                msg=await receive()
                if msg['type']=='websocket.receive':
                    now=time.monotonic()
                    messages[:]=[t for t in messages if now-t<1]
                    messages.append(now)
                    size=len((msg.get('text') or '').encode())+len(msg.get('bytes') or b'')
                    if len(messages)>80 or size>65536:
                        await limited_send({'type':'websocket.close','code':1008})
                        return {'type':'websocket.disconnect','code':1008}
                return msg
            try: return await backend(scope,limited_receive,limited_send)
            finally: self.sockets-=1
        if typ!='http': return
        method=scope['method']
        if not trusted or not origin_ok:
            return await error(403,'Origin or host denied')
        if path=='/healthz' and method=='GET':
            return await reply(JSONResponse({'status':'ok','mode':'restricted-preview'}))
        if path in ('/docs','/redoc','/openapi.json','/docs/oauth2-redirect'):
            return await error(404,'Not found')
        if path.startswith('/static/') and path.removeprefix('/static/') not in STATIC:
            return await error(404,'Not found')
        if path=='/' and method=='GET' and not browser:
            return await reply(HTMLResponse(LOGIN))
        native=origin is None and (path=='/api/devices/register' or DEVICE.fullmatch(path)
            or (method=='POST' and (path==CONTROL_ENROLL or CONTROL_HEARTBEAT.fullmatch(path))))
        # Native V2 access is limited to enrollment and heartbeat; admin routes still need preview login.
        login=path=='/preview/login' and method=='POST'
        if not (browser or native or login or (path=='/api/status' and method=='GET')):
            return await error(401,'Preview access required')
        if not self.allowed('http',12000): return await error(429,'Preview request limit')
        if login and not self.allowed('login',20): return await error(429,'Preview login limit')
        creation = method=='POST' and (path in ('/api/sessions','/api/sessions/join','/api/devices/register',CONTROL_ENROLL) or bool(CONTROL_SESSION.fullmatch(path)))
        if creation and not self.allowed('create_join',60):
            return await error(429,'Session request limit')
        # Bounded buffered request; existing JSON APIs remain unchanged.
        body=bytearray()
        while True:
            msg=await receive()
            if msg['type']=='http.disconnect': return
            body.extend(msg.get('body',b''))
            if len(body)> (2048 if login else MAX_BODY): return await error(413,'Request too large')
            if not msg.get('more_body',False): break
        if login:
            if headers.get('content-type','').split(';')[0]!='application/x-www-form-urlencoded': return await error(415,'Form required')
            try: key=parse_qs(body.decode(),max_num_fields=3).get('key',[''])[0]
            except (ValueError,UnicodeError): return await error(400,'Invalid form')
            if not hmac.compare_digest(key.encode(),KEY.encode()): return await error(403,'Invalid preview access key')
            res=RedirectResponse('/',status_code=303)
            res.set_cookie(COOKIE,make_cookie(),max_age=TTL,httponly=True,secure=not LOCAL,samesite='strict',path='/')
            return await reply(res)
        delivered=False
        async def replay():
            nonlocal delivered
            if not delivered:
                delivered=True; return {'type':'http.request','body':bytes(body),'more_body':False}
            return await receive()
        if creation:
            async with self.creation_lock:
                # Retire abandoned, socketless rooms after 15 min. Active/reconnecting rooms are not touched.
                now=time.monotonic()
                for rid in list(self.idle_since):
                    if rid not in sessions: self.idle_since.pop(rid,None)
                for rid,room in list(sessions.items()):
                    if room['sockets'] or room.get('host_reconnect_deadline') is not None or room.get('physical_reconnect_deadline') is not None:
                        self.idle_since.pop(rid,None); continue
                    if now-self.idle_since.setdefault(rid,now)>900:
                        await end_room(room); self.idle_since.pop(rid,None)
                if path not in ('/api/sessions/join',CONTROL_ENROLL) and len(sessions)>=MAX_ROOMS: return await error(409,'Preview session limit')
                if path=='/api/sessions/join':
                    try:
                        value=json.loads(body); code=value.get('code','')
                        if isinstance(code,str):
                            room=next((r for r in sessions.values() if r['code']==code.strip().upper()),None)
                            if room and len(room['participants'])>=MAX_PARTICIPANTS: return await error(409,'Preview participant limit')
                    except (ValueError,AttributeError,TypeError): pass
                await backend(scope,replay,protected_send)
                for rid in sessions: self.idle_since.setdefault(rid,now)
                return
        return await backend(scope,replay,protected_send)

app=Preview()
