import { timingSafeEqual } from 'crypto'
import { authorizeDevice, storePunches } from '@/lib/zkteco/ingest'
import { applyDevicePunchesQuietly } from '@/lib/zkteco/applyPunches'
import { pool } from '@/lib/db'
import { noteRefusedDevice, receiverState } from '@/lib/zkteco/config'
import { DISCARDED_TABLES, isSerial, maskSerial, parseAttlog, setupReply, singleParam } from '@/lib/zkteco/protocol'

// Receiver for the ZKTeco MB10-VL attendance device (ADMS push protocol). The device calls /iclock/…;
// the proxy in front forwards that here and adds the x-zk-proxy-secret header.
//
// ZK_ADMS_MODE=raw stores punches in biometric_punches and nothing else. Any other value = off.
// An upload is confirmed ("OK") only after it is committed, because the device may then stop resending it.
// Logs never contain user numbers, full serial numbers or request bodies.

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MAX_ATTLOG_BYTES = 2 * 1024 * 1024
const MAX_DISCARDED_BYTES = 20 * 1024 * 1024

// Heartbeats arrive every 30 seconds. Remembering an approved device for a while avoids a database
// call for each one. Attendance uploads never use this: they always check the database.
const HEARTBEAT_CACHE_MS = 10 * 60_000
const approvedUntil = new Map<string, number>()

function reply(body: string, status = 200) {
    return new Response(body, {
        status,
        headers: { 'Content-Type': 'text/plain', 'Content-Length': String(Buffer.byteLength(body)), 'Cache-Control': 'no-store' },
    })
}

function fromProxy(request: Request, secret: string) {
    const a = Buffer.from(request.headers.get('x-zk-proxy-secret') || ''), b = Buffer.from(secret)
    return a.length === b.length && timingSafeEqual(a, b)
}

/** Reads the whole body; null if it is over the limit. With keep = false the content is thrown away. */
async function readBody(request: Request, limit: number, keep: boolean) {
    const chunks: Uint8Array[] = []
    let bytes = 0
    const reader = request.body?.getReader()
    while (reader) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.length
        if (bytes > limit) { await reader.cancel(); return null }
        if (keep) chunks.push(value)
    }
    return { bytes, text: Buffer.concat(chunks).toString('utf8') }
}

async function receiveAttendance(request: Request, serial: string) {
    if (request.headers.get('content-encoding')) return reply('Unsupported encoding', 415)
    const body = await readBody(request, MAX_ATTLOG_BYTES, true)
    if (!body) return reply('Too large', 413)
    // A cut-off upload must not be confirmed.
    const declared = request.headers.get('content-length')
    if (declared !== null && Number(declared) !== body.bytes) return reply('Incomplete', 400)

    const lines = parseAttlog(body.text)
    if (lines.length === 0) return (await authorizeDevice(serial)) ? reply('OK: 0') : reply('Forbidden', 403)

    const result = await storePunches(serial, lines)
    if (result === 'unauthorized') return reply('Forbidden', 403)
    const unreadable = lines.filter(l => l.parseError).length
    // Saved first, so a problem here never loses a punch; attendance catches up on the next upload or page load.
    const dates = lines.flatMap(l => (l.punchedAt ? [l.punchedAt.slice(0, 10)] : [])).sort()
    if (result.added > 0 && dates.length > 0) await applyDevicePunchesQuietly(pool, dates[0], dates[dates.length - 1])
    if (result.added > 0 || unreadable > 0) {
        console.log(`[zkteco] ${maskSerial(serial)}: ${lines.length} lines, ${result.added} new, ${unreadable} unreadable`)
    }
    return reply(`OK: ${lines.length}`)
}

async function handle(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
    if (receiverState() !== 'raw') return reply('Not available', 503)
    if (!fromProxy(request, process.env.ZK_PROXY_SECRET!)) return reply('Forbidden', 403)

    const query = new URL(request.url).searchParams
    const serial = singleParam(query, 'sn') || ''
    if (!isSerial(serial)) return reply('Bad request', 400)
    const endpoint = (await params).path.join('/').toLowerCase()
    const isPost = request.method === 'POST'
    const table = singleParam(query, 'table')?.toUpperCase() || ''

    try {
        if (isPost && endpoint === 'cdata' && table === 'ATTLOG') return await receiveAttendance(request, serial)

        const heartbeat = !isPost && (endpoint === 'getrequest' || endpoint === 'ping')
        if (!heartbeat || (approvedUntil.get(serial) ?? 0) < Date.now()) {
            if (!await authorizeDevice(serial)) {
                approvedUntil.delete(serial)
                noteRefusedDevice(serial)
                console.warn(`[zkteco] refused unregistered or inactive device ${maskSerial(serial)}`)
                return reply('Forbidden', 403)
            }
            approvedUntil.set(serial, Date.now() + HEARTBEAT_CACHE_MS)
        }
        if (heartbeat) return reply('OK') // no commands for the device

        if (!isPost && endpoint === 'cdata') {
            return singleParam(query, 'options')?.toLowerCase() === 'all' ? reply(setupReply(serial)) : reply('Bad request', 400)
        }
        if (isPost && (endpoint === 'devicecmd' || (endpoint === 'cdata' && DISCARDED_TABLES.has(table)))) {
            return (await readBody(request, MAX_DISCARDED_BYTES, false)) ? reply('OK') : reply('Too large', 413)
        }
        console.warn(`[zkteco] refused an unsupported request from ${maskSerial(serial)}`)
        return reply('Not supported', 501)
    } catch (err) {
        // The error text can quote stored values, so only its code is logged.
        console.error(`[zkteco] not stored, the device should retry: ${(err as { code?: string }).code || 'unknown error'}`)
        return reply('Try again later', 503)
    }
}

export { handle as GET, handle as POST }
