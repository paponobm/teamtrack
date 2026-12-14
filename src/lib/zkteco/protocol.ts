import { createHash } from 'crypto'

// ZKTeco ADMS (push 2.4.1) message formats, as observed on the office MB10-VL. No I/O in this file.

export interface PunchLine {
    deviceUserId: string | null
    /** ISO time with the Bangladesh offset. */
    punchedAt: string | null
    statusCode: number | null
    verifyCode: number | null
    rawLine: string
    /** Set when the line could not be read as a punch. */
    parseError: string | null
    errorLineHash: string | null
}

export const isSerial = (v: string) => /^[A-Za-z0-9_-]{4,40}$/.test(v)
/** The device's own user number, as typed on the device. "2" and "02" are different. */
export const isDeviceUserId = (v: string) => /^[A-Za-z0-9]{1,24}$/.test(v)
export const maskSerial = (v: string) => `****${v.slice(-4).replace(/[^\w-]/g, '?')}`

/** Query names are matched whatever their case. Returns null when missing or given more than once. */
export function singleParam(params: URLSearchParams, name: string): string | null {
    const found = [...params].filter(([k]) => k.toLowerCase() === name)
    return found.length === 1 ? found[0][1] : null
}

/** Device clock "YYYY-MM-DD HH:MM:SS" (Bangladesh time) → ISO, or null if it isn't a real date. */
function deviceTime(value: string): string | null {
    const m = /^(20\d{2})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value)
    if (!m) return null
    const [y, mo, d, h, mi, s] = m.slice(1).map(Number)
    const t = new Date(Date.UTC(y, mo - 1, d, h, mi, s))
    if (t.toISOString().slice(0, 19) !== value.replace(' ', 'T')) return null // e.g. 30 February
    return `${value.replace(' ', 'T')}+06:00`
}

/**
 * A punch line holds only short codes, so it is kept as sent. Anything else (long or unusual text,
 * e.g. a template sent to the wrong place) keeps its shape only: digits → 9, letters → A.
 */
function storableLine(line: string): string {
    const fields = line.split('\t')
    const plain = fields.length <= 20 && fields.every(f => /^[A-Za-z0-9 :._-]{0,24}$/.test(f))
    return plain ? line : line.slice(0, 80).replace(/[0-9]/g, '9').replace(/\p{L}/gu, 'A').replace(/[^\t\x20-\x7e]/g, '?')
}

const code = (v: string | undefined) => (v && /^\d{1,4}$/.test(v) ? Number(v) : null)

/** ATTLOG body: one punch per line — user number, time, status, verify type, then unused fields. */
export function parseAttlog(body: string): PunchLine[] {
    return body.split(/\r\n|\n|\r/).filter(line => line.trim()).map(line => {
        const [user = '', time = '', status, verify] = line.split('\t')
        const validUser = isDeviceUserId(user)
        const punchedAt = deviceTime(time)
        const parseError = !validUser ? 'invalid user number' : !punchedAt ? 'invalid time' : null
        return {
            deviceUserId: validUser ? user : null,
            punchedAt,
            statusCode: code(status),
            verifyCode: code(verify),
            rawLine: storableLine(line),
            parseError,
            errorLineHash: parseError ? createHash('sha256').update(line).digest('hex') : null,
        }
    })
}

/**
 * Setup reply: asks for attendance only. TimeZone and log clean-up settings are deliberately left
 * out, so the device's clock and stored logs are not changed.
 */
export const setupReply = (serial: string) => [
    `GET OPTION FROM: ${serial}`,
    'ATTLOGStamp=None', 'OPERLOGStamp=9999', 'ATTPHOTOStamp=9999',
    'ErrorDelay=60', 'Delay=30', 'TransTimes=00:00;14:05', 'TransInterval=1',
    'TransFlag=TransData AttLog', 'Realtime=1', 'Encrypt=None',
].join('\r\n') + '\r\n'

/**
 * Uploads that are confirmed but thrown away unread: otherwise the device could keep resending them
 * and hold up attendance. An unknown table is refused instead, in case it carries punches.
 */
export const DISCARDED_TABLES = new Set([
    'OPTIONS', 'OPERLOG', 'ATTPHOTO', 'USERINFO', 'USER', 'USERPIC', 'FINGERTMP', 'TEMPLATEV10',
    'FACE', 'BIODATA', 'BIOPHOTO', 'FVEIN', 'IDCARD', 'ERRORLOG',
])
