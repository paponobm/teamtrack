// Picture of a Daily Work Report (photo, name, department, date, work description) for sending on
// WhatsApp. Drawn on a canvas so no extra library is needed; text uses the page's own font.

export interface ReportImageInput {
    name: string
    department: string | null
    avatarUrl: string | null
    date: string
    description: string
}

const WIDTH = 560
const PAD = 24
const SCALE = 2 // sharp on phones

function loadImage(src: string): Promise<HTMLImageElement | null> {
    return new Promise(resolve => {
        const img = new Image()
        if (new URL(src, window.location.href).origin !== window.location.origin) img.crossOrigin = 'anonymous'
        img.onload = () => resolve(img)
        img.onerror = () => resolve(null)
        img.src = src
    })
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
    const out: string[] = []
    for (const paragraph of text.split('\n')) {
        const words = paragraph.split(/(\s+)/)
        let line = ''
        for (const word of words) {
            const next = line + word
            if (line && ctx.measureText(next).width > maxWidth) {
                out.push(line.trimEnd())
                line = word.trimStart()
            } else line = next
        }
        out.push(line.trimEnd())
    }
    return out
}

export async function renderReportImage(input: ReportImageInput): Promise<Blob | null> {
    const font = getComputedStyle(document.body).fontFamily || 'sans-serif'
    const measure = document.createElement('canvas').getContext('2d')
    if (!measure) return null
    measure.font = `14px ${font}`
    const lines = wrap(measure, input.description.trim() || '-', WIDTH - PAD * 2)

    const LINE = 21
    const textTop = 138
    const height = textTop + lines.length * LINE + PAD - 4

    const canvas = document.createElement('canvas')
    canvas.width = WIDTH * SCALE
    canvas.height = height * SCALE
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.scale(SCALE, SCALE)
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, WIDTH, height)
    ctx.textBaseline = 'alphabetic'

    // Photo (or the first letter when there is none / it cannot be read)
    const avatar = input.avatarUrl ? await loadImage(input.avatarUrl) : null
    const cx = PAD + 20, cy = PAD + 20
    ctx.save()
    ctx.beginPath()
    ctx.arc(cx, cy, 20, 0, Math.PI * 2)
    ctx.clip()
    if (avatar) {
        const side = Math.min(avatar.naturalWidth, avatar.naturalHeight)
        ctx.drawImage(avatar, (avatar.naturalWidth - side) / 2, (avatar.naturalHeight - side) / 2, side, side, cx - 20, cy - 20, 40, 40)
    } else {
        ctx.fillStyle = '#2563EB'
        ctx.fillRect(cx - 20, cy - 20, 40, 40)
        ctx.fillStyle = '#FFFFFF'
        ctx.font = `600 16px ${font}`
        ctx.textAlign = 'center'
        ctx.fillText((input.name[0] || '?').toUpperCase(), cx, cy + 6)
        ctx.textAlign = 'left'
    }
    ctx.restore()

    ctx.fillStyle = '#111827'
    ctx.font = `600 15px ${font}`
    ctx.fillText(input.name, PAD + 52, PAD + 15)
    ctx.fillStyle = '#94A3B8'
    ctx.font = `12px ${font}`
    ctx.fillText(input.department || '-', PAD + 52, PAD + 35)

    ctx.font = `13px ${font}`
    ctx.fillStyle = '#94A3B8'
    ctx.fillText('Date:', PAD, 92)
    const labelWidth = ctx.measureText('Date: ').width
    ctx.fillStyle = '#111827'
    ctx.fillText(input.date, PAD + labelWidth, 92)

    ctx.fillStyle = '#94A3B8'
    ctx.font = `600 11px ${font}`
    ctx.fillText('WORK DESCRIPTION', PAD, 121)

    ctx.fillStyle = '#111827'
    ctx.font = `14px ${font}`
    lines.forEach((l, i) => ctx.fillText(l, PAD, textTop + i * LINE + 4))

    return new Promise(resolve => {
        try { canvas.toBlob(b => resolve(b), 'image/png') } catch { resolve(null) }
    })
}
