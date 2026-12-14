import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

/** @type {import('next').NextConfig} */
const config = {
    // Next's own request log prints full URLs, which would include the device serial number.
    logging: false,
    devIndicators: false,
    poweredByHeader: false,
    // `next` is installed in the TeamTrack root, two folders up.
    outputFileTracingRoot: path.resolve(here, '../..'),
    // Keeps the capture file in this folder whatever directory the command is run from.
    env: { ZK_PROBE_DIR: here },
}

export default config
