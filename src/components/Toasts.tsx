import { useEffect, useRef } from 'react'
import { CircleCheck, CircleAlert, X } from 'lucide-react'

interface ToastProps { message: string; kind: 'ok' | 'bad'; onClose: () => void; onUndo?: () => void }

function Toast({ message, kind, onClose, onUndo }: ToastProps) {
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  // Recovery-credential warnings must stay until the owner closes them.
  const sticky = /recovery|finalizing|Failed:/i.test(message)
  useEffect(() => {
    if (sticky) return
    const timer = window.setTimeout(() => close.current(), onUndo ? 7000 : kind === 'bad' ? 6000 : 3500)
    return () => window.clearTimeout(timer)
  }, [message, kind, sticky, onUndo !== undefined])
  return (
    <div className={`cv-toast cv-toast--${kind}`} role={kind === 'bad' ? 'alert' : 'status'}>
      {kind === 'bad' ? <CircleAlert size={18} /> : <CircleCheck size={18} />}
      <span>{message}</span>
      {onUndo && <button type="button" className="cv-toast-undo" onClick={onUndo}>Undo</button>}
      <button type="button" className="cv-toast-x" onClick={onClose} aria-label="Dismiss"><X size={16} /></button>
    </div>
  )
}

export function Toasts({ notice, error, undo, clearNotice, clearError }: { notice: string; error: string; undo?: () => void; clearNotice: () => void; clearError: () => void }) {
  return (
    <div className="cv-toasts">
      {error && <Toast key="bad" kind="bad" message={error} onClose={clearError} />}
      {notice && <Toast key={notice} kind="ok" message={notice} onClose={clearNotice} onUndo={undo} />}
    </div>
  )
}
