import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GatewayStore } from '../../apps/friends/src/store.ts'

let store: GatewayStore
const limits = { capCny: 12, capTurns: 30 }
const invite = (label: string) => store.createInvite(label, limits, 18000)
beforeEach(() => { store = new GatewayStore(':memory:', () => 1700000000000) })
afterEach(() => { store.close() })

describe('独立账号的数据边界', () => {
  it('重发邀请只更新目标账号，其他账号的邀请及额度保持原值', () => {
    const a = invite('甲')
    const b = invite('乙')
    expect(a.friend.port).not.toBe(b.friend.port)
    const fresh = store.reissueInvite(a.friend.id)
    expect(store.inviteFriend(a.token)).toBeUndefined()
    expect(store.inviteFriend(fresh)?.id).toBe(a.friend.id)
    expect(store.inviteFriend(b.token)).toEqual(b.friend)
    store.setCap(a.friend.id, { capCny: null, capTurns: 5 })
    expect(store.getFriend(a.friend.id)).toMatchObject({ capCny: null, capTurns: 5 })
    expect(store.getFriend(b.friend.id)).toEqual(b.friend)
  })

  it('停用账号仅撤销本人的登录态，恢复后旧会话仍保持注销', () => {
    const a = invite('甲').friend.id
    const b = invite('乙').friend.id
    store.setStatus(a, 'active')
    store.setStatus(b, 'active')
    const first = store.createSession(a)
    const second = store.createSession(b)
    const owner = store.createSession(null)
    store.setStatus(a, 'disabled')
    store.setStatus(a, 'active')
    expect(store.resolveSession(first)).toBeUndefined()
    expect(store.resolveSession(second)).toMatchObject({ owner: false, friend: { id: b } })
    expect(store.resolveSession(owner)).toEqual({ owner: true })
  })

  it('乱序在线时间只前移，不影响无关账号', () => {
    const a = invite('甲').friend.id
    const b = invite('乙').friend.id
    for (const at of [5000, 1000, Infinity, NaN, -2]) store.setLastSeen(a, at)
    expect(store.getFriend(a)?.lastSeenAt).toBe(5000)
    expect(store.getFriend(b)?.lastSeenAt).toBeNull()
  })
})
