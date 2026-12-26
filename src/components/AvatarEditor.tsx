import { useCallback, useRef, useState } from 'react'
import { Camera, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react'
import {
  clampCrop,
  defaultSquareCrop,
  isValidCrop,
  processAvatarImage,
  zoomToScale,
} from '../lib/avatar.ts'
import { Modal } from './Modal'
import '../avatar.css'

export interface AvatarEditorProps {
  file: File
  onSave: (blob: Blob) => Promise<void>
  onClose: () => void
}

export function AvatarEditor({ file, onSave, onClose }: AvatarEditorProps) {
  const [imageUrl] = useState(() => URL.createObjectURL(file))
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null)
  const [crop, setCrop] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  const [zoom, setZoom] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const dragRef = useRef<{ startX: number; startY: number; cropX: number; cropY: number } | null>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)

  const handleImageLoad = useCallback((e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget
    setImageSize({ width: img.naturalWidth, height: img.naturalHeight })
    setCrop(defaultSquareCrop(img.naturalWidth, img.naturalHeight))
  }, [])

  const beginDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!crop) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    dragRef.current = { startX: event.clientX, startY: event.clientY, cropX: crop.x, cropY: crop.y }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is unavailable; dragging still works without it.
    }
    event.preventDefault()
  }, [crop])

  const moveDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || !imageSize || !crop) return
    event.preventDefault()
    const img = imgRef.current
    const scale = img && imageSize.width ? img.clientWidth / imageSize.width : 1
    const newX = drag.cropX - (event.clientX - drag.startX) / scale
    const newY = drag.cropY - (event.clientY - drag.startY) / scale
    setCrop(clampCrop({ ...crop, x: newX, y: newY }, imageSize.width, imageSize.height))
  }, [crop, imageSize])

  const endDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // The pointer may already be released.
    }
  }, [])

  const handleReset = useCallback(() => {
    if (!imageSize) return
    setCrop(defaultSquareCrop(imageSize.width, imageSize.height))
    setZoom(0)
  }, [imageSize])

  const handleSave = useCallback(async () => {
    if (!crop || !imageSize || !isValidCrop(crop, imageSize.width, imageSize.height)) {
      setError('Invalid crop region.')
      return
    }
    setSaving(true)
    setError('')
    try {
      const blob = await processAvatarImage(imageUrl, crop)
      await onSave(blob.blob)
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Failed to save avatar.')
    } finally {
      setSaving(false)
    }
  }, [crop, imageSize, imageUrl, onSave, onClose])

  // Adjust crop based on zoom
  const effectiveCrop = crop && imageSize
    ? (() => {
        const scale = zoomToScale(zoom)
        const size = Math.round(crop.width / scale)
        const cx = crop.x + (crop.width - size) / 2
        const cy = crop.y + (crop.height - size) / 2
        return clampCrop({ x: cx, y: cy, width: size, height: size }, imageSize.width, imageSize.height)
      })()
    : crop

  return (
    <Modal labelledBy="avatar-editor-title" onClose={saving ? undefined : onClose} className="avatar-editor">
      <div className="dialog-title-row">
        <div>
          <div className="eyebrow">PROFILE PICTURE</div>
          <h2 id="avatar-editor-title">Edit avatar</h2>
        </div>
        <button className="dialog-close" onClick={onClose} aria-label="Close editor" disabled={saving}><X size={18} /></button>
      </div>

      <div
        className="avatar-editor-preview"
        ref={previewRef}
        onPointerDown={beginDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <img
          ref={imgRef}
          src={imageUrl}
          alt="Avatar source"
          onLoad={handleImageLoad}
          draggable={false}
          style={{ maxWidth: '100%', maxHeight: 400, userSelect: 'none' }}
        />
        {effectiveCrop && imageSize && (
          <div
            className="avatar-crop-overlay"
            style={{
              left: `${(effectiveCrop.x / imageSize.width) * 100}%`,
              top: `${(effectiveCrop.y / imageSize.height) * 100}%`,
              width: `${(effectiveCrop.width / imageSize.width) * 100}%`,
              height: `${(effectiveCrop.height / imageSize.height) * 100}%`,
            }}
          />
        )}
      </div>

      <div className="avatar-editor-controls">
        <label className="avatar-zoom-label">
          <ZoomOut size={14} />
          <input
            type="range"
            min={0}
            max={100}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            aria-label="Zoom"
            disabled={saving}
          />
          <ZoomIn size={14} />
        </label>
        <button type="button" className="button-secondary" onClick={handleReset} disabled={saving}>
          <RotateCcw size={14} /> Reset
        </button>
      </div>

      {error && <p className="auth-error" role="alert">{error}</p>}

      <div className="dialog-actions">
        <button type="button" className="button-secondary" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="button" className="button-primary" onClick={() => void handleSave()} disabled={saving || !effectiveCrop}>
          <Camera size={15} /> {saving ? 'Saving…' : 'Save avatar'}
        </button>
      </div>
    </Modal>
  )
}
