export interface SetFallbackModelResponse {
  ok: boolean
  fallbackRouteId: string | null
}

export interface SetCrossProviderFailoverResponse {
  ok: boolean
  allowCrossProviderSameModel: boolean
}

export const MODEL_FAILOVER_NOTICE_RECORD_TYPE = 'plugin:personal/model-failover'
export interface ModelFailoverNotice {
  turn: number
  fromProvider: string
  fromModel: string
  toProvider: string
  toModel: string
  stepKind: 'CROSS_PROVIDER_SAME_MODEL' | 'USER_FALLBACK'
  reason: string
  detail: string
}

export function isModelFailoverNotice(data: Record<string, unknown>): data is Record<string, unknown> & ModelFailoverNotice {
  return typeof data.turn === 'number' && Number.isSafeInteger(data.turn) && data.turn >= 0
    && (data.stepKind === 'CROSS_PROVIDER_SAME_MODEL' || data.stepKind === 'USER_FALLBACK')
    && ['fromProvider', 'fromModel', 'toProvider', 'toModel', 'reason', 'detail']
      .every(key => typeof data[key] === 'string' && data[key].trim().length > 0)
}
