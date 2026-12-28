import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { adminPage } from '../../apps/friends/src/admin-page.ts'
import { createFriendsGateway } from '../../apps/friends/src/server.ts'
import { effectiveKeyRefOf, newProviderInputOf, type AddModelValues } from '../../xiaoling-web/src/ui/add-model-form.ts'

describe('朋友额度展示', () => {
  const html = adminPage()
  const shell = readFileSync(new URL('../../xiaoling-web/src/ui/AssistantShell.tsx', import.meta.url), 'utf8')
  // 只执行两个页面里的纯函数，避免在 Node 中启动整套浏览器组件。
  const adminSource = html.match(/function fmtCny\([^}]+\}/u)?.[0]
  const footerSource = shell.match(/function formatFriendQuotaCny\([^}]+\}/u)?.[0]
  if (!adminSource || !footerSource) throw new Error('未找到管理页或朋友端金额格式函数')
  const adminFormat = runInNewContext(`(${adminSource})`) as (n: number) => string
  const footerFormat = runInNewContext(`(${stripTypeScriptTypes(footerSource)})`) as (n: number) => string

  it('管理页合计、单行和朋友页脚都使用小额格式', () => {
    expect(html).toContain('< ¥0.01')
    expect(html).toContain('fmtCny(j.totalSpentCny)')
    expect(html).toContain('fmtCny(f.spentCny)')
    expect(shell).toContain('formatFriendQuotaCny(spent)')
  })

  it.each([
    [0, '¥0.00'], [-1, '¥0.00'], [NaN, '¥0.00'], [Infinity, '¥0.00'],
    [0.0001, '< ¥0.01'], [0.00328, '< ¥0.01'], [0.0099, '< ¥0.01'],
    [0.01, '¥0.01'], [1.234, '¥1.23'], [200, '¥200.00'],
  ] as const)('两端将 %s 元显示为 %s', (amount, expected) => {
    expect(adminFormat(amount)).toBe(expected)
    expect(footerFormat(amount)).toBe(expected)
  })
})

it('管理接口保留个人微元金额，多位朋友先汇总再按微元舍入', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'friends-quota-'))
  const basePort = 32000
  const gateway = createFriendsGateway({
    dataDir, basePort,
    launch: { command: process.execPath, args: () => [], env: () => ({}) },
  })
  try {
    const { port } = await gateway.listen()
    const { store } = gateway
    const cookie = `fg_o=${store.createSession(null)}`
    async function list() {
      const response = await fetch(`http://127.0.0.1:${port}/admin/api/friends`, {
        headers: { cookie }, signal: AbortSignal.timeout(3000),
      })
      expect(response.status).toBe(200)
      return response.json()
    }
    const ids = ['one', 'two', 'three'].map((name) => {
      const { token, friend } = store.createInvite(name, { capCny: 10, capTurns: null }, basePort)
      store.acceptInvite(token, name, 'unused')
      return friend.id
    })
    store.setLastSpent(ids[0]!, 0.00328)
    expect(await list()).toMatchObject({
      friends: expect.arrayContaining([expect.objectContaining({ id: ids[0], spentCny: 0.00328 })]),
      totalSpentCny: 0.00328,
    })
    for (const id of ids) store.setLastSpent(id, 0.004)
    expect(await list()).toMatchObject({ totalSpentCny: 0.012 })
    for (const id of ids) store.setLastSpent(id, 0.0040004)
    expect(await list()).toMatchObject({ totalSpentCny: 0.012001 })
  } finally {
    await gateway.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

describe('新建免鉴权模型', () => {
  const values: AddModelValues = {
    mode: 'create', providerId: 'demo', existingProviderId: '', protocol: 'openai-completions',
    baseURL: 'https://example.org/v1', modelId: 'demo', modelName: '', contextWindow: '',
    reasoningEfforts: '', keyRef: '', secret: '',
  }

  it('朋友模式即使没有密钥也保留隔离引用', () => {
    const ref = effectiveKeyRefOf(values, null, true)
    expect(newProviderInputOf(values, ref, true).apiKeyEnv).toBe('FRIEND_CUSTOM_DEMO_API_KEY')
  })

  it('常规模式与省略模式参数时均不生成空引用', () => {
    const ref = effectiveKeyRefOf(values, null)
    expect(newProviderInputOf(values, ref, false)).not.toHaveProperty('apiKeyEnv')
    expect(newProviderInputOf(values, ref)).not.toHaveProperty('apiKeyEnv')
  })
})
