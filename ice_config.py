"""Lab ICE configuration. Shared TURN secret stays server-side."""
import os
import time
import hmac
import hashlib
import base64


def urls(name, prefixes):
    values = [x.strip() for x in os.environ.get(name, '').split(',') if x.strip()]
    if any(not x.startswith(prefixes) or any(c.isspace() for c in x) or '@' in x for x in values):
        raise RuntimeError(f'Invalid {name}; use comma-separated ICE URLs without credentials')
    return values


STUN = urls('SMARTSHIELD_STUN_URLS', ('stun:', 'stuns:'))
TURN = urls('SMARTSHIELD_TURN_URLS', ('turn:', 'turns:'))
SECRET = os.environ.get('SMARTSHIELD_TURN_SECRET', '')
POLICY = os.environ.get('SMARTSHIELD_ICE_POLICY', 'all')
if bool(TURN) != bool(SECRET) or (TURN and len(SECRET) < 32):
    raise RuntimeError('TURN URLs and a strong shared secret must be configured together')
if POLICY not in ('all', 'relay') or (POLICY == 'relay' and not TURN):
    raise RuntimeError('ICE policy must be all, or relay with TURN configured')


def ice_config_for(participant):
    servers = []
    if STUN:
        servers.append({'urls': STUN})
    if TURN:
        # coturn REST-style short-lived credentials, not the shared secret.
        username = f'{int(time.time()) + 14400}:{participant["id"]}'
        credential = base64.b64encode(hmac.new(SECRET.encode(), username.encode(), hashlib.sha1).digest()).decode()
        servers.append({'urls': TURN, 'username': username, 'credential': credential})
    return {'iceServers': servers, 'iceTransportPolicy': POLICY}
