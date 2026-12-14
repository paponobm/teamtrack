// TEMPORARY local TLS front for zk-probe. Diagnostic use on the office LAN only.
//
//   device --TLS--> this listener (LAN address) --HTTP--> zk-probe (127.0.0.1)
//
// Logs connection facts only: ClientHello options, handshake result, method, path and status.
// Never logs request bodies, query strings, the serial number or raw decrypted bytes.
// Uses Node's normal TLS defaults (TLS 1.2+); nothing is weakened to make a device connect.

import { appendFile, mkdir, stat } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

const here = path.dirname(fileURLToPath(import.meta.url))
// Settings come from TeamTrack's .env (ZK_ names only). A value given on the command line wins.
try {
    for (const [name, value] of Object.entries(parseEnv(readFileSync(path.join(here, '../../.env'), 'utf8')))) {
        if (name.startsWith('ZK_')) process.env[name] ??= value
    }
} catch (err) {
    if (err.code !== 'ENOENT') throw err
}
const HOST = process.env.ZK_TLS_HOST || '192.168.0.191'
const PORT = Number(process.env.ZK_TLS_PORT || 8081)
const UPSTREAM_HOST = process.env.ZK_UPSTREAM_HOST || '127.0.0.1'
const UPSTREAM_PORT = Number(process.env.ZK_UPSTREAM_PORT || 8082)
const ALLOWED = (process.env.ZK_PROBE_ALLOW_IP || '').split(',').map(s => s.trim()).filter(Boolean)
const LOG_DIR = path.join(here, 'captures')
const LOG_FILE = path.join(LOG_DIR, 'tls.jsonl')
const MAX_LOG_BYTES = 5 * 1024 * 1024
const HELLO_TIMEOUT_MS = 10_000

// Off by default. Lets ONE kind of upload be confirmed: the device-information report (table=options).
const ACK_OPTIONS = process.env.ZK_ACK_OPTIONS === '1'

// Off by default. ZK_FORWARD_TEAMTRACK=1 sends requests to a local TeamTrack receiver (/api/iclock) with
// its proxy secret, and passes ITS answers to the device. Attendance can then really be confirmed, so the
// device may not send those punches again. The 503 safety net below applies only to the probe.
const TEAMTRACK = process.env.ZK_FORWARD_TEAMTRACK === '1'
const PROXY_SECRET = process.env.ZK_PROXY_SECRET || ''
if (TEAMTRACK && PROXY_SECRET.length < 32) {
    console.error('ZK_FORWARD_TEAMTRACK=1 needs ZK_PROXY_SECRET (32+ characters, same as TeamTrack).')
    process.exit(1)
}

if (ALLOWED.length === 0) {
    console.error('Set ZK_PROBE_ALLOW_IP to the device address (and this PC for curl tests).')
    process.exit(1)
}
let key, cert
try {
    key = readFileSync(path.join(here, 'certs/test-key.pem'))
    cert = readFileSync(path.join(here, 'certs/test-cert.pem'))
} catch {
    console.error('No test certificate. Run: tools/zk-probe/make-test-cert.sh ' + HOST)
    process.exit(1)
}

let writing = Promise.resolve()
function log(event, data) {
    const line = JSON.stringify({ at: new Date().toISOString(), event, ...data })
    console.log(`[zk-tls] ${line}`)
    writing = writing.then(async () => {
        await mkdir(LOG_DIR, { recursive: true, mode: 0o700 })
        const size = await stat(LOG_FILE).then(s => s.size, () => 0)
        if (size < MAX_LOG_BYTES) await appendFile(LOG_FILE, line + '\n', { mode: 0o600 })
    }).catch(err => console.error('[zk-tls] could not write log:', err.message))
}

const VERSIONS = { 0x0301: 'TLS1.0', 0x0302: 'TLS1.1', 0x0303: 'TLS1.2', 0x0304: 'TLS1.3' }
const versionName = v => VERSIONS[v] || null

/** Reads the (unencrypted) ClientHello: what the device offers before any certificate is sent. */
function parseClientHello(buf) {
    try {
        let p = 5 + 4 // record header + handshake header
        const legacy = buf.readUInt16BE(p); p += 2 + 32
        p += 1 + buf[p] // session id
        const cipherBytes = buf.readUInt16BE(p); p += 2 + cipherBytes
        p += 1 + buf[p] // compression
        const out = { versions: [versionName(legacy)], ciphers_offered: cipherBytes / 2, server_name: null, alpn: [] }
        const end = p + 2 + buf.readUInt16BE(p); p += 2
        while (p + 4 <= end) {
            const type = buf.readUInt16BE(p), len = buf.readUInt16BE(p + 2), d = buf.subarray(p + 4, p + 4 + len)
            if (type === 0 && len > 5) out.server_name = d.subarray(5, 5 + d.readUInt16BE(3)).toString('latin1').replace(/[^\w.:-]/g, '?').slice(0, 100)
            if (type === 16) for (let i = 2; i < d.length; i += 1 + d[i]) out.alpn.push(d.subarray(i + 1, i + 1 + d[i]).toString('latin1').replace(/[^\w./-]/g, '?'))
            if (type === 43) out.versions = Array.from({ length: d[0] >> 1 }, (_, i) => versionName(d.readUInt16BE(1 + i * 2))).filter(Boolean)
            p += 4 + len
        }
        return out
    } catch {
        return { note: 'ClientHello could not be fully read' }
    }
}

/** Plain-language meaning of a failed handshake. */
function explain(code) {
    if (/UNKNOWN_CA|BAD_CERTIFICATE|CERTIFICATE_UNKNOWN|UNSUPPORTED_CERTIFICATE/.test(code)) return 'CERTIFICATE REJECTED: the device does not trust or accept this certificate'
    if (/CERTIFICATE_EXPIRED/.test(code)) return 'CERTIFICATE REJECTED as expired or not yet valid: check the device clock'
    if (/UNSUPPORTED_PROTOCOL|PROTOCOL_VERSION|VERSION_TOO_LOW/.test(code)) return 'No common TLS version'
    if (/NO_SHARED_CIPHER|HANDSHAKE_FAILURE|NO_SUITABLE/.test(code)) return 'No common cipher or signature type'
    if (/ECONNRESET|EPIPE|EOF|HANDSHAKE_TIMEOUT/.test(code)) return 'Device closed the connection or went silent during the handshake. Possible certificate rejection, but not proven'
    return 'Handshake failed for another reason: see the code'
}

const safePath = url => { // drops the query, which holds the serial number
    const p = String(url || '').split('?')[0].slice(0, 120)
    return /^\/iclock(\/|$)/i.test(p) ? p : '<path outside /iclock>'
}
/** Checked here separately from the probe, so a mistake in one can't confirm attendance or biometrics. */
function isDeviceInfoUpload(req) {
    if (!ACK_OPTIONS || req.method !== 'POST') return false
    const [p, query = ''] = String(req.url).split('?')
    const tables = [...new URLSearchParams(query)].filter(([k]) => k.toLowerCase() === 'table')
    const size = Number(req.headers['content-length'])
    return p === '/iclock/cdata' && tables.length === 1 && tables[0][1].toLowerCase() === 'options' && size > 0 && size <= 4096
}
const states = new WeakMap() // raw TCP socket -> connection state
// `_parent` is the raw socket under a TLS socket. Its address is already gone once the device hangs up,
// so the address can't be used to match a failed handshake to its connection.
const stateOf = s => states.get(s) ?? states.get(s?._parent)
let nextId = 1

const server = https.createServer({ key, cert, handshakeTimeout: 20_000 }, (req, res) => {
    const state = stateOf(req.socket)
    if (state) {
        state.requests++
        if (state.requests === 1) log('http_after_tls', { conn: state.id, verdict: 'CERTIFICATE ACCEPTED: the device sent an HTTP request over TLS' })
    }
    const finish = (status, upstream) => log('request', { conn: state?.id, method: req.method, path: safePath(req.url), probe_status: upstream, sent_to_device: status })
    const answer = (status, text) => {
        if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(text), Connection: 'close' })
        res.end(text)
    }

    if (TEAMTRACK && !/^\/iclock\/[a-z]+\?[^#]*$/i.test(req.url)) { req.resume(); finish(404, null); return answer(404, 'Not found') }
    const headers = { ...req.headers, 'x-forwarded-for': state?.ip || '' } // never trust the client's own value
    delete headers['x-zk-proxy-secret']
    if (TEAMTRACK) headers['x-zk-proxy-secret'] = PROXY_SECRET
    const up = http.request({ host: UPSTREAM_HOST, port: UPSTREAM_PORT, method: req.method, path: TEAMTRACK ? `/api${req.url}` : req.url, headers }, upRes => {
        // Second safety net: an upload is never reported to the device as stored, whatever the probe says
        // (except the device-information report, and only when ZK_ACK_OPTIONS=1).
        if (!TEAMTRACK && req.method !== 'GET' && req.method !== 'HEAD' && upRes.statusCode < 400) {
            upRes.resume()
            if (upRes.statusCode === 200 && isDeviceInfoUpload(req)) {
                log('device_info_acknowledged', { conn: state?.id, note: 'table=options only' })
                finish(200, 200)
                return answer(200, 'OK')
            }
            finish(503, upRes.statusCode)
            return answer(503, 'Probe: not accepted')
        }
        finish(upRes.statusCode, upRes.statusCode)
        res.writeHead(upRes.statusCode, upRes.headers)
        upRes.pipe(res)
    })
    up.on('error', err => {
        if (res.headersSent) return res.destroy()
        log('probe_unreachable', { conn: state?.id, code: err.code })
        answer(503, 'Probe: not available')
    })
    res.on('close', () => { if (!res.writableEnded) up.destroy() })
    req.pipe(up)
})

server.on('secureConnection', s => {
    const state = stateOf(s)
    if (state) state.secure = true
    log('tls_handshake_ok', { conn: state?.id, protocol: s.getProtocol(), cipher: s.getCipher()?.name, note: 'Not proof yet: wait for http_after_tls' })
})
// Node's HTTPS server reports both failed handshakes and bad HTTP here.
server.on('clientError', (err, s) => {
    const state = stateOf(s)
    const code = String(err.code || 'UNKNOWN')
    if (state?.failed) return s.destroy()
    if (state) state.failed = true
    if (code.startsWith('HPE_')) {
        // Decrypted data that isn't HTTP. Its content is deliberately not logged.
        log('not_http', { conn: state?.id, code, bytes: err.rawPacket?.length ?? 0, verdict: 'TLS worked, but the data inside is not normal HTTP' })
        if (s.writable) return s.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    } else if (state?.requests) {
        log('connection_lost', { conn: state.id, code, verdict: 'Connection dropped after at least one HTTP request' })
    } else {
        log(state?.secure ? 'tls_closed_after_handshake' : 'tls_handshake_failed', { conn: state?.id, code, verdict: explain(code) })
    }
    s.destroy()
})

// Plain TCP entrance: checks the real sender address, reads the ClientHello, then hands over to TLS.
const entrance = net.createServer(socket => {
    const ip = (socket.remoteAddress || '').replace(/^::ffff:/, '')
    if (!ALLOWED.includes(ip)) { log('refused', { ip }); return socket.destroy() }

    const state = { id: nextId++, ip, secure: false, failed: false, requests: 0 }
    states.set(socket, state)
    socket.on('error', () => { /* reported by the TLS handlers */ })
    socket.on('close', () => {
        if (state.secure && state.requests === 0 && !state.failed) log('closed_without_request', { conn: state.id, verdict: 'TLS finished but no HTTP request came. The device may have rejected the certificate afterwards' })
    })

    let buf = Buffer.alloc(0)
    const timer = setTimeout(() => { log('no_hello', { conn: state.id, bytes: buf.length }); state.failed = true; socket.destroy() }, HELLO_TIMEOUT_MS)
    socket.once('close', () => clearTimeout(timer))
    const onData = chunk => {
        buf = Buffer.concat([buf, chunk])
        if (buf[0] !== 0x16) {
            clearTimeout(timer)
            log('not_tls', { conn: state.id, verdict: buf[0] === 0x15 ? 'The client gave up before sending a ClientHello' : 'Not TLS (possibly plain HTTP). Point the device at the plain probe instead' })
            return socket.destroy()
        }
        if (buf.length < 5 || (buf.length < 5 + buf.readUInt16BE(3) && buf.length < 20_000)) return
        clearTimeout(timer)
        socket.off('data', onData)
        socket.pause()
        log('client_hello', { conn: state.id, ip, bytes: buf.length, ...parseClientHello(buf) })
        socket.unshift(buf)
        server.emit('connection', socket)
    }
    socket.on('data', onData)
})
entrance.on('error', err => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Stop the plain probe that is running on it first.` : err.message)
    process.exit(1)
})
entrance.listen(PORT, HOST, () => console.log(`[zk-tls] https://${HOST}:${PORT}  ->  http://${UPSTREAM_HOST}:${UPSTREAM_PORT}   allowed: ${ALLOWED.join(', ')}   ${TEAMTRACK ? 'TEAMTRACK MODE: attendance can be confirmed' : `confirm device info: ${ACK_OPTIONS ? 'YES' : 'no'}`}`))
