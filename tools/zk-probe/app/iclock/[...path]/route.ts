import { appendFile, mkdir, stat } from 'node:fs/promises'
import path from 'node:path'

// TEMPORARY ZKTeco ADMS probe — protocol discovery on the office LAN only.
//
// Separate Next.js app (see ../../../README.md): no database, no TeamTrack imports, no .env.
// It logs the SHAPE of each request. Never written anywhere: fingerprint/face/photo content, user
// records, device user numbers, or the full serial number.
//
// It never confirms a data upload (every POST gets 503), because an "OK" can make the device treat
// its stored logs as delivered and not send them again to the real system later.
// One exception, off by default: ZK_ACK_OPTIONS=1 confirms the device-information upload
// (table=options) and nothing else. The TLS listener needs the same switch.

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const HANDSHAKE = process.env.ZK_PROBE_MODE === 'handshake'
const ALLOWED_IPS = (process.env.ZK_PROBE_ALLOW_IP || '').split(',').map(s => s.trim()).filter(Boolean)

const CAPTURE_DIR = path.join(process.env.ZK_PROBE_DIR || process.cwd(), 'captures')
const CAPTURE_FILE = path.join(CAPTURE_DIR, 'requests.jsonl')
const MAX_CAPTURE_BYTES = 5 * 1024 * 1024
const MAX_BODY_BYTES = 5 * 1024 * 1024
const KEEP_ATTLOG_BYTES = 64 * 1024 // enough to learn the line format
const KEEP_OTHER_BYTES = 4 * 1024   // only scanned in memory for field names

// Protocol values that identify nobody. Any other query value is logged as its length only.
const SAFE_QUERY = new Set(['options', 'pushver', 'table', 'tablename', 'stamp', 'opstamp', 'attlogstamp', 'operlogstamp', 'attphotostamp', 'language', 'devicetype', 'pushoptionsflag', 'type', 'count', 'cmdid'])
const SAFE_HEADERS = ['user-agent', 'content-type', 'content-length', 'content-encoding', 'transfer-encoding', 'accept', 'connection']

const maskSerial = (v: string) => (v.length > 4 ? `${'*'.repeat(v.length - 4)}${v.slice(-4)}` : '****')
/** 1042 → 9999, AB-1 → AA-9: shows the format without the value. */
const shapeOf = (v: string) => v.slice(0, 40).replace(/[0-9]/g, '9').replace(/\p{L}/gu, 'A')

function describeQuery(params: URLSearchParams) {
    const out: Record<string, string> = {}
    for (const [key, value] of [...params].slice(0, 40)) {
        const k = key.toLowerCase()
        out[key.slice(0, 40)] = k === 'sn' ? maskSerial(value)
            : SAFE_QUERY.has(k) ? value.slice(0, 60)
                : `<${value.length} chars>`
    }
    return out
}

/** Counts the whole body but keeps only its first `keep` bytes in memory. */
async function readBody(request: Request, keep: number) {
    const chunks: Uint8Array[] = []
    let kept = 0, total = 0, tooLarge = false
    const reader = request.body?.getReader()
    while (reader) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.length
        if (kept < keep) {
            const part = value.subarray(0, keep - kept)
            chunks.push(part)
            kept += part.length
        }
        if (total > MAX_BODY_BYTES) { tooLarge = true; await reader.cancel(); break }
    }
    return { text: Buffer.concat(chunks).toString('utf8'), total, tooLarge, partial: total > kept }
}

// Optional: ZK_EXPECTED_USER_ID=2 logs whether each punch belongs to that user, as true/false only.
// Neither the expected ID nor the ID sent by the device is ever logged.
const EXPECTED_USER_ID = /^[A-Za-z0-9]{1,24}$/.test(process.env.ZK_EXPECTED_USER_ID || '') ? process.env.ZK_EXPECTED_USER_ID : null
if (process.env.ZK_EXPECTED_USER_ID && !EXPECTED_USER_ID) console.warn('[zk-probe] ZK_EXPECTED_USER_ID is not a valid user ID, so matching is off')

/** Exact comparison on the unmasked first field ("2" is not "02"). Returns only booleans and totals. */
function matchExpectedUser(lines: string[], partial: boolean) {
    if (EXPECTED_USER_ID === null) return {}
    const complete = partial ? lines.slice(0, -1) : lines // a cut-off last line can't be compared
    const matches = complete.map(line => line.split('\t', 1)[0] === EXPECTED_USER_ID)
    return {
        matches_expected_user: matches.slice(0, 3), // same order as `samples`
        expected_user_totals: { matched: matches.filter(Boolean).length, not_matched: matches.filter(m => !m).length },
    }
}

/** Attendance lines: user number as a shape, time and the short numeric codes as sent. */
function describeAttlog(text: string, partial: boolean) {
    const lines = text.split(/\r?\n/).filter(l => l.trim())
    return {
        lines: lines.length,
        lines_are_partial: partial,
        samples: lines.slice(0, 3).map(line => line.split('\t').slice(0, 15).map((field, i) =>
            i === 0 ? `user:${shapeOf(field)}`
                : /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(field) || /^\d{1,3}$/.test(field) ? field
                    : shapeOf(field))),
        ...matchExpectedUser(lines, partial),
    }
}

/** Everything else: field names only, never values. */
function describeOther(text: string) {
    const names = new Set<string>()
    for (const m of text.matchAll(/(?:^|[\t\n\r,& ])~?([A-Za-z][A-Za-z0-9_]{0,30})=/g)) {
        names.add(m[1])
        if (names.size >= 60) break
    }
    return { field_names: [...names], content: 'not saved' }
}

async function record(entry: Record<string, unknown>) {
    const line = JSON.stringify(entry)
    console.log(`[zk-probe] ${line}`)
    try {
        await mkdir(CAPTURE_DIR, { recursive: true, mode: 0o700 })
        const size = await stat(CAPTURE_FILE).then(s => s.size, () => 0)
        if (size < MAX_CAPTURE_BYTES) await appendFile(CAPTURE_FILE, line + '\n', { mode: 0o600 })
    } catch (err) {
        console.error('[zk-probe] could not write capture file:', (err as Error).message)
    }
}

function reply(body: string, status = 200) {
    return new Response(body, {
        status,
        headers: { 'Content-Type': 'text/plain', 'Content-Length': String(Buffer.byteLength(body)), 'Cache-Control': 'no-store' },
    })
}

// Setup reply, sent only in handshake mode. Observed MB10-VL request: GET /iclock/cdata?SN&options=all
// &language=69&pushver=2.4.1&DeviceType=att&PushOptionsFlag=1. Which reply it wants is NOT confirmed,
// so both known styles can be chosen with ZK_HANDSHAKE_FORMAT:
//   named  - newer firmware: TransFlag lists data types by name ("TransData AttLog")
//   digits - older firmware: TransFlag is ten on/off digits; only the first (attendance) is on
// Deliberately never sent: TimeZone (could change the clock) and ResLog* (log clean-up settings).
const FORMAT = process.env.ZK_HANDSHAKE_FORMAT === 'digits' ? 'digits' : 'named'
const seconds = (value: string | undefined, fallback: number) => {
    const n = Number(value)
    return Number.isInteger(n) && n >= 5 && n <= 3600 ? n : fallback
}
const DELAY = seconds(process.env.ZK_HANDSHAKE_DELAY, 10)             // expected heartbeat interval
const ERROR_DELAY = seconds(process.env.ZK_HANDSHAKE_ERROR_DELAY, 60) // wait after a refused upload

const HANDSHAKE_OPTIONS = [
    ...(FORMAT === 'named'
        ? ['ATTLOGStamp=None', 'OPERLOGStamp=9999', 'ATTPHOTOStamp=9999']
        : ['Stamp=9999', 'OpStamp=9999']),
    `ErrorDelay=${ERROR_DELAY}`, `Delay=${DELAY}`, 'TransTimes=00:00;14:05', 'TransInterval=1',
    FORMAT === 'named' ? 'TransFlag=TransData AttLog' : 'TransFlag=1000000000',
    'Realtime=1',
    FORMAT === 'named' ? 'Encrypt=None' : 'Encrypt=0',
]
const handshakeReply = (serial: string) => [`GET OPTION FROM: ${serial}`, ...HANDSHAKE_OPTIONS].join('\r\n') + '\r\n'

// ── Diagnostic switch: confirm POST /iclock/cdata?table=options only ─────────────────────────
const ACK_OPTIONS = HANDSHAKE && process.env.ZK_ACK_OPTIONS === '1'
const MAX_OPTIONS_BYTES = KEEP_OTHER_BYTES // the MB10-VL sends 819 bytes
let setupSerial = '' // device that last received the setup reply (memory only)

/** null = safe to confirm, otherwise the reason it must be refused. */
function optionsProblem(request: Request, params: URLSearchParams, serial: string, text: string, total: number) {
    const tables = [...params].filter(([k]) => k.toLowerCase() === 'table')
    if (tables.length !== 1) return 'table given more than once'
    if (!serial || serial !== setupSerial) return 'this device has not received the setup reply yet'
    if (request.headers.get('content-encoding')) return 'compressed body'
    if (total === 0) return 'empty body'
    if (total > MAX_OPTIONS_BYTES) return 'body too large for device information'
    if (Number(request.headers.get('content-length')) !== total) return 'size does not match Content-Length'
    if (/[^\t\r\n\x20-\x7e\u00a0-\uffff]|\ufffd/.test(text)) return 'binary content'
    if (/(?:^|[\s,&])~?(?:PIN\d?|TMP|Tmp|Template|Content|Passwd|Card)=/i.test(text) || /^(?:USER|FP|FACE|OPLOG|BIODATA|BIOPHOTO|USERPIC)\s/im.test(text)) return 'looks like user or biometric records'
    if (!/(?:^|[\s,&])~?FWVersion=/.test(text) || !/(?:^|[\s,&])~?PushVersion=/.test(text)) return 'not recognised as device information'
    return null
}

/** Counters only: shows whether the device itself has stored a scan. */
function deviceCounters(text: string) {
    const out: Record<string, number> = {}
    for (const m of text.matchAll(/(?:^|[\s,&])~?(TransactionCount|UserCount|FPCount|FaceCount)=(\d{1,9})(?=[\s,&]|$)/g)) out[m[1]] = Number(m[2])
    return out
}

/** Plain label for the log, so each request type can be counted. */
function kindOf(method: string, endpoint: string, table: string | null, isSetup: boolean) {
    if (isSetup) return 'setup'
    if (method === 'GET' && (endpoint === 'getrequest' || endpoint === 'ping')) return 'heartbeat'
    if (method === 'POST' && endpoint === 'cdata' && table === 'OPTIONS') return 'device_info'
    if (method === 'POST' && endpoint === 'cdata') return table === 'ATTLOG' ? 'attendance_upload' : 'other_upload'
    if (endpoint === 'devicecmd') return 'command_result'
    return 'unknown'
}

async function handle(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
    const url = new URL(request.url)
    const ip = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim().replace(/^::ffff:/, '')
    // Extra filter only: this header can be faked. The PC firewall rule is the real restriction.
    if (ALLOWED_IPS.length > 0 && !ALLOWED_IPS.includes(ip)) {
        console.warn(`[zk-probe] refused a request from ${ip || 'unknown address'}`)
        return reply('Forbidden', 403)
    }

    const endpoint = (await params).path.join('/').toLowerCase().replace(/\.aspx$/, '')
    const table = [...url.searchParams].find(([k]) => k.toLowerCase() === 'table')?.[1]?.toUpperCase() || null
    const serial = [...url.searchParams].find(([k]) => k.toLowerCase() === 'sn')?.[1] || ''

    let body: Record<string, unknown> | null = null
    let refusal: string | null = 'uploads are never confirmed'
    if (request.method === 'POST') {
        const isAttlog = endpoint === 'cdata' && table === 'ATTLOG'
        const { text, total, tooLarge, partial } = await readBody(request, isAttlog ? KEEP_ATTLOG_BYTES : KEEP_OTHER_BYTES)
        body = { bytes: total, too_large: tooLarge, ...(isAttlog ? describeAttlog(text, partial) : describeOther(text)) }
        if (ACK_OPTIONS && endpoint === 'cdata' && table === 'OPTIONS') {
            refusal = optionsProblem(request, url.searchParams, serial, text, total)
            if (!refusal) body.counters = deviceCounters(text)
        }
    }

    let response = reply('Probe: not accepted', 503)
    const isSetup = request.method === 'GET' && endpoint === 'cdata'
        && [...url.searchParams].some(([k, v]) => k.toLowerCase() === 'options' && v.toLowerCase() === 'all')
    const kind = kindOf(request.method, endpoint, table, isSetup)
    const sentSetup = HANDSHAKE && isSetup && /^[A-Za-z0-9_-]{1,40}$/.test(serial)
    if (sentSetup) {
        setupSerial = serial
        response = reply(handshakeReply(serial))
    } else if (request.method === 'POST' && refusal === null) response = reply('OK') // device information only
    else if (HANDSHAKE && kind === 'heartbeat') response = reply('OK') // "no commands for you"

    await record({
        at: new Date().toISOString(),
        mode: HANDSHAKE ? 'handshake' : 'observe',
        kind,
        ip,
        method: request.method,
        path: url.pathname.slice(0, 120),
        query: describeQuery(url.searchParams),
        headers: Object.fromEntries(SAFE_HEADERS.flatMap(h => {
            const v = request.headers.get(h)
            return v ? [[h, v.slice(0, 120)]] : []
        })),
        body,
        replied: response.status,
        ...(request.method === 'POST' ? { decision: refusal === null ? 'ACKNOWLEDGED' : 'rejected', reason: refusal ?? 'device information only' } : {}),
        ...(sentSetup ? { setup_sent: { format: FORMAT, options: HANDSHAKE_OPTIONS } } : {}),
    })
    return response
}

export { handle as GET, handle as POST }
