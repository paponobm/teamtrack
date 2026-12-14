/** Whether /api/iclock accepts the attendance device. Only RAW mode exists; anything else is off. */
export function receiverState(): 'off' | 'no_secret' | 'raw' {
    if (process.env.ZK_ADMS_MODE !== 'raw') return 'off'
    return (process.env.ZK_PROXY_SECRET || '').length < 32 ? 'no_secret' : 'raw'
}

// Serial numbers the receiver refused since the app started, so a Super Admin can spot an
// unregistered device (or a mistyped serial). Memory only, newest 10; nothing is saved.
declare global {
    var __zkRefusedDevices: Map<string, number> | undefined
}
const refused = (global.__zkRefusedDevices ??= new Map<string, number>())

export function noteRefusedDevice(serial: string) {
    refused.delete(serial)
    refused.set(serial, Date.now())
    if (refused.size > 10) refused.delete(refused.keys().next().value!)
}

export const refusedDevices = () => [...refused].reverse().map(([serial_number, at]) => ({ serial_number, at: new Date(at).toISOString() }))
