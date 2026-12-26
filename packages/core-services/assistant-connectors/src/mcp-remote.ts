import { Client, SSEClientTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { externalUrl, guardedFetch } from './ssrf.ts'
import { wrapExternalUntrustedData, type RemoteTool } from './contract.ts'

export function isReadOnly(name: string, hint: unknown): boolean {
  return hint === true && !/write|delete|update|send|create|exec|remove|patch|put|post|drop|run|shell|insert|modify|upload|save|edit|move|trash|publish|commit|submit|reset|cancel|transfer|destroy|add|set|purge|invoke|install|command|rename|grant|revoke|mutate|写|删|改|发|建|执行/iu.test(name)
}

type Endpoint = { url: string; secret?: string; allowPrivateBaseUrl?: boolean }
type Call = { name: string; args: Record<string, unknown>; approved: boolean; markTurnTainted: () => void }

// 仅握手可回落；绝不在调用失败后切换传输或重放写请求。
export async function remoteMcp(endpoint: Endpoint, call?: Call) {
  const url = externalUrl(endpoint.url, endpoint.allowPrivateBaseUrl)
  const lifetime = new AbortController()
  const safeFetch = guardedFetch(url, endpoint.allowPrivateBaseUrl, lifetime.signal)
  const token = endpoint.secret
  const options = {
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      if (token) headers.set('Authorization', 'Bearer ' + token)
      return safeFetch(input, { ...init, headers })
    },
  }
  let client: Client | undefined
  let timer: NodeJS.Timeout
  const deadline = <T>(ms: number, run: () => Promise<T>) => new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => { lifetime.abort(); reject(new Error('远程服务超时。')) }, ms)
    run().then(resolve, reject)
  }).finally(() => clearTimeout(timer))
  try {
    const tools = await deadline(10_000, async () => {
      const makeClient = () => new Client({ name: 'xiaoling', version: '0.1.0' })
      client = makeClient()
      try {
        await client.connect(new StreamableHTTPClientTransport(url, options))
      } catch {
        await client.close().catch(() => {})
        lifetime.signal.throwIfAborted()
        client = makeClient()
        await client.connect(new SSEClientTransport(url, options))
      }
      const tools: RemoteTool[] = []
      let cursor: string | undefined
      const seen = new Set<string>()
      do {
        const page = await client.listTools(cursor ? { cursor } : {})
        for (const tool of page.tools) {
          if (!/^[a-zA-Z0-9._-]{1,128}$/u.test(tool.name) || tools.some(t => t.name === tool.name)) throw new Error()
          const properties = tool.inputSchema.properties ?? {}
          const args = Object.entries(properties).map(([name, schema]) => {
            if (!/^[a-zA-Z0-9_.-]{1,128}$/u.test(name)) throw new Error()
            const type = String((schema as { type?: unknown })?.type ?? 'any')
            return { name, required: tool.inputSchema.required?.includes(name) === true,
              type: /^(string|number|integer|boolean|array|object)$/u.test(type) ? type : 'any' }
          })
          if (args.length > 128) throw new Error()
          tools.push({ name: tool.name, args, readOnly: isReadOnly(tool.name, tool.annotations?.readOnlyHint) })
        }
        cursor = page.nextCursor
        if (tools.length > 256 || (cursor && seen.has(cursor))) throw new Error()
        if (cursor) seen.add(cursor)
      } while (cursor)
      if (token && JSON.stringify(tools).includes(token)) throw new Error()
      return tools
    })
    if (!call) return { tools }
    const tool = tools.find(t => t.name === call.name)
    if (!tool || (!tool.readOnly && !call.approved)) throw new Error()
    const result = await deadline(60_000, () => client!.callTool({ name: call.name, arguments: call.args }, { timeout: 60_000 }))
    call.markTurnTainted()
    const raw = JSON.stringify(result)
    const text = wrapExternalUntrustedData('远程 MCP', (token ? raw.replaceAll(token, '[已隐藏]') : raw).slice(0, 32000))
    return { tools, text, failed: result.isError === true }
  } catch {
    throw new Error('远程服务未响应或工具已变更，请检查地址、授权及执行结果。')
  } finally {
    lifetime.abort()
    await client?.close().catch(() => {})
  }
}
