import assert from 'node:assert/strict'
import test from 'node:test'

import { computeStoreMonthlyReport, monthBounds, previousMonth, type StoreMonthlyRaw } from '../lib/domain/store-monthly-report'
import { renderStoreMonthlyHTML } from '../lib/reports/store-monthly-pdf'

const WH = 'wh', SH = 'sh'

function raw(): StoreMonthlyRaw {
  return {
    month: '2026-11',
    storeName: 'Тест',
    generatedAt: '2026-12-01T06:00:00.000Z',
    items: [
      { id: 'a', name: 'Кола', category: 'Напитки', sale_price: 500, default_purchase_price: 300, created_at: '2026-01-01T00:00:00Z' },
      { id: 'b', name: 'Чипсы', category: 'Снеки', sale_price: 400, default_purchase_price: 200, created_at: '2026-01-01T00:00:00Z' },
    ],
    locations: [{ id: WH, kind: 'warehouse' }, { id: SH, kind: 'showcase' }],
    // Сейчас: колы 8 на витрине, чипсов 5 на складе.
    balances: [{ location_id: SH, item_id: 'a', quantity: 8 }, { location_id: WH, item_id: 'b', quantity: 5 }],
    movements: [
      // 10 ноября привезли 10 колы на витрину, 12 ноября продали 2.
      { item_id: 'a', movement_type: 'receipt', from_location_id: null, to_location_id: SH, quantity: 10, reference_type: 'inventory_receipt', created_at: '2026-11-10T06:00:00Z' },
      { item_id: 'a', movement_type: 'sale', from_location_id: SH, to_location_id: null, quantity: 2, reference_type: 'point_sale', created_at: '2026-11-12T06:00:00Z' },
    ],
    sales: [
      { id: 's1', sale_date: '2026-10-05', shift: 'day', total_amount: 400, cash_amount: 400, sold_at: '2026-10-05T07:00:00Z', operator_id: null },
      { id: 's2', sale_date: '2026-11-12', shift: 'day', total_amount: 1000, cash_amount: 0, sold_at: '2026-11-12T06:00:00Z', operator_id: null },
    ],
    saleItems: [
      { sale_id: 's1', item_id: 'b', quantity: 1, total_price: 400, universal_name: null, service_variant_id: null },
      { sale_id: 's2', item_id: 'a', quantity: 2, total_price: 1000, universal_name: null, service_variant_id: null },
    ],
    receipts: [
      { id: 'r0', location_id: SH, supplier: 'Поставщик', received_at: '2026-09-01', invoice_number: '1', total_amount: 2500, status: 'posted', kind: 'supplier', created_at: '2026-09-01T06:00:00Z' },
      { id: 'r1', location_id: SH, supplier: 'Поставщик', received_at: '2026-11-10', invoice_number: '2', total_amount: 3000, status: 'posted', kind: 'supplier', created_at: '2026-11-10T06:00:00Z' },
      { id: 'r2', location_id: SH, supplier: 'Поставщик', received_at: '2026-11-11', invoice_number: '3', total_amount: 9999, status: 'cancelled', kind: 'supplier', created_at: '2026-11-11T06:00:00Z' },
    ],
    receiptItems: [
      { receipt_id: 'r0', item_id: 'a', quantity: 10, unit_cost: 250, total_cost: 2500, is_bonus: false },
      { receipt_id: 'r1', item_id: 'a', quantity: 10, unit_cost: 300, total_cost: 3000, is_bonus: false },
      { receipt_id: 'r2', item_id: 'a', quantity: 10, unit_cost: 999, total_cost: 9990, is_bonus: false },
    ],
    writeoffs: [],
    returns: [],
    debts: [],
    operators: [],
  }
}

test('monthBounds и previousMonth', () => {
  assert.equal(previousMonth('2026-01'), '2025-12')
  const b = monthBounds('2026-11')
  assert.equal(b.start, '2026-11-01')
  assert.equal(b.end, '2026-11-30')
  assert.equal(b.next, '2026-12-01')
})

test('выручка, себестоимость и закуп месяца; отменённая приёмка не считается', () => {
  const D = computeStoreMonthlyReport(raw())
  assert.equal(D.cur.revenue, 1000)
  assert.equal(D.prev.revenue, 400)
  assert.equal(D.cur.cogs, 600) // 2 шт по цене последней приёмки 300
  assert.equal(D.cur.gp, 400)
  assert.equal(D.cur.purchase.total, 3000)
  assert.equal(D.cur.cancelled, 9999)
})

test('остаток на дату восстанавливается откатом движений', () => {
  const D = computeStoreMonthlyReport(raw())
  // На 1 ноября колы не было (8 − 10 + 2 = 0), чипсы 5 шт по 200.
  assert.equal(D.cur.stockStart.sh.cost, 0)
  assert.equal(D.cur.stockStart.wh.cost, 1000)
  // На 1 декабря: 8 колы по 300 на витрине + чипсы.
  assert.equal(D.cur.stockEnd.sh.cost, 2400)
  assert.equal(D.cur.stockEnd.wh.cost, 1000)
})

test('мёртвый груз и рост закупочной цены', () => {
  const D = computeStoreMonthlyReport(raw())
  assert.deepEqual(D.dead.map((x) => x.name), ['Чипсы'])
  assert.equal(D.deadValue, 1000)
  assert.equal(D.prices.up.length, 1)
  assert.equal(D.prices.upImpact, 500) // +50 ₸ × 10 шт
})

test('PDF-вёрстка собирается и экранирует названия', () => {
  const r = raw()
  r.items[0].name = 'Кола <b>'
  const html = renderStoreMonthlyHTML(computeStoreMonthlyReport(r))
  assert.ok(html.includes('ноябрь 2026 против октября'))
  assert.ok(html.includes('Кола &lt;b&gt;'))
  assert.ok(!html.includes('undefined') && !html.includes('NaN'))
})
