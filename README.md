# SmartShield isolated JET-04 integration test

Restricted research testing only; no patient data. Single worker.
Start: python -m uvicorn preview_server:app --host 0.0.0.0 --port "$PORT" --workers 1
Health: /healthz. Browser: log in at / then open /jetson-control.

Required environment variables: SMARTSHIELD_PUBLIC_ORIGIN (exact HTTPS origin),
SMARTSHIELD_PREVIEW_ACCESS_KEY, SMARTSHIELD_EDGE_REGISTRATION_KEY,
SMARTSHIELD_DEVICE_ADMIN_KEY (three distinct random secrets, minimum 32 characters),
SMARTSHIELD_DATA_DIR (absolute directory, separate from other services).
Optional: SMARTSHIELD_DEVICE_DB (absolute isolated SQLite path) or
SMARTSHIELD_DEVICE_DATABASE_URL (separate test PostgreSQL database only;
not live-validated). SQLite on an ephemeral host is not durable.
Optional existing STUN/TURN configuration; use test credentials.
Do not set SMARTSHIELD_PREVIEW_LOCAL_TEST on a public host.
Device and session state are separate; sessions are not durable across restart.
No browser cloud persistence launcher is enabled in this snapshot.
