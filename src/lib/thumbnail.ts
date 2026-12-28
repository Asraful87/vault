import { classifyPreview, extensionOf } from './filePreview.ts'

export const VIDEO_THUMBNAIL_BYTES = 32 * 1024 * 1024

const ARCHIVE_EXTENSIONS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'])

export function isArchiveFile(name: string, type?: string): boolean {
  if (ARCHIVE_EXTENSIONS.has(extensionOf(name))) return true
  return (type ?? '').toLowerCase().includes('zip') && /\.zip$/i.test(name)
}

export function thumbnailBadge(name: string, type: string | undefined, bytes: number): string | null {
  const classification = classifyPreview(name, type)
  if (classification.kind === 'pdf') return 'PDF'
  if (classification.kind === 'video' && bytes > VIDEO_THUMBNAIL_BYTES) {
    return classification.extension.toUpperCase()
  }
  if (isArchiveFile(name, type)) return extensionOf(name).toUpperCase()
  return null
}

export async function createVideoPoster(blob: Blob): Promise<string> {
  if (typeof document === 'undefined' || typeof HTMLVideoElement === 'undefined') {
    throw new Error('Video thumbnails require a browser')
  }

  const sourceUrl = URL.createObjectURL(blob)
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.src = sourceUrl

  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        video.removeEventListener('loadeddata', onLoaded)
        video.removeEventListener('error', onError)
      }
      const onLoaded = () => {
        cleanup()
        resolve()
      }
      const onError = () => {
        cleanup()
        reject(new Error('Video thumbnail failed'))
      }
      video.addEventListener('loadeddata', onLoaded)
      video.addEventListener('error', onError)
    })

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1
    video.currentTime = Math.min(1, duration / 2)

    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        video.removeEventListener('seeked', onSeeked)
        video.removeEventListener('error', onError)
      }
      const onSeeked = () => {
        cleanup()
        resolve()
      }
      const onError = () => {
        cleanup()
        reject(new Error('Video thumbnail failed'))
      }
      video.addEventListener('seeked', onSeeked)
      video.addEventListener('error', onError)
    })

    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth || 320
    canvas.height = video.videoHeight || 180
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas 2D is unavailable')
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.75)
  } finally {
    video.remove()
    URL.revokeObjectURL(sourceUrl)
  }
}