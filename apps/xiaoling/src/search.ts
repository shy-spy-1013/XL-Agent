import { readAssistantFlags } from './single-stream.ts'
import { SESSION_SETTING_KEYS } from '../../../packages/core-services/event-bus/src/session-contract.ts'
import type { XiaolingApp } from './compose.ts'
import { blocksText } from '../../../packages/core-services/persistence/src/text.ts'
import { FTS_TABLE } from '../../../packages/core-services/persistence/src/constants.ts'
import { formatYuanFromCents } from '../../../packages/core-services/assistant-daily/src/contract.ts'

import { sources, type SearchInput, type SearchHit } from '../../../packages/core-services/event-bus/src/assistant-search.ts'
type SearchServices = Pick<XiaolingApp, 'assistantSkills' | 'assistantCalendar' | 'store' | 'assistant' | 'assistantClippings' | 'personalMemory' | 'assistantDaily' | 'assistantWatches' | 'sessionFiles'>
export async function assistantSearch(app: SearchServices, sessionId: string | null, input: SearchInput) {
  const query = typeof input?.query === 'string' ? Array.from(input.query.trim()).slice(0, 128).join('') : ''
  if (!query) return { hits: [] }
  const limit = Math.min(50, Math.max(1, Math.trunc(input.limit ?? 24) || 24))
  const word = query.toLowerCase()
  const scopes = sources.filter(k => input.scopes === undefined || (Array.isArray(input.scopes) && input.scopes.includes(k)))
  const groups = await Promise.all(scopes.map(async kind => {
    const hit = (id: string, title: string, body: string, timestamp: number, location: Record<string, string | number> = {}): SearchHit => {
      const start = Math.max(0, body.toLowerCase().indexOf(word) - 48)
      return { kind, id, title: title.slice(0, 120), snippet: body.slice(start, start + 200), timestamp, locator: { id, ...location } }
    }
    switch (kind) {
      case 'chat': {
        // 账号由独立的 store 隔离。沿用主对话判定的来源与任务标记，保留手动归档。
        const candidates = app.store.db.prepare(`SELECT s.id, s.updated_at,
          CASE WHEN json_valid(t.value) THEN json_extract(t.value, '$') END AS title
          FROM sessions s LEFT JOIN session_settings t ON t.session_id=s.id AND t.key=?
          WHERE s.id IS NOT ?`).all(SESSION_SETTING_KEYS.title, sessionId)
        const flags = readAssistantFlags(app.store, candidates.map(r => String(r.id)))
        const legacy = new Map<string, { title: string; updated: number }>()
        for (const row of candidates) {
          const id = String(row.id)
          const f = flags.get(id)
          if (!f?.isAssistant || f.isWorker || f.isScheduleResult || app.store.isInternalSession(id)) continue
          legacy.set(id, { title: typeof row.title === 'string' ? row.title.trim() : '', updated: Number(row.updated_at) })
        }
        app.store.reconcileFts()
        const long = Array.from(query).length >= 3
        const predicate = long ? FTS_TABLE + ' MATCH ?' : 'instr(lower(text),?)>0'
        const ids = [...legacy.keys()]
        if (sessionId) ids.push(sessionId)
        const rows = app.store.db.prepare(`SELECT session_id,seq,time,text FROM ${FTS_TABLE}
          WHERE session_id IN (SELECT value FROM json_each(?)) AND ${predicate}
          ORDER BY time DESC,seq DESC,session_id LIMIT ?`).all(JSON.stringify(ids), long ? '"' + query.replaceAll('"', '""') + '"' : word, limit)
        const messages = rows.map(r => {
          const id = String(r.session_id)
          const old = legacy.get(id)
          return hit(id + ':' + r.seq, old ? old.title || '往期聊天' : '主对话', String(r.text), Number(r.time),
            { sessionId: id, seq: Number(r.seq), ...(old ? { legacy: 1 } : {}) })
        })
        // 同一会话有正文命中时优先保留可定位的消息，不重复列出标题。
        const matched = new Set(rows.map(row => String(row.session_id)))
        for (const [id, { title, updated }] of legacy) {
          if (!matched.has(id) && title.toLowerCase().includes(word)) {
            messages.push(hit(id + ':title', title, '会话标题', updated, { sessionId: id, seq: 0, legacy: 1 }))
          }
        }
        if (!sessionId) return messages
        const summaries = app.assistant.getEpisodeStore().search({ sessionId, query, limit })
          .map(({ episode: e }) => hit(e.id, e.headline, e.detail, e.lastActiveAt, { sessionId, seq: e.sourceStartSeq, episodeId: e.id }))
        const checkpoints = app.store.db.prepare(`SELECT seq,record FROM session_events
          WHERE session_id=? AND type='compaction/summary' AND instr(lower(json_extract(record,'$.data.summary')),?)>0
          ORDER BY seq DESC LIMIT ?`).all(sessionId, word, limit).flatMap(row => {
          const event = JSON.parse(String(row.record))
          const text = blocksText(event.data.summary)
          return text.toLowerCase().includes(word)
            ? [hit(sessionId + ':' + row.seq, '对话摘要', text, event.time, { sessionId, seq: Number(row.seq) })] : []
        })
        return [...messages, ...summaries, ...checkpoints]
      }
      case 'clippings': return app.assistantClippings.search(query, { limit }).map(c => hit(c.id, c.title, c.summary, c.createdAt))
      case 'memory': return app.personalMemory.list({ query, limit }).map(m => hit(m.id, m.summary || m.category, m.content, m.updatedAt))
      case 'daily': return [
        ...app.assistantDaily.listTodos({ query }).map(t => hit(t.id, t.title, t.notes || t.title, t.updatedAt, { tab: 'todo' })),
        ...app.assistantDaily.listLedger({ query }).map(e => hit(e.id, e.category + ' ' + formatYuanFromCents(e.amountCents) + ' 元',
          e.entryDate + ' ' + e.note, e.updatedAt, { tab: 'ledger' })),
      ]
      case 'skills': return app.assistantSkills.list().filter(s =>
        [s.name,s.summary,s.instructions].some(text => text.toLowerCase().includes(word)))
        .map(s => hit(s.id,s.name,s.summary + ' ' + s.instructions,s.updatedAt,{ skillId: s.id }))
      case 'calendar': return app.assistantCalendar.list({ query }).map(e =>
        hit(e.id, e.title, [e.title, e.location, e.description].join(' '), e.updatedAt, { sourceId: e.sourceId, startAt: e.startAt }))
      case 'watches': return app.assistantWatches.list().filter(w =>
        [w.target, w.query, w.stopCondition, w.lastSummary].join(' ').toLowerCase().includes(word))
        .map(w => hit(w.id, w.target, w.lastSummary || w.query, w.updatedAt))
      case 'files': return sessionId ? app.sessionFiles.list(sessionId).filter(f => f.name.toLowerCase().includes(word))
        .map(f => hit(f.id, f.name, f.format + ' · 第' + f.version + '版', f.createdAt, { sessionId, fileId: f.id })) : []
    }
  }))
  const hits = groups.flat().sort((a,b) => b.timestamp - a.timestamp || sources.indexOf(a.kind) - sources.indexOf(b.kind)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { hits: hits.slice(0, limit) }
}
