import type { Instrumentation } from 'next'

// Старт сервера Next: сэмплер ресурсов хоста для /platform/status пишет историю
// с первой минуты после деплоя, а не с первого открытия страницы.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  if (!process.env.CHROMIUM_PATH) return // только на своём сервере (переменная есть лишь в контейнере cloud-001)
  const { ensureHostSampler } = await import('./lib/server/host-status')
  ensureHostSampler()
}

// Падения, которые роут не поймал сам (в том числе при загрузке модуля), раньше
// видел только docker logs: в журнал и утреннюю сводку они не попадали.
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { isClientAbort, shouldLogRequestError } = await import('./lib/core/request-error-log')
  if (isClientAbort(error)) return
  const { describeError, writeSystemErrorLogSafe } = await import('./lib/server/audit')
  const message = describeError(error).slice(0, 1000)
  const area = context.routePath || 'unknown'
  if (!shouldLogRequestError(`${area}|${message}`)) return
  await writeSystemErrorLogSafe({
    scope: 'server',
    area,
    message,
    // Адрес без строки запроса: в ней бывают токены.
    payload: { method: request.method, path: String(request.path || '').split('?')[0], kind: context.routeType },
  })
}
