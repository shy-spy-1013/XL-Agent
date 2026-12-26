import { SkillApproval } from './SkillNoticeCard.tsx'
import { displayText } from '../store/personal-skills-store.ts'
import type { PersonalSkillInput } from '../protocol/skill-contract.ts'
import { approvalTitle, safeLabel } from './calendar-api.ts'
import { validLocalAction } from '../store/apply-frame.ts'
import { useEffect, useState } from 'react'
import type { ApprovalTicketView, LocalActionApprovalPlan } from '@personal/assistant-connectors/contract'
import { ReplyQuoteLine, type ReplyCardProps } from './ReplyQuoteLine.tsx'
import { useAssistantConnectorsStore } from '../store/assistant-connectors-store.ts'

const BTN_PRIMARY = 'a-primary inline-flex min-h-9 items-center justify-center rounded-[10px] px-4 text-xs font-medium whitespace-nowrap transition-opacity hover:opacity-85 disabled:opacity-50'
const BTN_SECONDARY = 'a-surface a-border-strong a-text a-hover inline-flex min-h-9 items-center justify-center rounded-[10px] border px-3.5 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-50'
const BTN_GHOST = 'a-text-2 a-hover inline-flex min-h-9 items-center justify-center rounded-[10px] px-2.5 text-xs font-medium whitespace-nowrap transition-colors'

function localSummary(plan: LocalActionApprovalPlan, line: string, index: number): string {
  // 表格的服务端预览是截断的序列化数据。仅显示工作表和数据行数。
  if (plan.actionType === 'file_create') {
    if (line.startsWith('生成新版，保留原文件 ')) return '生成新版，原文件仍会保留'
    const sheets = plan.payload.sheets
    if (line.startsWith('内容预览：') && Array.isArray(sheets) && sheets.length > 0) {
      const rows = sheets.reduce((n, sheet) => n + (Array.isArray(sheet?.rows) ? sheet.rows.length : 0), 0)
      return '表格预览：' + sheets.length + ' 张工作表，' + rows + ' 行数据'
    }
  }
  if (/^(?:内容预览：)?\s*(?:\[\s*[\[{"\]]|\{\s*")/u.test(line)) return '内容为结构化数据，暂不展示原文。'
  // 只翻译服务端拼接的周期字段，保留标题、文件名和用户原话。
  if (plan.actionType === 'reminder_add' && index === plan.summaryLines.length - 1) {
    return line.replace(/\b(daily|weekly|monthly|weekdays|once)\b/gu, word =>
      ({ daily: '每天', weekly: '每周', monthly: '每月', weekdays: '工作日', once: '单次' }[word] ?? word))
  }
  return line
}

// 远程服务的摘要由服务名、地址和参数组成。只展示筛选后的业务字段，绝不把原始报文挂入 DOM。
function RemoteSummary({ ticket }: { ticket: ApprovalTicketView }) {
  const [head, ...lines] = ticket.summary.split('\n')
  const calendar = ticket.title.endsWith('外部日程')
  const address = head.match(/https:\/\/\S+/u)?.[0]
  const rows: [string,string][] = []
  if (calendar) {
    lines.forEach((value, i) => { if (value) rows.push([['日程','开始','结束','地点'][i] ?? '说明', value]) })
  } else {
    try {
      const args = JSON.parse(lines.join('\n'))
      const labels: Record<string,string> = { title: '标题', name: '名称', text: '内容', message: '消息', to: '接收人', id: '编号', path: '位置' }
      for (const [key, value] of Object.entries(args)) {
        const privateField = /secret|token|key|auth|cookie|pass|credential|签名|密钥|密码/iu.test(key)
        rows.push([privateField ? '授权信息' : Object.hasOwn(labels,key) ? labels[key] : key, privateField ? '已隐藏' :
          typeof value === 'object' ? '包含嵌套内容，请核实后确认' : String(value)])
      }
    } catch { rows.push(['操作', '无法读取参数，请先核实操作内容。']) }
  }
  return <>
    <div className="a-surface-2 space-y-2 rounded-xl p-3 leading-relaxed">
      <strong className="a-text">{safeLabel(head.split(' · https://')[0])}</strong>
      {rows.map(([key,value], i) => <div key={i} className="flex gap-3">
        <span className="w-16 shrink-0">{safeLabel(key)}</span>
        <span className="a-text min-w-0 flex-1">{/^\s*[\[{]/u.test(value) ? '结构化内容已隐藏' : safeLabel(value)}</span>
      </div>)}
    </div>
    <details><summary className="w-fit cursor-pointer">技术细节</summary>
      <p className="mt-1">{calendar ? '外部日历 · 北京时间' : safeLabel(ticket.title) + ' · ' + (address && URL.parse(address)?.origin || '服务地址未提供')}</p>
    </details>
  </>
}

function expiryLabel(expiresAt: number): string {
  const remainMin = Math.max(0, Math.ceil((expiresAt - Date.now()) / 60_000))
  if (remainMin <= 0) return '即将过期'
  if (remainMin >= 60) return `约 ${Math.ceil(remainMin / 60)} 小时内有效`
  return `${remainMin} 分钟内有效`
}

/**
 * 晓灵对话内审批卡（第 1 拍：发邮件核对确认卡 + 批量清理 18 封分组勾选卡）。
 * 严格遵循：防连点、跨端同步变灰消撤、拒绝后不卡死对话、永久仅移回收站。
 */
export function ApprovalCard(props: ReplyCardProps & {
  readonly ticket: ApprovalTicketView
  readonly onModifyPrompt?: (text: string) => void
}) {
  const current = useAssistantConnectorsStore(s => s.approvalsById[props.ticket.id])
  const sync = useAssistantConnectorsStore(s => s.syncApprovals)
  const [, tick] = useState(0)
  useEffect(() => {
    if (current?.status !== 'pending') return
    const timer = setTimeout(() => tick(x => x + 1), Math.max(0, current.expiresAt - Date.now()) + 10)
    return () => clearTimeout(timer)
  }, [current?.status, current?.expiresAt])
  const [refreshing, setRefreshing] = useState(false)
  const loaded = useAssistantConnectorsStore(s => s.loaded)
  const [actionError, setActionError] = useState(false)
  const inFlight = current?.executionState === 'executing' || current?.undoState === 'executing'
  useEffect(() => {
    if (!inFlight) return
    const timer = setInterval(() => { void sync([props.ticket.id]) }, 2500)
    return () => clearInterval(timer)
  }, [inFlight, props.ticket.id, sync])
  const reconcile = useAssistantConnectorsStore(s => s.reconcileApproval)
  const resolveApproval = useAssistantConnectorsStore((s) => s.resolveApproval)
  const undoApproval = useAssistantConnectorsStore((s) => s.undoApproval)

  const [submitting, setSubmitting] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [dismissedPrompt, setDismissedPrompt] = useState(false)
  const [bodyExpanded, setBodyExpanded] = useState(false)
  const [selectedGroups, setSelectedGroups] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {}
    for (const g of props.ticket.emailBatchTrash?.groups ?? []) initial[g.id] = g.id !== 'promo'
    return initial
  })
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
    const first = props.ticket.emailBatchTrash?.groups[0]?.id
    return first ? { [first]: true } : {}
  })

  if (!current) {
    return (
      <div data-located={props.located || undefined} className="a-locate flex flex-col gap-2 rounded-xl">
        <ReplyQuoteLine {...props} />
        <div role="status" className="a-text-2 flex items-center gap-3 py-2 text-xs">
          {loaded && !refreshing ? '暂时没有读到最新状态，请重新加载。' : '正在核对确认卡状态…'}
          <button type="button" className={BTN_GHOST} disabled={refreshing} onClick={async () => {
            setRefreshing(true)
            try { await sync([props.ticket.id]) } finally { setRefreshing(false) }
          }}>重新加载</button>
        </div>
      </div>
    )
  }
  const liveTicket = current
  const isPending = liveTicket.status === 'pending' && Date.now() < liveTicket.expiresAt
  const isApproved = liveTicket.status === 'approved'
  const isRejected = liveTicket.status === 'rejected'
  const isSuperseded = liveTicket.status === 'superseded'
  const isExpired = liveTicket.status === 'expired' || (liveTicket.status === 'pending' && Date.now() >= liveTicket.expiresAt)

  const handleResolve = async (decision: 'approve' | 'reject') => {
    if (submitting || !isPending) return
    setActionError(false)
    setSubmitting(true)
    try {
      const groupIds = liveTicket.kind === 'email_batch_trash' && liveTicket.emailBatchTrash !== undefined
        ? liveTicket.emailBatchTrash.groups.filter((g) => selectedGroups[g.id]).map((g) => g.id)
        : undefined
      const result = await resolveApproval({
        ticketId: liveTicket.id,
        decision,
        ...(groupIds === undefined ? {} : { selectedGroupIds: groupIds }),
      })
      setActionError(!result)
    } finally {
      setSubmitting(false)
    }
  }

  const handleUndo = async () => {
    if (undoing) return
    setActionError(false)
    setUndoing(true)
    try {
      setActionError(!await undoApproval(liveTicket.id))
    } finally {
      setUndoing(false)
    }
  }

  const unknown = liveTicket.executionState === 'unknown' || liveTicket.undoState === 'unknown'
  const partial = liveTicket.executionState === 'partial' && liveTicket.undoState === 'none'
  const failed = liveTicket.executionState === 'failed' || liveTicket.undoState === 'failed'
  const tone = unknown || inFlight || partial ? 'warn' : failed ? 'err' : 'ok'
  const colors = { backgroundColor: `var(--a-${tone}-bg)`, borderColor: `var(--a-${tone}-border)`, color: `var(--a-${tone}-text)` }
  const badge = inFlight ? '执行中' : unknown ? '状态未知' : partial ? '部分成功' : failed ? '发送未成功' : '已发出'
  const actionFeedback = actionError && !failed ? (
    <p role="alert" className="text-xs" style={{ color: 'var(--a-err-text)' }}>未收到操作回执，请刷新核对状态，避免重复操作。</p>
  ) : null
  const local = liveTicket.kind === 'local_action'
  const remote = liveTicket.kind === 'external_write' && !liveTicket.externalWrite
  const resultBanner = (
    <div
      role="status"
      data-testid={liveTicket.kind === 'external_write' ? 'drive-result' : liveTicket.kind === 'email_send' || local ? 'approval-result-banner' : 'cleanup-done-banner'}
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs leading-relaxed [overflow-wrap:anywhere]"
      style={colors}
    >
      <div className="min-w-0 flex-auto">
        {inFlight ? (liveTicket.undoState === 'executing' ? '正在撤销，请稍候…' : '正在执行，请稍候…')
          : remote ? (unknown ? '结果未知，请先到外部服务核对。' : failed ? '操作未成功，请核对外部服务。' :
              liveTicket.executionState === 'succeeded' ? '操作已完成。' : '已收到批准，等待执行结果。')
          : local ? (unknown ? '执行结果未知，请先核对，避免重复操作。'
            : displayText(liveTicket.errorFriendly ?? liveTicket.resultSummary ?? '未收到操作回执，请核对执行结果。'))
          : unknown ? `${liveTicket.undoState === 'unknown' ? '撤销' : '操作'}结果未知。请先到${liveTicket.kind === 'external_write' ? '坚果云' : '邮箱'}核对，再标记结果。系统不会自动重试。`
          : liveTicket.errorFriendly ?? liveTicket.resultSummary ?? '未收到操作回执，请核对邮箱。'}
        {!local && !remote && liveTicket.errorTech ? (
          <details className="mt-1 text-[11px] opacity-80">
            <summary className="cursor-pointer">技术细节</summary>
            <p className="mt-1 break-all font-mono">{liveTicket.errorTech}</p>
          </details>
        ) : null}
      </div>
      {unknown ? (
        <div className="flex flex-wrap gap-2">
          {(['succeeded', 'failed'] as const).map(outcome => (
            <button key={outcome} type="button" className={BTN_SECONDARY} disabled={submitting}
              data-testid={`approval-reconcile-${outcome}`} onClick={async () => {
                setSubmitting(true)
                setActionError(false)
                try { setActionError(!await reconcile(liveTicket.id, outcome)) } finally { setSubmitting(false) }
              }}>
              {outcome === 'succeeded' ? '我查过了，已成功' : '确认未生效'}
            </button>
          ))}
        </div>
      ) : liveTicket.undoAvailable && !inFlight ? (
        <button type="button" data-testid="cleanup-undo-btn" disabled={undoing}
          onClick={() => { void handleUndo() }} className={BTN_SECONDARY}>
          {undoing ? '撤销中…' : '撤销本次清理'}
        </button>
      ) : null}
    </div>
  )

  if (local) {
    const plan = liveTicket.localAction
    if (!validLocalAction(plan)) return <p role="alert">确认内容不完整，请重新发起。</p>
    return (
      <section data-testid="approval-card" data-kind="local_action" data-status={liveTicket.status}
        data-ticket-id={liveTicket.id} data-execution={liveTicket.executionState} data-located={props.located || undefined}
        className="a-locate a-surface a-border-strong a-text-2 my-2 flex w-full min-w-0 flex-col gap-3 rounded-2xl border p-4 text-xs shadow-sm [overflow-wrap:anywhere]">
        <ReplyQuoteLine {...props} />
        {plan.actionType !== 'skill_save' && <h3 className="a-text text-sm font-semibold">{isPending && '需要你确认 · '}{plan.title}</h3>}
        {plan.actionType === 'skill_save' ? <SkillApproval input={plan.payload as unknown as PersonalSkillInput} /> :
        <div className="flex flex-col gap-1 text-sm leading-relaxed">
          {plan.summaryLines.map((line, index) => <p key={index}>{localSummary(plan, line, index)}</p>)}
        </div>}
        {isPending ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto">{expiryLabel(liveTicket.expiresAt)}</span>
            <button type="button" data-testid="approval-reject-btn" disabled={submitting}
              className={BTN_SECONDARY} onClick={() => void handleResolve('reject')}>取消</button>
            <button type="button" data-testid="approval-approve-btn" disabled={submitting}
              className={BTN_PRIMARY} onClick={() => void handleResolve('approve')}>{submitting ? '处理中…' : '批准执行'}</button>
          </div>
        ) : isApproved ? resultBanner : <p>{isExpired ? '已过期，未执行。' : isSuperseded ? '确认卡已作废。' : '已取消，未执行。'}</p>}
        {actionFeedback}
      </section>
    )
  }

  if (liveTicket.kind === 'external_write') {
    const plan = liveTicket.externalWrite
    const action = !plan ? '外部操作' : { save: '新建文件', overwrite: '覆盖文件', move: '移动或改名', trash: '移入回收站' }[plan.action]
    return (
      <section data-testid="approval-card" data-kind="external_write" data-status={liveTicket.status} data-located={props.located || undefined}
        className="a-locate a-surface a-border-strong my-2 flex w-full min-w-0 max-w-[680px] flex-col gap-3 rounded-2xl border p-4 text-xs a-text-2 shadow-sm [overflow-wrap:anywhere]">
        <ReplyQuoteLine {...props} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="text-sm a-text">{isPending && '需要你确认 · '}{plan ? '坚果云' : approvalTitle(liveTicket.title)}</strong>
          <span className="a-surface-2 rounded-full px-3 py-1 font-medium a-text">{action}</span>
        </div>
        {!plan ? <RemoteSummary ticket={liveTicket} /> : <>
        <div className="a-surface-2 flex flex-col gap-1.5 rounded-xl p-3 leading-relaxed">
          <span>账户　{plan.accountLabel}</span>
          {plan.sourcePath && <span>原位置　{plan.sourcePath}</span>}
          <strong className="a-text">目标　{plan.targetPath}</strong>
          {plan.byteSize !== undefined && <span>{plan.sessionFileId ? '对话生成的文件' : '文本'} · {plan.byteSize.toLocaleString()} 字节</span>}
        </div>
        {plan.willOverwrite && <p style={{ color: 'var(--a-warn-text)' }}>同名文件将被覆盖，先备份到回收站。<br />备份位置　{plan.backupPath}</p>}
        {plan.contentPreview !== undefined && <details>
          <summary className="cursor-pointer font-medium a-text">内容预览{plan.contentPreview.length >= 4000 ? '（前 4000 字）' : ''}</summary>
          <p className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap leading-relaxed">{plan.contentPreview || '空文件'}</p>
        </details>}
        </>}
        {isPending ? <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto">{expiryLabel(liveTicket.expiresAt)}</span>
          <button className={BTN_SECONDARY} disabled={submitting} onClick={() => void handleResolve('reject')}>拒绝</button>
          <button className={BTN_PRIMARY} disabled={submitting} onClick={() => void handleResolve('approve')}>{submitting ? '处理中…' : '批准并执行'}</button>
        </div> : isApproved ? resultBanner : <p>{remote ? (isExpired ? '确认已过期。' : isSuperseded ? '确认卡已作废。' : '已拒绝，未执行。') : isExpired ? '确认已过期，未改动网盘。' : isSuperseded ? '确认卡已作废。' : '已拒绝，未改动网盘。'}</p>}
        {actionFeedback}
      </section>
    )
  }

  if (liveTicket.kind === 'email_send' && liveTicket.emailSend !== undefined) {
    const mail = liveTicket.emailSend
    const fullBody = mail.bodyText ?? mail.bodyPreview
    const bodyLen = mail.bodyLength ?? fullBody.length
    const isLongBody = fullBody.length > 360 || (mail.bodyPreview.endsWith('…') && fullBody.length > mail.bodyPreview.length)
    return (
      <section
        data-testid="approval-card"
        data-located={props.located || undefined}
        data-kind="email_send"
        data-status={liveTicket.status}
        data-ticket-id={liveTicket.id}
        data-execution={liveTicket.executionState}
        className="a-locate a-surface a-border-strong my-2 flex w-full min-w-0 max-w-[680px] [overflow-wrap:anywhere] flex-col gap-3 rounded-2xl border p-4 shadow-sm"
      >
        <ReplyQuoteLine {...props} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 flex items-center gap-2 text-sm font-semibold a-text">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect width="20" height="16" x="2" y="4" rx="2" />
              <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
            </svg>
            <span>{isPending ? '需要你确认 · 发送邮件' : '发送邮件'}</span>
          </h3>
          {isPending ? (
            <span
              className="rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
              style={{ backgroundColor: 'var(--a-warn-bg)', borderColor: 'var(--a-warn-border)', color: 'var(--a-warn-text)' }}
            >
              {expiryLabel(liveTicket.expiresAt)}
            </span>
          ) : isApproved ? (
            <span data-testid={failed ? 'approval-failed-badge' : 'approval-state-badge'}
              className="rounded-full border px-2.5 py-0.5 text-[11px] font-medium" style={colors}>
              {badge}
            </span>
          ) : (
            <span className="a-surface-2 a-border a-text-2 rounded-full border px-2.5 py-0.5 text-[11px] font-medium">
              {isRejected ? '已暂缓' : isSuperseded ? '已作废' : '已过期'}
            </span>
          )}
        </div>

        <div className="a-surface-2 a-border flex flex-col gap-1.5 rounded-xl border px-3.5 py-3 text-xs">
          <div className="flex gap-2">
            <span className="w-12 shrink-0 a-text-3">发件箱</span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere] a-text">{mail.accountLabel}（{mail.fromAddress}）</span>
          </div>
          <div className="flex gap-2">
            <span className="w-12 shrink-0 a-text-3">收件人</span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere] a-text">{mail.to.join(', ')}</span>
          </div>
          <div className="flex gap-2">
            <span className="w-12 shrink-0 a-text-3">主题</span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere] font-medium a-text">{mail.subject}</span>
          </div>
          <div className="a-border mt-1 border-t pt-2">
            <p
              data-testid="approval-email-body"
              className={`a-text-2 m-0 whitespace-pre-wrap min-w-0 [overflow-wrap:anywhere] leading-relaxed${bodyExpanded ? ' max-h-72 overflow-y-auto pr-1' : ''}`}
            >
              {bodyExpanded ? fullBody : mail.bodyPreview}
            </p>
            {isLongBody ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="approval-expand-body-btn"
                  onClick={() => setBodyExpanded((prev) => !prev)}
                  className="a-surface a-border-strong a-text a-hover inline-flex min-h-7 items-center rounded-lg border px-2.5 text-[11px] font-medium transition-colors"
                >
                  {bodyExpanded ? '收起正文' : `展开全文（共 ${bodyLen} 字）`}
                </button>
                {isPending && !bodyExpanded ? (
                  <span className="text-[11px]" style={{ color: 'var(--a-warn-text)' }}>
                    正文较长，发送前建议展开核对全文
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {isPending ? (
          <div className="a-border flex flex-wrap items-center justify-between gap-2.5 border-t pt-2.5">
            <span className="text-[11px] a-text-3">仅放行这一次发送，不会擅自群发或抄送其他人。</span>
            <div className="ml-auto flex max-w-full flex-wrap justify-end gap-2">
              <button
                type="button"
                data-testid="approval-reject-btn"
                disabled={submitting}
                onClick={() => { void handleResolve('reject') }}
                className={BTN_SECONDARY}
              >
                暂不发送
              </button>
              <button
                type="button"
                data-testid="approval-approve-btn"
                disabled={submitting}
                onClick={() => { void handleResolve('approve') }}
                className={BTN_PRIMARY}
              >
                {submitting ? '发送中…' : '批准并发送'}
              </button>
            </div>
          </div>
        ) : isApproved ? (
          resultBanner
        ) : isRejected && !dismissedPrompt ? (
          <div className="a-border flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
            <span className="text-xs a-text-2">已取消发送。要不要改一下内容？</span>
            <div className="flex items-center gap-1.5">
              {props.onModifyPrompt !== undefined ? (
                <button
                  type="button"
                  onClick={() => props.onModifyPrompt?.(`帮我修改刚才那封主题为「${mail.subject}」的邮件：`)}
                  className={BTN_SECONDARY}
                >
                  修改再发
                </button>
              ) : null}
              <button type="button" onClick={() => setDismissedPrompt(true)} className={BTN_GHOST}>算了</button>
            </div>
          </div>
        ) : isExpired ? (
          <p className="m-0 text-xs a-text-3">这张审批卡已超过有效期，如需发送请重新告诉我。</p>
        ) : isSuperseded ? (
          <p className="m-0 text-xs a-text-3">{liveTicket.resultSummary ?? '这张确认卡已作废。'}</p>
        ) : null}
        {actionFeedback}
      </section>
    )
  }

  if (liveTicket.kind === 'email_batch_trash' && liveTicket.emailBatchTrash !== undefined) {
    const plan = liveTicket.emailBatchTrash
    const selectedTotal = plan.groups.reduce((sum, g) => sum + (selectedGroups[g.id] ? g.count : 0), 0)
    return (
      <section
        data-testid="approval-card"
        data-located={props.located || undefined}
        data-kind="email_batch_trash"
        data-status={liveTicket.status}
        data-ticket-id={liveTicket.id}
        data-execution={liveTicket.executionState}
        className="a-locate a-surface a-border-strong my-2 flex w-full min-w-0 max-w-[680px] [overflow-wrap:anywhere] flex-col gap-3 rounded-2xl border p-4 shadow-sm"
      >
        <ReplyQuoteLine {...props} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 flex items-center gap-2 text-sm font-semibold a-text">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 6h18" />
              <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
              <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
            </svg>
            <span>{liveTicket.title}</span>
          </h3>
          <span className="a-surface-2 a-border a-text-2 rounded-full border px-2.5 py-0.5 text-[11px] font-medium">仅移入回收站</span>
        </div>

        <div className="flex flex-col gap-2">
          {plan.groups.map((group) => {
            const expanded = expandedGroups[group.id] === true
            return (
              <div key={group.id} className="a-surface-2 a-border overflow-hidden rounded-xl border">
                <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-[13px] font-medium a-text">
                    <input
                      type="checkbox"
                      data-testid={`cleanup-group-check-${group.id}`}
                      checked={plan.selectedUids
                        ? group.items.some(item => plan.selectedUids?.includes(item.uid))
                        : selectedGroups[group.id] === true}
                      disabled={!isPending || submitting}
                      onChange={(e) => setSelectedGroups((prev) => ({ ...prev, [group.id]: e.target.checked }))}
                      className="h-4 w-4 shrink-0 accent-neutral-900 dark:accent-neutral-100"
                    />
                    <span className="truncate">{group.label}</span>
                    <span className="a-surface a-border a-text-2 shrink-0 rounded-full border px-2 py-0.5 text-[11px]">{group.count} 封</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setExpandedGroups((prev) => ({ ...prev, [group.id]: !expanded }))}
                    className="a-text-2 a-hover shrink-0 rounded-lg px-2 py-1 text-xs"
                  >
                    {expanded ? '收起' : '展开'}
                  </button>
                </div>
                {expanded ? (
                  <div className="a-border flex max-h-48 flex-col gap-1.5 overflow-y-auto border-t px-3 py-2 pl-9">
                    {group.items.map((item) => (
                      <div key={item.uid} className="flex items-center justify-between gap-2 text-xs a-text-2">
                        <span className="min-w-0 flex-1 truncate">· {item.subject}</span>
                        <span className="shrink-0 text-[11px] a-text-3">{item.dateLabel}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>

        {isPending ? (
          <div className="a-border flex flex-wrap items-center justify-between gap-2.5 border-t pt-2.5">
            <span className="text-[11px] a-text-3">不会永久删除，回收站保留时间以邮箱设置为准。</span>
            <div className="ml-auto flex max-w-full flex-wrap justify-end gap-2">
              <button
                type="button"
                data-testid="cleanup-reject-btn"
                disabled={submitting}
                onClick={() => { void handleResolve('reject') }}
                className={BTN_SECONDARY}
              >
                先不动
              </button>
              <button
                type="button"
                data-testid="cleanup-approve-btn"
                disabled={submitting || selectedTotal === 0}
                onClick={() => { void handleResolve('approve') }}
                className={BTN_PRIMARY}
              >
                {submitting ? '清理中…' : `将选中的 ${selectedTotal} 封移入回收站`}
              </button>
            </div>
          </div>
        ) : isApproved ? (
          resultBanner
        ) : (
          <p className="m-0 text-xs a-text-3">{liveTicket.resultSummary ?? (isExpired ? '确认已过期，未移动任何邮件。' : '已取消本次清理，未移动任何邮件。')}</p>
        )}
        {actionFeedback}
      </section>
    )
  }

  return null
}
