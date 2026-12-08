// Income source / account colours — moved unchanged from src/app/(dashboard)/expenses/page.tsx
// so the Income Hub component and the page share one set of rules (and one colour cache).

// Income Hub's Source column: distinct color per source, and for 'Order Advance' entries the
// specific gateway used (stashed in `note` as "Paid via <gateway>" by verify-advance/route.ts)
// is surfaced too, so different bKash numbers/other gateways are visually distinguishable even
// though they all share the one 'Order Advance' source value. Each exact gateway string (e.g.
// "bKash - Personal(...)" vs "bKash - Merchant(...)") gets its own color via a hash into this
// palette, rather than grouping every bKash number under one shared bKash color.
export const INCOME_SOURCE_COLORS: Record<string, string> = {
    'Order Advance': '#0EA5E9',
    'Product Sell': '#8B5CF6',
    'Monthly_Budget': '#3B82F6',
}
// Maximally distinct colors first (not a hash) — assigned in the order each gateway is first
// seen, so two similar-looking gateway names (e.g. two bKash numbers) never land on two shades
// of the same hue the way a hash can. Cached across renders so a gateway keeps its color once
// assigned, instead of shuffling as the income list changes.
const INCOME_CHART_PALETTE = ['#E2136E', '#2563EB', '#F7941D', '#10B981', '#8C3494', '#F59E0B', '#6366F1', '#14B8A6', '#F97316', '#84CC16', '#EC4899', '#0EA5E9']
const incomeGatewayColorCache = new Map<string, string>()
export function colorForGateway(gateway: string): string {
    const cached = incomeGatewayColorCache.get(gateway)
    if (cached) return cached
    const color = INCOME_CHART_PALETTE[incomeGatewayColorCache.size % INCOME_CHART_PALETTE.length]
    incomeGatewayColorCache.set(gateway, color)
    return color
}
// The Amount column deliberately groups by provider (bKash, Rocket, Nagad, Bank, Cash) rather
// than by the specific number — "bKash - Personal(...)", "bKash - Merchant(...)" and
// "bKash - Boss(...)" are all still bKash money, so their amounts all share bKash's pink. Only
// the Source badge (via colorForGateway above) tells the specific numbers apart.
const INCOME_PROVIDER_COLORS: Record<string, string> = {
    'bKash': '#E2136E',
    'Rocket': '#8C3494',
    'Nagad': '#F7941D',
    'Bank': '#2563EB',
    'Cash': '#10B981',
}
export function colorForProvider(gateway: string): string | null {
    const provider = Object.keys(INCOME_PROVIDER_COLORS).find(p => gateway.startsWith(p))
    return provider ? INCOME_PROVIDER_COLORS[provider] : null
}
export function getIncomeSourceDisplay(inc: { source: string | null; note: string | null }): { label: string; base: string; detail: string | null; color: string; amountColor: string } {
    const base = inc.source || 'Other'
    const gatewayMatch = base === 'Order Advance' ? inc.note?.match(/^Paid via (.+)$/) : null
    if (gatewayMatch) {
        const gateway = gatewayMatch[1]
        const badgeColor = colorForGateway(gateway)
        return { label: `${base} (${gateway})`, base, detail: gateway, color: badgeColor, amountColor: colorForProvider(gateway) || badgeColor }
    }
    const color = INCOME_SOURCE_COLORS[base] || '#6B7280'
    return { label: base, base, detail: null, color, amountColor: color }
}

/** "bKash - Personal(01601251704)" → "bKash Personal" */
export const accountName = (raw: string) => (raw.match(/^(.*?)\s*\([^)]*\)\s*$/)?.[1] ?? raw).replace(/\s*-\s*/g, ' ').trim()
// Account column: one fixed colour per real account, so bKash Personal / Merchant / Boss never
// share (or swap) a colour. Unknown accounts fall back to the existing source colour.
export const ACCOUNT_COLORS: [RegExp, string][] = [
    [/^bKash\s*-\s*Personal/i, '#E2136E'],
    [/^bKash\s*-\s*Merchant/i, '#F97316'],
    [/^bKash\s*-\s*Boss/i, '#7C3AED'],
    [/^Rocket/i, '#2563EB'],
    [/^Nagad/i, '#DC2626'],
    [/^Bank/i, '#0F766E'],
    [/^Cash/i, '#059669'],
]
export const accountColor = (acct: string | null, fallback: string) => (acct && ACCOUNT_COLORS.find(([re]) => re.test(acct))?.[1]) || fallback
/** "bKash - Personal(01601251704)" → "01601…704" (null when there is no number) */
export const accountNumberShort = (raw: string) => {
    const n = raw.match(/\(([^)]*)\)\s*$/)?.[1]
    return n ? (n.length > 8 ? `${n.slice(0, 5)}…${n.slice(-3)}` : n) : null
}
