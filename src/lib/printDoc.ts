'use client'

// Print an invoice-style document without leaving the page: the HTML is written into a hidden
// iframe and the browser's print dialog opens for it (Save as PDF works from there too).
// No pop-up window, so pop-up blockers don't get in the way.

export const escapeHtml = (s: unknown) =>
    String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const STYLE = `
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #0f172a; margin: 0; padding: 32px; font-size: 13px; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #0F766E; padding-bottom: 14px; margin-bottom: 18px; }
    .brand { font-size: 20px; font-weight: 800; color: #0F766E; }
    .doc { font-size: 22px; font-weight: 800; text-align: right; }
    .muted { color: #64748b; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 24px; margin-bottom: 18px; }
    .meta b { display: inline-block; min-width: 110px; color: #475569; font-weight: 600; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; }
    th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #475569; background: #f1f5f9; padding: 8px 10px; }
    td { padding: 8px 10px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    .r { text-align: right; white-space: nowrap; }
    .total td { font-weight: 800; border-top: 2px solid #0f172a; border-bottom: none; }
    .sum { max-width: 420px; margin-left: auto; }
    .sum td { border-bottom: 1px solid #e2e8f0; }
    .green { color: #0F766E; } .orange { color: #C2410C; } .red { color: #B91C1C; }
    .sign { display: flex; justify-content: space-between; gap: 40px; margin-top: 64px; }
    .sign div { flex: 1; border-top: 1px solid #0f172a; padding-top: 6px; text-align: center; color: #475569; }
    .foot { margin-top: 28px; font-size: 11px; color: #94a3b8; text-align: center; }
    h3 { font-size: 14px; margin: 20px 0 4px; }
    @page { size: A4; margin: 12mm; }
    @media print { body { padding: 0; } }
`

export function printDocument(title: string, bodyHtml: string) {
    const frame = document.createElement('iframe')
    frame.setAttribute('aria-hidden', 'true')
    Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' })
    document.body.appendChild(frame)
    const doc = frame.contentWindow?.document
    if (!doc || !frame.contentWindow) { frame.remove(); return }
    doc.open()
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>${bodyHtml}</body></html>`)
    doc.close()
    const win = frame.contentWindow
    const cleanup = () => setTimeout(() => frame.remove(), 500)
    win.addEventListener('afterprint', cleanup)
    setTimeout(() => { win.focus(); win.print(); setTimeout(() => frame.remove(), 60_000) }, 150)
}
