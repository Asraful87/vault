import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Maximize2, Minus, Plus, RotateCcw, RotateCw } from 'lucide-react'

const MIN_SCALE = 0.5
const MAX_SCALE = 8

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value))
}

export function ImageViewer({ url, name }: { url: string; name: string }) {
  const viewerRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const [rotation, setRotation] = useState(0)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null)

  const reset = useCallback(() => {
    setScale(1)
    setRotation(0)
    setOffset({ x: 0, y: 0 })
  }, [])

  useEffect(() => {
    function onFullscreenChange() {
      setFullscreen(document.fullscreenElement === viewerRef.current)
    }
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  }, [])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    function onWheel(event: WheelEvent) {
      event.preventDefault()
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15
      setScale((current) => {
        const next = clampScale(current * factor)
        if (next <= 1) setOffset({ x: 0, y: 0 })
        return next
      })
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [])

  function zoomBy(factor: number) {
    setScale((current) => {
      const next = clampScale(current * factor)
      if (next <= 1) setOffset({ x: 0, y: 0 })
      return next
    })
  }

  function toggleFullscreen() {
    const viewer = viewerRef.current
    if (!viewer) return
    if (document.fullscreenElement === viewer) {
      void document.exitFullscreen().catch(() => undefined)
    } else {
      void viewer.requestFullscreen?.().catch(() => undefined)
    }
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    if (scale <= 1) return
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const stage = stageRef.current
    const rect = stage?.getBoundingClientRect()
    const maxX = rect ? ((scale - 1) * rect.width) / 2 : Infinity
    const maxY = rect ? ((scale - 1) * rect.height) / 2 : Infinity
    setOffset({
      x: Math.max(-maxX, Math.min(maxX, drag.originX + (event.clientX - drag.startX))),
      y: Math.max(-maxY, Math.min(maxY, drag.originY + (event.clientY - drag.startY))),
    })
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === '+' || event.key === '=') {
      event.preventDefault()
      zoomBy(1.2)
    } else if (event.key === '-') {
      event.preventDefault()
      zoomBy(1 / 1.2)
    } else if (event.key === '0') {
      event.preventDefault()
      reset()
    } else if (event.key === 'r' || event.key === 'R') {
      event.preventDefault()
      setRotation((current) => (current + 90) % 360)
    }
  }

  return (
    <div ref={viewerRef} className={`pv-image-viewer ${fullscreen ? 'is-fullscreen' : ''}`}>
      <div
        ref={stageRef}
        className="pv-image-stage"
        tabIndex={0}
        aria-label={`Zoomable image preview of ${name}. Use plus and minus to zoom, 0 to reset, and drag to pan.`}
        onKeyDown={handleKeyDown}
        onDoubleClick={() => {
          if (scale > 1) reset()
          else setScale(2)
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        data-zoomed={scale > 1}
      >
        {!failed && (
          <img
            src={url}
            alt={name}
            draggable={false}
            className={`pv-image ${loaded ? 'is-loaded' : ''}`}
            style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale}) rotate(${rotation}deg)` }}
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
          />
        )}
        {!loaded && !failed && <span className="pv-image-loading">Decoding image…</span>}
        {failed && (
          <div className="pv-inline-error" role="alert">
            <strong>This image could not be decoded</strong>
            <span>The image may be corrupted or use a format this browser does not support. Download it to open in an image app.</span>
          </div>
        )}
      </div>
      <div className="pv-image-toolbar" role="toolbar" aria-label="Image controls">
        <button type="button" className="pv-tool" onClick={() => zoomBy(1 / 1.25)} aria-label="Zoom out" title="Zoom out (−)"><Minus size={16} /></button>
        <button type="button" className="pv-zoom-readout" onClick={reset} aria-label="Reset zoom and rotation" title="Reset view (0)">{Math.round(scale * 100)}%</button>
        <button type="button" className="pv-tool" onClick={() => zoomBy(1.25)} aria-label="Zoom in" title="Zoom in (+)"><Plus size={16} /></button>
        <span className="pv-tool-divider" aria-hidden="true" />
        <button type="button" className="pv-tool" onClick={() => setRotation((current) => (current + 270) % 360)} aria-label="Rotate left" title="Rotate left"><RotateCcw size={16} /></button>
        <button type="button" className="pv-tool" onClick={() => setRotation((current) => (current + 90) % 360)} aria-label="Rotate right" title="Rotate right (R)"><RotateCw size={16} /></button>
        <span className="pv-tool-divider" aria-hidden="true" />
        <button type="button" className="pv-tool" onClick={toggleFullscreen} aria-label={fullscreen ? 'Exit fullscreen' : 'View image fullscreen'} title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}><Maximize2 size={16} /></button>
      </div>
      <p className="pv-hint">Scroll to zoom · Double-click to toggle · Drag to pan when zoomed</p>
    </div>
  )
}
