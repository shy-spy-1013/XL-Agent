
/** 环境变量：由朋友网关启动引擎时注入。 */
export const FRIEND_MODE_ENV = 'AGENT_FRIEND_MODE'
export const FRIEND_NAME_ENV = 'AGENT_FRIEND_NAME'
/** 主人引擎配置：朋友管理页地址（配置了才在「功能」里显示入口）。 */
export const FRIENDS_ADMIN_URL_ENV = 'FRIENDS_ADMIN_URL'
/** 朋友额度文件（网关写、引擎读）：`<HOME>/.agent_engine/friend-quota.json`。 */
export const FRIEND_QUOTA_FILE = 'friend-quota.json'
/** 朋友引擎自己记的本月已用轮数（`{ month: 'YYYY-MM', used }`，北京时间自然月）。 */
export const FRIEND_TURNS_FILE = 'friend-turns.json'

/** 朋友模式下主人唯一默认提供的内置 Provider 与模型（其它内置模型一律隐藏并拦截）。 */
export const FRIEND_OWNER_PROVIDER_ID = 'deepseek'
export const FRIEND_OWNER_DEFAULT_MODEL_ID = 'deepseek-flash'
export const FRIEND_OWNER_DEFAULT_ROUTE = `${FRIEND_OWNER_PROVIDER_ID}/${FRIEND_OWNER_DEFAULT_MODEL_ID}`
/** 朋友自带模型专用凭证引用前缀（后端强制校验，防止读取主人环境变量）。 */
export const FRIEND_CREDENTIAL_REF_PREFIX = 'FRIEND_CUSTOM_'

const FRIEND_CUSTOM_REF_PATTERN = /^FRIEND_CUSTOM_[A-Z0-9_]+$/u

export function isFriendOwnerProvider(providerId: string): boolean {
  return providerId.trim() === FRIEND_OWNER_PROVIDER_ID
}

export function isFriendAllowedBuiltinModel(providerId: string, modelId: string): boolean {
  const p = providerId.trim()
  const m = modelId.trim()
  return p !== FRIEND_OWNER_PROVIDER_ID || m === FRIEND_OWNER_DEFAULT_MODEL_ID
}

export function isFriendCustomCredentialRef(ref: string): boolean {
  return FRIEND_CUSTOM_REF_PATTERN.test(ref.trim())
}

/** 自带渠道按专用凭证引用识别，服务商名称由朋友自行选择。 */
export function isFriendCustomProviderConfig(providerId: string, apiKeyEnv?: string): boolean {
  return providerId.trim() !== FRIEND_OWNER_PROVIDER_ID && typeof apiKeyEnv === 'string' && isFriendCustomCredentialRef(apiKeyEnv)
}

export function formatFriendCny(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '¥0.00'
  if (amount < 0.01) return '< ¥0.01'
  return '¥' + amount.toFixed(2)
}

/** 根据朋友自定义的 Provider id 生成隔离凭证引用名（总是落入 `FRIEND_CUSTOM_*` 命名空间）。 */
export function friendCustomCredentialRef(providerId: string): string {
  const safe = providerId
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
  return `${FRIEND_CREDENTIAL_REF_PREFIX}${safe.length === 0 ? 'PROVIDER' : safe}_API_KEY`
}

/** 朋友模式放行的 `bus/*` 端点（默认拒绝，新增端点须显式加入并补测试）。 */
export const FRIEND_BUS_ENDPOINTS: ReadonlySet<string> = new Set([
  // 协议 / 订阅 / 发消息（command 另有晓灵会话校验）
  'bus/protocol', 'bus/follow', 'bus/snapshot', 'bus/command', 'bus/friendStatus',
  // 对话列表与管理（sessionCreate 强制晓灵来源；sessionAssistantMode 只许读或开启）
  'bus/sessionList', 'bus/sessionSearch', 'bus/sessionCreate', 'bus/sessionRename', 'bus/sessionPin',
  'bus/sessionArchive', 'bus/sessionAssistantMode', 'bus/sessionMeter', 'bus/taskClaimList',
  // 附件
  'bus/attachFile', 'bus/attachImage',
  // 生成文件
  'bus/sessionFilesList', 'bus/sessionFilePreview',
  // 个人记忆与记忆草案
  'bus/personalMemoryList', 'bus/personalMemorySave', 'bus/personalMemoryArchive', 'bus/personalMemoryPurge',
  'bus/personalMemoryRestore', 'bus/personalMemoryUnpin', 'bus/personalMemoryUndoMerge', 'bus/personalMemoryExport', 'bus/personalMemorySettings',
  'bus/memoryList', 'bus/memoryApprove', 'bus/memoryReject',
  // 晓灵定时提醒（23a）
  'bus/assistantScheduleList', 'bus/assistantScheduleCreate', 'bus/assistantScheduleUpdate',
  'bus/assistantScheduleDelete', 'bus/assistantScheduleSetEnabled', 'bus/assistantScheduleRunNow',
  'bus/assistantScheduleConfirm', 'bus/assistantScheduleSnooze', 'bus/assistantScheduleInbox',
  'bus/assistantScheduleMarkRead',
  'bus/assistantSkillsBootstrap',
  'bus/assistantSkillsSave',
  'bus/assistantSkillsToggle',
  'bus/assistantSkillsRemove',
  'bus/assistantSkillsImportMarkdown',
  'bus/assistantSkillsExportMarkdown',
  'bus/assistantSkillsListRuns',
  'bus/assistantSkillsRunNow',
  'bus/assistantSkillsBindSchedule',
  'bus/assistantSkillsUnbindSchedule',
  'bus/assistantSkillsUndoWrite',
  'bus/assistantCalendarBootstrap',
  'bus/assistantCalendarUpsertSource',
  'bus/assistantCalendarTestSource',
  'bus/assistantCalendarRemoveSource',
  'bus/assistantCalendarSync',
  'bus/assistantCalendarList',
  'bus/assistantCalendarCreate',
  'bus/assistantCalendarUpdate',
  'bus/assistantCalendarCancel',
  'bus/assistantWatchList', 'bus/assistantWatchUpdate', 'bus/assistantWatchCheckNow',
  'bus/assistantSearch', 'bus/assistantClippingsList', 'bus/assistantClippingsDelete',
  'bus/assistantSttGetConfig', 'bus/assistantSttSaveConfig', 'bus/assistantSttTest',
  'bus/assistantShareTokenGet', 'bus/assistantShareTokenRotate', 'bus/assistantShareTokenRevoke',
  'bus/assistantDailyTodoList', 'bus/assistantDailyTodoCreate', 'bus/assistantDailyTodoUpdate', 'bus/assistantDailyTodoDelete',
  'bus/assistantDailyLedgerExport', 'bus/assistantDailyLedgerImportPreview', 'bus/assistantDailyLedgerImportCommit',
  'bus/assistantDailyLedgerConfig', 'bus/assistantDailyLedgerBatchUpdate',
  'bus/assistantDailyLedgerList', 'bus/assistantDailyLedgerCreate', 'bus/assistantDailyLedgerUpdate', 'bus/assistantDailyLedgerDelete',
  // 晓灵后台长任务（1a）
  'bus/assistantTasksList', 'bus/assistantTasksGet', 'bus/assistantTasksCancel',
  'bus/assistantTasksRetry', 'bus/assistantTasksMarkRead',
  // 当前账号独立的微信通道、通知与账户连接。扩展增删不开放。
  'bus/assistantChannelsBootstrap', 'bus/assistantChannelsStartWeixinQr',
  'bus/assistantChannelsPollWeixinQr', 'bus/assistantChannelsSubmitWeixinVerifyCode',
  'bus/assistantChannelsCancelWeixinQr', 'bus/assistantChannelsSetWeixinPush',
  'bus/assistantChannelsSendWeixinTest', 'bus/assistantChannelsDisconnectWeixin',
  'bus/assistantNotificationsBootstrap', 'bus/assistantNotificationsRegisterDevice',
  'bus/assistantNotificationsSubscribePush', 'bus/assistantNotificationsUnsubscribePush',
  'bus/assistantNotificationsRemoveDevice', 'bus/assistantNotificationsUpdateSettings',
  'bus/assistantNotificationsMarkRead', 'bus/assistantNotificationsSendTest',
  'bus/assistantConnectorsBootstrap', 'bus/assistantConnectorsUpsertDrive',
  'bus/assistantConnectorsTestDrive', 'bus/assistantConnectorsRemoveDrive',
  'bus/assistantConnectorsUpsertEmail', 'bus/assistantConnectorsSetNewMail',
  'bus/assistantConnectorsTestEmail', 'bus/assistantConnectorsRemoveEmail',
  'bus/assistantConnectorsSaveHabit', 'bus/assistantConnectorsListApprovals',
  'bus/assistantConnectorsGetApprovals', 'bus/assistantConnectorsReconcileApproval',
  'bus/assistantConnectorsResolveApproval', 'bus/assistantConnectorsUndoApproval',
  'bus/costDashboard',
  // 模型与朋友自带 API（只放行受守卫约束的读写与测试连接；modelRouteSet 等工作区配置仍禁止）
  'bus/modelCatalog', 'bus/setFallbackModel', 'bus/setCrossProviderFailover', 'bus/modelSelect', 'bus/providerList',
  'bus/providerCreate', 'bus/providerUpdate', 'bus/providerRemove', 'bus/providerHealth',
  'bus/credentialWrite', 'bus/credentialDescribe',
  'bus/settingsOverview',
])

/** 网关反代放行的非 `bus/*` HTTP 路径（精确匹配）。 */
export const FRIEND_HTTP_EXACT_PATHS: ReadonlySet<string> = new Set([
  '/api/remote.mux',
  '/api/session-file',
  '/api/session-image',
  '/api/assistant/transcribe', '/api/assistant/clipping-image', '/api/assistant/share-intake',
  '/api/auth/status',
])

/**
 * 网关反代放行判定：`/api/bus/<端点>` 按端点白名单；其余 `/api/*` 只放精确清单；
 * 非 `/api/` 的静态资源（页面、脚本、样式、图片）一律放行。
 */
export function isFriendPathAllowed(pathname: string): boolean {
  if (!pathname.startsWith('/api/')) return true
  if (pathname.startsWith('/api/bus/')) {
    const endpoint = pathname.slice('/api/'.length)
    return /^bus\/[A-Za-z]+$/u.test(endpoint) && FRIEND_BUS_ENDPOINTS.has(endpoint)
  }
  return FRIEND_HTTP_EXACT_PATHS.has(pathname)
}

export type FriendQuotaTier = 'ok' | 'low' | 'over' | 'unlimited'

export interface FriendQuotaView {
  /** 本月额度（元）；null = 未设（不限）。 */
  capCny: number | null
  /** 本月已花（元，估算，北京时间自然月）。 */
  spentCny: number
  /** 剩余比例档位：low = 剩不到 10%，over = 用完。 */
  tier: FriendQuotaTier
  /** 下次恢复日（北京时间，`YYYY-MM-01`）。 */
  resetsOn: string
  /** 本月对话轮数上限；null = 不限轮数（只看金额）。 */
  capTurns: number | null
  /** 本月已用轮数（朋友每发一条消息算一轮；定时提醒不算）。 */
  usedTurns: number
}

/** `bus/friendStatus` 返回：朋友引擎带额度；主人引擎只带朋友管理入口。 */
export interface FriendStatusResponse {
  friendMode: boolean
  displayName: string | null
  quota: FriendQuotaView | null
  /** 朋友最近一次真实对话或微信入站时间（毫秒）。旧引擎可省略。 */
  lastActiveAt?: number | null
  /** 主人引擎：朋友管理页地址（未配置 = null，不显示入口）。 */
  adminUrl: string | null
}

/** 额度用完时给模型调用与界面共用的人话。 */
/** 轮数用完时的人话。 */
export const FRIEND_TURNS_EXCEEDED_MESSAGE = '本月对话轮数已用完，晓灵暂停回复。下月 1 日自动恢复；着急的话可以找邀请你的人加轮数。'
export const FRIEND_QUOTA_EXCEEDED_MESSAGE = '本月额度已用完，晓灵暂停回复。下月 1 日自动恢复；着急的话可以找邀请你的人加额度。'
