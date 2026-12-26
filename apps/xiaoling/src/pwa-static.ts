import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'

interface WebServerRouteSeam {
  register?(route: {
    kind: 'exact'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): unknown
}

interface StaticAssetSpec {
  readonly path: string
  readonly file: string
  readonly contentType: string
  readonly extraHeaders?: Readonly<Record<string, string>>
}

const PWA_ASSETS: readonly StaticAssetSpec[] = [
  {
    path: '/sw.js',
    file: 'sw.js',
    contentType: 'text/javascript; charset=utf-8',
    extraHeaders: {
      'cache-control': 'no-cache',
      'service-worker-allowed': '/',
    },
  },
  {
    path: '/manifest.webmanifest',
    file: 'manifest.webmanifest',
    contentType: 'application/manifest+json; charset=utf-8',
    extraHeaders: {
      'cache-control': 'no-cache',
    },
  },
  {
    path: '/icons/icon-192.png',
    file: join('icons', 'icon-192.png'),
    contentType: 'image/png',
    extraHeaders: { 'cache-control': 'public, max-age=86400' },
  },
  {
    path: '/icons/icon-512.png',
    file: join('icons', 'icon-512.png'),
    contentType: 'image/png',
    extraHeaders: { 'cache-control': 'public, max-age=86400' },
  },
  {
    path: '/icons/apple-touch-icon.png',
    file: join('icons', 'apple-touch-icon.png'),
    contentType: 'image/png',
    extraHeaders: { 'cache-control': 'public, max-age=86400' },
  },
]

/**
 * 为晓灵 PWA 资产挂载精确静态路由：
 * - 补齐 `dsh-host-frontend-static` 不含 `.png` MIME 的缺口；
 * - 为 `/sw.js` 显式附加 `Cache-Control: no-cache` 与 `Service-Worker-Allowed: /`。
 * - 严格走固定文件名白名单，绝无路径穿越。
 */
export function registerXiaolingPwaRoutes(webServer: WebServerRouteSeam | undefined, distIndex: string): () => void {
  if (typeof webServer?.register !== 'function') return () => undefined
  const distRoot = dirname(distIndex)
  const disposers: Array<() => void> = []
  for (const spec of PWA_ASSETS) {
    const filePath = join(distRoot, spec.file)
    const disposed = webServer.register({
      kind: 'exact',
      path: spec.path,
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405)
          res.end()
          return
        }
        try {
          const bytes = await readFile(filePath)
          res.writeHead(200, {
            'content-type': spec.contentType,
            'x-content-type-options': 'nosniff',
            ...(spec.extraHeaders ?? {}),
          })
          res.end(req.method === 'HEAD' ? undefined : bytes)
        } catch {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('Not Found\n')
        }
      },
    })
    if (typeof disposed === 'function') disposers.push(disposed as () => void)
  }
  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // ignore
      }
    }
  }
}
