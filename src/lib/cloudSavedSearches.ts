import {
  createCloudTransferGateway,
  fetchCloudTransport,
} from './cloudTransfer.ts'
import {
  encryptCloudMetadata,
  type CloudFileMetadata,
  type CloudMetadata,
} from './cloudCrypto.ts'
import { renameCloudItem } from './cloudApi.ts'
import { type SavedSearch } from './localVault.ts'

interface SavedSearchItem {
  id: string
  metadata: CloudMetadata
}

export interface CloudSavedSearch extends SavedSearch {
  itemId: string
  savedSearch: true
}

export function isSavedSearchMetadata(metadata: CloudMetadata): metadata is CloudFileMetadata & {
  savedSearch: true
  search: SavedSearch
} {
  return (
    metadata.kind === 'file' &&
    (metadata as CloudFileMetadata & { savedSearch?: boolean }).savedSearch === true
  )
}

function searchToMetadata(
  itemId: string,
  search: SavedSearch,
): CloudFileMetadata & { savedSearch: true; search: SavedSearch } {
  return {
    kind: 'file',
    name: `Saved Search: ${search.name}`,
    type: 'application/json',
    bytes: 0,
    modified: search.updatedAt,
    parentId: null,
    keywords: [],
    migrationSourceId: itemId,
    migrationFingerprint: `saved-search:${itemId}`,
    chunkSize: 4 * 1024 * 1024,
    chunkIvs: [],
    wrappedDek: '',
    dekIv: '',
    savedSearch: true,
    search,
  } as unknown as CloudFileMetadata & { savedSearch: true; search: SavedSearch }
}

export async function createCloudSavedSearch(
  ownerId: string,
  cloudKey: CryptoKey,
  getAccessToken: () => string | null,
  search: SavedSearch,
): Promise<string> {
  const gateway = createCloudTransferGateway({
    ownerId,
    cloudKey,
    getAccessToken,
    transport: fetchCloudTransport(),
  })
  const handle = await gateway.createFile({
    id: search.id,
    name: `Saved Search: ${search.name}`,
    type: 'application/json',
    bytes: 0,
    modified: search.updatedAt,
    parentId: null,
    keywords: [],
    migrationSourceId: search.id,
    migrationFingerprint: `saved-search:${search.id}`,
  })
  await handle.complete()

  const nextMetadata = searchToMetadata(handle.itemId, search)
  const encrypted = await encryptCloudMetadata(cloudKey, ownerId, handle.itemId, nextMetadata)
  const token = getAccessToken() ?? ''
  await renameCloudItem(token, handle.itemId, encrypted.encrypted_metadata, encrypted.metadata_iv)
  return handle.itemId
}

export async function updateCloudSavedSearch(
  itemId: string,
  ownerId: string,
  cloudKey: CryptoKey,
  getAccessToken: () => string | null,
  search: SavedSearch,
): Promise<void> {
  const nextMetadata = searchToMetadata(itemId, search)
  const encrypted = await encryptCloudMetadata(cloudKey, ownerId, itemId, nextMetadata)
  const token = getAccessToken() ?? ''
  await renameCloudItem(token, itemId, encrypted.encrypted_metadata, encrypted.metadata_iv)
}

export async function deleteCloudSavedSearch(
  itemId: string,
  ownerId: string,
  cloudKey: CryptoKey,
  getAccessToken: () => string | null,
): Promise<void> {
  const gateway = createCloudTransferGateway({
    ownerId,
    cloudKey,
    getAccessToken,
    transport: fetchCloudTransport(),
  })
  await gateway.deleteItem(itemId)
}

export async function loadCloudSavedSearches(
  items: readonly SavedSearchItem[],
): Promise<CloudSavedSearch[]> {
  const result: CloudSavedSearch[] = []
  for (const item of items) {
    const metadata = item.metadata
    if (!isSavedSearchMetadata(metadata)) continue
    result.push({
      itemId: item.id,
      savedSearch: true,
      ...metadata.search,
    })
  }
  return result
}

export function excludeSavedSearches(items: readonly SavedSearchItem[]): SavedSearchItem[] {
  return items.filter((item) => !isSavedSearchMetadata(item.metadata))
}
