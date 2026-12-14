# zk-probe (temporary)

Local-only receiver for learning how the ZKTeco MB10-VL talks ADMS. It is a separate Next.js app
that reuses TeamTrack's installed `next`. It has no database access and is not part of TeamTrack's
build or routes. Delete this folder when protocol discovery is finished.

Run from the TeamTrack root:

    ZK_PROBE_ALLOW_IP=192.168.0.171,192.168.0.191 npx next dev tools/zk-probe --webpack -H 192.168.0.191 -p 8081

`--webpack` is required: Turbopack searches parent folders and would load TeamTrack's login middleware.

- Default (observe): every request is logged and answered with 503.
- `ZK_PROBE_MODE=handshake`: also answers the device's setup and heartbeat GET requests.
- Uploads (POST) are never confirmed in either mode.

Logs: `tools/zk-probe/captures/requests.jsonl` (git-ignored).

## TLS test (the MB10-VL starts with a TLS ClientHello)

`tls-listener.mjs` accepts TLS on the LAN address and forwards the decrypted requests to the probe on
127.0.0.1. Create the 14-day test certificate once: `tools/zk-probe/make-test-cert.sh 192.168.0.191`

Terminal 1:

    npx next dev tools/zk-probe --webpack -H 127.0.0.1 -p 8082

Terminal 2:

    ZK_PROBE_ALLOW_IP=192.168.0.171,192.168.0.191 node tools/zk-probe/tls-listener.mjs

Log: `captures/tls.jsonl`. Uploads are never confirmed, even if the probe answers 200. The certificate
and key (`certs/`, git-ignored) are for this LAN test only; never use them on a server.

## Handshake test

Start the probe (terminal 1) in handshake mode; the TLS listener command stays the same:

    ZK_PROBE_MODE=handshake ZK_HANDSHAKE_FORMAT=named npx next dev tools/zk-probe --webpack -H 127.0.0.1 -p 8082

- `ZK_HANDSHAKE_FORMAT`: `named` (default) or `digits`. Try `digits` if `named` gets no heartbeats.
- `ZK_HANDSHAKE_DELAY` (default 10) and `ZK_HANDSHAKE_ERROR_DELAY` (default 60), in seconds.
- Each log line has a `kind`: setup, heartbeat, device_info, attendance_upload,
  other_upload, command_result, unknown.

Observed from the MB10-VL: `options=all, language=69, pushver=2.4.1, DeviceType=att, PushOptionsFlag=1`,
user agent `iClock Proxy/1.09`, TLS 1.3, a new connection per request.

## Device-information test (ZK_ACK_OPTIONS=1)

After setup the device posts its own settings (`table=options`) and starts again when that is refused.
`ZK_ACK_OPTIONS=1` on BOTH the probe (handshake mode) and the TLS listener answers `OK` to that one
upload. Attendance, users, fingerprints, faces and photos still get 503. Restart both without the
variable to revert. POST log lines show `decision` and `reason`.

## Expected-user check (ZK_EXPECTED_USER_ID)

Set it on the probe only, for example `ZK_EXPECTED_USER_ID=2`. Attendance log lines then include
`matches_expected_user` (true/false, same order as `samples`) and `expected_user_totals`. User IDs stay
masked, neither ID is logged, and uploads still get 503. Leave it unset to turn it off.

## Forwarding to TeamTrack

The listener reads its `ZK_` settings from TeamTrack's `.env`; a value on the command line wins. With
`ZK_FORWARD_TEAMTRACK=1` there, this sends real punches to TeamTrack on `ZK_UPSTREAM_PORT`:

    node tools/zk-probe/tls-listener.mjs

For the probe tests above, add `ZK_FORWARD_TEAMTRACK=0 ZK_UPSTREAM_PORT=8082` to the listener command.
