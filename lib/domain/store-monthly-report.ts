// ─────────────────────────────────────────────────────────────────────────────
// Месячный разбор магазина — чистый расчёт.
//
// На входе сырые строки (продажи, приёмки, движения, остатки) за выбранный
// месяц и месяц перед ним, на выходе — всё, что печатается в PDF: продажи,
// закуп, остатки на утро каждого дня, ассортимент, цены, залежавшийся товар.
//
// ПРАВИЛА (сверены с базой 04.12.2026 на ноябре F16 Ramen):
//   выручка        = Σ point_sales.total_amount по дате смены (sale_date)
//   себестоимость  = цена последней приёмки товара на дату продажи; приёмок
//                    не было — закупочная цена из карточки
//   остаток на дату = сегодняшний остаток, откатанный назад по всем движениям
//                    (резервы количество не меняют и пропускаются). Совпадает
//                    со снимками ревизий позиция в позицию.
//   закуп          = принятые приёмки по дате приёмки, отменённые не считаются
//   ревизии в отчёт не входят — он про закуп и продажу.
//
// Часовой пояс — Казахстан, UTC+5 (как lib/core/kz-shift.ts).
// ─────────────────────────────────────────────────────────────────────────────

const KZ_OFFSET_MS = 5 * 3_600_000
const DAY_MS = 86_400_000

export type RawItem = { id: string; name: string; category: string | null; sale_price: number; default_purchase_price: number; created_at: string | null }
export type RawLocation = { id: string; kind: 'warehouse' | 'showcase' }
export type RawBalance = { location_id: string; item_id: string; quantity: number }
export type RawMovement = { item_id: string; movement_type: string; from_location_id: string | null; to_location_id: string | null; quantity: number; reference_type: string | null; created_at: string }
export type RawSale = { id: string; sale_date: string; shift: string | null; total_amount: number; cash_amount: number; sold_at: string | null; operator_id: string | null }
export type RawSaleItem = { sale_id: string; item_id: string | null; quantity: number; total_price: number; universal_name: string | null; service_variant_id: string | null }
export type RawReceipt = { id: string; location_id: string; supplier: string | null; received_at: string; invoice_number: string | null; total_amount: number; status: string; kind: string | null; created_at: string }
export type RawReceiptItem = { receipt_id: string; item_id: string; quantity: number; unit_cost: number; total_cost: number; is_bonus: boolean }
export type RawDebt = { operator_id: string | null; client_name: string | null; quantity: number; total_amount: number; status: string | null; created_at: string; inventory_item_id: string | null }

export type StoreMonthlyRaw = {
  /** 'YYYY-MM' — отчётный месяц */
  month: string
  /** Название точки/магазина для шапки */
  storeName: string
  generatedAt: string
  items: RawItem[]
  locations: RawLocation[]
  balances: RawBalance[]
  /** Движения с начала предыдущего месяца и до сейчас (без резервов) */
  movements: RawMovement[]
  /** Чеки за оба месяца */
  sales: RawSale[]
  saleItems: RawSaleItem[]
  /** Приёмки за всё время — нужны для истории закупочных цен */
  receipts: RawReceipt[]
  receiptItems: RawReceiptItem[]
  writeoffs: Array<{ written_at: string; total_amount: number }>
  returns: Array<{ return_date: string; total_amount: number }>
  debts: RawDebt[]
  operators: Array<{ id: string; name: string }>
}

type LocStock = { pos: number; qty: number; cost: number; sale: number }
export type StockPoint = { d: string; wh: LocStock; sh: LocStock; skus: number }
export type ReceiptSum = { n: number; total: number; qty: number; lines: number; skus: number }

export type MonthSummary = {
  days: number; checks: number; revenue: number; cash: number; cashless: number
  avgCheck: number; perDay: number; checksDay: number; qty: number; itemsPerCheck: number
  revProduct: number; revUniversal: number; revService: number
  cogs: number; gp: number; margin: number; skusSold: number
  returns: number; nDay: number; revDay: number; nNight: number; revNight: number
  purchase: ReceiptSum; posting: ReceiptSum; cancelled: number; manual: number; inflow: number
  stockStart: StockPoint; stockEnd: StockPoint; stockAvg: number; turnDays: number
  debtTotal: number; debtCost: number; debtN: number; debtActive: number; writeoff: number
}

export type ItemRow = {
  name: string; cat: string; price: number; cost: number
  qPrev: number; rPrev: number; qCur: number; rCur: number; gpPrev: number; gpCur: number
  stock: number; stockStart: number; recv: number; recvCost: number; debtCur: number
  qA: number; qB: number; firstRc: string | null; lastRc: string | null; dr: number
}

export type StoreMonthlyReport = ReturnType<typeof computeStoreMonthlyReport>

export const MONTHS_NOM = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
export const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']
export const MONTHS_PREP = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре']
export const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']

const pad = (n: number) => String(n).padStart(2, '0')
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const num = (v: unknown) => Number(v || 0)

/** Границы месяца: первый день, последний день, первый день следующего. */
export function monthBounds(month: string) {
  const [y, m] = month.split('-').map(Number)
  const startMs = Date.UTC(y, m - 1, 1)
  const nextMs = Date.UTC(y, m, 1)
  return { y, m, start: isoDate(startMs), end: isoDate(nextMs - DAY_MS), next: isoDate(nextMs), days: Math.round((nextMs - startMs) / DAY_MS) }
}

export function previousMonth(month: string) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 2, 1))
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`
}

/** Полночь по Казахстану для даты 'YYYY-MM-DD' — в миллисекундах UTC. */
export function kzMidnightMs(date: string) {
  return Date.parse(`${date}T00:00:00Z`) - KZ_OFFSET_MS
}

/** Порядок приёмок: по дате приёмки, внутри дня — по времени создания. Сравнение
 *  строк через localeCompare здесь не годится: ICU переставляет знаки и цифры. */
const byReceivedThenCreated = (a: RawReceipt, b: RawReceipt) =>
  a.received_at === b.received_at ? Date.parse(a.created_at) - Date.parse(b.created_at) : a.received_at < b.received_at ? -1 : 1

const kzDateOf = (iso: string) => isoDate(Date.parse(iso) + KZ_OFFSET_MS)
const kzHourOf = (iso: string) => new Date(Date.parse(iso) + KZ_OFFSET_MS).getUTCHours()

export function computeStoreMonthlyReport(raw: StoreMonthlyRaw) {
  const cur = monthBounds(raw.month)
  const prevMonth = previousMonth(raw.month)
  const prev = monthBounds(prevMonth)
  const inCur = (d: string) => d >= cur.start && d <= cur.end
  const inPrev = (d: string) => d >= prev.start && d <= prev.end
  const half = `${raw.month}-15`

  const items = new Map(raw.items.map((i) => [i.id, i]))
  const nameOf = (id: string | null) => (id && items.get(id)?.name) || '—'
  const catOf = (id: string) => items.get(id)?.category || 'Без категории'
  const priceOf = (id: string) => num(items.get(id)?.sale_price)
  const whIds = new Set(raw.locations.filter((l) => l.kind === 'warehouse').map((l) => l.id))
  const shIds = new Set(raw.locations.filter((l) => l.kind === 'showcase').map((l) => l.id))
  const kindOf = (loc: string | null): 'wh' | 'sh' | null => (!loc ? null : whIds.has(loc) ? 'wh' : shIds.has(loc) ? 'sh' : null)

  // ── Приёмки и история закупочных цен ────────────────────────────────────
  const itemsByReceipt = new Map<string, RawReceiptItem[]>()
  for (const ri of raw.receiptItems) {
    const list = itemsByReceipt.get(ri.receipt_id)
    if (list) list.push(ri)
    else itemsByReceipt.set(ri.receipt_id, [ri])
  }
  const postedSorted = raw.receipts
    .filter((r) => r.status === 'posted')
    .sort((a, b) => byReceivedThenCreated(a, b))
  type CostPoint = { d: string; cost: number; qty: number; supplier: string | null; isSupplier: boolean }
  const costHist = new Map<string, CostPoint[]>()
  const firstRc = new Map<string, string>()
  const lastRc = new Map<string, string>()
  for (const r of postedSorted) {
    // Один товар в накладной бывает двумя строками с разной ценой (ошибка ввода:
    // строку привязали не к тому товару). Порядок строк случаен, поэтому берём
    // ту цену, что ближе к прошлому завозу; прошлого нет — среднюю по строкам.
    const paid = new Map<string, Array<{ cost: number; qty: number }>>()
    for (const ri of itemsByReceipt.get(r.id) || []) {
      if (!firstRc.has(ri.item_id)) firstRc.set(ri.item_id, r.received_at)
      lastRc.set(ri.item_id, r.received_at)
      if (ri.is_bonus || !(num(ri.unit_cost) > 0)) continue
      const rows = paid.get(ri.item_id)
      if (rows) rows.push({ cost: num(ri.unit_cost), qty: num(ri.quantity) })
      else paid.set(ri.item_id, [{ cost: num(ri.unit_cost), qty: num(ri.quantity) }])
    }
    for (const [itemId, rows] of paid) {
      const list = costHist.get(itemId) || []
      const qty = rows.reduce((s, x) => s + x.qty, 0)
      let cost = rows[0].cost
      if (rows.length > 1) {
        const last = list.length ? list[list.length - 1].cost : null
        cost = last === null
          ? rows.reduce((s, x) => s + x.cost * x.qty, 0) / (qty || 1)
          : rows.reduce((best, x) => (Math.abs(x.cost - last) < Math.abs(best.cost - last) ? x : best), rows[0]).cost
      }
      list.push({ d: r.received_at, cost, qty, supplier: r.supplier, isSupplier: (r.kind || 'supplier') === 'supplier' })
      costHist.set(itemId, list)
    }
  }
  /** Закупочная цена товара на дату: последняя приёмка не позже даты. */
  const costAt = (itemId: string, date: string) => {
    const h = costHist.get(itemId)
    if (h && h.length) {
      let found = h[0].cost
      for (const p of h) {
        if (p.d <= date) found = p.cost
        else break
      }
      return found
    }
    return num(items.get(itemId)?.default_purchase_price)
  }

  // ── Строки чеков ────────────────────────────────────────────────────────
  const saleById = new Map(raw.sales.map((s) => [s.id, s]))
  type Line = { d: string; cur: boolean; it: string | null; qty: number; rev: number; kind: 'product' | 'universal' | 'service'; cogs: number; un: string | null }
  const lines: Line[] = []
  for (const si of raw.saleItems) {
    const sale = saleById.get(si.sale_id)
    if (!sale) continue
    const d = sale.sale_date
    const isCur = inCur(d)
    if (!isCur && !inPrev(d)) continue
    const qty = num(si.quantity)
    const kind = si.service_variant_id ? 'service' : si.item_id ? 'product' : 'universal'
    lines.push({ d, cur: isCur, it: si.item_id, qty, rev: num(si.total_price), kind, cogs: si.item_id ? costAt(si.item_id, d) * qty : 0, un: si.universal_name })
  }

  // ── Долги (товар, отпущенный в долг) ────────────────────────────────────
  const operatorName = new Map(raw.operators.map((o) => [o.id, o.name]))
  const debtQty = new Map<string, { prev: number; cur: number }>()
  const debtSum = { prev: { n: 0, total: 0, cost: 0, active: 0 }, cur: { n: 0, total: 0, cost: 0, active: 0 } }
  const debtWho = new Map<string, { prev: number; cur: number; nPrev: number; nCur: number }>()
  for (const debt of raw.debts) {
    const d = kzDateOf(debt.created_at)
    const key = inCur(d) ? 'cur' : inPrev(d) ? 'prev' : null
    if (!key) continue
    const total = num(debt.total_amount)
    const s = debtSum[key]
    s.n += 1
    s.total += total
    if (debt.status === 'active') s.active += total
    if (debt.inventory_item_id) {
      s.cost += num(debt.quantity) * costAt(debt.inventory_item_id, d)
      const dq = debtQty.get(debt.inventory_item_id) || { prev: 0, cur: 0 }
      dq[key] += num(debt.quantity)
      debtQty.set(debt.inventory_item_id, dq)
    }
    const who = debt.client_name || (debt.operator_id && operatorName.get(debt.operator_id)) || '—'
    const w = debtWho.get(who) || { prev: 0, cur: 0, nPrev: 0, nCur: 0 }
    w[key] += total
    if (key === 'cur') w.nCur += 1
    else w.nPrev += 1
    debtWho.set(who, w)
  }

  // ── Остатки на утро каждого дня ─────────────────────────────────────────
  const bal: Record<'wh' | 'sh', Map<string, number>> = { wh: new Map(), sh: new Map() }
  for (const b of raw.balances) {
    const k = kindOf(b.location_id)
    if (!k) continue
    bal[k].set(b.item_id, (bal[k].get(b.item_id) || 0) + num(b.quantity))
  }
  const moves = raw.movements
    .filter((mv) => mv.movement_type !== 'reservation' && mv.movement_type !== 'reservation_release')
    .map((mv) => ({ ...mv, ts: Date.parse(mv.created_at) }))
    .sort((a, b) => b.ts - a.ts)
  const dayList: string[] = []
  for (let ms = Date.parse(`${prev.start}T00:00:00Z`); ms <= Date.parse(`${cur.next}T00:00:00Z`); ms += DAY_MS) dayList.push(isoDate(ms))
  const stockByDay = new Map<string, StockPoint>()
  const snapshots = new Map<string, Map<string, number>>()
  let pointer = 0
  for (let i = dayList.length - 1; i >= 0; i--) {
    const d = dayList[i]
    const boundary = kzMidnightMs(d)
    while (pointer < moves.length && moves[pointer].ts > boundary) {
      const mv = moves[pointer++]
      const q = num(mv.quantity)
      const from = kindOf(mv.from_location_id)
      const to = kindOf(mv.to_location_id)
      if (from) bal[from].set(mv.item_id, (bal[from].get(mv.item_id) || 0) + q)
      if (to) bal[to].set(mv.item_id, (bal[to].get(mv.item_id) || 0) - q)
    }
    const total = new Map<string, number>()
    const point = { d, skus: 0 } as StockPoint
    for (const k of ['wh', 'sh'] as const) {
      const loc: LocStock = { pos: 0, qty: 0, cost: 0, sale: 0 }
      for (const [itemId, qty] of bal[k]) {
        if (!(qty > 0)) continue
        loc.pos += 1
        loc.qty += qty
        loc.cost += qty * costAt(itemId, d)
        loc.sale += qty * priceOf(itemId)
        total.set(itemId, (total.get(itemId) || 0) + qty)
      }
      point[k] = loc
    }
    point.skus = total.size
    stockByDay.set(d, point)
    if (d === prev.start || d === cur.start || d === cur.next) snapshots.set(d, total)
  }
  const stockDaily = dayList.map((d) => stockByDay.get(d)!)
  const stockTotal = (p: StockPoint) => p.wh.cost + p.sh.cost
  const sStart = snapshots.get(cur.start) || new Map<string, number>()
  const sEnd = snapshots.get(cur.next) || new Map<string, number>()
  const curDays = stockDaily.filter((p) => p.d >= cur.start && p.d <= cur.next)
  const peak = curDays.reduce((best, p) => (stockTotal(p) > stockTotal(best) ? p : best), curDays[0])

  // ── Ручной ввод остатков (товар без приёмки: готовая еда и т.п.) ─────────
  const manual = { prev: 0, cur: 0 }
  for (const mv of raw.movements) {
    if (mv.movement_type !== 'inventory_adjustment') continue
    if (mv.reference_type !== 'showcase_set' && mv.reference_type !== 'warehouse_set') continue
    const d = kzDateOf(mv.created_at)
    const key = inCur(d) ? 'cur' : inPrev(d) ? 'prev' : null
    if (!key) continue
    const value = num(mv.quantity) * costAt(mv.item_id, d)
    if (kindOf(mv.to_location_id)) manual[key] += value
    else if (kindOf(mv.from_location_id)) manual[key] -= value
  }

  // ── Приёмки двух месяцев ────────────────────────────────────────────────
  const receipts = raw.receipts
    .filter((r) => inCur(r.received_at) || inPrev(r.received_at))
    .sort((a, b) => byReceivedThenCreated(a, b))
    .map((r) => {
      const posting = r.kind === 'posting'
      const its = (itemsByReceipt.get(r.id) || []).map((ri) => ({
        it: ri.item_id, name: nameOf(ri.item_id), cat: catOf(ri.item_id), qty: num(ri.quantity), cost: num(ri.unit_cost), total: num(ri.total_cost), bonus: !!ri.is_bonus, price: priceOf(ri.item_id),
      }))
      return {
        d: r.received_at, cur: inCur(r.received_at), supplier: r.supplier || (posting ? 'Оприходование без накладной' : '—'), inv: r.invoice_number,
        loc: whIds.has(r.location_id) ? 'Склад' : 'Витрина', total: num(r.total_amount), status: r.status, posting, items: its, n: its.length, qty: its.reduce((s, x) => s + x.qty, 0),
      }
    })
  const receiptSum = (isCur: boolean, posting: boolean): ReceiptSum => {
    const list = receipts.filter((r) => r.cur === isCur && r.status === 'posted' && r.posting === posting)
    return { n: list.length, total: list.reduce((s, r) => s + r.total, 0), qty: list.reduce((s, r) => s + r.qty, 0), lines: list.reduce((s, r) => s + r.n, 0), skus: new Set(list.flatMap((r) => r.items.map((i) => i.it))).size }
  }
  const supplierMap = new Map<string, { prev: number; cur: number; nPrev: number; nCur: number }>()
  for (const r of receipts) {
    if (r.status !== 'posted') continue
    const s = supplierMap.get(r.supplier) || { prev: 0, cur: 0, nPrev: 0, nCur: 0 }
    if (r.cur) { s.cur += r.total; s.nCur += 1 } else { s.prev += r.total; s.nPrev += 1 }
    supplierMap.set(r.supplier, s)
  }
  const suppliers = [...supplierMap].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.cur + b.prev - (a.cur + a.prev))
  const recvCur = new Map<string, { q: number; c: number }>()
  for (const r of receipts) {
    if (!r.cur || r.status !== 'posted') continue
    for (const i of r.items) {
      const x = recvCur.get(i.it) || { q: 0, c: 0 }
      x.q += i.qty
      x.c += i.total
      recvCur.set(i.it, x)
    }
  }

  // ── Сводка месяца ───────────────────────────────────────────────────────
  const summarize = (isCur: boolean): MonthSummary => {
    const b = isCur ? cur : prev
    const sales = raw.sales.filter((s) => (isCur ? inCur(s.sale_date) : inPrev(s.sale_date)))
    const ls = lines.filter((l) => l.cur === isCur)
    const revenue = sales.reduce((s, x) => s + num(x.total_amount), 0)
    const cash = sales.reduce((s, x) => s + num(x.cash_amount), 0)
    const checks = sales.length
    const qty = ls.reduce((s, l) => s + l.qty, 0)
    const rev = (k: Line['kind']) => ls.filter((l) => l.kind === k).reduce((s, l) => s + l.rev, 0)
    const revProduct = rev('product')
    const cogs = ls.filter((l) => l.kind === 'product').reduce((s, l) => s + l.cogs, 0)
    const shift = (k: string) => sales.filter((s) => s.shift === k)
    const purchase = receiptSum(isCur, false)
    const posting = receiptSum(isCur, true)
    const man = isCur ? manual.cur : manual.prev
    const stockStart = stockByDay.get(b.start)!
    const stockEnd = stockByDay.get(b.next)!
    const monthDays = stockDaily.filter((p) => p.d >= b.start && p.d <= b.end)
    const stockAvg = monthDays.reduce((s, p) => s + stockTotal(p), 0) / Math.max(1, monthDays.length)
    const debt = isCur ? debtSum.cur : debtSum.prev
    const inMonth = (d: string) => (isCur ? inCur(d) : inPrev(d))
    return {
      days: b.days, checks, revenue, cash, cashless: revenue - cash,
      avgCheck: checks ? revenue / checks : 0, perDay: revenue / b.days, checksDay: checks / b.days, qty, itemsPerCheck: checks ? qty / checks : 0,
      revProduct, revUniversal: rev('universal'), revService: rev('service'),
      cogs, gp: revProduct - cogs, margin: revProduct ? ((revProduct - cogs) / revProduct) * 100 : 0,
      skusSold: new Set(ls.filter((l) => l.it).map((l) => l.it)).size,
      returns: raw.returns.filter((r) => inMonth(r.return_date)).reduce((s, r) => s + num(r.total_amount), 0),
      nDay: shift('day').length, revDay: shift('day').reduce((s, x) => s + num(x.total_amount), 0),
      nNight: shift('night').length, revNight: shift('night').reduce((s, x) => s + num(x.total_amount), 0),
      purchase, posting, cancelled: receipts.filter((r) => r.cur === isCur && r.status === 'cancelled').reduce((s, r) => s + r.total, 0),
      manual: man, inflow: purchase.total + posting.total + man,
      stockStart, stockEnd, stockAvg, turnDays: cogs > 0 ? stockAvg / (cogs / b.days) : 0,
      debtTotal: debt.total, debtCost: debt.cost, debtN: debt.n, debtActive: debt.active,
      writeoff: raw.writeoffs.filter((w) => inMonth(w.written_at)).reduce((s, w) => s + num(w.total_amount), 0),
    }
  }
  const curSum = summarize(true)
  const prevSum = summarize(false)

  // ── По дням, дням недели, часам, выходным, кассирам ─────────────────────
  const dailyMap = new Map<string, { d: string; n: number; rev: number }>()
  for (const d of dayList) if (d < cur.next) dailyMap.set(d, { d, n: 0, rev: 0 })
  const hours = { prev: new Array(24).fill(0) as number[], cur: new Array(24).fill(0) as number[] }
  const opMap = new Map<string, { nPrev: number; rPrev: number; nCur: number; rCur: number }>()
  for (const s of raw.sales) {
    const isCur = inCur(s.sale_date)
    if (!isCur && !inPrev(s.sale_date)) continue
    const total = num(s.total_amount)
    const day = dailyMap.get(s.sale_date)
    if (day) { day.n += 1; day.rev += total }
    if (s.sold_at) hours[isCur ? 'cur' : 'prev'][kzHourOf(s.sold_at)] += total
    const who = (s.operator_id && operatorName.get(s.operator_id)) || '—'
    const op = opMap.get(who) || { nPrev: 0, rPrev: 0, nCur: 0, rCur: 0 }
    if (isCur) { op.nCur += 1; op.rCur += total } else { op.nPrev += 1; op.rPrev += total }
    opMap.set(who, op)
  }
  const daily = [...dailyMap.values()]
  const weekdayOf = (d: string) => (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7
  const weekday = { prev: [] as number[], cur: [] as number[] }
  for (const key of ['prev', 'cur'] as const) {
    for (let wd = 0; wd < 7; wd++) {
      const list = daily.filter((x) => (key === 'cur' ? inCur(x.d) : inPrev(x.d)) && weekdayOf(x.d) === wd)
      weekday[key].push(list.length ? list.reduce((s, x) => s + x.rev, 0) / list.length : 0)
    }
  }
  const weekends: Array<{ a: string; b: string; cur: boolean; rev: number; checks: number }> = []
  for (const x of daily) {
    if (weekdayOf(x.d) !== 5) continue
    const sun = dailyMap.get(isoDate(Date.parse(`${x.d}T00:00:00Z`) + DAY_MS))
    if (!sun) continue
    weekends.push({ a: x.d, b: sun.d, cur: inCur(x.d), rev: x.rev + sun.rev, checks: x.n + sun.n })
  }
  const operators = [...opMap].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.rCur - a.rCur)

  // ── По товарам ──────────────────────────────────────────────────────────
  type Agg = { qPrev: number; rPrev: number; cPrev: number; qCur: number; rCur: number; cCur: number; qA: number; qB: number }
  const agg = new Map<string, Agg>()
  for (const l of lines) {
    if (!l.it) continue
    const a = agg.get(l.it) || { qPrev: 0, rPrev: 0, cPrev: 0, qCur: 0, rCur: 0, cCur: 0, qA: 0, qB: 0 }
    if (l.cur) {
      a.qCur += l.qty; a.rCur += l.rev; a.cCur += l.cogs
      if (l.d <= half) a.qA += l.qty
      else a.qB += l.qty
    } else { a.qPrev += l.qty; a.rPrev += l.rev; a.cPrev += l.cogs }
    agg.set(l.it, a)
  }
  const row = (id: string): ItemRow => {
    const a = agg.get(id) || { qPrev: 0, rPrev: 0, cPrev: 0, qCur: 0, rCur: 0, cCur: 0, qA: 0, qB: 0 }
    const r = recvCur.get(id)
    return {
      name: nameOf(id), cat: catOf(id), price: priceOf(id), cost: costAt(id, cur.end),
      qPrev: a.qPrev, rPrev: a.rPrev, qCur: a.qCur, rCur: a.rCur, gpPrev: a.rPrev - a.cPrev, gpCur: a.rCur - a.cCur,
      stock: sEnd.get(id) || 0, stockStart: sStart.get(id) || 0, recv: r?.q || 0, recvCost: r?.c || 0, debtCur: debtQty.get(id)?.cur || 0,
      qA: a.qA, qB: a.qB, firstRc: firstRc.get(id) || null, lastRc: lastRc.get(id) || null, dr: a.rCur - a.rPrev,
    }
  }
  const soldPrev = new Set([...agg].filter(([, a]) => a.qPrev > 0).map(([id]) => id))
  const soldCur = new Set([...agg].filter(([, a]) => a.qCur > 0).map(([id]) => id))
  const both = [...soldCur].filter((id) => soldPrev.has(id))
  const onlyCur = [...soldCur].filter((id) => !soldPrev.has(id))
  const onlyPrev = [...soldPrev].filter((id) => !soldCur.has(id))
  // Новинка — товар, который впервые приняли в этом месяце (или карточку завели
  // в нём же и приёмок нет вовсе). Остальное «только в этом месяце» — вернулось.
  const isNewItem = (id: string) => {
    const first = firstRc.get(id)
    if (first) return first >= cur.start
    return String(items.get(id)?.created_at || '').slice(0, 10) >= cur.start
  }
  const newSold = onlyCur.filter(isNewItem)
  const returned = onlyCur.filter((id) => !isNewItem(id))
  const sumOf = (ids: string[], f: (a: Agg) => number) => ids.reduce((s, id) => s + f(agg.get(id)!), 0)
  const assort = {
    both: { n: both.length, prev: sumOf(both, (a) => a.rPrev), cur: sumOf(both, (a) => a.rCur) },
    fresh: { n: newSold.length, cur: sumOf(newSold, (a) => a.rCur), gp: sumOf(newSold, (a) => a.rCur - a.cCur) },
    returned: { n: returned.length, cur: sumOf(returned, (a) => a.rCur) },
    lost: {
      n: onlyPrev.length, prev: sumOf(onlyPrev, (a) => a.rPrev),
      noStock: onlyPrev.filter((id) => !((sStart.get(id) || 0) > 0)).length,
      noStockRev: sumOf(onlyPrev.filter((id) => !((sStart.get(id) || 0) > 0)), (a) => a.rPrev),
    },
    skuStart: sStart.size, skuPeak: peak.skus, skuEnd: sEnd.size,
  }

  const soldRows = [...soldCur].map(row)
  const changedRows = [...new Set([...soldCur, ...soldPrev])].map(row)
  const newReceivedIds = [...recvCur.keys()].filter((id) => (firstRc.get(id) || '') >= cur.start && !soldPrev.has(id))
  const newReceivedRows = newReceivedIds.map(row).sort((a, b) => b.recvCost - a.recvCost)
  const newReceived = {
    n: newReceivedRows.length, cost: newReceivedRows.reduce((s, r) => s + r.recvCost, 0), rev: newReceivedRows.reduce((s, r) => s + r.rCur, 0),
    gp: newReceivedRows.reduce((s, r) => s + r.gpCur, 0), stockCost: newReceivedRows.reduce((s, r) => s + Math.max(r.stock, 0) * r.cost, 0),
    unsold: newReceivedRows.filter((r) => r.qCur === 0).length, rows: newReceivedRows,
  }

  // Что из завоза месяца продалось, а что лежит: «лежит» — меньшее из привезённого и остатка.
  const monthBuyRows = [...recvCur].map(([id, x]) => {
    const r = row(id)
    const out = r.qCur + r.debtCur
    const left = Math.min(x.q, Math.max(r.stock, 0))
    return { name: r.name, cat: r.cat, before: r.stockStart, recv: x.q, recvCost: x.c, sold: r.qCur, debt: r.debtCur, stock: r.stock, leftCost: left * (x.q > 0 && x.c > 0 ? x.c / x.q : r.cost), cover: out > 0 ? r.stock / (out / cur.days) : 999 }
  }).sort((a, b) => b.leftCost - a.leftCost)
  const monthBuy = {
    n: monthBuyRows.length, recvCost: monthBuyRows.reduce((s, r) => s + r.recvCost, 0), leftCost: monthBuyRows.reduce((s, r) => s + r.leftCost, 0),
    zero: monthBuyRows.filter((r) => r.sold + r.debt === 0).length, zeroCost: monthBuyRows.filter((r) => r.sold + r.debt === 0).reduce((s, r) => s + r.leftCost, 0), rows: monthBuyRows,
  }

  // Категории
  type Cat = { cat: string; rPrev: number; rCur: number; gpCur: number; skPrev: number; skCur: number; recv: number; sStart: number; sEnd: number }
  const cats = new Map<string, Cat>()
  const catRow = (name: string) => {
    let c = cats.get(name)
    if (!c) { c = { cat: name, rPrev: 0, rCur: 0, gpCur: 0, skPrev: 0, skCur: 0, recv: 0, sStart: 0, sEnd: 0 }; cats.set(name, c) }
    return c
  }
  for (const [id, a] of agg) {
    const c = catRow(catOf(id))
    c.rPrev += a.rPrev; c.rCur += a.rCur; c.gpCur += a.rCur - a.cCur
    if (a.qPrev > 0) c.skPrev += 1
    if (a.qCur > 0) c.skCur += 1
  }
  for (const [id, x] of recvCur) catRow(catOf(id)).recv += x.c
  for (const [id, q] of sStart) catRow(catOf(id)).sStart += q * costAt(id, cur.start)
  for (const [id, q] of sEnd) catRow(catOf(id)).sEnd += q * costAt(id, cur.end)
  const catRows = [...cats.values()].filter((c) => c.rPrev + c.rCur + c.sEnd >= 3000).sort((a, b) => b.rCur - a.rCur)

  // Залежавшийся товар
  const dead: Array<{ name: string; cat: string; stock: number; cost: number; value: number; saleValue: number; qPrev: number; lastRc: string | null; recv: boolean }> = []
  const slow: Array<{ name: string; cat: string; stock: number; value: number; qCur: number; qPrev: number; coverDays: number; recv: boolean }> = []
  let stockValueEnd = 0
  for (const [id, qty] of sEnd) {
    const r = row(id)
    const value = qty * r.cost
    stockValueEnd += value
    const out = r.qCur + r.debtCur
    if (out === 0) dead.push({ name: r.name, cat: r.cat, stock: qty, cost: r.cost, value, saleValue: qty * r.price, qPrev: r.qPrev, lastRc: r.lastRc, recv: r.recv > 0 })
    else {
      const coverDays = qty / (out / cur.days)
      if (coverDays > 90) slow.push({ name: r.name, cat: r.cat, stock: qty, value, qCur: r.qCur, qPrev: r.qPrev, coverDays, recv: r.recv > 0 })
    }
  }
  dead.sort((a, b) => b.value - a.value)
  slow.sort((a, b) => b.value - a.value)
  const outOfStock = soldRows.filter((r) => !(r.stock > 0)).sort((a, b) => b.rCur - a.rCur)

  // ── Закупочные и розничные цены ─────────────────────────────────────────
  const priceRows: Array<{ name: string; prevDate: string; prev: number; now: number; qty: number; pct: number; impact: number; pricePrev: number | null; priceCur: number | null }> = []
  for (const [id, hist] of costHist) {
    const sup = hist.filter((p) => p.isSupplier)
    const now = sup.filter((p) => inCur(p.d))
    const before = sup.filter((p) => p.d < cur.start)
    if (!now.length || !before.length) continue
    const qty = now.reduce((s, p) => s + p.qty, 0)
    if (!(qty > 0)) continue
    const avg = now.reduce((s, p) => s + p.cost * p.qty, 0) / qty
    const last = before[before.length - 1]
    const a = agg.get(id)
    priceRows.push({
      name: nameOf(id), prevDate: last.d, prev: last.cost, now: avg, qty, pct: ((avg - last.cost) / last.cost) * 100, impact: (avg - last.cost) * qty,
      pricePrev: a && a.qPrev > 0 ? a.rPrev / a.qPrev : null, priceCur: a && a.qCur > 0 ? a.rCur / a.qCur : null,
    })
  }
  const priceUp = priceRows.filter((r) => r.pct > 0.5).sort((a, b) => b.impact - a.impact)
  const priceDown = priceRows.filter((r) => r.pct < -0.5).sort((a, b) => a.impact - b.impact)
  const retail = both.map((id) => {
    const a = agg.get(id)!
    const p0 = a.rPrev / a.qPrev
    const p1 = a.rCur / a.qCur
    return { name: nameOf(id), p0, p1, pct: p0 > 0 ? ((p1 - p0) / p0) * 100 : 0, qCur: a.qCur, impact: (p1 - p0) * a.qCur }
  }).filter((r) => Math.abs(r.pct) > 1)
  const prices = {
    n: priceRows.length, same: priceRows.length - priceUp.length - priceDown.length,
    base: priceRows.reduce((s, r) => s + r.prev * r.qty, 0), now: priceRows.reduce((s, r) => s + r.now * r.qty, 0),
    up: priceUp, down: priceDown, upImpact: priceUp.reduce((s, r) => s + r.impact, 0), downImpact: priceDown.reduce((s, r) => s + r.impact, 0),
    retailBoth: both.length, retailUp: retail.filter((r) => r.pct > 0).sort((a, b) => b.impact - a.impact), retailDown: retail.filter((r) => r.pct < 0).length,
    retailUpImpact: retail.filter((r) => r.pct > 0).reduce((s, r) => s + r.impact, 0),
    squeezed: priceUp.filter((r) => r.pricePrev && r.priceCur && r.priceCur <= r.pricePrev * 1.005).length,
  }

  return {
    month: raw.month, prevMonth, storeName: raw.storeName, generatedAt: raw.generatedAt,
    bounds: { cur, prev },
    cur: curSum, prev: prevSum,
    daily, weekday, hours, weekends, operators,
    receipts, suppliers,
    stockDaily, peak, stockValueEnd,
    assort,
    lostItems: onlyPrev.map(row).sort((a, b) => b.rPrev - a.rPrev).slice(0, 40),
    newReceived, monthBuy,
    cats: catRows,
    topProfit: [...soldRows].sort((a, b) => b.gpCur - a.gpCur).slice(0, 30),
    risers: [...changedRows].sort((a, b) => b.dr - a.dr).slice(0, 25),
    fallers: [...changedRows].sort((a, b) => a.dr - b.dr).slice(0, 25),
    dead, slow,
    deadValue: dead.reduce((s, r) => s + r.value, 0), slowValue: slow.reduce((s, r) => s + r.value, 0),
    outOfStock: outOfStock.slice(0, 30), outOfStockN: outOfStock.length,
    debtsWho: [...debtWho].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.cur - a.cur).slice(0, 20),
    prices,
  }
}
