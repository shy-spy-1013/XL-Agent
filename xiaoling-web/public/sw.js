/* 晓灵 PWA Service Worker：接收系统推送、支持跨端已读消撤与点击聚焦定位。 */

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('push', (event) => {
  if (!event.data) return
  let payload
  try {
    payload = event.data.json()
  } catch {
    payload = { action: 'notify', title: '晓灵通知', body: event.data.text(), tag: 'xiaoling-generic' }
  }
  const tag = typeof payload.tag === 'string' && payload.tag.length > 0
    ? payload.tag
    : (typeof payload.eventKey === 'string' && payload.eventKey.length > 0 ? payload.eventKey : 'xiaoling-generic')

  if (payload.action === 'dismiss') {
    event.waitUntil((async () => {
      const list = await self.registration.getNotifications({ tag })
      for (const item of list) item.close()
    })())
    return
  }

  const title = typeof payload.title === 'string' && payload.title.length > 0 ? payload.title : '晓灵'
  const body = typeof payload.body === 'string' ? payload.body : ''
  const targetUrl = typeof payload.url === 'string' && payload.url.startsWith('/') ? payload.url : '/'

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      renotify: false,
      data: {
        url: targetUrl,
        eventKey: typeof payload.eventKey === 'string' ? payload.eventKey : '',
        kind: typeof payload.kind === 'string' ? payload.kind : '',
        sourceId: typeof payload.sourceId === 'string' ? payload.sourceId : '',
      },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data || {}
  const targetUrl = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/'
  event.waitUntil((async () => {
    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windowClients) {
      if ('focus' in client) {
        await client.focus()
        if ('postMessage' in client) {
          client.postMessage({
            type: 'xiaoling-notification-click',
            eventKey: data.eventKey || '',
            kind: data.kind || '',
            sourceId: data.sourceId || '',
            url: targetUrl,
          })
        }
        return
      }
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl)
    }
  })())
})

// Android 分享只暂存一条待确认的草稿。页面仍经首页登录，禁止从分享入口自动执行。
const shareCache = 'xiaoling-share-v1'
const shareKey = '/share-capture'
const shareLifetime = 300000

async function pendingShare() {
  const cache = await caches.open(shareCache)
  const draft = await cache.match(shareKey)
  if (draft && Number(draft.headers.get('x-expires-at')) > Date.now()) return draft
  if (draft) await cache.delete(shareKey)
}

async function captureShare(request) {
  const limit = 10 * 1024 * 1024
  if (!/^multipart\/form-data;/i.test(request.headers.get('content-type') || '')) return new Response(null, { status: 415 })
  if (Number(request.headers.get('content-length')) > limit + 98304) return new Response(null, { status: 413 })
  const data = await request.formData()
  const files = [...data.values()].filter(value => typeof value !== 'string')
  if (files.length > 1 || files.some(file => file.size > limit || !file.type.startsWith('image/'))) return new Response(null, { status: 413 })
  const draft = new FormData()
  let size = 0
  for (const name of ['title', 'text', 'url']) {
    const value = data.get(name)
    if (typeof value !== 'string' || !value) continue
    size += new TextEncoder().encode(value).byteLength
    draft.set(name, value)
  }
  if (size > 32768) return new Response(null, { status: 413 })
  if (files.length) draft.set('image', files[0])
  if (!size && !files.length) return new Response(null, { status: 400 })
  const cache = await caches.open(shareCache)
  const response = new Response(draft)
  response.headers.set('x-expires-at', String(Date.now() + shareLifetime))
  await cache.put(shareKey, response)
  setTimeout(() => pendingShare().catch(() => {}), shareLifetime)
  return Response.redirect(new URL('/?shared=1', self.location.origin), 303)
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname === shareKey && event.request.method === 'POST') {
    event.respondWith(captureShare(event.request).catch(() => new Response(null, { status: 400 })))
  } else if (event.request.mode === 'navigate') {
    // Worker 可能在五分钟内被系统回收，恢复时按绝对时间清理。
    event.waitUntil(pendingShare())
  }
})
