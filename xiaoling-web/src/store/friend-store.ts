import type { FriendStatusResponse } from '@personal/friend-mode/contract'
import { create } from 'zustand'
import { rpc } from '../protocol/rpc.ts'

export interface GatewayAccount {
  role: 'owner' | 'friend'
  username: string | null
}

interface FriendState {
  status: FriendStatusResponse | null
  loaded: boolean
  ownerConfirmed: boolean
  account: GatewayAccount | null
  load(): Promise<void>
  loadAccount(): Promise<void>
}

const OWNER_DEFAULT: FriendStatusResponse = { friendMode: false, displayName: null, quota: null, adminUrl: null }

export const useFriendStore = create<FriendState>((set) => ({
  status: null,
  loaded: false,
  ownerConfirmed: false,
  account: null,
  async loadAccount() {
    // 只有经统一登录网关访问才有账号（网关登录时种下不含凭证的 fg_ui 标记）；直连引擎不发请求。
    if (!/(?:^|;\s*)fg_ui=1(?:;|$)/u.test(document.cookie)) return
    try {
      const response = await fetch('/account/me', { credentials: 'same-origin', headers: { accept: 'application/json' } })
      if (!response.ok) return
      const body = await response.json() as { ok?: unknown; role?: unknown; username?: unknown }
      if (body.ok !== true || (body.role !== 'owner' && body.role !== 'friend')) return
      set({ account: { role: body.role, username: typeof body.username === 'string' ? body.username : null } })
    } catch {
      // 直连引擎（没有网关）：没有账号区。
    }
  },
  async load() {
    try {
      const outcome = await rpc<FriendStatusResponse>('bus/friendStatus', {})
      set({ status: outcome.ok ? outcome.value : OWNER_DEFAULT, loaded: true, ownerConfirmed: outcome.ok && outcome.value.friendMode === false })
    } catch {
      set({ status: OWNER_DEFAULT, loaded: true, ownerConfirmed: false })
    }
  },
}))

export function selectFriendMode(state: FriendState): boolean {
  return state.status?.friendMode === true
}

/** 退出（管理员与朋友共用）：网关清掉登录态后回登录页。 */
export async function friendLogout(): Promise<void> {
  try {
    await fetch('/logout', { method: 'POST', credentials: 'same-origin' })
  } finally {
    window.location.assign('/login')
  }
}
