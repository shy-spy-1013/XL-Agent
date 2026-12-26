import type { CompositionLayer, EntryView } from './composition.ts'
import type { CompositionMetadata } from './profile-runtime.ts'
import { redactSecrets, redactText } from './secret-redaction.ts'

export interface CompositionReport {
  binName: string
  entries: readonly EntryView[]
  layers: readonly CompositionLayer[]
  rootConfigPath: string
  /** 重放时被跳过的 patch 告警（id 写错之类）。 */
  warnings?: readonly string[]
  composition?: CompositionMetadata
}

function describeLayer(layer: CompositionLayer): string {
  const inserts = layer.patches.flatMap((patch) => patch.insert?.map((row) => row.id) ?? [])
  const targeted = layer.patches.flatMap((patch) => (patch.id === undefined || patch.insert !== undefined ? [] : [patch.id]))
  const parts: string[] = []
  if (inserts.length > 0) parts.push(`insert: ${inserts.join(', ')}`)
  if (targeted.length > 0) parts.push(`patch: ${targeted.join(', ')}`)
  return parts.join(' · ')
}

/**
 * 组合事实的九项投影（`--inspect` 与备份 / 快照同一份文本）。
 * `id` / `created_at` 属快照行，由持久化层在 `run.start` 固化；inspect 是人看运行前事实。
 */
function formatCompositionMetadata(metadata: CompositionMetadata): string[] {
  const lines: string[] = []
  lines.push('composition（PRD §6.7）')
  lines.push(`  profile          ${metadata.profile}${metadata.profileDir === null ? '' : `  (${metadata.profileDir})`}`)
  lines.push(`  bundles (${String(metadata.bundles.length)})     ${metadata.bundles.length === 0
    ? '-'
    : metadata.bundles.map((bundle) => `${bundle.name}@${bundle.version}`).join(', ')}`)
  lines.push(`  lockfile hash    ${metadata.lockHash === '' ? '-' : metadata.lockHash}`)
  lines.push(`  patch hash       ${metadata.patchHash}`)
  lines.push(`  required services ${metadata.requiredServices.length === 0
    ? '-'
    : metadata.requiredServices.join(', ')}`)
  lines.push(`  config schema    ${metadata.configSchemaVersion}`)
  lines.push(`  policy           ${metadata.policyId}`)
  lines.push('')
  return lines
}

function shorten(value: unknown): string {
  // 组合快照会进备份 / 诊断输出：先做字段级 + 文本级脱敏，再截断展示。
  const text = JSON.stringify(redactSecrets(value ?? null)) ?? 'null'
  return text.length > 72 ? `${text.slice(0, 69)}...` : text
}

/**
 * 组合树的可读投影：每行含 id / 来源（模块）/ 状态 / 来源层 / config 生效值与来源层 / 被谁覆盖。
 * 这是 V1 的演示入口，也是「这个插件为什么不生效」的第一诊断面。
 */
export function formatComposition(report: CompositionReport): string {
  const lines: string[] = []
  lines.push(`${report.binName}:dump — 组合树（启动审计之后读取运行时树）`, '')

  if (report.composition !== undefined) lines.push(...formatCompositionMetadata(report.composition))

  lines.push('layers（应用顺序，后层覆盖前层）')
  report.layers.forEach((layer, index) => {
    lines.push(`  ${index + 1}. ${layer.label.padEnd(16)} ${describeLayer(layer)}`)
  })
  lines.push(`root config  ${report.rootConfigPath}（空清单；组合 = patch 层）`, '')

  const header = ['id', 'source', 'state', 'origin', 'config-from', 'patched-by', 'config'] as const
  const widths = {
    id: Math.max(header[0].length, ...report.entries.map((entry) => entry.id.length)),
    source: Math.max(header[1].length, ...report.entries.map((entry) => entry.name.length)),
    state: Math.max(header[2].length, ...report.entries.map((entry) => entry.state.length)),
    origin: Math.max(header[3].length, ...report.entries.map((entry) => entry.origin.length)),
    configFrom: Math.max(header[4].length, ...report.entries.map((entry) => entry.configSource.length)),
    patchedBy: Math.max(header[5].length, ...report.entries.map((entry) => (entry.patchedBy.join(',') || '-').length)),
  }
  const row = (cells: readonly string[]): string => [
    cells[0]?.padEnd(widths.id),
    cells[1]?.padEnd(widths.source),
    cells[2]?.padEnd(widths.state),
    cells[3]?.padEnd(widths.origin),
    cells[4]?.padEnd(widths.configFrom),
    cells[5]?.padEnd(widths.patchedBy),
    cells[6],
  ].filter((cell) => cell !== undefined).join('  ')

  lines.push(row(header))
  for (const entry of report.entries) {
    lines.push(row([
      entry.id,
      entry.name,
      entry.state,
      entry.origin,
      entry.configSource,
      entry.patchedBy.join(',') || '-',
      `${entry.config === null || entry.config === undefined ? '-' : shorten(entry.config)}${entry.disabled ? ' (disabled)' : ''}`,
    ]))
  }

  const counts = new Map<string, number>()
  for (const entry of report.entries) counts.set(entry.state, (counts.get(entry.state) ?? 0) + 1)
  const summary = [...counts].map(([state, count]) => `${count} ${state}`).join(' / ')
  lines.push('', `entries ${report.entries.length}: ${summary}`)

  if (report.warnings !== undefined && report.warnings.length > 0) {
    lines.push('', `skipped patches (${report.warnings.length}):`, ...report.warnings.map((line) => `  ${redactText(line)}`))
  }
  // 最后一道防线：层标签 / 插件 id 之外的自由文本也按秘密形态打码。
  return redactText(lines.join('\n'))
}
