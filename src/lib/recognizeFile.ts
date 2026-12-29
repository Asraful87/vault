import { classifyDocument, uniqueName } from './docRecognition.ts'

const originals = new WeakMap<File, string>()
export const originalNameOf = (file: File) => originals.get(file)

async function pdfText(file: File): Promise<string> {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  try {
    const doc = await task.promise
    let text = ''
    for (let n = 1; n <= Math.min(doc.numPages, 2); n++) {
      const content = await (await doc.getPage(n)).getTextContent()
      text += content.items.map((item) => ('str' in item ? item.str : '')).join(' ') + ' '
    }
    return text
  } finally {
    await task.destroy()
  }
}

async function imageText(file: File, signal: AbortSignal): Promise<string> {
  const { createWorker } = await import('tesseract.js')
  const worker = await createWorker('eng', 1, { workerPath: '/ocr/worker.min.js', corePath: '/ocr/core', langPath: '/ocr', workerBlobURL: false, cacheMethod: 'none' })
  const stop = () => void worker.terminate()
  signal.addEventListener('abort', stop)
  try {
    return signal.aborted ? '' : (await worker.recognize(file)).data.text
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
  }
}

/** Returns a renamed copy, or the same file when unsure, unsupported, too big or too slow. */
export async function smartRename(file: File, taken: Iterable<string>, timeoutMs = 15_000): Promise<File> {
  const isPdf = file.type === 'application/pdf'
  if ((!isPdf && !/^image\/(jpeg|png|webp)$/.test(file.type)) || file.size > 15 * 1024 * 1024) return file
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const text = await Promise.race([
      isPdf ? pdfText(file) : imageText(file, abort.signal),
      new Promise<string>((resolve) => { timer = setTimeout(() => { abort.abort(); resolve('') }, timeoutMs) }),
    ])
    const stem = classifyDocument(text)
    if (!stem) return file
    const renamed = new File([file], uniqueName(stem, file.name, taken), { type: file.type, lastModified: file.lastModified })
    originals.set(renamed, file.name)
    return renamed
  } catch {
    return file
  } finally {
    clearTimeout(timer)
  }
}
