import assert from 'node:assert/strict'
import test from 'node:test'

import { withExtraCost } from '@/lib/store/receipts/format'

// Настоящая накладная: 12 строк на 177 275 ₸ и 3 000 ₸ доп. расхода.
const lines = [
  [20, 550], [40, 550], [18, 1200], [40, 650], [20, 400], [20, 400],
  [20, 400], [75, 485], [4, 550], [18, 550], [22, 550], [22, 550],
]

test('доп. расход распределяется по сумме и сходится с «к оплате»', () => {
  const goods = lines.reduce((sum, [qty, cost]) => sum + qty * cost, 0)
  assert.equal(goods, 177275)
  const total = lines.reduce((sum, [qty, cost]) => sum + Math.round(qty * withExtraCost(cost, goods, 3000) * 100) / 100, 0)
  assert.ok(Math.abs(total - 180275) < 0.1, String(total))
  assert.equal(withExtraCost(550, goods, 3000).toFixed(2), '559.31')
})

test('без доп. расхода и без цены ничего не меняется', () => {
  assert.equal(withExtraCost(550, 177275, 0), 550)
  assert.equal(withExtraCost(0, 177275, 3000), 0)
  assert.equal(withExtraCost(550, 0, 3000), 550)
})
