/** 仅合并同一服务实例、同一取消范围内的在途读取。完成或失败后由持久缓存决定是否复用。 */
export class PendingReads<T> {
  private readonly scopes = new Map<AbortSignal | undefined, Map<string, Promise<T>>>()

  run(key: string, load: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const reads = this.scopes.get(signal) ?? new Map<string, Promise<T>>()
    const existing = reads.get(key)
    if (existing) return existing
    this.scopes.set(signal, reads)
    const request = Promise.resolve().then(() => {
      signal?.throwIfAborted()
      return load()
    })
    // 一个取消范围只绑定一次。上游忽略中止时仍然释放全部等待者。
    let onAbort: (() => void) | undefined
    const stopped = signal && new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    })
    const promise = (stopped ? Promise.race([stopped, request]) : request).finally(() => {
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      reads.delete(key)
      if (!reads.size) this.scopes.delete(signal)
    })
    reads.set(key, promise)
    return promise
  }
}
