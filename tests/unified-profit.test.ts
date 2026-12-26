import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOffPnlMatcher } from '@/lib/core/financial-groups'
import { aggregateReportFromRows } from '@/lib/reports/aggregate-from-rows'
import { computeMonthEndForecast } from '@/lib/reports/forecast-hybrid'
import { processedFromBundleAggregate } from '@/lib/reports/from-api-aggregate'
import { buildWeeklyBalance } from '@/lib/reports/weekly-balance'

// Заработали 3 млн, обычные расходы 2 млн, компьютеры 500 тыс → прибыль 1 млн, остаток 500 тыс.
const categories = [
  { name: 'Аренда', accounting_group: 'operating' },
  { name: 'Обновление зала', accounting_group: 'capex' },
]
const DAY = '2026-09-08'
const income = { date: DAY, company_id: 'a', cash_amount: 3_000_000, kaspi_amount: 0, online_amount: 0, card_amount: 0 }
const expenses = [
  { date: DAY, company_id: 'a', category: 'Аренда', cash_amount: 2_000_000, kaspi_amount: 0 },
  { date: DAY, company_id: 'a', category: 'Обновление зала', cash_amount: 500_000, kaspi_amount: 0 },
]

test('группа берётся из справочника без учёта регистра, без справочника — по названию', () => {
  const off = createOffPnlMatcher(categories)
  assert.equal(off(' обновление ЗАЛА '), true)
  assert.equal(off('Аренда'), false)
  assert.equal(off(null), false)
  assert.equal(createOffPnlMatcher()('Обновление зала'), false)
  assert.equal(createOffPnlMatcher(null)('CAPEX'), true)
})

test('отчёты: итог, график, точка и день дают одну прибыль, остаток — отдельно', () => {
  const agg = aggregateReportFromRows({
    incomes: [income],
    expenses,
    dateFrom: '2026-09-07',
    dateTo: '2026-09-13',
    groupMode: 'day',
    companyName: (id) => id,
    categoryGroups: { 'аренда': 'operating', 'обновление зала': 'capex' },
  })
  const page = processedFromBundleAggregate({
    ...agg,
    dateFrom: '2026-09-07',
    dateTo: '2026-09-13',
    expenseByCategory: Object.fromEntries(agg.expenseByCategoryMap),
    incomeByCompany: Object.fromEntries(agg.incomeByCompanyMap),
    companyStats: Object.fromEntries(agg.companyStats),
    dailyIncome: Object.fromEntries(agg.dailyIncome),
    dailyExpense: Object.fromEntries(agg.dailyExpense),
    dailyOffPnl: Object.fromEntries(agg.dailyOffPnl),
    companyStatsPrev: Object.fromEntries(agg.companyStatsPrev),
    companyDaily: {},
  })
  assert.equal(page.totalsCur.profit, 1_000_000)
  assert.equal(page.totalsCur.totalBalance, 500_000)
  assert.equal(page.totalsCur.totalExpense, 2_500_000)
  assert.equal(page.chartDataMap.get(DAY)?.profit, 1_000_000)
  assert.equal(page.companyStats.get('a')?.profit, 1_000_000)
  assert.equal(page.dailyIncome.get(DAY)! - page.dailyExpense.get(DAY)! + page.dailyOffPnl.get(DAY)!, 1_000_000)
})

test('недельный отчёт: та же прибыль, сальдо денег не меняется', () => {
  const b = buildWeeklyBalance({
    companies: [{ id: 'a', name: 'А' }],
    incomes: [{ ...income, shift: 'day', kaspi_before_midnight: null }],
    expenses,
    categories,
    weekStart: '2026-09-07',
    today: '2026-09-20',
    includeExtra: false,
  })
  assert.equal(b.current.profit, 1_000_000)
  assert.equal(b.current.rest, 500_000)
  assert.equal(b.current.netCash, 500_000)
  assert.equal(b.companies[0].current.profit, 1_000_000)
  assert.equal(b.days[1].current.profit, 1_000_000)
  assert.ok(!b.changes.some((c) => c.label === 'Обновление зала'))
})

test('прогноз: покупка оборудования меняет прогноз расходов, но не прибыли', () => {
  const hints = {
    lastFullMonth: { from: '2026-08-01', to: '2026-08-31', totalIncome: 3_100_000, totalExpense: 2_000_000, profit: 1_100_000 },
    lastMonthMtd: { from: '2026-08-01', to: '2026-08-10', totalIncome: 1_000_000, totalExpense: 600_000, profit: 400_000, days: 10 },
  }
  const base = { dateFrom: '2026-09-01', dateTo: '2026-09-30', asOf: '2026-09-10', mtdIncome: 1_000_000, hints }
  const plain = computeMonthEndForecast({ ...base, mtdExpense: 600_000 })!
  const withPc = computeMonthEndForecast({ ...base, mtdExpense: 1_100_000, mtdOffPnl: 500_000 })!
  assert.equal(withPc.forecastProfit, plain.forecastProfit)
  assert.ok(withPc.forecastExpense > plain.forecastExpense)
  assert.equal(plain.forecastProfit, plain.forecastIncome - plain.forecastExpense)
})
