import type { CloudKeyConfig } from './cloudCrypto'

export interface CloudApiItem {
  id: string
  item_kind: 'file' | 'folder'
  status: 'uploading' | 'complete' | 'deleting' | 'trashed'
  parent_id: string | null
  parent_indexed: boolean
  encrypted_metadata: string
  metadata_iv: string
  chunk_count: number
  chunk_size: number
  data_length: number
  created_at: string
  updated_at: string
}

export type CloudConfigResponse = CloudKeyConfig | { exists: false }

/** Dispatched when the Worker rejects the session with 401 (expired/invalid). */
export const CLOUD_UNAUTHORIZED_EVENT = 'cloud:unauthorized'
export const CLOUD_LOCK_EVENT = 'cloud:lock'

async function request(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${token}`)
  const expectedSupabaseUrl = import.meta.env.VITE_SUPABASE_URL
  if (expectedSupabaseUrl) headers.set('X-Vault-Supabase-URL', expectedSupabaseUrl)
  if (init.body && !(init.body instanceof ArrayBuffer) && !(init.body instanceof Blob)) {
    headers.set('Content-Type', 'application/json')
  }
  const response = await fetch(`/api/cloud/${path}`, { ...init, headers })
  if (response.status === 401) {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CLOUD_UNAUTHORIZED_EVENT))
    throw new Error('Your cloud session has expired. Please sign in again.')
  }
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

export async function cloudBinary(path: string, token: string, init: RequestInit = {}): Promise<ArrayBuffer> {
  return request(path, token, init).then((response) => response.arrayBuffer())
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

export async function listUnindexedCloudItems(token: string): Promise<CloudApiItem[]> {
  return cloudJson<CloudApiItem[]>('items/unindexed', token)
}

export async function indexCloudItemParent(token: string, itemId: string, parentId: string | null): Promise<void> {
  await cloudJson<void>(`items/${itemId}/parent`, token, {
    method: 'PATCH',
    body: JSON.stringify({ parent_id: parentId }),
  })
}

export async function listCloudFavorites(token: string): Promise<CloudApiItem[]> {
  return cloudJson<CloudApiItem[]>('items/favorites', token)
}

export async function toggleCloudFavorite(token: string, itemId: string): Promise<void> {
  await cloudJson<void>(`items/${itemId}/favorite`, token, { method: 'POST', body: '{}' })
}

export async function listCloudTrashItems(token: string): Promise<CloudApiItem[]> {
  return cloudJson<CloudApiItem[]>('items/trash', token)
}

export async function trashCloudItem(token: string, itemId: string): Promise<void> {
  await cloudJson<void>(`items/${itemId}/trash`, token, { method: 'POST', body: '{}' })
}

export async function restoreCloudItem(token: string, itemId: string): Promise<void> {
  await cloudJson<void>(`items/${itemId}/restore`, token, { method: 'POST', body: '{}' })
}

export async function renameCloudItem(
  token: string,
  itemId: string,
  encryptedMetadata: string,
  metadataIv: string,
): Promise<void> {
  await cloudJson<void>(`items/${itemId}/metadata`, token, {
    method: 'PATCH',
    body: JSON.stringify({ encrypted_metadata: encryptedMetadata, metadata_iv: metadataIv }),
  })
}

export async function refreshCloudConfig(token: string, config: CloudKeyConfig): Promise<void> {
  await cloudJson<void>('config/pending', token, { method: 'POST', body: JSON.stringify(config) })
  await cloudJson<void>('config/finalize', token, { method: 'POST', body: '{}' })
}

export async function recoverCloudConfig(token: string, config: CloudKeyConfig): Promise<void> {
  await cloudJson<void>('config/recover', token, { method: 'POST', body: JSON.stringify(config) })
}
