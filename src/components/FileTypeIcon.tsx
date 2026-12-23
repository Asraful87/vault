import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Presentation,
  type LucideIcon,
} from 'lucide-react'
import { classifyPreview, extensionOf } from '../lib/filePreview.ts'

function iconFor(name: string, type?: string): { icon: LucideIcon; kind: string } {
  const classification = classifyPreview(name, type)
  const extension = extensionOf(name)
  switch (classification.kind) {
    case 'image': return { icon: FileImage, kind: 'image' }
    case 'video': return { icon: FileVideo, kind: 'video' }
    case 'audio': return { icon: FileAudio, kind: 'audio' }
    case 'pdf': return { icon: FileText, kind: 'pdf' }
    case 'docx': return { icon: FileText, kind: 'docx' }
    case 'xlsx': return { icon: FileSpreadsheet, kind: 'xlsx' }
    case 'pptx': return { icon: Presentation, kind: 'pptx' }
    case 'csv': return { icon: FileSpreadsheet, kind: 'csv' }
    case 'json':
    case 'markdown':
      return { icon: FileCode2, kind: classification.kind }
    case 'text':
      return { icon: FileCode2, kind: 'text' }
    default:
      if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(extension)) return { icon: FileArchive, kind: 'archive' }
      return { icon: File, kind: 'file' }
  }
}

export function FileTypeIcon({
  name,
  type,
  size = 19,
  className = 'file-icon',
}: {
  name: string
  type?: string
  size?: number
  className?: string
}) {
  const { icon: Icon, kind } = iconFor(name, type)
  return (
    <span className={className} data-kind={kind} aria-hidden="true">
      <Icon size={size} strokeWidth={1.8} />
    </span>
  )
}
