import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { composeXiaoling } from '../../apps/xiaoling/src/compose.ts'
import { AssistantDailyService } from '../../packages/core-services/assistant-daily/src/index.ts'
import { AssistantSkillsService, AssistantSkillsStore, type SkillRecordedWrite } from '../../packages/core-services/assistant-skills/src/index.ts'
import { AssistantTasksService } from '../../packages/core-services/assistant-tasks/src/index.ts'
import { AssistantScheduleService, computeScheduleConfirmDigest, type AssistantScheduleServiceOptions } from '../../packages/core-services/assistant-schedule/src/index.ts'
import { EngineStore, getAssistantSchedule, insertAssistantScheduleFire, listAssistantScheduleFires,
  updateAssistantSchedule, withAssistantScheduleTransaction } from '../../packages/core-services/persistence/src/index.ts'
import { AssistantConnectorsService, createTurnApprovalGuardState, moveHeaders,
  type CloudDriveEntry, type CloudDriveTransport } from '../../packages/core-services/assistant-connectors/src/index.ts'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) await close()
})
function temp() {
  const home = mkdtempSync(join(tmpdir(), 'isolated-audit-'))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  return home
}
const card = { name: '每日核对', summary: '检查', instructions: '检查待办' }
function dailyService() {
  const daily = new AssistantDailyService({ dbPath: join(temp(), 'daily.db') })
  cleanup.push(() => daily.close())
  return daily
}
const expected = <T extends { version?: number }>(row: T) => ({ version: row.version!, snapshot: { ...row } as Record<string, unknown> })
const clock = Date.parse('2026-12-27T09:00:00+08:00')
const hour = 3600000

describe('X01 条件撤销', () => {
  it('未编辑可删，同毫秒改名、改回、完成后均保留，外部删除可辨', () => {
    const d = dailyService()
    vi.spyOn(Date, 'now').mockReturnValue(clock)
    const t = d.createTodo({ title: '旧名' })
    expect(t.version).toBe(1)
    const undo = () => d.undoCreateTodo(t.id, expected(t))
    const changed = d.updateTodo(t.id, { title: '新名' })
    expect(changed.updatedAt).toBe(t.createdAt)
    expect(undo()).toMatchObject({ status: 'conflict', diffs: [{ field: '标题', before: '旧名', after: '新名' }] })
    expect(d.updateTodo(t.id, { title: t.title }).version).toBe(3)
    expect(undo()).toMatchObject({ status: 'conflict', diffs: [{ field: '版本' }] })
    d.updateTodo(t.id, { status: 'done' })
    expect(undo()).toMatchObject({ status: 'conflict', current: { status: 'done' } })
    d.deleteTodo(t.id)
    expect(undo().status).toBe('missing')
    const fresh = d.createTodo({ title: '保留' })
    expect(d.undoCreateTodo(fresh.id, { version: 1, snapshot: { ...fresh, title: '错误' } }).status).toBe('conflict')
    expect(d.undoCreateTodo(fresh.id, expected(fresh)).status).toBe('undone')
  })

  it('金额和批改、分类迁账递增版本，原始账目仍可撤销', () => {
    const d = dailyService()
    const add = () => d.createLedger({ kind: 'expense', category: '餐饮', amountCents: 500 })
    const a = add()
    expect(d.undoCreateLedger(a.id, expected(a)).status).toBe('undone')
    const b = add()
    d.updateLedger(b.id, { amountCents: 1000 })
    expect(d.undoCreateLedger(b.id, expected(b))).toMatchObject({ status: 'conflict',
      diffs: [{ field: '金额', before: '5.00 元', after: '10.00 元' }] })
    d.batchUpdateLedger({ ids: [b.id], note: '午餐' })
    const c = add()
    d.renameCategory({ kind: 'expense', name: '餐饮', newName: '饮食' })
    expect(d.undoCreateLedger(c.id, expected(c))).toMatchObject({ status: 'conflict', current: { category: '饮食', version: 2 } })
    expect(d.listLedger().find(row => row.id === b.id)?.version).toBe(4)
  })

  it('双连接只有一端执行，重复请求幂等，丢回执对账与首次缺失、旧记录区分', async () => {
    const dbPath = join(temp(), 'skills.db')
    const store = new AssistantSkillsStore(dbPath)
    cleanup.push(() => store.close())
    const d = dailyService()
    const todo = d.createTodo({ title: '任务' })
    const write: SkillRecordedWrite = { kind: 'todo', targetId: todo.id, label: todo.title,
      writeId: 'one', expectedVersion: 1, snapshot: { ...todo } }
    const undo = vi.fn(async () => d.undoCreateTodo(todo.id, expected(todo)))
    const services = [1,2].map(() => new AssistantSkillsService({ dbPath, undo, now: () => clock }))
    for (const service of services) cleanup.push(() => service.close())
    const [left,right] = services as [AssistantSkillsService,AssistantSkillsService]
    store.record({ id: 'run', skillId: left.save(card).id, status: 'silent', triggerSource: 'manual', createdAt: clock,
      mailUid: null, summary: '', bullets: [], recordedWrites: [write, { ...write, writeId: 'two' },
        { ...write, writeId: 'lost' }, { ...write, writeId: 'old', snapshot: undefined, expectedVersion: undefined }] })
    const replies = await Promise.allSettled([left.undoWrite('one'), right.undoWrite('one')])
    expect(replies.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect((await right.undoWrite('one')).status).toBe('undone')
    expect(undo).toHaveBeenCalledTimes(1)
    expect((await left.undoWrite('two')).status).toBe('missing')
    expect(store.claimWriteUndo('lost', clock - 60_000)).toBeTruthy()
    expect(await right.undoWrite('lost')).toMatchObject({ status: 'undone', write: { undoNote: expect.stringContaining('对账完成') } })
    expect(await left.undoWrite('old')).toMatchObject({ status: 'conflict', conflict: { message: expect.stringContaining('无法核对') } })
    expect(undo).toHaveBeenCalledTimes(3)
  })

  it('本地日程级联撤提醒，修改、取消、外部解除提醒后不误撤', async () => {
    const app = await composeXiaoling({ home: temp(), port: 0, reactionClassifier: async () => null,
      defaultModel: () => ({ provider: 'stub', model: 'stub' }), schedule: { now: () => clock },
      connectors: { mailPollIntervalMs: 0, expirySweepIntervalMs: 0 } })
    cleanup.push(() => app.dispose())
    const cal = app.assistantCalendar
    const add = async () => (await cal.mutate({ action: 'create', event: {
      title: '开会', startAt: clock + hour, reminderOffsetMin: 5,
    } }, 'session')).event!
    const a = await add()
    expect((await cal.undoCreateLocalEvent(a.id, expected(a))).status).toBe('undone')
    expect(app.assistantSchedule.list()).toHaveLength(0)
    const b = await add()
    await cal.mutate({ action: 'update', id: b.id, patch: { startAt: clock + 2 * hour } }, 'session')
    expect(await cal.undoCreateLocalEvent(b.id, expected(b))).toMatchObject({ status: 'conflict', current: { version: 2 } })
    expect(app.assistantSchedule.get(b.linkedScheduleId!).nextAt).toBe(clock + 2 * hour - 300000)
    await cal.mutate({ action: 'cancel', id: b.id }, 'session')
    expect((await cal.undoCreateLocalEvent(b.id, expected(b))).status).toBe('missing')
    const c = await add()
    app.assistantSchedule.remove(c.linkedScheduleId!)
    expect(await cal.undoCreateLocalEvent(c.id, expected(c))).toMatchObject({ status: 'conflict', current: { version: 2 } })
  })
})

function engine(home: string) {
  return new EngineStore({ dbPath: join(home,'engine.db'), artifactsDir: join(home,'artifacts') })
}
const once = { kind: 'ai_task' as const, title: '汇总', body: '检查材料', rule: { repeat: 'once' as const, at: clock + hour } }
function schedules(opts: Partial<AssistantScheduleServiceOptions> = {}) {
  const store = engine(temp())
  const time = { now: clock }
  const deliver = vi.fn(() => undefined)
  const svc = new AssistantScheduleService({ store, now: () => time.now,
    createResultSession: async () => 'main', deliverAiTask: deliver, ...opts })
  cleanup.push(() => { svc.stop(); store.close() })
  return { svc, store, time, deliver }
}

describe('X02 确认与异步建会话交错', () => {
  it.each(['正常','删除','改期','过期'])('%s 后只按新规则触发', async action => {
    let release!: (id: string) => void
    const gate = new Promise<string>(resolve => { release = resolve })
    const { svc, store, time, deliver } = schedules({ createResultSession: () => gate })
    const row = await svc.create(once, { pendingConfirm: true })
    const args = { expectedVersion: row.version, expectedDigest: row.confirmDigest }
    const result = svc.confirm(row.id, args)
    expect(getAssistantSchedule(store, row.id)).toMatchObject({ status: 'pending_confirm', version: 1, resultSessionId: null })
    if (action === '删除') svc.remove(row.id)
    if (action === '改期') svc.update(row.id, { rule: { repeat: 'once', at: clock + 2 * hour } })
    if (action === '过期') time.now += hour
    release('main')
    if (action === '正常') expect((await result).status).toBe('active')
    else {
      await expect(result).rejects.toMatchObject({ code: action === '过期' ? 'invalid' : 'conflict' })
      expect(getAssistantSchedule(store, row.id)?.resultSessionId).toBeNull()
      if (action === '删除') expect(svc.list()).toHaveLength(0)
    }
    if (action === '改期') {
      await expect(svc.confirm(row.id, args)).rejects.toMatchObject({ code: 'conflict' })
      expect((await svc.confirm(row.id)).nextAt).toBe(clock + 2 * hour)
    }
    time.now = clock + hour
    await svc.tick()
    expect(deliver).toHaveBeenCalledTimes(Number(action === '正常'))
    time.now += hour
    await svc.tick()
    await svc.tick()
    expect(deliver).toHaveBeenCalledTimes(Number(action === '正常' || action === '改期'))
  })
  it('旧版本或摘要单独失配均在创建会话前拦截', async () => {
    const create = vi.fn(async () => 'main')
    const { svc } = schedules({ createResultSession: create })
    const row = await svc.create(once, { pendingConfirm: true })
    const latest = svc.update(row.id, { title: '新内容' })
    expect(computeScheduleConfirmDigest(latest)).not.toBe(row.confirmDigest)
    for (const args of [{ expectedVersion: 1 }, { expectedDigest: row.confirmDigest }]) {
      await expect(svc.confirm(row.id, args)).rejects.toMatchObject({ code: 'conflict' })
    }
    expect(create).not.toHaveBeenCalled()
    expect(svc.get(row.id).status).toBe('pending_confirm')
  })
})

describe('X03 派发与对账', () => {
  it.each(['pending_dispatch','dispatching','paused','deleted','enqueued','running','completed','failed','unknown'] as const)(
    '关库重启两次扫描 %s', async scenario => {
      const home = temp()
      const first = engine(home)
      const svc = new AssistantScheduleService({ store: first, now: () => clock, createResultSession: async () => 'main' })
      const row = await svc.create(once)
      const status = scenario === 'dispatching' || scenario === 'completed' ? 'dispatching' : 'pending_dispatch'
      const at = once.rule.at
      const saved = withAssistantScheduleTransaction(first, () => {
        const fire = insertAssistantScheduleFire(first, { scheduleId: row.id, occurrenceAt: at, dueAt: at, firedAt: at, status })!
        updateAssistantSchedule(first, row.id, { nextAt: null, lastFireAt: at, lastResult: status,
          status: scenario === 'paused' || scenario === 'deleted' ? scenario : 'done' }, at)
        return fire
      })
      first.close()
      const store = engine(home)
      cleanup.push(() => store.close())
      const deliver = vi.fn(() => ({ status: 'enqueued' as const, taskId: 'bg' }))
      const recovery = new AssistantScheduleService({ store, now: () => at, deliverAiTask: deliver,
        inspectDispatch: key => {
          expect(key).toBe('assistant-schedule:' + saved.id)
          if (deliver.mock.calls.length) return { state: 'enqueued', taskId: 'bg' }
          switch (scenario) {
            case 'enqueued': case 'running': case 'completed': case 'failed': return { state: scenario, taskId: 'existing' }
            case 'unknown': return { state: 'unknown' }
            default: return { state: 'missing' }
          }
        },
      })
      expect((await recovery.inspectDispatch(saved.id)).fire?.status).toBe(status)
      await recovery.recoverPendingDispatches()
      await recovery.recoverPendingDispatches()
      const expectedStatus = scenario === 'dispatching' || scenario === 'unknown' ? 'reconcile_required'
        : scenario === 'paused' || scenario === 'deleted' ? 'skipped'
        : scenario === 'completed' || scenario === 'failed' ? scenario : 'enqueued'
      expect(deliver).toHaveBeenCalledTimes(Number(scenario === 'pending_dispatch'))
      const fires = listAssistantScheduleFires(store, row.id)
      expect(fires).toHaveLength(1)
      expect(fires[0]?.status).toBe(expectedStatus)
      if (expectedStatus === 'skipped') expect(fires[0]?.detail).toBe(scenario)
      expect(getAssistantSchedule(store, row.id)?.lastResult).toBe(expectedStatus)
    })
  it('后台队列复用同一编号，终态写回且旧任务不能覆盖新任务', async () => {
    let key = ''
    const runWorker = vi.fn(async () => ({ text: '## 核心结论\n- 已完成' }))
    const tasks = new AssistantTasksService({ dbPath: join(temp(),'bg.db'), runWorker,
      onDispatchOutcome: (id, result) => { svc.reportDispatchOutcome(id, result) } })
    const { svc, store } = schedules({ deliverAiTask: input => {
      key = input.inputId
      const task = { source: 'schedule' as const, title: '检查', goal: '检查待办', sourceSessionId: 'main',
        sourceSessionTitle: '对话', sourceTurn: null, idempotencyKey: key }
      const a = tasks.dispatch(task)
      expect(tasks.dispatch(task).id).toBe(a.id)
      return { status: 'enqueued', taskId: a.id }
    } })
    cleanup.push(() => tasks.stop())
    const row = await svc.create(once)
    await svc.runNow(row.id)
    const first = key
    await vi.waitFor(() => expect(svc.get(row.id).lastResult).toBe('completed'))
    expect(tasks.findByIdempotencyKey(key)?.status).toBe('done')
    expect(runWorker).toHaveBeenCalledTimes(1)
    await svc.runNow(row.id)
    expect(svc.reportDispatchOutcome(first, { status: 'failed' })).toBe(false)
    await vi.waitFor(() => expect(listAssistantScheduleFires(store,row.id).map(f => f.status)).toEqual(['completed','completed']))
    expect(runWorker).toHaveBeenCalledTimes(2)
  })
  it.each(['明确失败','网络超时'])('真实到点派发 %s', async message => {
    const { svc, time } = schedules({ deliverAiTask() { throw new Error(message) } })
    const row = await svc.create(once)
    time.now = once.rule.at
    await svc.tick()
    expect(svc.get(row.id)).toMatchObject({ status: 'done', lastResult: message === '明确失败' ? 'failed' : 'reconcile_required' })
  })
  it('定时流程卡先认领再执行，同一触发跨连接不能重跑', async () => {
    const dbPath = join(temp(),'skills.db')
    const runSkill = vi.fn(async () => ({ action: 'silent' as const, summary: '已处理' }))
    const a = new AssistantSkillsService({ dbPath, runSkill })
    const b = new AssistantSkillsService({ dbPath, runSkill })
    cleanup.push(() => { b.close(); a.close() })
    const skill = a.save(card)
    const first = a.runNow(skill.id, 'schedule', 'fire')
    expect(b.findByFireId('fire')?.status).toBe('running')
    expect(() => b.runNow(skill.id,'schedule','fire')).toThrow('待核对')
    const completed = await first
    expect((await b.runNow(skill.id,'schedule','fire')).id).toBe(completed.id)
    expect(runSkill).toHaveBeenCalledTimes(1)
  })
  it.each(['解绑','删除','换绑','改触发'])('X03a 借用任务后%s不删原任务，代建任务会清理', async action => {
    const remove = vi.fn()
    const skills = new AssistantSkillsService({ dbPath: join(temp(),'skills.db'), onRemoveSchedule: remove,
      bindSchedule: async input => input.scheduleId ?? 'owned' })
    cleanup.push(() => skills.close())
    const skillId = skills.save(card).id
    expect((await skills.bindSchedule({ skillId, scheduleId: 'borrowed' })).linkedScheduleOwned).toBe(false)
    if (action === '解绑') skills.unbindSchedule(skillId)
    else if (action === '删除') skills.remove(skillId)
    else if (action === '换绑') await skills.bindSchedule({ skillId, scheduleId: 'second' })
    else skills.save({ ...card, id: skillId, triggerMode: 'manual' })
    expect(remove).not.toHaveBeenCalled()
    expect(skills.findByScheduleId('borrowed')).toBeUndefined()
    const owned = await skills.bindSchedule({ skillId: skills.save({ ...card, name: '新建' }).id, rule: once.rule })
    skills.unbindSchedule(owned.id)
    expect(remove.mock.calls).toEqual([['owned']])
  })
})

function driveFixture() {
  const home = temp()
  const files = new Map<string, CloudDriveEntry>()
  const sourcePath = '/资料.md'
  const targetPath = '/目标.md'
  const setFile = (path: string, version: number, strong = true) => files.set(path, {
    path, name: path.slice(1), type: 'file', size: version, etag: strong ? 'v' + version : 'W/v' + version,
    modified: 'Sun, 27 Dec 2026 01:00:00 GMT',
  })
  const moves: string[] = []
  const drive: CloudDriveTransport = {
    async listDirectory() { return [] },
    async ensureDirectory() {},
    async statFile(_c,path) { return path === '/' ? { name: '', path, type: 'directory', size: 0 } : files.get(path) ?? null },
    async downloadFile() { throw new Error('未使用') },
    async putFile() { throw new Error('未使用') },
    async moveFile(_c, from, to) {
      moves.push(from)
      files.set(to, { ...files.get(from)!, path: to })
      files.delete(from)
    },
  }
  const svc = new AssistantConnectorsService({ driveTransport: drive, connectorsDbPath: join(home,'drive.db'),
    approvalsDbPath: join(home,'approval.db'), secretsPath: join(home,'vault.json'), mailPollIntervalMs: 0, expirySweepIntervalMs: 0 })
  cleanup.push(() => svc.close())
  const account = svc.upsertDriveAccount({ email: 'test@example.com', appPassword: 'test-only' })
  const ticket = async () => (await svc.executeOrProposeDriveMove({ sessionId: 'test', guard: createTurnApprovalGuardState(),
    explicitUserIntent: true, isScheduledRun: false, sourcePath, targetPath })).ticket!.id
  const approve = (ticketId: string) => svc.resolveApproval({ ticketId, decision: 'approve' })
  setFile(sourcePath,1)
  return { svc, account, drive, files, moves, sourcePath, targetPath, setFile, ticket, approve }
}

describe('X11 网盘移动版本', () => {
  it.each(['不变','确认前变化','建目录期间变化','目标变化','大小不变仅时间变化'])('%s', async scenario => {
    const { drive, files, setFile, sourcePath, targetPath, moves, approve, ticket } = driveFixture()
    if (scenario === '目标变化') setFile(targetPath,1)
    const id = await ticket()
    if (scenario === '确认前变化') setFile(sourcePath,2)
    const ensure = vi.fn(async () => {
      if (scenario === '建目录期间变化') setFile(sourcePath,2)
      if (scenario === '目标变化') setFile(targetPath,2)
      if (scenario === '大小不变仅时间变化') files.get(sourcePath)!.modified = 'new'
    })
    drive.ensureDirectory = ensure
    const result = await approve(id)
    expect(result.executionState).toBe(scenario === '不变' ? 'succeeded' : 'failed')
    if (scenario === '确认前变化') expect(ensure).not.toHaveBeenCalled()
    if (scenario !== '不变') expect(result.errorFriendly).toContain('保留现版本')
    expect(moves).toHaveLength(Number(scenario === '不变'))
  })
  it.each(['强版本','弱版本','超时','移后断线'])('最后复检之后发生变化或断线，%s', async scenario => {
    const { drive, setFile, sourcePath, targetPath, moves, ticket, approve } = driveFixture()
    const strong = scenario === '强版本'
    setFile(sourcePath,1,strong)
    const id = await ticket()
    const original = drive.moveFile
    let headers: Record<string,string> = {}
    drive.moveFile = async (c,from,to,precondition) => {
      headers = moveHeaders(precondition)
      if (scenario === '超时') throw new Error('超时')
      setFile(from,2,strong)
      if (headers['If-Match'] === '"v1"') throw Object.assign(new Error(), { status: 412 })
      await original(c,from,to)
      if (scenario === '移后断线') drive.statFile = async () => { throw { status: 404 } }
    }
    const result = await approve(id)
    if (strong) {
      expect(headers).toEqual({ 'If-Match': '"v1"' })
      expect(result).toMatchObject({ executionState: 'failed', errorFriendly: expect.stringContaining('保留现版本') })
      expect(moves).toEqual([])
    } else {
      expect(headers).toEqual({ 'If-Unmodified-Since': 'Sun, 27 Dec 2026 01:00:00 GMT' })
      expect(result).toMatchObject({ executionState: 'unknown', resultSummary: expect.stringContaining('请前往坚果云确认') })
      if (scenario !== '超时') expect(moves).toEqual([sourcePath])
    }
    expect(targetPath).not.toBe(sourcePath)
  })
  it('空根仍探测，区分未验证、仅父目录、默认目录', async () => {
    const { drive, svc, files, account } = driveFixture()
    const stat = vi.spyOn(drive, 'statFile')
    const weak = await svc.testDriveAccount({ id: account.id })
    expect(weak).toMatchObject({ ok: true, directoryState: 'unverified' })
    expect(weak.message).not.toMatch(/目标目录可用|已验证可写/u)
    expect(stat.mock.calls.map(c => c[1])).toContain('/晓灵')
    const draft = { email: 'test@example.com', appPassword: 'test-only', defaultFolder: '/顶层/默认' }
    for (const path of ['/顶层','/顶层/默认']) {
      files.set(path, { path, name: path, type: 'directory', size: 0 })
      expect((await svc.testDriveAccount({ draft })).directoryState).toBe(path === '/顶层' ? 'parent_exists' : 'exists')
    }
  })
})
