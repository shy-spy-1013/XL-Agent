import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createPasscodeVerifier, resolvePasscodeConfig } from '@personal/web-auth/passcode'
import { createFriendsGateway } from './server.ts'

const appRoot = resolve(import.meta.dirname, '../../..')
const entry = process.env.FRIENDS_ENGINE_ENTRY ?? join(appRoot, 'apps/xiaoling/src/main.ts')
const passcode = resolvePasscodeConfig(process.env)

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

const SEARCH_KEY_ENV: Record<string, string> = { deepseek: 'DEEPSEEK_SEARCH_API_KEY', bocha: 'BOCHA_API_KEY', tavily: 'TAVILY_API_KEY' }

function extraEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of (process.env.FRIENDS_ENGINE_ENV_KEYS ?? '').split(',').map((item) => item.trim()).filter(Boolean)) {
    const value = process.env[key]
    // 主人自己的登录口令 / 节点令牌 / 网关配置一律不传给朋友引擎（防部署配错）。
    if (/^(NODE_MESH_TOKEN|WEB_ACCESS_PASSCODE.*|FRIENDS_.*|NODE_OPTIONS|HOME|PATH)$/u.test(key)) continue
    if (value !== undefined && /^[A-Z][A-Z0-9_]*$/u.test(key)) env[key] = value
  }
  // 共享语音配置只通过子进程环境传递，不进入朋友目录。
  for (const key of ['XIAOLING_STT_API_KEY', 'XIAOLING_STT_PROVIDER', 'XIAOLING_STT_BASE_URL', 'XIAOLING_STT_MODEL']) {
    const value = process.env[key]
    if (value?.trim()) env[key] = value
  }
  // 朋友引擎默认使用主人提供的官方 DeepSeek Flash；显式配了合法非 ARK 路由时透传。
  const route = process.env.FRIENDS_DEFAULT_ROUTE?.trim()
  if (route !== undefined && route !== '' && route.startsWith('deepseek/')) {
    env.AGENT_FRIEND_DEFAULT_ROUTE = route === 'deepseek/deepseek-flash' ? route : 'deepseek/deepseek-flash'
  } else {
    env.AGENT_FRIEND_DEFAULT_ROUTE = 'deepseek/deepseek-flash'
  }
  const search = readOptional(process.env.FRIENDS_SEARCH_PROVIDER_FILE)
  if (search !== undefined) {
    try {
      const parsed = JSON.parse(search) as Record<string, unknown>
      const provider = typeof parsed.provider === 'string' ? parsed.provider : ''
      const value = parsed[`${provider}ApiKey`]
      const envName = SEARCH_KEY_ENV[provider]
      if (envName !== undefined && typeof value === 'string' && value.length > 0) env[envName] = value
    } catch {
      // 同上
    }
  }
  return env
}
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
  extraEnv,
  launch: {
    command: process.execPath,
    args: (port) => ['--no-warnings', entry, '--port', String(port)],
    env: () => ({}),
  },
  log: (line) => process.stderr.write(`${line}\n`),
})
const { port } = await gateway.listen()
process.stdout.write(`friends: 朋友网关已启动 http://127.0.0.1:${String(port)}/（主人管理页 /admin）\n`)
const stop = (): void => {
  void gateway.close().then(() => process.exit(0))
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
