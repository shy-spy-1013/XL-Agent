import { installWebAuth, type WebAuthContext, type WebAuthOptions } from './routes.ts'


/** Cordis 插件名。 */
export const name = 'web-auth'

/** 依赖的既有服务：web 服务器与浏览器认证（不注入其他业务服务）。 */
export const inject = ['webServer', 'connection'] as const

export interface WebAuthPluginConfig {
  /** `index.html` 的绝对路径（与 frontend-static 同一入参）。 */
  distIndex: string
  /** 反代 / 公网 Host 白名单（CSRF 校验额外接受这些权威）。 */
  trustedHosts?: readonly string[]
  /** 限频器参数（非秘密；缺省 5 分钟 / 5 次 / 锁 5 分钟 / 10,000 容量）。 */
  rateLimit?: WebAuthOptions['rateLimit']
  /** 同时进入口令校验的最大请求数（缺省 4）。 */
  maxConcurrentVerifications?: number
}

/** 插件入口：安装登录路由并接管 fallback 座位。 */
export function apply(ctx: WebAuthContext, config: WebAuthPluginConfig): void {
  if (typeof config?.distIndex !== 'string' || config.distIndex.length === 0) {
    throw new Error('web-auth: 缺少 distIndex（前端 index.html 的绝对路径）')
  }
  installWebAuth(ctx, {
    distIndex: config.distIndex,
    ...(config.trustedHosts === undefined ? {} : { trustedHosts: config.trustedHosts }),
    ...(config.rateLimit === undefined ? {} : { rateLimit: config.rateLimit }),
    ...(config.maxConcurrentVerifications === undefined
      ? {}
      : { maxConcurrentVerifications: config.maxConcurrentVerifications }),
  })
}

export {
  createPasscodeVerifier,
  hashPasscodeScrypt,
  MAX_PASSCODE_INPUT_LENGTH,
  MAX_PASSCODE_LENGTH,
  MIN_PASSCODE_LENGTH,
  parsePasscodeHash,
  resolvePasscodeConfig,
  type PasscodeVerifier,
  type ResolvedPasscode,
} from './passcode.ts'
export {
  clientAddressOf,
  createConcurrencyGate,
  createFailureLimiter,
  isLoopbackAddress,
  normalizeForwardedAddress,
  type ConcurrencyGate,
  type FailureDecision,
  type FailureLimiter,
  type RateLimitDecision,
  type RateLimitOptions,
  type ReservationDecision,
} from './rate-limit.ts'
export { ALLOWED_LOGIN_REDIRECT_HASHES, LOGIN_PAGE_HEADERS, renderLoginPage, resolveLoginRedirect } from './login-page.ts'
export {
  installWebAuth,
  type InstalledWebAuth,
  type WebAuthConnectionSeam,
  type WebAuthContext,
  type WebAuthOptions,
  type WebAuthWebServerSeam,
} from './routes.ts'
