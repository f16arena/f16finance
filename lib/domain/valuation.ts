/**
 * Оценка стоимости бизнеса — чистая логика, без запросов.
 *
 * Отвечает на вопрос продавца: «за сколько можно продать и за сколько это
 * окупится у покупателя».
 *
 *   цена = годовая EBITDA × мультипликатор  (сам бизнес)
 *        + товар на складах и витринах по закупочной цене
 *        − открытые долги поставщикам
 *   окупаемость = цена / средняя чистая прибыль в месяц
 *
 * Мультипликатор 1,5–4× (база 2,5×): малый бизнес в Казахстане продают
 * за окупаемость 1,5–3 года, а не за 6–7 годовых EBITDA.
 *
 * Помесячные цифры приходят из того же ОПиУ, что и /profitability
 * (lib/domain/profitability-report), — две страницы не могут разойтись.
 */

export type ValuationMonth = {
  month: string
  revenue: number
  ebitda: number
  netProfit: number
}

/** Как бизнес живёт без владельца — система этого не видит, отмечает владелец */
export type OwnerDependency = 'independent' | 'partial' | 'owner'

export type ValuationFactor = {
  key: string
  label: string
  status: 'good' | 'neutral' | 'bad'
  effect: number
  note: string
}

export type ValuationResult = {
  /** Месяцев с выручкой за последние 12 */
  activeMonths: number
  /** Меньше 6 месяцев истории — оценку не даём */
  enoughHistory: boolean
  /** Годовые цифры досчитаны по среднему, если истории меньше 12 месяцев */
  annualized: boolean
  revenue12: number
  ebitda12: number
  net12: number
  ebitdaMargin: number
  trend: { pct: number | null; comparableMonths: number; current: number; previous: number }
  marginCv: number | null
  multiple: { base: number; low: number; mid: number; high: number }
  factors: ValuationFactor[]
  profitable: boolean
  business: { low: number; mid: number; high: number }
  stockValue: number
  supplierDebt: number
  price: { low: number; mid: number; high: number }
  /** Окупаемость средней цены в месяцах; null — если чистая прибыль не положительная */
  paybackMonths: number | null
}

export const BASE_MULTIPLE = 2.5
export const MIN_MULTIPLE = 1.5
export const MAX_MULTIPLE = 4
const MIN_HISTORY_MONTHS = 6
const MIN_COMPARABLE_MONTHS = 6

const round1 = (v: number) => Math.round(v * 10) / 10
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

function prevYearMonth(month: string) {
  const [y, m] = month.split('-')
  return `${Number(y) - 1}-${m}`
}

export function computeValuation(input: {
  /** Помесячное ОПиУ по порядку; нужны последние 24 месяца */
  months: ValuationMonth[]
  stockValue: number
  supplierDebt: number
  ownerDependency: OwnerDependency | null
}): ValuationResult {
  const months = input.months
  const last12 = months.slice(-12)
  const byMonth = new Map(months.map((m) => [m.month, m]))
  const active = last12.filter((m) => m.revenue > 0)
  const activeMonths = active.length
  const enoughHistory = activeMonths >= MIN_HISTORY_MONTHS
  const annualized = activeMonths > 0 && activeMonths < 12

  // Годовые цифры: если бизнес моложе года — по среднему месяцу × 12,
  // иначе пустые месяцы начала занизили бы оценку.
  const scale = activeMonths > 0 ? 12 / activeMonths : 0
  const sum = (key: 'revenue' | 'ebitda' | 'netProfit') => active.reduce((s, m) => s + m[key], 0)
  const revenue12 = Math.round(sum('revenue') * scale)
  const ebitda12 = Math.round(sum('ebitda') * scale)
  const net12 = Math.round(sum('netProfit') * scale)
  const ebitdaMargin = revenue12 > 0 ? round1((ebitda12 / revenue12) * 100) : 0

  // Тренд — только по месяцам, у которых есть такой же месяц прошлого года.
  // Иначе год сравнивался бы с одним месяцем, когда учёт только начали вести.
  let current = 0
  let previous = 0
  let comparableMonths = 0
  for (const m of active) {
    const prev = byMonth.get(prevYearMonth(m.month))
    if (!prev || prev.revenue <= 0) continue
    comparableMonths += 1
    current += m.ebitda
    previous += prev.ebitda
  }
  const trendPct =
    comparableMonths >= MIN_COMPARABLE_MONTHS && previous > 0 ? round1(((current - previous) / previous) * 100) : null

  // Стабильность: разброс маржи по месяцам. При средней марже около нуля
  // коэффициент вариации теряет смысл — его не считаем.
  const margins = active.map((m) => (m.ebitda / m.revenue) * 100)
  let marginCv: number | null = null
  if (margins.length >= 3) {
    const mean = margins.reduce((s, v) => s + v, 0) / margins.length
    if (Math.abs(mean) >= 3) {
      const variance = margins.reduce((s, v) => s + (v - mean) ** 2, 0) / margins.length
      marginCv = Math.round((Math.sqrt(variance) / Math.abs(mean)) * 100) / 100
    }
  }

  const factors: ValuationFactor[] = []
  let multiple = BASE_MULTIPLE
  const add = (f: ValuationFactor) => {
    multiple += f.effect
    factors.push(f)
  }

  if (trendPct == null) {
    add({
      key: 'trend',
      label: 'Тренд год к году',
      status: 'neutral',
      effect: 0,
      note:
        comparableMonths < MIN_COMPARABLE_MONTHS
          ? `Мало истории: с прошлым годом сравнимы ${comparableMonths} мес., нужно хотя бы ${MIN_COMPARABLE_MONTHS}`
          : 'В прошлом году EBITDA за те же месяцы была не в плюсе — рост не посчитать',
    })
  } else {
    const sign = trendPct > 0 ? '+' : ''
    const base = `${sign}${trendPct}% за ${comparableMonths} мес. к тем же месяцам прошлого года`
    if (trendPct >= 15) add({ key: 'trend', label: 'Тренд год к году', status: 'good', effect: 0.5, note: `Рост ${base}` })
    else if (trendPct >= 5) add({ key: 'trend', label: 'Тренд год к году', status: 'good', effect: 0.25, note: `Рост ${base}` })
    else if (trendPct <= -15) add({ key: 'trend', label: 'Тренд год к году', status: 'bad', effect: -0.75, note: `Падение ${base} — покупатель это учтёт` })
    else if (trendPct <= -5) add({ key: 'trend', label: 'Тренд год к году', status: 'bad', effect: -0.4, note: `Падение ${base}` })
    else add({ key: 'trend', label: 'Тренд год к году', status: 'neutral', effect: 0, note: `Без заметного тренда: ${base}` })
  }

  if (marginCv == null) {
    add({ key: 'stability', label: 'Стабильность маржи', status: 'neutral', effect: 0, note: 'Недостаточно данных для оценки' })
  } else if (marginCv < 0.2) {
    add({ key: 'stability', label: 'Стабильность маржи', status: 'good', effect: 0.25, note: 'Маржа ровная из месяца в месяц — бизнес предсказуемый' })
  } else if (marginCv > 0.5) {
    add({ key: 'stability', label: 'Стабильность маржи', status: 'bad', effect: -0.25, note: 'Маржа сильно скачет — покупатель закладывает риск' })
  } else {
    add({ key: 'stability', label: 'Стабильность маржи', status: 'neutral', effect: 0, note: 'Умеренные колебания маржи' })
  }

  if (ebitdaMargin >= 25) add({ key: 'margin', label: 'EBITDA-маржа', status: 'good', effect: 0.25, note: `${ebitdaMargin}% — высокая` })
  else if (ebitdaMargin < 8) add({ key: 'margin', label: 'EBITDA-маржа', status: 'bad', effect: -0.5, note: `${ebitdaMargin}% — низкая, бизнес работает «на тоненького»` })
  else add({ key: 'margin', label: 'EBITDA-маржа', status: 'neutral', effect: 0, note: `${ebitdaMargin}% — нормальная` })

  if (input.ownerDependency === 'independent') {
    add({ key: 'owner', label: 'Работает без владельца', status: 'good', effect: 0.5, note: 'Есть управляющие и процессы — покупатель получает работающий бизнес' })
  } else if (input.ownerDependency === 'owner') {
    add({ key: 'owner', label: 'Работает без владельца', status: 'bad', effect: -0.5, note: 'Всё держится на вас — покупатель покупает в том числе вашу работу' })
  } else if (input.ownerDependency === 'partial') {
    add({ key: 'owner', label: 'Работает без владельца', status: 'neutral', effect: 0, note: 'Частично: без вас работает, но ключевые решения на вас' })
  } else {
    add({ key: 'owner', label: 'Работает без владельца', status: 'neutral', effect: 0, note: 'Не отмечено — выберите ниже, это сильно влияет на цену' })
  }

  const mid = round1(clamp(multiple, MIN_MULTIPLE, MAX_MULTIPLE))
  const low = round1(clamp(mid - 0.5, MIN_MULTIPLE, MAX_MULTIPLE))
  const high = round1(clamp(mid + 0.5, MIN_MULTIPLE, MAX_MULTIPLE))

  const profitable = enoughHistory && ebitda12 > 0
  const business = profitable
    ? { low: Math.round(ebitda12 * low), mid: Math.round(ebitda12 * mid), high: Math.round(ebitda12 * high) }
    : { low: 0, mid: 0, high: 0 }

  const stockValue = Math.round(Math.max(0, input.stockValue))
  const supplierDebt = Math.round(Math.max(0, input.supplierDebt))
  const extra = stockValue - supplierDebt
  const price = {
    low: Math.max(0, business.low + extra),
    mid: Math.max(0, business.mid + extra),
    high: Math.max(0, business.high + extra),
  }

  const monthlyNet = net12 / 12
  const paybackMonths = profitable && monthlyNet > 0 ? Math.round(price.mid / monthlyNet) : null

  return {
    activeMonths,
    enoughHistory,
    annualized,
    revenue12,
    ebitda12,
    net12,
    ebitdaMargin,
    trend: { pct: trendPct, comparableMonths, current: Math.round(current), previous: Math.round(previous) },
    marginCv,
    multiple: { base: BASE_MULTIPLE, low, mid, high },
    factors,
    profitable,
    business,
    stockValue,
    supplierDebt,
    price,
    paybackMonths,
  }
}
