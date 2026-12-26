import type { ModelCatalogResponse } from '@personal/event-bus/board-contract'
import type { CredentialStatusView, ProviderAdminView } from '@personal/event-bus/credential-contract'

export interface AssistantModelGuidanceInput {
  catalog: ModelCatalogResponse | null
  providers: readonly ProviderAdminView[] | null
  credentials: Readonly<Record<string, CredentialStatusView>>
}

/** 该模型是否有**真实可用**证据：只认健康灯 GREEN。 */
function modelHasUsableEvidence(model: ModelCatalogResponse['models'][number]): boolean {
  return model.light?.light === 'GREEN'
}

export function needsAssistantModelGuidance(input: AssistantModelGuidanceInput): boolean {
  const catalog = input.catalog
  if (catalog === null || catalog.available !== true) return false
  if (catalog.models.length === 0) return true
  return !catalog.models.some((model) => modelHasUsableEvidence(model))
}
