import type { PreviewReader } from './previewReader.ts'

/** A single, self-contained request to preview one encrypted file. */
export interface PreviewRequest {
  id: string
  name: string
  type?: string
  sizeBytes: number
  modified?: string
  reader: PreviewReader
}
