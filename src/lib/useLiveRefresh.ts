'use client'

import { useEffect, useRef } from 'react'

/**
 * Live updates for the Finance screens: calls `onRefresh` every `ms` (15s) while the browser tab
 * is visible, and right away when the person comes back to the tab. The callback should re-read
 * quietly (no spinner) so filters, forms and scroll stay as they are.
 */
export function useLiveRefresh(onRefresh: () => void, ms = 15_000) {
    const cb = useRef(onRefresh)
    useEffect(() => { cb.current = onRefresh }, [onRefresh])

    useEffect(() => {
        const tick = () => { if (document.visibilityState === 'visible') cb.current() }
        const timer = setInterval(tick, ms)
        document.addEventListener('visibilitychange', tick)
        window.addEventListener('focus', tick)
        return () => {
            clearInterval(timer)
            document.removeEventListener('visibilitychange', tick)
            window.removeEventListener('focus', tick)
        }
    }, [ms])
}
