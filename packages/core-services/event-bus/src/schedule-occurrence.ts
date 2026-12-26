export const SCHEDULE_OCCURRENCE_CHANGED = 'SCHEDULE_OCCURRENCE_CHANGED' as const

export interface ScheduleOccurrenceChangedPayload {
  occurrence_key: string
  status: string
  version: number
}

export function scheduleOccurrenceChangedPayload(input: {
  occurrenceKey: string
  status: string
  version: number
}): ScheduleOccurrenceChangedPayload {
  return {
    occurrence_key: input.occurrenceKey,
    status: input.status,
    version: input.version,
  }
}
