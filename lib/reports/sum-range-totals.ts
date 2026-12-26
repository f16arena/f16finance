import type { ReportIncomeCalendarRow } from '@/lib/reports/income-calendar-kaspi'

type Exp = { date: string; category?: string | null; cash_amount: number | null; kaspi_amount: number | null }

function num(v: unknown) {
  if (v == null) return 0
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

export function sumIncomeExpenseInRange(
  incomes: ReportIncomeCalendarRow[],
  expenses: Exp[],
  from: string,
  to: string,
  /** Статья вне ОПиУ (createOffPnlMatcher) — для прогноза прибыли */
  isOffPnl?: (category: string | null | undefined) => boolean,
): { totalIncome: number; totalExpense: number; expenseOffPnl: number; profit: number } {
  let totalIncome = 0
  for (const r of incomes) {
    if (r.date < from || r.date > to) continue
    const cash = num(r.cash_amount)
    const kaspi = num(r.kaspi_amount)
    const online = num(r.online_amount)
    const card = num(r.card_amount)
    totalIncome += cash + kaspi + online + card
  }
  let totalExpense = 0
  let expenseOffPnl = 0
  for (const r of expenses) {
    if (r.date < from || r.date > to) continue
    const total = num(r.cash_amount) + num(r.kaspi_amount)
    totalExpense += total
    if (isOffPnl?.(r.category)) expenseOffPnl += total
  }
  return { totalIncome, totalExpense, expenseOffPnl, profit: totalIncome - totalExpense }
}
