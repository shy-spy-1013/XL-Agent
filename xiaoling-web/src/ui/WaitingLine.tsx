export type WaitingMood = { emoji: string; text: string }

export function WaitingLine({ mood, toolText, inlineStop }: { inlineStop?: React.ReactNode; mood?: WaitingMood; toolText?: string }) {
  return (
    <span role="status" data-testid="assistant-waiting-mood" className="xl-wait a-text-2">
      <span aria-hidden="true">{mood?.emoji ?? '💭'}</span>
      <span data-testid={toolText ? 'assistant-live-tool-text' : 'turn-status-title'} className="truncate">
        {toolText?.replace(/…$/u, '') ?? mood?.text ?? '正在思考'}<span className="sr-only">…</span>
      </span>
      <span className="xl-dots" aria-hidden="true"><i /><i /><i /></span>
      {inlineStop}
    </span>
  )
}
