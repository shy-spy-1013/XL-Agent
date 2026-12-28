import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FRIEND_OWNER_DEFAULT_ROUTE } from '@personal/friend-mode'
import { createPasscodeVerifier, resolvePasscodeConfig } from '@personal/web-auth/passcode'
import { createFriendsGateway } from './server.ts'

function readOptional(path: string | undefined): string | undefined {
  if (path === undefined || path.trim() === '') return undefined
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    process.stderr.write(`friends: 读不到 ${path}：${error instanceof Error ? error.message : String(error)}\n`)
    return undefined
  }
}

/** 每次启动朋友引擎时现读（只同步「用哪家搜索」；不再复制主人 providers.json，防暴露主人 ARK 且防覆盖朋友自带模型配置）。 */
function seedFiles(): Record<string, string> {
  const files: Record<string, string> = {}
  const search = readOptional(process.env.FRIENDS_SEARCH_PROVIDER_FILE)
  if (search !== undefined) {
    try {
      const parsed = JSON.parse(search) as { provider?: string }
      // 只复制「用哪家搜索」，不写任何 Key（Key 见 extraEnv）。
      files['search-provider.json'] = JSON.stringify({ version: 1, provider: parsed.provider ?? 'duckduckgo', updatedAt: Date.now() })
    } catch {
      // 搜索配置损坏：朋友引擎退回默认搜索。
    }
  }
  return files
}

/** 统一登录：主引擎端口 + 原访问口令（明文口令只在网关进程内存里，用来代登主引擎）。 */
function ownerEngine(): { ownerEngine?: { port: number; passcode: string } } {
  const port = Number(process.env.FRIENDS_OWNER_ENGINE_PORT ?? '')
  const passcode = process.env.WEB_ACCESS_PASSCODE ?? ''
  if (!Number.isInteger(port) || port <= 0) return {}
  if (passcode.length === 0) {
    process.stderr.write('friends: 已配 FRIENDS_OWNER_ENGINE_PORT 但没有明文 WEB_ACCESS_PASSCODE，管理员登录后只能进朋友管理（进不了完整版）\n')
    return {}
  }
  return { ownerEngine: { port, passcode } }
}

const SEARCH_KEY_ENV = new Map([
  ['deepseek', 'DEEPSEEK_SEARCH_API_KEY'],
  ['bocha', 'BOCHA_API_KEY'],
  ['tavily', 'TAVILY_API_KEY'],
])
const ALLOWED_ENGINE_ENV_KEYS = new Set([
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'XIAOLING_PUBLIC_BASE_URL',
  'XIAOLING_STT_PROVIDER', 'XIAOLING_STT_BASE_URL', 'XIAOLING_STT_MODEL',
  ...SEARCH_KEY_ENV.values(),
])

export function buildFriendExtraEnv(
  env: NodeJS.ProcessEnv,
  options: { readFile?: (path: string) => string | undefined; log?: (line: string) => void } = {},
): Record<string, string> {
  const extra: Record<string, string> = { AGENT_FRIEND_DEFAULT_ROUTE: FRIEND_OWNER_DEFAULT_ROUTE }
  for (const key of (env.FRIENDS_ENGINE_ENV_KEYS ?? '').split(',').map((item) => item.trim()).filter(Boolean)) {
    if (!ALLOWED_ENGINE_ENV_KEYS.has(key)) {
      // 误填 KEY=value 时也不将值带入日志。
      const name = /^[A-Za-z_][A-Za-z0-9_]*/u.exec(key)?.[0]
      if (name) options.log?.('friends: 已拦截透传变量 ' + name)
      continue
    }
    const value = env[key]
    if (value !== undefined) extra[key] = value
  }
  // 共享语音配置独立注入，不进入朋友目录。
  for (const key of ['XIAOLING_STT_API_KEY', 'XIAOLING_STT_PROVIDER', 'XIAOLING_STT_BASE_URL', 'XIAOLING_STT_MODEL']) {
    const value = env[key]
    if (value?.trim()) extra[key] = value
  }
  const path = env.FRIENDS_SEARCH_PROVIDER_FILE
  if (path?.trim()) {
    try {
      const search = options.readFile?.(path)
      if (search !== undefined) {
        const parsed = JSON.parse(search) as Record<string, unknown>
        const provider = typeof parsed.provider === 'string' ? parsed.provider : ''
        const value = parsed[`${provider}ApiKey`]
        const envName = SEARCH_KEY_ENV.get(provider)
        if (envName && typeof value === 'string' && value.length > 0) extra[envName] = value
      }
    } catch {
      // 搜索配置损坏时仍可使用环境内的搜索配置。
    }
  }
  return extra
}

if (process.argv[1] !== undefined && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const appRoot = resolvePath(import.meta.dirname, '../../..')
  const entry = process.env.FRIENDS_ENGINE_ENTRY ?? join(appRoot, 'apps/xiaoling/src/main.ts')
  const passcode = resolvePasscodeConfig(process.env)
  const log = (line: string) => process.stderr.write(`${line}\n`)
  const gateway = createFriendsGateway({
    dataDir: process.env.FRIENDS_DATA_DIR ?? join(homedir(), 'envs', 'friends'),
    port: Number(process.env.FRIENDS_PORT ?? 18800),
    maxFriends: Number(process.env.FRIENDS_MAX ?? 8),
    basePort: Number(process.env.FRIENDS_BASE_ENGINE_PORT ?? 19000),
    ...(passcode === undefined ? {} : { ownerVerifier: createPasscodeVerifier(passcode) }),
    ...(process.env.FRIENDS_DEEPSEEK_API_KEY === undefined ? {} : { apiKey: process.env.FRIENDS_DEEPSEEK_API_KEY }),
    secureCookies: process.env.FRIENDS_SECURE_COOKIES === '1',
    ...ownerEngine(),
    seedFiles,
    extraEnv: () => buildFriendExtraEnv(process.env, { readFile: readOptional, log }),
    launch: {
      command: process.execPath,
      args: (port) => ['--no-warnings', entry, '--port', String(port)],
      env: () => ({}),
    },
    log,
  })
  const { port } = await gateway.listen()
  process.stdout.write(`friends: 朋友网关已启动 http://127.0.0.1:${String(port)}/（主人管理页 /admin）\n`)
  const stop = (): void => {
    void gateway.close().then(() => process.exit(0))
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
