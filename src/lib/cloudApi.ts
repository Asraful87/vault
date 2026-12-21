import type { CloudKeyConfig } from './cloudCrypto'

export interface CloudApiItem {
  id: string
  item_kind: 'file' | 'folder'
  encrypted_metadata: string
  metadata_iv: string
  chunk_count: number
  chunk_size: number
  data_length: number
  created_at: string
  updated_at: string
}

export type CloudConfigResponse = CloudKeyConfig | { exists: false }

async function request(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${token}`)
  if (init.body && !(init.body instanceof ArrayBuffer) && !(init.body instanceof Blob)) {
    headers.set('Content-Type', 'application/json')
  }
  const response = await fetch(`/api/cloud/${path}`, { ...init, headers })
  if (!response.ok) {
    let message = `Cloud request failed (${response.status})`
    try {
      const body: unknown = await response.json()
      if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
        message = body.error
      }
    } catch {
      if (response.status === 409) message = 'Cloud data conflicts with an existing revision'
    }
    throw new Error(message)
  }
  return response
}

export async function cloudJson<T>(
  path: string,
  token: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await request(path, token, init)
  if (response.status === 204 || response.status === 201) return undefined as T
  if (!response.headers.get('Content-Type')?.includes('application/json')) return undefined as T
  return await response.json() as T
}

export async function cloudBinary(path: string, token: string): Promise<ArrayBuffer> {
  return request(path, token).then((response) => response.arrayBuffer())
}

export async function fetchCloudConfig(token: string): Promise<CloudConfigResponse> {
  return cloudJson<CloudConfigResponse>('config', token)
}

export async function createCloudConfig(token: string, config: CloudKeyConfig): Promise<void> {
  await cloudJson<void>('config', token, { method: 'PUT', body: JSON.stringify(config) })
}

export async function listCloudItems(token: string): Promise<CloudApiItem[]> {
  return cloudJson<CloudApiItem[]>('items', token)
}

export async function refreshCloudConfig(token: string, config: CloudKeyConfig): Promise<void> {
  await cloudJson<void>('config/pending', token, { method: 'POST', body: JSON.stringify(config) })
  await cloudJson<void>('config/finalize', token, { method: 'POST', body: '{}' })
}

export async function recoverCloudConfig(token: string, config: CloudKeyConfig): Promise<void> {
  await cloudJson<void>('config/recover', token, { method: 'POST', body: JSON.stringify(config) })
}
