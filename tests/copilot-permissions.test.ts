import assert from 'node:assert/strict'
import test from 'node:test'

import { canUseTool, handleCallback } from '@/lib/ai/copilot/engine'
import { registerTool } from '@/lib/ai/copilot/registry'

let executed = 0
registerTool({
  name: 'zz_test_tool',
  description: 'Тестовое действие',
  category: 'system',
  requiredCapability: 'zz.test',
  params: [],
  severity: 'low',
  handler: async () => {
    executed += 1
    return { ok: true, message: 'готово' }
  },
} as any)

const ctx = (userId: string, capabilities: string[]) =>
  ({ userId, actorUserId: null, isSuperAdmin: false, capabilities: new Set(capabilities), source: 'web', supabase: null }) as any

test('кнопка не запускает действие без права', async () => {
  const user = ctx('u1', [])
  for (const button of ['tool:zz_test_tool', 'confirm']) await handleCallback(button, user)
  assert.equal(executed, 0)
  assert.match((await handleCallback('tool:zz_test_tool', user)).text, /нет права/)
})

test('право забрали посреди диалога — «Подтвердить» не срабатывает', async () => {
  await handleCallback('tool:zz_test_tool', ctx('u2', ['zz.test']))
  assert.match((await handleCallback('confirm', ctx('u2', []))).text, /нет права/)
  assert.equal(executed, 0)
})

test('с правом действие выполняется', async () => {
  await handleCallback('tool:zz_test_tool', ctx('u3', ['zz.test']))
  await handleCallback('confirm', ctx('u3', ['zz.test']))
  assert.equal(executed, 1)
  assert.equal(canUseTool({ requiredCapability: '*' } as any, ctx('u4', [])), true)
})
