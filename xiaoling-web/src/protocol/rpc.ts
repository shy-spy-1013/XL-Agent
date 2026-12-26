
export interface RpcFailure {
  code: string
  message: string
  details?: unknown
}

export type RpcOutcome<T> =
  | { ok: true; value: T; status: number }
  | { ok: false; status: number; error?: RpcFailure }

export interface RpcOptions {
  /** 中止信号（卸载 / 重连时取消在途请求）。 */
  signal?: AbortSignal
}

/** 网络层失败（连不上、被中断）单独抛出，调用方据此区分「服务不可达」与「服务拒绝」。 */
export class RpcTransportError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'RpcTransportError'
  }
}

export function newRpcId(): string {
  return `web_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`
}

export async function rpc<T>(
  endpoint: string,
  args: Record<string, unknown> = {},
  options: RpcOptions = {},
): Promise<RpcOutcome<T>> {
  let response: Response
  try {
    response = await fetch(`/api/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ type: 'client-request', rpcId: newRpcId(), method: endpoint, payload: { args } }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch (error) {
    throw new RpcTransportError(`${endpoint} 请求没有到达服务`, { cause: error })
  }
  if (response.status !== 200) return { ok: false, status: response.status }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return { ok: false, status: response.status }
  }
  const result = (body as { result?: { ok?: unknown; value?: unknown; error?: RpcFailure } }).result
  if (result?.ok === true) return { ok: true, status: 200, value: result.value as T }
  return {
    ok: false,
    status: 200,
    ...(result?.error === undefined ? {} : { error: result.error }),
  }
}

/**
 * 鉴权探针：`HEAD /` 只看状态码。
 * 用途只有一个——浏览器 WebSocket 失败时**拿不到 HTTP 状态码**，所以用一条同源请求区分
 * 「cookie 失效（401 → 显示鉴权提示页）」与「服务不可达（网络错误 → 离线重试）」。
 */
export type AuthProbe = 'authenticated' | 'unauthorized' | 'unreachable'

export async function probeAuth(signal?: AbortSignal): Promise<AuthProbe> {
  try {
    const response = await fetch('./', {
      method: 'HEAD',
      cache: 'no-store',
      credentials: 'same-origin',
      ...(signal === undefined ? {} : { signal }),
    })
    if (response.status === 401 || response.status === 403) return 'unauthorized'
    return response.ok ? 'authenticated' : 'unreachable'
  } catch {
    return 'unreachable'
  }
}
