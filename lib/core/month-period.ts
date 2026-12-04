/**
 * Период из целых месяцев: месяц, квартал, полугодие, год или свой «с месяца по месяц».
 * Общий для ОПиУ и выгрузки зарплаты — выбор периода и подписи везде одинаковые.
 * Месяц — строка 'YYYY-MM'.
 */

export const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
export const currentMonth = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
export const shiftMonth = (month: string, offset: number) => {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + offset, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
export const monthLabel = (month: string) => {
  const [y, m] = month.split('-').map(Number)
  const name = MONTHS[m - 1] || month
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${y}`
}
export const monthOptions = () => Array.from({ length: 60 }, (_, i) => shiftMonth(currentMonth(), -i))

// ─── Период: месяц, квартал, полугодие, год или свой ────────────────────────

export type PeriodKind = 'month' | 'quarter' | 'half' | 'year' | 'custom'
export type CompareMode = 'prev' | 'yoy'
export const KIND_LABEL: Record<PeriodKind, string> = { month: 'Месяц', quarter: 'Квартал', half: 'Полугодие', year: 'Год', custom: 'Свой период' }
export const KIND_SIZE: Record<Exclude<PeriodKind, 'custom'>, number> = { month: 1, quarter: 3, half: 6, year: 12 }
/** Сколько последних периодов предлагать в списке */
export const KIND_COUNT: Record<Exclude<PeriodKind, 'custom'>, number> = { month: 60, quarter: 20, half: 10, year: 5 }

export const monthsCount = (from: string, to: string) => {
  const [fy, fm] = from.split('-').map(Number)
  const [ty, tm] = to.split('-').map(Number)
  return (ty - fy) * 12 + (tm - fm) + 1
}
/** Первый месяц квартала / полугодия / года, в который попадает месяц */
export const blockStart = (month: string, size: number) => {
  const [y, m] = month.split('-').map(Number)
  return `${y}-${String(Math.floor((m - 1) / size) * size + 1).padStart(2, '0')}`
}
export const blockOptions = (kind: Exclude<PeriodKind, 'custom'>) => {
  const size = KIND_SIZE[kind]
  const first = blockStart(currentMonth(), size)
  return Array.from({ length: KIND_COUNT[kind] }, (_, i) => shiftMonth(first, -i * size))
}
/** «Ноябрь 2026», «4 квартал 2026», «2 полугодие 2026», «2026 год», «Январь — сентябрь 2026» */
export const rangeLabel = (from: string, to: string) => {
  if (from === to) return monthLabel(from)
  const [fy, fm] = from.split('-').map(Number)
  const [ty, tm] = to.split('-').map(Number)
  if (fy === ty) {
    const n = tm - fm + 1
    if (n === 12) return `${fy} год`
    if (n === 6 && (fm === 1 || fm === 7)) return `${fm === 1 ? 1 : 2} полугодие ${fy}`
    if (n === 3 && (fm - 1) % 3 === 0) return `${(fm - 1) / 3 + 1} квартал ${fy}`
    const first = MONTHS[fm - 1]
    return `${first.charAt(0).toUpperCase()}${first.slice(1)} — ${MONTHS[tm - 1]} ${fy}`
  }
  return `${monthLabel(from)} — ${monthLabel(to).toLowerCase()}`
}
/** «01.10.2026 — 31.12.2026» — что выбрать на /income и /expenses */
export const datesLabel = (from: string, to: string) => {
  const [fy, fm] = from.split('-').map(Number)
  const [ty, tm] = to.split('-').map(Number)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `01.${pad(fm)}.${fy} — ${pad(new Date(ty, tm, 0).getDate())}.${pad(tm)}.${ty}`
}

/** Первое и последнее число периода: 2026-10-01 … 2026-12-31 */
export const periodDates = (from: string, to: string) => {
  const [ty, tm] = to.split('-').map(Number)
  return { dateFrom: `${from}-01`, dateTo: `${to}-${String(new Date(ty, tm, 0).getDate()).padStart(2, '0')}` }
}

/** Месяцы периода по порядку */
export const monthsOfRange = (from: string, to: string) => Array.from({ length: Math.max(0, monthsCount(from, to)) }, (_, i) => shiftMonth(from, i))
