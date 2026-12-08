// Shared loading state for the Finance screens — the app's .spinner in the Finance teal.
//   <LoadingSpinner label="Loading funds…" />   block, centred, for a whole screen or section
//   <LoadingSpinner inline />                   small, sits next to a month name etc.

const TEAL = '#0F766E'

export default function LoadingSpinner({ label = 'Loading…', inline = false, padding = '80px 0' }: { label?: string; inline?: boolean; padding?: string }) {
    if (inline) {
        return <span className="spinner" role="status" aria-label={label} style={{ width: '18px', height: '18px', borderColor: 'var(--color-border-light)', borderTopColor: TEAL }} />
    }
    return (
        <div role="status" aria-live="polite" style={{ padding, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', color: 'var(--color-text-tertiary)', fontSize: '0.875rem' }}>
            <span className="spinner" style={{ width: '32px', height: '32px', borderColor: 'var(--color-border-light)', borderTopColor: TEAL }} />
            {label}
        </div>
    )
}
