import type { Context } from '@deepseek-ai/cordis'
import { applyEntryPatches, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { fiberStateName, type EntryStateName } from './fiber-state.ts'

/** 一个 patch 层：`label` 是来源名，dump 与 V4 的「最终值来自哪层」都靠它。 */
export interface CompositionLayer {
  label: string
  patches: PatchOptions[]
}

// 类型再导出：调用方（tests、脚本）不必再声明 cordis / loader 的直接依赖。
export type { Context } from '@deepseek-ai/cordis'
export type { Entry, EntryOptions, EntryTree } from '@deepseek-ai/cordis-plugin-loader'

/** 组合清单里一行 + 它在运行时树里的状态。 */
export interface EntryView {
  id: string
  /** 模块来源（本切片用包名 subpath，例如 @personal/hello-bundle/provider）。 */
  name: string
  /** 插入这一行的层。 */
  origin: string
  /** 覆盖过这一行的层，按应用顺序。 */
  patchedBy: string[]
  /** 生效 config 由哪一层设定（后层整块替换，所以只有一个）。 */
  configSource: string
  /** 生效 config（优先读运行时树里的 entry.options.config）。 */
  config: unknown
  disabled: boolean
  state: EntryStateName
}

/** 组合树的观察结果：每行视图 + 重放时被跳过的 patch 告警。 */
export interface CompositionView {
  entries: EntryView[]
  warnings: string[]
}

/** 根配置为空清单：组合 100% 来自 patch 层。 */
const BASE_LABEL = 'base'

/** 按 boot() 的方式合成：所有层的 patch 拍平后一次应用，保证与运行时同一算法。 */
function composeAt(layers: readonly CompositionLayer[], count: number, warn: (line: string) => void): EntryOptions[] {
  // applyEntryPatches 不修改入参，但 insert 行按引用入队，所以每次重放都克隆一份。
  const patches = structuredClone(layers.slice(0, count).flatMap((layer) => layer.patches))
  return applyEntryPatches([], patches, warn)
}

export interface ComposedRows {
  rows: EntryOptions[]
  origins: Array<{ origin: string; patchedBy: string[]; configSource: string }>
  warnings: string[]
}

/**
 * 逐层重放 patch，得出每行的来源层、覆盖层与 config 来源层。
 * 做法与 dsh `renderConfigDump` 同构：按位置比较第 k 层前后的快照，变化即记为该层所为。
 */
export function composeRows(layers: readonly CompositionLayer[]): ComposedRows {
  const warnings: string[] = []
  const warn = (line: string): void => {
    warnings.push(line)
  }

  let previous = composeAt(layers, 0, warn)
  let rows = previous
  const origins = previous.map(() => ({ origin: BASE_LABEL, patchedBy: [] as string[], configSource: BASE_LABEL }))
  let configJson = new Map(previous.map((row) => [row.id, JSON.stringify(row.config ?? null)]))

  for (let count = 1; count <= layers.length; count += 1) {
    const layer = layers[count - 1]
    if (layer === undefined) continue
    rows = composeAt(layers, count, warn)
    const before = previous.map((row) => JSON.stringify(row))
    const nextConfigJson = new Map<string, string>()
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index]
      if (row === undefined) continue
      const rowJson = JSON.stringify(row)
      const json = JSON.stringify(row.config ?? null)
      nextConfigJson.set(row.id, json)
      if (index >= before.length) {
        origins.push({ origin: layer.label, patchedBy: [], configSource: layer.label })
        continue
      }
      if (rowJson !== before[index]) origins[index]?.patchedBy.push(layer.label)
      if (json !== configJson.get(row.id)) {
        const record = origins[index]
        if (record !== undefined) record.configSource = layer.label
      }
    }
    configJson = nextConfigJson
    previous = rows
  }
  return { rows, origins, warnings }
}

/**
 * 组合清单（来自层）+ 运行时状态（来自 Loader 树）合成视图。
 * 只在组合里有、运行时没有的行报 `ABSENT`——这正是「为什么没生效」的第一个答案。
 * `warnings` 是重放时被跳过的 patch（id 写错之类），与 boot 时 Loader 的告警同一来源。
 */
export function inspectComposition(ctx: Context, layers: readonly CompositionLayer[]): CompositionView {
  const { rows, origins, warnings } = composeRows(layers)
  const runtime = new Map([...ctx.loader.entries()].map((entry) => [entry.options.id, entry]))
  const entries = rows.map((row, index) => {
    const entry = runtime.get(row.id)
    const record = origins[index] ?? { origin: BASE_LABEL, patchedBy: [], configSource: BASE_LABEL }
    return {
      id: row.id,
      name: entry?.options.name ?? row.name,
      origin: record.origin,
      patchedBy: [...record.patchedBy],
      configSource: record.configSource,
      config: entry?.options.config ?? row.config ?? null,
      disabled: entry?.disabled ?? row.disabled === true,
      state: fiberStateName(entry?.fiber?.state),
    }
  })
  return { entries, warnings }
}
