import { describe, expect, it } from 'vitest'
import {
  buildAssistantSystemPrompt, buildBackgroundTaskSystemPrompt, buildSkillWorkerPrompt,
} from '../../packages/bundles/assistant/src/prompt.ts'

const today = new Date('2026-03-31T15:59:59Z')
const tomorrow = new Date('2026-03-31T16:00:00Z')
const base = {
  now: today, dailyToolsEnabled: true, fileToolsEnabled: true, backgroundTaskToolsEnabled: true,
  scheduleToolsEnabled: true, browserEnabled: true, clippingsToolsEnabled: true,
  connectorsL1Directory: '连接目录甲', skillsDirectory: '流程目录乙', memoryPromptSection: '记录丙',
}

describe('系统提示的稳定前缀和动态部分', () => {
  it('同一北京时间自然日内不因时钟或队尾状态重写系统提示', () => {
    const prompt = buildAssistantSystemPrompt(base)
    const later = buildAssistantSystemPrompt({
      ...base, now: new Date('2026-03-30T16:00:00Z'), recentBackgroundTasksSection: '进度已变更',
    })
    expect(prompt).toEqual(later)
    expect(prompt).not.toContain('进度已变更')
  })

  it('跨日只有日期尾部变化，记忆变更不改变它前面的常量', () => {
    const old = buildAssistantSystemPrompt(base)
    const next = buildAssistantSystemPrompt({ ...base, now: tomorrow })
    expect(old).toContain('2026-03-31')
    expect(next).toContain('2026-04-01')
    expect(next.slice(0, next.lastIndexOf('今天日期'))).toBe(old.slice(0, old.lastIndexOf('今天日期')))
    expect(buildAssistantSystemPrompt({ ...base, memoryPromptSection: '记录丁' })).toBe(old.replace('记录丙', '记录丁'))
  })

  it('能力组合变动后移除不可用的工具说明和目录，重新装配不串用上次内容', () => {
    const full = buildAssistantSystemPrompt(base)
    const bare = buildAssistantSystemPrompt({ now: today })
    for (const marker of ['连接目录甲', '流程目录乙', '记录丙', 'create_reminder', 'start_background_task']) {
      expect(full).toContain(marker)
      expect(bare).not.toContain(marker)
    }
    expect(buildAssistantSystemPrompt(base)).toBe(full)
  })

  it('后台同参数不同目标保留固定段和独立目标', () => {
    const build = (goal: string) => buildBackgroundTaskSystemPrompt({ ...base, maxSteps: 6, goal })
    const first = build('摘要甲')
    const second = build('对照乙')
    expect(first).toContain('任务目标：摘要甲')
    expect(second).toBe(first.replace('任务目标：摘要甲', '任务目标：对照乙'))
  })

  it('流程卡正文置于规则之后，不改变前面的运行约束', () => {
    const build = (instructions: string) => buildSkillWorkerPrompt({ name: '收件整理', instructions }, today)
    const first = build('处理 A')
    expect(first.endsWith('处理 A')).toBe(true)
    expect(build('处理 B')).toBe(first.replace('处理 A', '处理 B'))
  })
})
