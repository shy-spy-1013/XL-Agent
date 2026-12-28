import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PersonalMemoryService } from '../../packages/core-services/personal-memory/src/index.ts'

let memory: PersonalMemoryService
const save = (content: string) => memory.save({ category: 'preference', content }).memory
beforeEach(() => { memory = new PersonalMemoryService({ dbPath: ':memory:' }) })
afterEach(() => {
  vi.restoreAllMocks()
  memory.close()
})

describe('记忆全文索引重建', () => {
  it('空库和连续重建都不会修改业务版本、置顶或归档状态', () => {
    memory.rebuildFts()
    expect(memory.getMutationRevision()).toBe(0)
    const keep = memory.save({ category: 'preference', content: '项目摘要放在前面', pinned: true }).memory
    const old = save('列表按照月份分组')
    memory.archive(old.id)
    const before = memory.getMutationRevision()
    memory.rebuildFts()
    memory.rebuildFts()
    expect(memory.getMutationRevision()).toBe(before)
    expect(memory.get(keep.id)).toEqual(keep)
    expect(memory.store.searchFtsIds('项目摘要')).toEqual([keep.id])
    expect(memory.store.searchFtsIds('月份分组')).toEqual([])
    memory.restore(old.id)
    memory.rebuildFts()
    expect(memory.store.searchFtsIds('月份分组')).toEqual([old.id])
  })

  it('清空后写入中断会回滚旧索引，重试可继续且业务数据不变', () => {
    const first = save('每个项目都有一份摘要')
    const second = save('优先筛选活跃项目')
    const before = memory.getMutationRevision()
    const exec = DatabaseSync.prototype.exec
    const fail = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
      exec.call(this, sql)
      if (/DELETE FROM personal_memory_fts/u.test(sql)) throw new Error('rebuild interrupted')
    })
    expect(() => memory.rebuildFts()).toThrow('rebuild interrupted')
    fail.mockRestore()
    expect(memory.store.searchFtsIds('一份摘要')).toEqual([first.id])
    expect(memory.store.searchFtsIds('活跃项目')).toEqual([second.id])
    expect(memory.getMutationRevision()).toBe(before)
    memory.rebuildFts()
    expect(memory.get(first.id)).toEqual(first)
    expect(memory.get(second.id)).toEqual(second)
    expect(memory.store.searchFtsIds('活跃项目')).toEqual([second.id])
  })

  it('两个内存库同时存在时，重建互不改变检索结果', () => {
    const other = new PersonalMemoryService({ dbPath: ':memory:' })
    try {
      const first = save('每周统计访问趋势')
      const second = other.save({ content: '每月展示销售曲线', category: 'preference' }).memory
      memory.rebuildFts()
      other.rebuildFts()
      expect(memory.store.searchFtsIds('访问趋势')).toEqual([first.id])
      expect(other.store.searchFtsIds('销售曲线')).toEqual([second.id])
      expect(memory.store.searchFtsIds('销售曲线')).toEqual([])
      expect(other.store.searchFtsIds('访问趋势')).toEqual([])
    } finally { other.close() }
  })
})
