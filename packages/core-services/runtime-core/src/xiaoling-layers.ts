import type { CompositionLayer } from './composition.ts'
import { assistantLayer, webLayers, WEB_REQUIRED_SERVICES } from './web-layers.ts'
import type { WebLayersOptions } from './web-layers.ts'

export function xiaolingLayers(options: WebLayersOptions): CompositionLayer[] {
  return [...webLayers(options, false), assistantLayer()]
}

export function xiaolingRequiredServices(): string[] {
  return [...WEB_REQUIRED_SERVICES, 'sessionPersistence', 'tokenMeter', 'compaction',
    'sessionInbox', 'sessionContext', 'commands', 'conversationCommands']
}
