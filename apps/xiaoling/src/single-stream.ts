/**
 * 晓灵步骤 1 · 单一连续主对话流（启动期确定性选定唯一主对话 + 升级前老会话只读归档）。
 *
 * 规则：
 * - 只处理 `session.origin === 'assistant'` 且未手动归档的普通晓灵对话；
 * - 显式排除后台任务 worker（`assistant.task_worker`）与定时任务结果会话（`assistant.schedule_id`）；
 * - 若已有未归档会话标有 `assistant.main_session`，沿用（多条重复时取最近活跃一条）；
 *   否则挑选最近活跃的一条作为唯一主对话；
 * - 其余历史多会话统一标为 `assistant.legacy_archive = true`，保留消息、文件与往事卡零删除。
 */
import {
  ASSISTANT_SESSION_ORIGIN,
  SESSION_SETTING_KEYS,
} from '../../../packages/core-services/event-bus/src/session-contract.ts'
import { ASSISTANT_SCHEDULE_SESSION_SETTING_KEY } from '../../../packages/core-services/assistant-schedule/src/contract.ts'
import { ASSISTANT_TASK_WORKER_SETTING_KEY } from '../../../packages/core-services/assistant-tasks/src/contract.ts'
import {
  deleteSessionSettingRecord,
  setSessionSettingRecord,
  type EngineStore,
  type SessionRow,
} from '../../../packages/core-services/persistence/src/index.ts'

interface AssistantRowFlags {
  isAssistant: boolean
  isWorker: boolean
  isScheduleResult: boolean
  archived: boolean
  mainSession: boolean
  legacyArchive: boolean
}

function isTruthySetting(value: unknown): boolean {
  return value === true || value === '1' || value === 1
}

export function readAssistantFlags(store: EngineStore, rowIds: readonly string[]): Map<string, AssistantRowFlags> {
  const result = new Map<string, AssistantRowFlags>()
  if (rowIds.length === 0) return result
  const wanted = new Set(rowIds)
  const rows = store.db
    .prepare(
      `SELECT session_id, key, value
         FROM session_settings
        WHERE key IN (?, ?, ?, ?, ?, ?, ?)`,
    )
    .all(
      SESSION_SETTING_KEYS.origin,
      SESSION_SETTING_KEYS.archived,
      SESSION_SETTING_KEYS.mainSession,
      SESSION_SETTING_KEYS.legacyArchive,
      ASSISTANT_TASK_WORKER_SETTING_KEY,
      'assistant.task_worker',
      ASSISTANT_SCHEDULE_SESSION_SETTING_KEY,
    ) as Array<{ session_id: string; key: string; value: string }>

  for (const row of rows) {
    if (!wanted.has(row.session_id)) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(row.value) as unknown
    } catch {
      continue
    }
    const flags = result.get(row.session_id) ?? {
      isAssistant: false,
      isWorker: false,
      isScheduleResult: false,
      archived: false,
      mainSession: false,
      legacyArchive: false,
    }
    if (row.key === SESSION_SETTING_KEYS.origin && parsed === ASSISTANT_SESSION_ORIGIN) {
      flags.isAssistant = true
    } else if (row.key === SESSION_SETTING_KEYS.archived && parsed === true) {
      flags.archived = true
    } else if (row.key === SESSION_SETTING_KEYS.mainSession && isTruthySetting(parsed)) {
      flags.mainSession = true
    } else if (row.key === SESSION_SETTING_KEYS.legacyArchive && isTruthySetting(parsed)) {
      flags.legacyArchive = true
    } else if ((row.key === ASSISTANT_TASK_WORKER_SETTING_KEY || row.key === 'assistant.task_worker') && parsed !== undefined && parsed !== null) {
      flags.isWorker = true
    } else if (row.key === ASSISTANT_SCHEDULE_SESSION_SETTING_KEY && typeof parsed === 'string' && parsed.trim().length > 0) {
      flags.isScheduleResult = true
    }
    result.set(row.session_id, flags)
  }
  return result
}

function compareRecencyDesc(a: SessionRow, b: SessionRow): number {
  return (b.updatedAt - a.updatedAt) || (b.createdAt - a.createdAt) || b.id.localeCompare(a.id)
}

export function ensureXiaolingMainSession(
  store: EngineStore,
  options: { now?: () => number; readOnly?: boolean } = {},
): { mainSessionId: string | null; legacyMarkedIds: string[] } {
  const now = options.now?.() ?? Date.now()
  const rows = store.listSessionRows()
  if (rows.length === 0) return { mainSessionId: null, legacyMarkedIds: [] }
  const flagsBySession = readAssistantFlags(store, rows.map((row) => row.id))

  const eligible = rows
    .filter((row) => {
      const f = flagsBySession.get(row.id)
      if (f === undefined || !f.isAssistant) return false
      if (f.isWorker || f.isScheduleResult || f.archived) return false
      return true
    })
    .sort(compareRecencyDesc)

  if (eligible.length === 0) {
    return { mainSessionId: null, legacyMarkedIds: [] }
  }

  const flaggedMain = eligible.find((row) => flagsBySession.get(row.id)?.mainSession === true)
  const nonLegacyFallback = eligible.find((row) => flagsBySession.get(row.id)?.legacyArchive !== true)
  const chosen = flaggedMain ?? nonLegacyFallback ?? eligible[0]!

  if (options.readOnly) return { mainSessionId: chosen.id, legacyMarkedIds: [] }
  const chosenFlags = flagsBySession.get(chosen.id)
  if (chosenFlags?.mainSession !== true) {
    setSessionSettingRecord(store, {
      sessionId: chosen.id,
      key: SESSION_SETTING_KEYS.mainSession,
      value: true,
      now,
    })
  }
  if (chosenFlags?.legacyArchive === true) {
    deleteSessionSettingRecord(store, chosen.id, SESSION_SETTING_KEYS.legacyArchive)
  }

  const legacyMarkedIds: string[] = []
  for (const row of eligible) {
    if (row.id === chosen.id) continue
    const f = flagsBySession.get(row.id)
    if (f?.mainSession === true) {
      deleteSessionSettingRecord(store, row.id, SESSION_SETTING_KEYS.mainSession)
    }
    if (f?.legacyArchive !== true) {
      setSessionSettingRecord(store, {
        sessionId: row.id,
        key: SESSION_SETTING_KEYS.legacyArchive,
        value: true,
        now,
      })
    }
    legacyMarkedIds.push(row.id)
  }

  return {
    mainSessionId: chosen.id,
    legacyMarkedIds,
  }
}
