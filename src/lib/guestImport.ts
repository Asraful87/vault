/** Only a finished upload counts: a half-uploaded leftover must not let the inbox copy be removed. */
export function alreadyImported(list: readonly { record: { status: string }; metadata: object }[], sourceId: string): boolean {
  return list.some((entry) => entry.record.status === 'complete' && (entry.metadata as { migrationSourceId?: string }).migrationSourceId === sourceId)
}
