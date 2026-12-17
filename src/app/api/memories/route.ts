import { requireAuth, isAuthed } from '@/lib/auth'
import { NextResponse } from 'next/server'
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3'
import { deleteUploadedFile } from '@/lib/localStorage'

// Remove a memory's photo/video file: from this server's uploads folder, or from R2 when it is set up.
// Only files of Memories are touched (uploads/memories/gallery/... or R2 memories/...).
async function deleteMemoryFile(url: string) {
    const localBase = (process.env.NEXT_PUBLIC_UPLOADS_URL || '/uploads').replace(/\/$/, '')
    const local = url.startsWith(`${localBase}/memories/gallery/`) ? url.slice(`${localBase}/memories/`.length) : null
    if (local) return deleteUploadedFile('memories', decodeURIComponent(local.split('?')[0]))

    const r2Base = (process.env.NEXT_PUBLIC_R2_PUBLIC_URL || '').replace(/\/$/, '')
    const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME } = process.env
    if (!r2Base || !url.startsWith(`${r2Base}/memories/`) || !R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME) return
    const client = new S3Client({
        region: 'auto',
        endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    })
    await client.send(new DeleteObjectCommand({ Bucket: R2_BUCKET_NAME, Key: url.slice(r2Base.length + 1).split('?')[0] }))
}

// GET /api/memories
export async function GET() {
    const auth = await requireAuth(0)
    if (!isAuthed(auth)) return auth

    const { rows } = await auth.db.query(
        `SELECT m.*, json_build_object('id', e.id, 'name', e.name, 'employee_id', e.employee_id) AS author
         FROM memories m LEFT JOIN employees e ON e.id = m.created_by
         ORDER BY m.memory_date DESC`
    )

    return NextResponse.json({ memories: rows })
}

// POST /api/memories
export async function POST(request: Request) {
    const auth = await requireAuth(0)
    if (!isAuthed(auth)) return auth

    const body = await request.json()
    const { title, description, memory_date, images } = body
    if (!title) return NextResponse.json({ error: 'Title is required' }, { status: 400 })

    const { rows: [data] } = await auth.db.query(
        `INSERT INTO memories (title, description, memory_date, images, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [title, description || null, memory_date || new Date().toISOString().split('T')[0], images || null, auth.employee.id]
    )

    return NextResponse.json(data, { status: 201 })
}

// DELETE /api/memories?id=xxx (super admin only)
export async function DELETE(request: Request) {
    const auth = await requireAuth(2) // Super Admin only
    if (!isAuthed(auth)) return auth

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'Memory ID required' }, { status: 400 })

    const { rows: [deleted] } = await auth.db.query(`DELETE FROM memories WHERE id = $1 RETURNING images`, [id])

    // Also remove its photos and videos (kept if another memory still uses the same file)
    for (const url of (deleted?.images as string[] | null) || []) {
        const { rows: [inUse] } = await auth.db.query(`SELECT 1 FROM memories WHERE $1 = ANY(images) LIMIT 1`, [url])
        if (inUse) continue
        await deleteMemoryFile(url).catch(err => console.error('Memory file delete failed:', err instanceof Error ? err.message : err))
    }

    return NextResponse.json({ message: 'Memory deleted' })
}
