import { createHash } from 'node:crypto'

export interface NotificationIdInput {
  channel: string
  notificationKind: string
  sourceKind: string
  sourceId: string
  occurrenceKey?: string | null
}

function canonicalEnum(value: string): string {
  return value.trim().toUpperCase()
}

export function notificationIdOf(input: NotificationIdInput): string {
  const occurrenceKey = input.occurrenceKey === undefined || input.occurrenceKey === null || input.occurrenceKey === ''
    ? null
    : input.occurrenceKey
  const tuple = JSON.stringify([
    canonicalEnum(input.channel),
    canonicalEnum(input.notificationKind),
    canonicalEnum(input.sourceKind),
    input.sourceId,
    occurrenceKey,
  ])
  return createHash('sha256').update(tuple, 'utf8').digest('hex')
}
