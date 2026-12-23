/** Одну и ту же поломку пишем не чаще раза в 10 минут: журнал не должен забиваться одним сломанным роутом. */
const REPEAT_MS = 10 * 60 * 1000
const MAX_KEYS = 500

const lastWritten = new Map<string, number>()

/** Человек закрыл вкладку или пропала связь — это не поломка сервера. */
export function isClientAbort(error: unknown): boolean {
  const source = (error || {}) as { name?: string; code?: string; message?: string }
  return (
    source.name === 'AbortError' ||
    source.name === 'ResponseAborted' ||
    source.code === 'ECONNRESET' ||
    source.code === 'EPIPE' ||
    /^(aborted|The operation was aborted|This operation was aborted)/i.test(String(source.message || ''))
  )
}

export function shouldLogRequestError(key: string, now = Date.now()): boolean {
  const previous = lastWritten.get(key)
  if (previous !== undefined && now - previous < REPEAT_MS) return false
  if (lastWritten.size >= MAX_KEYS) lastWritten.clear()
  lastWritten.set(key, now)
  return true
}
