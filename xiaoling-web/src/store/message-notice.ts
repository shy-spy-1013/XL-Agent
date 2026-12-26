import type { Notice } from './chat-store.ts'

/**
 * R2 · 消息路径收口的**呈现口径**（纯函数，单测直接钉住；不碰网络 / React）。
 *
 * 只解决两件事：
 * 1. 传输失败的两档诚实文案——「预检即离线 = 请求没有发出」与「已进入请求但没拿到响应 =
 *    结果未知」。后者**不得**说「消息没有发出」、不得冒充送达、不得承诺可直接重试
 *    （TODO-B 技审 v2 的同一口径：传输层原始错误不拼正文）。
 * 2. 忙时插话被技术性拒收的人话短句：正文只留一句人话，原始码 / 服务端长句进 `title`
 *    （悬停可见，不上屏）；与 B 包 claim-stale 人话同一风格。
 *
 * 不引入第二条提示通道：返回值仍写进 `useChatStore.notice` 单槽。
 */

export type TransportPhase = 'preflight' | 'transport'
export type TransportOperation = 'message' | 'control'

/**
 * 传输失败文案。
 *
 * - `preflight`：提交前置守卫已经判定「没连接」——请求没有进入网络，可以诚实说「没有发出」；
 * - `transport`：前置守卫已确认 live，异常来自请求途中（fetch 拒绝 / 连接中断 / 超时）——
 *   客户端无法证明服务端有没有收到，只能如实说「结果未知」。
 */
export function describeTransportFailure(input: {
  phase: TransportPhase
  operation: TransportOperation
}): Notice {
  if (input.phase === 'preflight') {
    return input.operation === 'control'
      ? { kind: 'error', code: 'client/offline', message: '未连接：控制命令没有发出，稍后重试' }
      : { kind: 'error', code: 'client/offline', message: '未连接：消息没有发出，稍后重试' }
  }
  if (input.operation === 'control') {
    return {
      kind: 'error',
      code: 'client/delivery-unknown',
      message: '控制命令结果未知：请求可能已经到达服务；先在对话里确认是否出现「已清空 / 已压缩」的记录，再决定是否重试。',
      title: 'client/transport：请求没有拿到响应（结果未知）',
    }
  }
  return {
    kind: 'error',
    code: 'client/delivery-unknown',
    message: '发送结果未知：请求可能已经到达服务，请先在对话里确认这条消息是否出现，再决定是否重发；草稿已保留。',
    title: 'client/transport：请求没有拿到响应（结果未知）',
  }
}

/**
 * 忙时插话被技术性拒收 → 人话短句（技术码 / 服务端长句只进 `title`）。
 *
 * 只覆盖「这一轮在跑、插话没被接纳」的实际技术码；不在表内的码返回 `null`，
 * 由调用方保持既有呈现（不扩识别集合、不改其它路径）。
 */
const BUSY_REJECTION_TEXTS: ReadonlyMap<string, string> = new Map([
  ['task/session-busy', '当前会话正忙着另一个任务：这条插话没有被接纳，等它收尾再发。'],
  ['task/claim-held', '任务正被其他会话占用：这条插话没有被接纳，等占用解除再发。'],
  ['task/claim-conflict', '任务占用状态不允许这次提交：这条插话没有被接纳，先看任务状态再发。'],
  ['task/claim-busy', '执行链还在收尾：这条插话没有被接纳，等收尾后再发。'],
  ['task/claim-stale', '占用信息已过期：这条插话没有被接纳，先刷新占用状态再发。'],
  ['bus/runtime-unavailable', '发送服务暂时不可用：这条插话没有被接纳，稍后再发。'],
])

export function busyRejectionNotice(code: string, message: string): Notice | null {
  const text = BUSY_REJECTION_TEXTS.get(code)
  if (text === undefined) return null
  return { kind: 'error', code: '', message: text, title: `${code}：${message}` }
}
