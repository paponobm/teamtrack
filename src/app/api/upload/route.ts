import { requireAuth, isAuthed } from '@/lib/auth'
import { saveUploadedFile, publicUrlFor } from '@/lib/localStorage'
import { NextResponse } from 'next/server'

// POST /api/upload - upload a file to local disk (requires auth)
export async function POST(request: Request) {
    const auth = await requireAuth(0) // Any employee
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const formData = await request.formData()
    const file = formData.get('file') as File | null
    const bucket = (formData.get('bucket') as string) || 'avatars'
    const folder = (formData.get('folder') as string) || ''
    const employeeId = (formData.get('employee_id') as string) || ''

    if (!file) {
        return NextResponse.json({ error: 'No file provided' }, { status: 400 })
    }

    // Memories photos and videos (used when cloud storage is not set up): videos allowed, up to 50MB
    const isGallery = bucket === 'memories' && folder === 'gallery'
    const GALLERY_TYPES: Record<string, string> = {
        'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
        'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
    }

    // Validate file type
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
    if (isGallery ? !GALLERY_TYPES[file.type] : !allowedTypes.includes(file.type)) {
        return NextResponse.json({ error: isGallery ? 'Only images and MP4, WebM or MOV videos are allowed' : 'Only JPEG, PNG, WebP, and GIF images are allowed' }, { status: 400 })
    }

    // Max 2MB (50MB for Memories)
    if (file.size > (isGallery ? 50 : 2) * 1024 * 1024) {
        return NextResponse.json({ error: isGallery ? 'File size must be under 50MB' : 'File size must be under 2MB' }, { status: 400 })
    }

    // Only allow known bucket names to prevent arbitrary directory creation
    const allowedBuckets = ['avatars', 'memories', 'attachments', 'about-us', 'channels']
    if (!allowedBuckets.includes(bucket)) {
        return NextResponse.json({ error: 'Invalid storage bucket' }, { status: 400 })
    }

    // Members can only upload their own avatar
    if (bucket === 'avatars' && employeeId && employeeId !== auth.employee.id && auth.employee.roleLevel > 3) {
        return NextResponse.json({ error: 'Cannot upload avatar for another employee' }, { status: 403 })
    }

    // Sanitize folder to prevent path traversal / arbitrary key prefixes (strip slashes, dots, etc.)
    const safeFolder = folder.replace(/[^a-zA-Z0-9_-]/g, '')
    const ext = isGallery ? GALLERY_TYPES[file.type] : ((file.name.split('.').pop() || 'jpg').replace(/[^a-zA-Z0-9]/g, '').slice(0, 5) || 'jpg')
    const fileName = `${safeFolder ? safeFolder + '/' : ''}${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`

    const arrayBuffer = await file.arrayBuffer()
    const buffer = Buffer.from(arrayBuffer)

    try {
        await saveUploadedFile(bucket, fileName, buffer)
    } catch (err) {
        return NextResponse.json({ error: err instanceof Error ? err.message : 'Failed to save file' }, { status: 500 })
    }

    const publicUrl = publicUrlFor(bucket, fileName)

    // If employee_id is provided, directly save avatar_url to the employee record
    if (employeeId && bucket === 'avatars') {
        await db.query(`UPDATE employees SET avatar_url = $1 WHERE id = $2`, [publicUrl, employeeId])
    }

    return NextResponse.json({ url: publicUrl }, { status: 201 })
}
