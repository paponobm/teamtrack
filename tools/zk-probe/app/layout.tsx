import type { ReactNode } from 'react'

// Required by Next.js; the probe has no pages.
export default function RootLayout({ children }: { children: ReactNode }) {
    return <html lang="en"><body>{children}</body></html>
}
