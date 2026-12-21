import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computeValuation, type ValuationMonth } from '@/lib/domain/valuation'

/** 24 месяца: Dec 2024 … Nov 2026 */
function months(fill: (month: string, index: number) => Partial<ValuationMonth> | null): ValuationMonth[] {
  const out: ValuationMonth[] = []
  for (let i = 0; i < 24; i++) {
    const d = new Date(Date.UTC(2024, 11 + i, 1))
    const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
    const v = fill(month, i)
    out.push({ month, revenue: v?.revenue ?? 0, ebitda: v?.ebitda ?? 0, netProfit: v?.netProfit ?? 0 })
  }
  return out
}

const flat = (revenue: number, ebitda: number, net = ebitda) => ({ revenue, ebitda, netProfit: net })

test('учёт с ноября 2025: тренд не сравнивает год с одним месяцем', () => {
  // Раньше: 12 месяцев против одного ноября → «рост +700%» и +1× к оценке
  const data = months((m) => (m >= '2025-11' ? flat(12_000_000, 2_000_000) : null))
  const v = computeValuation({ months: data, stockValue: 0, supplierDebt: 0, ownerDependency: null })
  assert.equal(v.trend.comparableMonths, 1)
  assert.equal(v.trend.pct, null)
  assert.equal(v.factors.find((f) => f.key === 'trend')?.effect, 0)
})

test('тренд по сравнимым месяцам', () => {
  const data = months((m, i) => (i < 12 ? flat(10_000_000, 1_000_000) : flat(10_000_000, 1_200_000)))
  const v = computeValuation({ months: data, stockValue: 0, supplierDebt: 0, ownerDependency: null })
  assert.equal(v.trend.comparableMonths, 12)
  assert.equal(v.trend.pct, 20)
  assert.equal(v.factors.find((f) => f.key === 'trend')?.effect, 0.5)
})

test('цена = бизнес + товар − долги, окупаемость по чистой прибыли', () => {
  const data = months((_, i) => (i >= 12 ? flat(10_000_000, 1_500_000, 1_000_000) : null))
  const v = computeValuation({ months: data, stockValue: 3_000_000, supplierDebt: 500_000, ownerDependency: 'partial' })
  assert.equal(v.ebitda12, 18_000_000)
  // маржа 15% (нейтрально), стабильность высокая (+0,25) → 2,75 → 2,8
  assert.equal(v.multiple.mid, 2.8)
  assert.equal(v.business.mid, Math.round(18_000_000 * 2.8))
  assert.equal(v.price.mid, v.business.mid + 3_000_000 - 500_000)
  assert.equal(v.paybackMonths, Math.round(v.price.mid / 1_000_000))
})

test('мультипликатор не выходит за 1,5–4×', () => {
  const great = months((_, i) => (i < 12 ? flat(10_000_000, 2_000_000) : flat(10_000_000, 4_000_000)))
  const hi = computeValuation({ months: great, stockValue: 0, supplierDebt: 0, ownerDependency: 'independent' })
  assert.ok(hi.multiple.high <= 4)
  assert.ok(hi.multiple.mid <= 4)

  const poor = months((_, i) => (i < 12 ? flat(10_000_000, 1_000_000) : flat(10_000_000, 500_000)))
  const lo = computeValuation({ months: poor, stockValue: 0, supplierDebt: 0, ownerDependency: 'owner' })
  assert.ok(lo.multiple.low >= 1.5)
  assert.ok(lo.multiple.mid >= 1.5)
})

test('меньше полугода истории — оценки нет', () => {
  const data = months((_, i) => (i >= 20 ? flat(10_000_000, 2_000_000) : null))
  const v = computeValuation({ months: data, stockValue: 1_000_000, supplierDebt: 0, ownerDependency: null })
  assert.equal(v.enoughHistory, false)
  assert.equal(v.profitable, false)
  assert.equal(v.paybackMonths, null)
})

test('неполный год досчитывается по среднему месяцу', () => {
  const data = months((_, i) => (i >= 16 ? flat(10_000_000, 1_000_000) : null))
  const v = computeValuation({ months: data, stockValue: 0, supplierDebt: 0, ownerDependency: null })
  assert.equal(v.activeMonths, 8)
  assert.equal(v.annualized, true)
  assert.equal(v.ebitda12, 12_000_000)
})

test('убыточный бизнес: цена — только товар минус долги', () => {
  const data = months((_, i) => (i >= 12 ? flat(10_000_000, -200_000) : null))
  const v = computeValuation({ months: data, stockValue: 2_000_000, supplierDebt: 300_000, ownerDependency: null })
  assert.equal(v.profitable, false)
  assert.equal(v.business.mid, 0)
  assert.equal(v.price.mid, 1_700_000)
  assert.equal(v.paybackMonths, null)
})
