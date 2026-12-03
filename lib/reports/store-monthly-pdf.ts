// ─────────────────────────────────────────────────────────────────────────────
// Месячный разбор магазина — вёрстка PDF (альбомный A4, стиль ORDA CONTROL).
//
// Чистая функция: отчёт из lib/domain/store-monthly-report.ts → HTML. Каждая
// страница отвечает на один вопрос; в конце — тот же разбор простыми словами.
// Цвет изменения ставится по смыслу показателя (рост закупа не «зелёный»).
// ─────────────────────────────────────────────────────────────────────────────

import { MONTHS_GEN, MONTHS_NOM, MONTHS_PREP, MONTHS_SHORT, type StockPoint, type StoreMonthlyReport } from '../domain/store-monthly-report'

export const PDF_OPTIONS = {
  format: 'A4',
  landscape: true,
  printBackground: true,
  preferCSSPageSize: true,
  margin: { top: '0', right: '0', bottom: '0', left: '0' },
} as const

/** Строк таблицы на страницу: полная страница и страница с плитками сверху. */
const ROWS_FULL = 23
const ROWS_WITH_TILES = 19

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)
const group = (v: number, digits = 0) =>
  new Intl.NumberFormat('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v).replace(/ | /g, ' ')
const num = (v: number, digits = 0) => group(Number.isFinite(v) ? v : 0, digits)
const m = (v: number, sfx = ' ₸') => num(Math.round(v || 0)) + sfx
const sign = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '')
const sg = (v: number, sfx = ' ₸') => sign(Math.round(v)) + m(Math.abs(v), sfx)
const pct = (a: number, b: number) => (a ? ((b - a) / a) * 100 : 0)
const pcs = (a: number, b: number) => (a ? sign(pct(a, b)) + num(Math.abs(pct(a, b)), 1) + '%' : '—')
/** good_up: true — рост хорошо, false — рост плохо, null — без оценки. */
const tone = (a: number, b: number, goodUp: boolean | null = true) =>
  goodUp === null || !a || Math.abs(pct(a, b)) < 0.05 ? 'flat' : b > a === goodUp ? 'good' : 'bad'
const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`
const dmy = (d: string) => `${dm(d)}.${d.slice(0, 4)}`
const WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс']
const WD_FULL = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье']
const weekdayOf = (d: string) => (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7
const cut = (s: string | null | undefined, n = 46) => {
  const v = s || '—'
  return esc(v.length <= n ? v : v.slice(0, n - 1) + '…')
}
/** Сумма словами для страницы «простыми словами»: «187 тысяч», «4,29 млн». */
const tk = (v: number) => {
  const a = Math.abs(v)
  return a >= 1e6 ? num(a / 1e6, 2) + ' млн' : a >= 1000 ? num(Math.round(a / 1000)) + ' тысяч' : num(Math.round(a)) + ' ₸'
}
const chunks = <T,>(list: T[], size: number): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out.length ? out : [[]]
}
/** Первая страница короче (над таблицей плитки), остальные полные. */
const pagesOf = <T,>(list: T[]) => [list.slice(0, ROWS_WITH_TILES), ...(list.length > ROWS_WITH_TILES ? chunks(list.slice(ROWS_WITH_TILES), ROWS_FULL) : [])]

type Cell = string | number
type Row = Cell[] | { cls?: string; c?: Cell[]; span?: string }

function table(heads: string[], rows: Row[], opts: { al?: string[]; w?: string[]; cls?: string } = {}) {
  const al = opts.al || ['l', ...heads.slice(1).map(() => 'r')]
  const cols = opts.w ? opts.w.map((x) => `<col style="width:${x}">`).join('') : ''
  const head = heads.map((h, i) => `<th class="${al[i]}">${h}</th>`).join('')
  const body = rows
    .map((r) => {
      if (Array.isArray(r)) return `<tr>${r.map((x, i) => `<td class="${al[i]}">${x}</td>`).join('')}</tr>`
      if (r.span !== undefined) return `<tr class="${r.cls || ''}"><td colspan="${heads.length}">${r.span}</td></tr>`
      return `<tr class="${r.cls || ''}">${(r.c || []).map((x, i) => `<td class="${al[i]}">${x}</td>`).join('')}</tr>`
    })
    .join('')
  return `<table class="t ${opts.cls || 'c'}"><colgroup>${cols}</colgroup><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
}
const card = (title: string, body: string, note = '', cls = '') => `<div class="card ${cls}"><div class="ch"><span>${title}</span><em>${note}</em></div>${body}</div>`
const tile = (label: string, value: Cell, sub: string, cls = '') => `<div class="tile ${cls}"><div class="tl">${label}</div><div class="tv">${value}</div><div class="ts">${sub}</div></div>`
const tiles = (...t: string[]) => `<div class="tiles">${t.join('')}</div>`
const bar = (v: number, max: number, color: string) => `<div class="bar"><i style="width:${Math.max(0, Math.min(100, max ? (v / max) * 100 : 0)).toFixed(1)}%;background:${color}"></i></div>`
const ul = (...li: string[]) => `<ul class="kl">${li.filter(Boolean).map((x) => `<li>${x}</li>`).join('')}</ul>`
const para = (...ps: string[]) => ps.filter(Boolean).map((x) => `<p class="pp">${x}</p>`).join('')
const span = (cls: string, text: string) => `<span class="${cls}">${text}</span>`

const GREY = '#94A3B8'
const BLUE = '#2563EB'
const AMBER = '#F59E0B'

export function renderStoreMonthlyHTML(D: StoreMonthlyReport, opts: { fontCss?: string } = {}) {
  const c = D.cur
  const p = D.prev
  const curIdx = D.bounds.cur.m - 1
  const prevIdx = D.bounds.prev.m - 1
  const year = D.bounds.cur.y
  const CUR = MONTHS_NOM[curIdx]
  const PREV = MONTHS_NOM[prevIdx]
  const inCur = MONTHS_PREP[curIdx]
  const inPrev = MONTHS_PREP[prevIdx]
  const cs = MONTHS_SHORT[curIdx]
  const ps = MONTHS_SHORT[prevIdx]
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  const stot = (s: StockPoint) => s.wh.cost + s.sh.cost
  const stots = (s: StockPoint) => s.wh.sale + s.sh.sale
  const sStart = c.stockStart
  const sEnd = c.stockEnd
  const peak = D.peak
  const endLabel = dm(D.bounds.cur.next)
  const startLabel = dm(D.bounds.cur.start)
  const was = (a: number, b: number, goodUp: boolean | null = true, sfx = ' ₸') => `${span(tone(a, b, goodUp), pcs(a, b))} · в ${inPrev} ${m(a, sfx)}`
  const dRev = c.revenue - p.revenue
  const A = D.assort
  const NR = D.newReceived
  const MB = D.monthBuy
  const PR = D.prices
  const slowAll = D.deadValue + D.slowValue
  const curWeekends = D.weekends.filter((w) => w.cur)
  const prevWeekends = D.weekends.filter((w) => !w.cur)
  const bestWeekend = curWeekends.reduce<(typeof curWeekends)[number] | null>((best, w) => (!best || w.rev > best.rev ? w : best), null)
  const prevWeekendAvg = prevWeekends.length ? prevWeekends.reduce((s, w) => s + w.rev, 0) / prevWeekends.length : 0
  const curDaily = D.daily.filter((x) => x.d >= D.bounds.cur.start)
  const firstHalf = curDaily.filter((x) => x.d <= `${D.month}-15`)
  const secondHalf = curDaily.filter((x) => x.d > `${D.month}-15`)
  const avgOf = (list: typeof curDaily) => (list.length ? list.reduce((s, x) => s + x.rev, 0) / list.length : 0)

  const pages: Array<{ section: string; title: string; answer: string; body: string }> = []
  const page = (section: string, title: string, answer: string, body: string) => pages.push({ section, title, answer, body })

  // ── 1. Обзор ──────────────────────────────────────────────────────────────
  const stockVerdict = pct(stot(sStart), stot(sEnd)) > 3 ? 'вырос' : pct(stot(sStart), stot(sEnd)) < -3 ? 'снизился' : 'почти не изменился'
  const concl = ul(
    `<b>Выручка:</b> ${m(p.revenue)} → ${m(c.revenue)} (${pcs(p.revenue, c.revenue)}). В пересчёте на день — ${m(p.perDay)} → ${m(c.perDay)} (${pcs(p.perDay, c.perDay)}).`,
    `<b>Покупатели и чек:</b> чеков в день ${num(p.checksDay)} → ${num(c.checksDay)} (${pcs(p.checksDay, c.checksDay)}), средний чек ${m(p.avgCheck)} → ${m(c.avgCheck)} (${pcs(p.avgCheck, c.avgCheck)}).`,
    `<b>Завезли товара на ${m(c.inflow)}</b> по закупочным ценам (в ${inPrev} ${m(p.inflow)}). Из завоза месяца на ${endLabel} ещё лежит около ${m(MB.leftCost)}${MB.recvCost ? ` (${num((MB.leftCost / MB.recvCost) * 100)}%)` : ''}.`,
    `<b>Запас ${stockVerdict}:</b> ${m(stot(sStart))} на ${startLabel} → ${m(stot(sEnd))} на ${endLabel}. Пик — ${dm(peak.d)}: ${m(stot(peak))}.`,
    `<b>Новые товары (${A.fresh.n} поз.) принесли ${m(A.fresh.cur)}</b>${c.revenue ? ` — ${num((A.fresh.cur / c.revenue) * 100, 1)}% выручки` : ''}. При этом ${A.lost.n} позиций из прошлого месяца не продавались вовсе — минус ${m(A.lost.prev)}.`,
    `<b>Не двигается:</b> ${D.dead.length} позиций на ${m(D.deadValue)} без единой продажи и ${D.slow.length} позиций на ${m(D.slowValue)} с запасом больше чем на 90 дней.`,
  )
  const maxBar = Math.max(p.revenue, c.revenue, p.inflow, c.inflow, 1)
  const maxStock = Math.max(stot(sStart), stot(peak), stot(sEnd), 1)
  const side = [
    [`Выручка · ${PREV}`, p.revenue, maxBar, GREY], [`Выручка · ${CUR}`, c.revenue, maxBar, BLUE],
    [`Завоз · ${PREV}`, p.inflow, maxBar, GREY], [`Завоз · ${CUR}`, c.inflow, maxBar, AMBER],
    [`Запас · ${startLabel}`, stot(sStart), maxStock, GREY], [`Запас · пик ${dm(peak.d)}`, stot(peak), maxStock, AMBER], [`Запас · ${endLabel}`, stot(sEnd), maxStock, BLUE],
  ].map(([l, v, mx, col]) => `<div class="hb"><span>${l}</span>${bar(v as number, mx as number, col as string)}<b>${m(v as number)}</b></div>`).join('')
  const qa = `<div class="qa">
<div><q>Товара стало больше — выручка стала больше?</q><p>Запас за месяц в пике вырос на ${num(Math.abs(pct(stot(sStart), stot(peak))), 1)}%, выручка в день изменилась на ${pcs(p.perDay, c.perDay)}.</p></div>
<div><q>Сколько у нас остатков?</q><p>На ${endLabel} — ${m(stot(sEnd))} в закупочных ценах (${m(stots(sEnd))} в розничных): витрина ${m(sEnd.sh.cost)}, склад ${m(sEnd.wh.cost)}, ${sEnd.skus} позиций.</p></div>
<div><q>На какую сумму закуп?</q><p>По накладным поставщиков — ${m(c.purchase.total)} (${c.purchase.n} накладных). Без накладной оприходовано ${m(c.posting.total)}, остаток введён вручную на ${m(c.manual)}.</p></div></div>`
  page('Обзор', `Магазин ${esc(D.storeName)} — ${CUR} ${year} против ${MONTHS_GEN[prevIdx]}`, 'Главное на одной странице',
    tiles(
      tile(`Выручка за ${CUR}`, m(c.revenue), was(p.revenue, c.revenue)),
      tile('Валовая прибыль', m(c.gp), `маржа ${num(c.margin, 1)}% · ${was(p.gp, c.gp)}`, 'hl'),
      tile('Завезли товара', m(c.inflow), was(p.inflow, c.inflow, null)),
      tile(`Товара на ${endLabel}`, m(stot(sEnd)), `на ${startLabel} — ${m(stot(sStart))} · пик ${dm(peak.d)} — ${m(stot(peak))}`),
    ) + `<div class="g2"><div>${card('Ключевые выводы', concl)}</div><div>${card(`${cap(PREV)} и ${CUR} рядом`, side, 'завоз и запас — в закупочных ценах')}${card('Короткие ответы', qa)}</div></div>`)

  // ── 2. Сводка ─────────────────────────────────────────────────────────────
  const R = (label: string, a: number, b: number, goodUp: boolean | null = true, f: (v: number) => string = m): Row =>
    [label, f(a), f(b), sign(b - a) + f(Math.abs(b - a)), span(tone(a, b, goodUp), pcs(a, b))]
  const G = (t: string): Row => ({ cls: 'grp', span: t })
  const n0 = (v: number) => num(v)
  const n1 = (v: number) => num(v, 1)
  const n2 = (v: number) => num(v, 2)
  const H = ['Показатель', cap(PREV), cap(CUR), 'Разница', 'Изм.']
  const W = ['40%', '16%', '16%', '16%', '12%']
  page('Сводка', `Все показатели: ${PREV} и ${CUR}`, 'Что изменилось по каждой строке',
    `<div class="g2 even">${card('Продажи', table(H, [
      G('Продажи'), R('Выручка', p.revenue, c.revenue), R('Дней в месяце', p.days, c.days, null, n0), R('Выручка в день', p.perDay, c.perDay),
      R('Чеков', p.checks, c.checks, true, n0), R('Чеков в день', p.checksDay, c.checksDay, true, n1), R('Средний чек', p.avgCheck, c.avgCheck), R('Товаров в чеке', p.itemsPerCheck, c.itemsPerCheck, true, n2),
      R('Продано штук', p.qty, c.qty, true, n0), R('Позиций продавалось', p.skusSold, c.skusSold, true, n0),
      G('Из чего выручка'), R('Товары из каталога', p.revProduct, c.revProduct), R('Вручную, без карточки товара', p.revUniversal, c.revUniversal), R('Услуги', p.revService, c.revService),
      R('Наличными', p.cash, c.cash), R('Безналичными', p.cashless, c.cashless), R('Дневная смена', p.revDay, c.revDay), R('Ночная смена', p.revNight, c.revNight), R('Возвраты покупателям', p.returns, c.returns, false),
    ], { w: W }))}${card('Прибыль, завоз, запас', table(H, [
      G('Прибыль с товаров каталога'), R('Себестоимость проданного', p.cogs, c.cogs, null), R('Валовая прибыль', p.gp, c.gp), R('Маржа, %', p.margin, c.margin, true, n1),
      G('Завоз товара (закупочные цены)'), R('По накладным поставщиков', p.purchase.total, c.purchase.total, null), R('Оприходовано без накладной', p.posting.total, c.posting.total, null), R('Остаток введён вручную', p.manual, c.manual, null), R('Итого завезли', p.inflow, c.inflow, null),
      R('Накладных', p.purchase.n, c.purchase.n, null, n0), R('Позиций в накладных', p.purchase.skus, c.purchase.skus, null, n0),
      G('Запас товара (закупочные цены)'), R('На начало месяца', stot(p.stockStart), stot(c.stockStart), null), R('На конец месяца', stot(p.stockEnd), stot(c.stockEnd), null), R('Средний за месяц', p.stockAvg, c.stockAvg, null), R('На сколько дней продаж хватает запаса', p.turnDays, c.turnDays, false, n0),
      G('Прочее'), R('Отпущено в долг (розничные цены)', p.debtTotal, c.debtTotal, false), R('Списано', p.writeoff, c.writeoff, false),
    ], { w: W }))}</div>`)

  // ── 3. Выручка по дням ────────────────────────────────────────────────────
  const dailyChart = () => {
    const Wd = 1000, Hh = 235, X0 = 42
    const maxV = Math.max(...D.daily.map((x) => x.rev), 1)
    const bw = (Wd - X0) / Math.max(1, D.daily.length)
    const step = maxV > 400_000 ? 200_000 : maxV > 150_000 ? 50_000 : maxV > 60_000 ? 20_000 : 10_000
    let s = `<svg viewBox="0 0 ${Wd} ${Hh + 34}" class="svg">`
    for (let g = step; g < maxV; g += step) {
      const y = Hh - (g / maxV) * Hh
      s += `<line x1="${X0}" x2="${Wd}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#E2E8F0"/><text x="2" y="${(y + 3).toFixed(1)}" class="ax">${num(g / 1000)} тыс</text>`
    }
    D.daily.forEach((x, i) => {
      const h = (x.rev / maxV) * Hh
      const isCur = x.d >= D.bounds.cur.start
      s += `<rect x="${(X0 + i * bw + 1.5).toFixed(1)}" y="${(Hh - h).toFixed(1)}" width="${(bw - 3).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${isCur ? BLUE : GREY}"/>`
      s += `<text x="${(X0 + i * bw + bw / 2).toFixed(1)}" y="${Hh + 12}" class="ax ${weekdayOf(x.d) >= 5 ? 'we' : ''}" text-anchor="middle">${x.d.slice(8)}</text>`
    })
    s += `<text x="${(X0 + bw * (p.days / 2)).toFixed(0)}" y="${Hh + 29}" class="axb" text-anchor="middle">${PREV.toUpperCase()}</text><text x="${(X0 + bw * (p.days + c.days / 2)).toFixed(0)}" y="${Hh + 29}" class="axb" text-anchor="middle">${CUR.toUpperCase()}</text>`
    return s + '</svg>'
  }
  // Полные недели пн–вс
  const weeks: Row[] = []
  for (let i = 0; i < D.daily.length; i++) {
    if (weekdayOf(D.daily[i].d) !== 0) continue
    const wk = D.daily.slice(i, i + 7)
    if (wk.length < 7) break
    const rev = wk.reduce((s, x) => s + x.rev, 0)
    const n = wk.reduce((s, x) => s + x.n, 0)
    weeks.push([`${dm(wk[0].d)} – ${dm(wk[6].d)}`, n, m(rev), m(rev / 7), n ? m(rev / n) : '—'])
  }
  const dayRows = (list: typeof D.daily): Row[] => list.map((x) => [dmy(x.d), WD[weekdayOf(x.d)], x.n, m(x.rev)])
  const sortedDays = [...D.daily].sort((a, b) => b.rev - a.rev)
  page('Выручка по дням', 'Как шла выручка день за днём', `Серые столбцы — ${PREV}, синие — ${CUR}. Выходные подписаны жирным`,
    card('Выручка по дням', dailyChart()) + `<div class="g3">${card('Полные недели (пн–вс)', table(['Неделя', 'Чеков', 'Выручка', 'В день', 'Ср. чек'], weeks.slice(-9), { w: ['27%', '13%', '24%', '20%', '16%'] }))}${card('Лучшие дни', table(['Дата', 'День', 'Чеков', 'Выручка'], dayRows(sortedDays.slice(0, 8)), { al: ['l', 'l', 'r', 'r'] }))}${card('Слабые дни', table(['Дата', 'День', 'Чеков', 'Выручка'], dayRows(sortedDays.slice(-8).reverse()), { al: ['l', 'l', 'r', 'r'] }))}</div>`)

  // ── 4. Когда покупают ─────────────────────────────────────────────────────
  const hoursChart = () => {
    const Wd = 1000, Hh = 150
    const a = D.hours.prev.map((v) => v / p.days)
    const b = D.hours.cur.map((v) => v / c.days)
    const order = [...Array.from({ length: 16 }, (_, i) => i + 8), ...Array.from({ length: 8 }, (_, i) => i)]
    const maxV = Math.max(...a, ...b, 1)
    const bw = Wd / 24
    let s = `<svg viewBox="0 0 ${Wd} ${Hh + 20}" class="svg">`
    order.forEach((h, i) => {
      ;[[a[h], GREY], [b[h], BLUE]].forEach(([v, col], j) => {
        const hh = ((v as number) / maxV) * Hh
        s += `<rect x="${(i * bw + 4 + j * (bw / 2 - 3)).toFixed(1)}" y="${(Hh - hh).toFixed(1)}" width="${(bw / 2 - 5).toFixed(1)}" height="${hh.toFixed(1)}" rx="2" fill="${col}"/>`
      })
      s += `<text x="${(i * bw + bw / 2).toFixed(1)}" y="${Hh + 14}" class="ax" text-anchor="middle">${String(h).padStart(2, '0')}:00</text>`
    })
    return s + '</svg>'
  }
  const perDayTone = (a: number, b: number) => span(tone(a / p.days, b / c.days), pcs(a / p.days, b / c.days))
  const maxWeekend = Math.max(...D.weekends.map((w) => w.rev), 1)
  const weekendBars = D.weekends.map((w) => `<div class="hb"><span>${dm(w.a)}–${dm(w.b)}</span>${bar(w.rev, maxWeekend, w.cur ? BLUE : GREY)}<b>${m(w.rev)} · ${w.checks} чек.</b></div>`).join('')
  page('Когда покупают', 'Когда и через кого шли продажи', 'Часы, дни недели, выходные, смены и кассиры',
    card('Средняя выручка за час суток', hoursChart(), `серый — ${PREV}, синий — ${CUR}`) +
    `<div class="g3 e">${card('По дням недели, в среднем за день', table(['День', cap(PREV), cap(CUR), 'Изм.'], WD_FULL.map((name, i) => [name, m(D.weekday.prev[i]), m(D.weekday.cur[i]), span(tone(D.weekday.prev[i], D.weekday.cur[i]), pcs(D.weekday.prev[i], D.weekday.cur[i]))]), { w: ['30%', '24%', '24%', '22%'] }))}<div>${card('Выходные (сб+вс)', weekendBars)}${card('Смены и оплата', table(['', cap(PREV), cap(CUR), 'В день'], [
      ['Дневная смена', m(p.revDay), m(c.revDay), perDayTone(p.revDay, c.revDay)], ['Ночная смена', m(p.revNight), m(c.revNight), perDayTone(p.revNight, c.revNight)],
      ['Наличные', m(p.cash), m(c.cash), perDayTone(p.cash, c.cash)], ['Безналичные', m(p.cashless), m(c.cashless), perDayTone(p.cashless, c.cashless)],
    ], { w: ['30%', '25%', '25%', '20%'] }))}</div>${card('Кассиры', table(['Кассир', cap(PREV), `Чеков ${cs}`, cap(CUR), 'Ср. чек'], D.operators.filter((x) => x.rCur + x.rPrev > 0).slice(0, 12).map((x) => [cut(x.name, 22), x.rPrev ? m(x.rPrev) : '—', num(x.nCur), x.rCur ? m(x.rCur) : '—', x.nCur ? m(x.rCur / x.nCur) : '—']), { w: ['22%', '24%', '12%', '24%', '18%'] }))}</div>`)

  // ── 5. Закуп ──────────────────────────────────────────────────────────────
  const supplierRows: Row[] = D.suppliers.slice(0, 16).map((s) => [cut(s.name, 40), s.nPrev || '—', s.prev ? m(s.prev) : '—', s.nCur || '—', s.cur ? m(s.cur) : '—', sg(s.cur - s.prev)])
  supplierRows.push({ cls: 'tot', c: ['Итого', p.purchase.n + p.posting.n, m(p.purchase.total + p.posting.total), c.purchase.n + c.posting.n, m(c.purchase.total + c.posting.total), sg(c.purchase.total + c.posting.total - p.purchase.total - p.posting.total)] })
  const curReceipts = D.receipts.filter((r) => r.cur && r.status === 'posted')
  const firstHalfBuy = curReceipts.filter((r) => r.d <= `${D.month}-15`).reduce((s, r) => s + r.total, 0)
  const buyText = ul(
    `По накладным поставщиков в ${inCur} принято товара на <b>${m(c.purchase.total)}</b> — ${sg(c.purchase.total - p.purchase.total)} к прошлому месяцу (${pcs(p.purchase.total, c.purchase.total)}).`,
    c.posting.total > 0 ? `Ещё <b>${m(c.posting.total)}</b> оприходовано без накладной и без поставщика (${c.posting.lines} позиций). Чем оплачен этот товар, по накладным не видно — стоит проверить.` : 'Оприходований без накладной в этом месяце не было.',
    c.manual ? `Остаток, введённый вручную без приёмки (обычно готовая еда), — <b>${m(c.manual)}</b>.` : '',
    `В первой половине месяца принято на ${m(firstHalfBuy)}, во второй — на ${m(c.purchase.total + c.posting.total - firstHalfBuy)}.`,
    c.cancelled ? `Отменено приёмок на ${m(c.cancelled)} — в итоги они не входят.` : '',
  )
  page('Закуп', 'На какую сумму закупили товар', 'Поставщики, оприходования и итог завоза',
    tiles(
      tile('По накладным поставщиков', m(c.purchase.total), was(p.purchase.total, c.purchase.total, null)),
      tile('Оприходовано без накладной', m(c.posting.total), `в ${inPrev} — ${m(p.posting.total)}`),
      tile('Остаток введён вручную', m(c.manual), `в ${inPrev} — ${m(p.manual)}`),
      tile('Итого завезли', m(c.inflow), was(p.inflow, c.inflow, null), 'hl'),
    ) + `<div class="g2">${card('Поставщики', table(['Поставщик', `Накл. ${ps}`, cap(PREV), `Накл. ${cs}`, cap(CUR), 'Разница'], supplierRows, { w: ['36%', '9%', '15%', '9%', '15%', '16%'] }), 'принято, закупочные цены')}${card('Что это значит', buyText)}</div>`)

  // ── 6. Закупочные цены ────────────────────────────────────────────────────
  const priceText = ul(
    PR.n
      ? `Из ${PR.n} товаров, которые привозили и раньше, у ${PR.same} цена та же, у ${PR.up.length} выросла, у ${PR.down.length} снизилась.`
      : 'В этом месяце нет товаров, которые привозили и раньше, — сравнивать закупочные цены не с чем.',
    PR.n ? `Подорожавшие обошлись на <b>${m(PR.upImpact)}</b> дороже, подешевевшие — на <b>${m(-PR.downImpact)}</b> дешевле. Тот же товар по старым ценам стоил бы ${m(PR.base)}, по новым — ${m(PR.now)} (${sg(PR.now - PR.base)}).` : '',
    PR.up.length ? `Сильнее всего подорожали: ${PR.up.slice(0, 3).map((r) => `${esc(r.name)} (+${num(r.pct, 1)}%)`).join(', ')}.` : '',
    `Розничную цену подняли на ${PR.retailUp.length} товарах из ${PR.retailBoth}, продававшихся оба месяца, — это дало около ${m(PR.retailUpImpact)} выручки. Снизили на ${PR.retailDown}.`,
    PR.squeezed ? `У ${PR.squeezed} товаров закуп вырос, а цена на полке осталась прежней — на них наценка стала меньше.` : '',
  )
  page('Закупочные цены', 'Выросли ли закупочные цены', `Накладные за ${CUR} против прошлого завоза того же товара`,
    tiles(
      tile('Товаров привозили повторно', PR.n, 'есть с чем сравнить цену'),
      tile('Цена не изменилась', PR.same, PR.n ? `${num((PR.same / PR.n) * 100)}% товаров` : '—'),
      tile('Подорожали', PR.up.length, `переплата ${m(PR.upImpact)}`),
      tile('Подешевели', PR.down.length, `экономия ${m(-PR.downImpact)}`, 'hl'),
    ) + `<div class="g2 even">${card('Что это значит', priceText)}${card('Где подняли цену на полке', table(['Товар', `Цена ${ps}`, `Цена ${cs}`, 'Изм.', `Шт в ${cs}`], PR.retailUp.slice(0, 10).map((r) => [cut(r.name, 44), m(r.p0), m(r.p1), span('good', `+${num(r.pct, 1)}%`), num(r.qCur)]), { w: ['48%', '14%', '14%', '12%', '12%'] }), 'средняя цена продажи по чекам')}</div>`)
  if (PR.up.length || PR.down.length) {
    const priceRow = (r: (typeof PR.up)[number]): Row => [cut(r.name, 34), `${dm(r.prevDate)}.${r.prevDate.slice(2, 4)}`, m(r.prev), m(r.now), span(r.pct > 0 ? 'bad' : 'good', sign(r.pct) + num(Math.abs(r.pct), 1) + '%'), num(r.qty), sg(r.impact)]
    const PH = ['Товар', 'Прошлый завоз', 'Было', 'Стало', 'Изм.', 'Шт', 'На весь завоз']
    const PW = ['31%', '12%', '10%', '10%', '13%', '9%', '15%']
    page('Закупочные цены', 'Какие товары подорожали и подешевели в закупе', 'Цена за штуку против прошлого завоза и сколько это стоило на весь объём',
      `<div class="g2 even">${card('Подорожали', table(PH, PR.up.slice(0, ROWS_FULL).map(priceRow), { w: PW }), 'по убыванию переплаты')}${card('Подешевели', table(PH, PR.down.slice(0, ROWS_FULL).map(priceRow), { w: PW }), 'по убыванию экономии')}</div>`)
  }

  // ── 7. Приёмки ────────────────────────────────────────────────────────────
  for (const [isCur, label] of [[true, CUR], [false, PREV]] as const) {
    const list = D.receipts.filter((r) => r.cur === isCur)
    const rows: Row[] = list.map((r) => ({
      cls: r.status === 'cancelled' ? 'muted' : '',
      c: [dmy(r.d), cut(r.supplier, 44), esc(r.inv || '—'), r.loc, r.n, num(r.qty), m(r.total), r.status === 'cancelled' ? 'отменена' : r.posting ? 'без накладной' : 'принята'],
    }))
    const total = list.filter((r) => r.status === 'posted').reduce((s, r) => s + r.total, 0)
    const parts = chunks(rows, ROWS_FULL)
    parts.forEach((part, k) => {
      const body = k === parts.length - 1 ? [...part, { cls: 'tot', c: ['Итого принято', '', '', '', '', '', m(total), ''] } as Row] : part
      page('Приёмки', `Все приёмки за ${label}${parts.length > 1 ? ` · ${k + 1}/${parts.length}` : ''}`, 'Каждая накладная: когда, от кого, куда и на сколько',
        card(`Реестр приёмок · ${label}`, table(['Дата', 'Поставщик', '№ накладной', 'Куда', 'Позиций', 'Штук', 'Сумма', 'Статус'], body, { al: ['l', 'l', 'l', 'l', 'r', 'r', 'r', 'l'], w: ['9%', '31%', '15%', '8%', '8%', '8%', '11%', '10%'] }), 'отменённые в итог не входят'))
    })
  }
  const receiptLines: Row[] = []
  for (const r of curReceipts) {
    receiptLines.push({ cls: 'grp', span: `${dmy(r.d)} · ${esc(r.supplier)} · ${r.loc.toLowerCase()} · № ${esc(r.inv || '—')} · <b>${m(r.total)}</b>` })
    for (const i of [...r.items].sort((a, b) => b.total - a.total)) {
      const margin = i.price && i.cost ? ((i.price - i.cost) / i.price) * 100 : null
      receiptLines.push([cut(i.name, 62), esc(i.cat), num(i.qty), i.bonus ? 'бонус' : m(i.cost), m(i.total), i.price ? m(i.price) : '—', margin === null ? '—' : num(margin) + '%'])
    }
  }
  const lineParts = chunks(receiptLines, ROWS_FULL)
  lineParts.forEach((part, k) =>
    page('Приёмки', `Что именно привезли в ${inCur} · ${k + 1}/${lineParts.length}`, 'Каждая позиция каждой накладной: количество, закупочная цена, сумма и наценка',
      card('Состав приёмок', table(['Товар', 'Категория', 'Кол-во', 'Закуп за шт', 'Сумма закупа', 'Цена продажи', 'Маржа'], part, { al: ['l', 'l', 'r', 'r', 'r', 'r', 'r'], w: ['42%', '14%', '8%', '10%', '11%', '9%', '6%'] }), 'накладные и оприходования')))

  // ── 8. Остатки в моменте ──────────────────────────────────────────────────
  const stockChart = () => {
    const Wd = 1000, Hh = 215, X0 = 42
    const maxV = Math.max(...D.stockDaily.map(stot), 1) * 1.1
    const bw = (Wd - X0) / Math.max(1, D.stockDaily.length)
    const step = maxV > 4e6 ? 1e6 : maxV > 1.5e6 ? 5e5 : maxV > 4e5 ? 1e5 : 5e4
    const marks = new Set([D.bounds.prev.start, D.bounds.cur.start, peak.d, D.bounds.cur.next])
    let s = `<svg viewBox="0 0 ${Wd} ${Hh + 34}" class="svg">`
    for (let g = step; g < maxV; g += step) {
      const y = Hh - (g / maxV) * Hh
      s += `<line x1="${X0}" x2="${Wd}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#E2E8F0"/><text x="2" y="${(y + 3).toFixed(1)}" class="ax">${num(g / 1e6, g % 1e6 ? 1 : 0)} млн</text>`
    }
    D.stockDaily.forEach((x, i) => {
      const h1 = (x.sh.cost / maxV) * Hh
      const h2 = (x.wh.cost / maxV) * Hh
      const cx = X0 + i * bw
      s += `<rect x="${(cx + 1.5).toFixed(1)}" y="${(Hh - h1).toFixed(1)}" width="${(bw - 3).toFixed(1)}" height="${h1.toFixed(1)}" fill="${BLUE}"/><rect x="${(cx + 1.5).toFixed(1)}" y="${(Hh - h1 - h2).toFixed(1)}" width="${(bw - 3).toFixed(1)}" height="${h2.toFixed(1)}" fill="#93C5FD"/>`
      if (marks.has(x.d)) s += `<text x="${Math.min(Math.max(cx + bw / 2, 60), Wd - 40).toFixed(1)}" y="${(Hh - h1 - h2 - 5).toFixed(1)}" class="axv" text-anchor="middle">${num(stot(x) / 1e6, 2)} млн</text>`
      s += `<text x="${(cx + bw / 2).toFixed(1)}" y="${Hh + 12}" class="ax" text-anchor="middle">${x.d.slice(8)}</text>`
    })
    s += `<text x="${(X0 + bw * (p.days / 2)).toFixed(0)}" y="${Hh + 29}" class="axb" text-anchor="middle">${PREV.toUpperCase()}</text><text x="${(X0 + bw * (p.days + c.days / 2)).toFixed(0)}" y="${Hh + 29}" class="axb" text-anchor="middle">${CUR.toUpperCase()}</text>`
    return s + '</svg>'
  }
  const keyDates: Array<[string, StockPoint]> = [[dmy(D.bounds.prev.start), p.stockStart], [dmy(D.bounds.cur.start), sStart], [`${dmy(peak.d)}, пик`, peak], [dmy(D.bounds.cur.next), sEnd]]
  const other = stot(sEnd) - (stot(sStart) + c.purchase.total + c.posting.total + c.manual - c.cogs - c.debtCost - c.writeoff)
  page('Остатки в моменте', 'Сколько товара было на витрине и на складе', 'Запас на утро каждого дня в закупочных ценах: тёмный — витрина, светлый — склад',
    card('Запас товара по дням', stockChart(), 'закупочные цены') + `<div class="g2 w64">${card('Ключевые даты', table(['На утро', 'Витрина', 'Склад', 'Всего по закупу', 'Всего по рознице', 'Штук', 'Позиций'], keyDates.map(([l, x]) => [l, m(x.sh.cost), m(x.wh.cost), `<b>${m(stot(x))}</b>`, m(stots(x)), num(x.sh.qty + x.wh.qty), x.skus]), { w: ['24%', '14%', '14%', '16%', '16%', '8%', '8%'] }))}${card(`Куда делся товар за ${CUR}`, table(['Движение', 'Сумма'], [
      [`Запас на ${startLabel}`, m(stot(sStart))], ['Принято по накладным', sg(c.purchase.total)], ['Оприходовано без накладной', sg(c.posting.total)], ['Остаток введён вручную', sg(c.manual)],
      ['Продано (себестоимость)', sg(-c.cogs)], ['Отпущено в долг (себестоимость)', sg(-c.debtCost)], ['Списано', sg(-c.writeoff)], ['Прочее: возвраты, правки остатков, смена цен', sg(other)],
      { cls: 'tot', c: [`Запас на ${endLabel}`, m(stot(sEnd))] },
    ], { w: ['66%', '34%'], cls: 'x' }), 'закупочные цены')}</div>`)
  const stockRows = (list: StockPoint[]): Row[] => list.map((x) => ({
    cls: x.d.slice(8) === '01' ? 'grp2' : x.d === peak.d ? 'hlrow' : '',
    c: [`${dm(x.d)} ${WD[weekdayOf(x.d)]}`, m(x.sh.cost, ''), m(x.wh.cost, ''), `<b>${m(stot(x), '')}</b>`, m(stots(x), ''), num(x.sh.qty), num(x.wh.qty), x.sh.pos, x.wh.pos, x.skus],
  }))
  const stockHead = ['На утро', 'Витрина, закуп', 'Склад, закуп', 'Всего, закуп', 'Всего, розница', 'Шт на витрине', 'Шт на складе', 'Позиций витрина', 'Позиций склад', 'Позиций всего']
  page('Остатки в моменте', `Запас на утро каждого дня · ${PREV}`, 'Витрина, склад и всего — в закупочных и розничных ценах, в штуках и позициях',
    card('Остатки по дням, ₸', table(stockHead, stockRows(D.stockDaily.filter((x) => x.d < D.bounds.cur.start)), { cls: 'xx' })))
  page('Остатки в моменте', `Запас на утро каждого дня · ${CUR}`, 'Витрина, склад и всего — в закупочных и розничных ценах, в штуках и позициях',
    card('Остатки по дням, ₸', table(stockHead, stockRows(D.stockDaily.filter((x) => x.d >= D.bounds.cur.start)), { cls: 'xx' }), 'жёлтым — день с самым большим запасом'))

  // ── 9. Ассортимент ────────────────────────────────────────────────────────
  const assortText = ul(
    `Продавалось ${c.skusSold} позиций против ${p.skusSold} в ${inPrev}.`,
    `В наличии позиций: ${A.skuStart} на ${startLabel} → ${A.skuPeak} в пике → ${A.skuEnd} на ${endLabel}.`,
    `Новые товары дали <b>${m(A.fresh.cur)}</b> выручки и ${m(A.fresh.gp)} валовой прибыли.`,
    A.lost.n ? `Из ${A.lost.n} пропавших позиций ${A.lost.noStock} закончились ещё к началу месяца и их не довезли — в ${inPrev} они давали <b>${m(A.lost.noStockRev)}</b>.` : '',
    `Те же товары, что и раньше, изменили выручку на ${sg(A.both.cur - A.both.prev)}.`,
  )
  page('Ассортимент', 'Выросла ли выручка за счёт ассортимента', `Из чего сложилась разница между месяцами`,
    card('Откуда взялась разница в выручке', table(['Группа', cap(PREV), cap(CUR), 'Вклад в разницу'], [
      [`Те же товары, что и в ${inPrev} (${A.both.n} поз.)`, m(A.both.prev), m(A.both.cur), sg(A.both.cur - A.both.prev)],
      [`Новые — впервые завезены в ${inCur} (${A.fresh.n} поз.)`, '—', m(A.fresh.cur), sg(A.fresh.cur)],
      [`Вернулись — в ${inPrev} не продавались (${A.returned.n} поз.)`, '—', m(A.returned.cur), sg(A.returned.cur)],
      [`Пропали — в ${inCur} не продавались (${A.lost.n} поз.)`, m(A.lost.prev), '—', sg(-A.lost.prev)],
      ['Продажи вручную, без карточки товара', m(p.revUniversal), m(c.revUniversal), sg(c.revUniversal - p.revUniversal)],
      ['Услуги', m(p.revService), m(c.revService), sg(c.revService - p.revService)],
      { cls: 'tot', c: ['Вся выручка', m(p.revenue), m(c.revenue), sg(dRev)] },
    ], { w: ['52%', '16%', '16%', '16%'] })) +
    `<div class="g2 even">${card('Что это значит', assortText)}${card(`Пропавшие позиции — что продавалось в ${inPrev}`, table(['Товар', `Шт в ${ps}`, `Выручка ${ps}`, `Остаток ${startLabel}`, `Остаток ${endLabel}`], D.lostItems.slice(0, 12).map((x) => [cut(x.name, 44), num(x.qPrev), m(x.rPrev), x.stockStart > 0 ? num(x.stockStart) : 'нет', x.stock > 0 ? num(x.stock) : 'нет']), { w: ['46%', '11%', '17%', '13%', '13%'] }), 'топ-12 по выручке')}</div>`)

  // ── 10. Новинки ───────────────────────────────────────────────────────────
  const newRows: Row[] = NR.rows.map((x) => ({
    cls: x.qCur === 0 ? 'bad-row' : '',
    c: [cut(x.name, 56), esc(x.cat), x.firstRc ? dm(x.firstRc) : '—', num(x.recv), m(x.recvCost), num(x.qCur), m(x.rCur), m(x.gpCur), num(Math.max(x.stock, 0)), m(Math.max(x.stock, 0) * x.cost)],
  }))
  if (newRows.length) {
    const parts = pagesOf(newRows)
    parts.forEach((part, k) =>
      page('Новинки', `Новые товары: окупились или нет${parts.length > 1 ? ` · ${k + 1}/${parts.length}` : ''}`, 'Каждая новинка: сколько привезли, сколько продали и что осталось',
        (k === 0 ? tiles(
          tile('Новых позиций завезли', NR.n, `впервые приняты в ${inCur}`),
          tile('Потратили на новинки', m(NR.cost), 'закупочные цены'),
          tile('Новинки принесли выручки', m(NR.rev), `валовая прибыль ${m(NR.gp)}`),
          tile(`Осталось новинок на ${endLabel}`, m(NR.stockCost), `${NR.unsold} поз. не продали ни разу`, 'hl'),
        ) : '') + card('Новые позиции', table(['Товар', 'Категория', 'Привезли', 'Кол-во', 'Закуп', 'Продано', 'Выручка', 'Вал. прибыль', 'Остаток', 'Остаток ₸'], part, { al: ['l', 'l', 'l', 'r', 'r', 'r', 'r', 'r', 'r', 'r'], w: ['32%', '11%', '7%', '6%', '8%', '6%', '8%', '8%', '6%', '8%'] }), 'розовым — ни одной продажи')))
  }

  // ── 11. Завоз месяца: что продалось, что лежит ────────────────────────────
  if (MB.rows.length) {
    const shown = MB.rows.slice(0, ROWS_WITH_TILES + ROWS_FULL * 2)
    const shownShare = MB.leftCost ? (shown.reduce((s, r) => s + r.leftCost, 0) / MB.leftCost) * 100 : 100
    const rows: Row[] = shown.map((t) => ({
      cls: t.sold + t.debt === 0 ? 'bad-row' : '',
      c: [cut(t.name, 52), esc(t.cat), num(t.before), num(t.recv), m(t.recvCost), num(t.sold), num(t.debt), num(t.stock), m(t.leftCost), t.cover >= 999 ? '—' : num(t.cover)],
    }))
    const parts = pagesOf(rows)
    parts.forEach((part, k) =>
      page('Завоз месяца', `Завоз за ${CUR}: что продалось, что лежит · ${k + 1}/${parts.length}`, `Товар, принятый в ${inCur}, по убыванию суммы, которая ещё лежит на ${endLabel}`,
        (k === 0 ? tiles(
          tile(`Приняли в ${inCur}`, m(MB.recvCost), `${MB.n} позиций · накладные и оприходования`),
          tile('Из этого ещё лежит', m(MB.leftCost), MB.recvCost ? `${num((MB.leftCost / MB.recvCost) * 100)}% завоза` : '—', 'hl'),
          tile('Продано и отпущено', m(MB.recvCost - MB.leftCost), MB.recvCost ? `${num(100 - (MB.leftCost / MB.recvCost) * 100)}% завоза` : '—'),
          tile('Не продано ни штуки', `${MB.zero} поз.`, `на ${m(MB.zeroCost)}`),
        ) : '') + card('Позиции завоза', table(['Товар', 'Категория', `Было на ${startLabel}`, 'Привезли', 'Закуп', 'Продано', 'В долг', `Остаток ${endLabel}`, 'Лежит, ₸', 'Хватит на дней'], part, { al: ['l', 'l', 'r', 'r', 'r', 'r', 'r', 'r', 'r', 'r'], w: ['30%', '11%', '7%', '7%', '8%', '8%', '6%', '7%', '8%', '8%'] }), `показаны ${shown.length} из ${MB.rows.length} позиций — на них ${num(shownShare)}% лежащего товара`)))
  }

  // ── 12. Категории, звёзды, рост/падение ───────────────────────────────────
  page('Категории', 'Какие категории выросли, а какие просели', 'Выручка, прибыль, завоз и запас по каждой категории',
    card('Категории товаров', table(['Категория', `Выручка ${ps}`, `Выручка ${cs}`, 'Разница', `Вал. прибыль ${cs}`, 'Маржа', `Поз. ${ps}`, `Поз. ${cs}`, `Завезли в ${cs}`, `Запас ${startLabel}`, `Запас ${endLabel}`],
      D.cats.slice(0, ROWS_FULL).map((x) => [esc(x.cat), m(x.rPrev), m(x.rCur), span(tone(x.rPrev, x.rCur), sg(x.rCur - x.rPrev)), m(x.gpCur), x.rCur ? num((x.gpCur / x.rCur) * 100) + '%' : '—', x.skPrev, x.skCur, x.recv ? m(x.recv) : '—', m(x.sStart), m(x.sEnd)]),
      { w: ['17%', '10%', '10%', '10%', '10%', '6%', '6%', '6%', '9%', '8%', '8%'] }), 'запас и завоз — в закупочных ценах'))
  page('Звёзды прибыли', 'Что кормит магазин', `Топ товаров по валовой прибыли за ${CUR} и как они шли в ${inPrev}`,
    card('Товары с наибольшей прибылью', table(['Товар', `Прибыль ${cs}`, 'Маржа', `Продано ${cs}`, `Выручка ${cs}`, `Продано ${ps}`, `Выручка ${ps}`, 'Разница выручки', `Остаток ${endLabel}`],
      D.topProfit.slice(0, ROWS_FULL).map((x) => [cut(x.name, 50), m(x.gpCur), x.rCur ? num((x.gpCur / x.rCur) * 100, 1) + '%' : '—', num(x.qCur), m(x.rCur), num(x.qPrev), m(x.rPrev), span(tone(x.rPrev, x.rCur), sg(x.dr)), num(Math.max(x.stock, 0))]),
      { w: ['30%', '9%', '7%', '8%', '10%', '8%', '10%', '10%', '8%'] })))
  const moveRows = (list: typeof D.risers): Row[] => list.slice(0, ROWS_FULL).map((x) => [cut(x.name, 38), num(x.qPrev), num(x.qCur), m(x.rPrev), m(x.rCur), span(x.dr > 0 ? 'good' : 'bad', sg(x.dr))])
  const MH = ['Товар', `Шт ${ps}`, `Шт ${cs}`, `Выручка ${ps}`, `Выручка ${cs}`, 'Разница']
  const MW = ['40%', '9%', '9%', '14%', '14%', '14%']
  page('Растут и падают', 'Что выросло и что просело', 'Товары с самой большой разницей в выручке между месяцами',
    `<div class="g2 even">${card('Выросли', table(MH, moveRows(D.risers.filter((x) => x.dr > 0)), { w: MW }))}${card('Просели', table(MH, moveRows(D.fallers.filter((x) => x.dr < 0)), { w: MW }))}</div>`)

  // ── 13. Мёртвый груз и медленный товар ────────────────────────────────────
  const deadRows: Row[] = D.dead.map((x) => [cut(x.name, 56), esc(x.cat), num(x.stock), m(x.cost), m(x.value), m(x.saleValue), x.qPrev ? num(x.qPrev) : '—', x.lastRc ? dmy(x.lastRc) : '—', x.recv ? 'да' : '—'])
  const deadParts = pagesOf(deadRows)
  deadParts.forEach((part, k) =>
    page('Мёртвый груз', `Где заморожены деньги: товар без продаж${deadParts.length > 1 ? ` · ${k + 1}/${deadParts.length}` : ''}`, `Есть остаток на ${endLabel}, за ${CUR} не продано и не отпущено ни одной штуки`,
      (k === 0 ? tiles(
        tile(`Весь запас на ${endLabel}`, m(D.stockValueEnd), 'закупочные цены'),
        tile(`Без единой продажи в ${inCur}`, m(D.deadValue), `${D.dead.length} позиций`, 'hl'),
        tile('Запаса больше чем на 90 дней', m(D.slowValue), `${D.slow.length} позиций продаются медленно`),
        tile('Доля медленного товара в запасе', D.stockValueEnd ? num((slowAll / D.stockValueEnd) * 100) + '%' : '—', m(slowAll)),
      ) : '') + card(`Товар без продаж в ${inCur}`, table(['Товар', 'Категория', 'Остаток', 'Закуп за шт', 'Заморожено', 'По рознице', `Продано в ${ps}`, 'Последний завоз', `Завозили в ${cs}`], part, { al: ['l', 'l', 'r', 'r', 'r', 'r', 'r', 'r', 'r'], w: ['33%', '12%', '7%', '8%', '9%', '9%', '7%', '9%', '6%'] }), 'по убыванию замороженной суммы')))
  if (D.slow.length) {
    const shown = D.slow.slice(0, ROWS_FULL * 2)
    const parts = chunks(shown, ROWS_FULL)
    parts.forEach((part, k) =>
      page('Медленный товар', `Продаётся, но запаса слишком много${parts.length > 1 ? ` · ${k + 1}/${parts.length}` : ''}`, `Запаса на ${endLabel} хватит больше чем на 90 дней при скорости продаж этого месяца`,
        card('Медленный товар', table(['Товар', 'Категория', 'Остаток', 'Заморожено', `Продано ${cs}`, `Продано ${ps}`, 'Хватит на дней', `Завозили в ${cs}`], part.map((x) => [cut(x.name, 56), esc(x.cat), num(x.stock), m(x.value), num(x.qCur), num(x.qPrev), num(x.coverDays), x.recv ? 'да' : '—']), { al: ['l', 'l', 'r', 'r', 'r', 'r', 'r', 'r'], w: ['38%', '13%', '8%', '10%', '8%', '8%', '8%', '7%'] }), `показаны ${shown.length} из ${D.slow.length} позиций, по убыванию суммы`)))
  }

  // ── 14. Закончилось и долги ───────────────────────────────────────────────
  const debtText = ul(
    `В ${inCur} в долг отпущено товара на <b>${m(c.debtTotal)}</b> по розничным ценам (${c.debtN} записей) — ${was(p.debtTotal, c.debtTotal, false)}.`,
    `В выручку магазина это не входит. Себестоимость этого товара — ${m(c.debtCost)}.`,
    `Из долгов этого месяца не закрыто ${m(c.debtActive)}.`,
  )
  page('Закончилось и долги', 'Что закончилось и сколько ушло в долг', `${D.outOfStockN} позиций продавались в ${inCur}, а на ${endLabel} их нет ни на витрине, ни на складе`,
    `<div class="g2 even">${card('Продавалось, но закончилось', table(['Товар', `Шт за ${cs}`, `Выручка ${cs}`, 'Шт 1–15', 'Шт 16–конец'], D.outOfStock.slice(0, ROWS_FULL).map((x) => [cut(x.name, 40), num(x.qCur), m(x.rCur), num(x.qA), num(x.qB)]), { w: ['44%', '12%', '18%', '12%', '14%'] }), 'топ по выручке')}<div>${card('Товар в долг', debtText)}${card('Кто брал в долг', table(['Кто', `Записей ${ps}`, cap(PREV), `Записей ${cs}`, cap(CUR)], D.debtsWho.slice(0, 13).map((x) => [cut(x.name, 30), x.nPrev, m(x.prev), x.nCur, m(x.cur)])), 'розничные цены')}</div></div>`)

  // ── 15. Простыми словами ──────────────────────────────────────────────────
  const moreLess = (v: number) => (v >= 0 ? 'больше' : 'меньше')
  const q1 = card('1. Больше ли заработал магазин?', para(
    `В ${inPrev} касса собрала ${tk(p.revenue)}, в ${inCur} — ${tk(c.revenue)}: на ${tk(dRev)} ${moreLess(dRev)}. Дней в месяцах разное число, поэтому честнее сравнивать по дням: было ${tk(p.perDay)} в день, стало ${tk(c.perDay)}.`,
    `После вычета закупочной цены проданного товара с каталожных товаров осталось ${tk(c.gp)} против ${tk(p.gp)}. Это ещё не чистая прибыль: зарплата и остальные расходы сюда не входят.`))
  const checksUp = c.checksDay >= p.checksDay
  const avgUp = c.avgCheck >= p.avgCheck
  const q2 = card('2. За счёт чего изменилась выручка?', para(
    `Чеков в день стало ${num(c.checksDay)} вместо ${num(p.checksDay)}, средний чек — ${m(c.avgCheck)} вместо ${m(p.avgCheck)}. ${checksUp && !avgUp ? 'Людей пришло больше, но каждый покупал чуть меньше.' : checksUp && avgUp ? 'Людей стало больше, и покупали они больше.' : !checksUp && avgUp ? 'Людей стало меньше, но каждый покупал больше.' : 'Людей стало меньше, и покупали они меньше.'}`))
  const q3 = card('3. Как шёл месяц?', para(
    `В первой половине месяца магазин делал в среднем ${tk(avgOf(firstHalf))} в день, во второй — ${tk(avgOf(secondHalf))}.`,
    bestWeekend ? `Лучшие выходные — ${dm(bestWeekend.a)}–${dm(bestWeekend.b)}: ${tk(bestWeekend.rev)}. Обычные выходные прошлого месяца давали около ${tk(prevWeekendAvg)}.` : ''))
  const q4 = card('4. Сколько товара закупили?', ul(
    `<b>По накладным поставщиков</b> — на ${tk(c.purchase.total)} (в ${inPrev} ${tk(p.purchase.total)}).`,
    c.posting.total > 0 ? `<b>Без накладной</b> — ещё на ${tk(c.posting.total)}: товар внесли в систему без поставщика и документа. Чем он оплачен, по накладным не видно — это нужно выяснить.` : '',
    c.manual ? `<b>Вручную, без приёмки</b> (обычно готовая еда) — на ${tk(c.manual)}.` : '',
  ) + para(`Всего завезли на ${tk(c.inflow)} против ${tk(p.inflow)} в ${inPrev}.`))
  const q5 = card('5. Сколько товара лежало и лежит?', para('Считаем по закупочной цене, витрина плюс склад:') + ul(
    `${startLabel} — ${tk(stot(sStart))};`, `${dm(peak.d)} — ${tk(stot(peak))}, это пик;`, `${endLabel} — ${tk(stot(sEnd))}: витрина ${tk(sEnd.sh.cost)}, склад ${tk(sEnd.wh.cost)}, ${sEnd.skus} наименований.`,
  ) + para(`По розничным ценам на ${endLabel} лежит товара на ${tk(stots(sEnd))}.`))
  const q6 = card('6. Товара стало больше — выручка стала больше?', para(
    `В пике товара было на ${num(Math.abs(pct(stot(sStart), stot(peak))), 1)}% больше, чем в начале месяца, а выручка в день изменилась на ${pcs(p.perDay, c.perDay)}. Запас сам по себе не продаёт: смотрите, что именно лежит и как быстро уходит.`))
  const q7 = card('7. Помог ли новый ассортимент?', para(
    `Новые товары принесли ${tk(A.fresh.cur)} выручки. Одновременно ${A.lost.n} товаров, которые продавались в ${inPrev}, в ${inCur} не продались ни разу — это минус ${tk(A.lost.prev)}. ${A.lost.noStock} из них просто закончились, и их не привезли.`,
    `Новинки: потратили ${tk(NR.cost)}, продали на ${tk(NR.rev)}, на ${tk(NR.stockCost)} они ещё лежат.`))
  const q8 = card('8. Что продалось из завоза месяца?', para(
    `Из ${tk(MB.recvCost)}, завезённых в ${inCur}, на ${endLabel} ещё лежит около ${tk(MB.leftCost)}. ${MB.zero} поз. из этого завоза не продали ни одной штуки.`))
  const q9 = card('9. Где застряли деньги?', ul(
    `${D.dead.length} товаров на ${tk(D.deadValue)} за весь месяц не продались ни разу.`,
    `Ещё ${D.slow.length} товаров на ${tk(D.slowValue)} продаются так медленно, что запаса хватит больше чем на три месяца.`,
  ) + para(`Вместе это ${tk(slowAll)} из ${tk(D.stockValueEnd)} запаса${D.stockValueEnd ? ` — ${num((slowAll / D.stockValueEnd) * 100)}%` : ''}.`))
  const q10 = card('10. Чего не хватает?', para(
    `${D.outOfStockN} поз. продавались в ${inCur} и к ${endLabel} закончились.${D.outOfStock.length ? ` Самые ходовые из них: ${D.outOfStock.slice(0, 3).map((x) => esc(x.name)).join(', ')}.` : ''}`))
  const q11 = card('11. Товар в долг', para(
    `В ${inCur} в долг ушло товара на ${tk(c.debtTotal)} по розничным ценам (в ${inPrev} ${tk(p.debtTotal)}). В выручку это не входит${c.revenue ? ` — это ${num((c.debtTotal / c.revenue) * 100)}% от оборота магазина` : ''}. Не закрыто ${tk(c.debtActive)}.`))
  const q12 = card('12. Выросли ли закупочные цены?', para(
    PR.n
      ? `Из ${PR.n} товаров, которые привозили и раньше, у ${PR.same} цена не изменилась, ${PR.up.length} подорожали, ${PR.down.length} подешевели. Подорожавшие стоили лишних ${tk(PR.upImpact)}, подешевевшие сэкономили ${tk(-PR.downImpact)}.`
      : 'Сравнивать не с чем: повторных завозов в этом месяце не было.',
    `Цены на полке подняли на ${PR.retailUp.length} товарах, это добавило около ${tk(PR.retailUpImpact)} выручки.`))
  const todo = card('Коротко, что делать', `<ol class="ol">
<li>Не докупать то, что лежит, — списки на страницах «Мёртвый груз» и «Медленный товар».</li>
<li>Довезти ходовое, которое закончилось, — страница «Закончилось и долги».</li>
<li>Распродать остатки завоза месяца — акции, наборы.</li>
${c.posting.total > 0 ? `<li>Выяснить, откуда товар на ${tk(c.posting.total)} без накладных.</li>` : ''}
<li>Следить за долгами.</li></ol>`, '', 'hlc')
  const how = card('Как считали', `<p class="kp">Продажи — чеки кассы по дате смены. Себестоимость — цена последней приёмки товара на дату продажи; приёмок не было — закупочная цена из карточки. Остатки на каждую дату восстановлены от сегодняшних остатков назад по всем движениям товара. Закуп — принятые накладные по дате приёмки, отменённые не учтены. «Лежит из завоза» — меньшее из привезённого и остатка на конец месяца. Ревизии в отчёт не входят.</p>`)
  page('Простыми словами', 'Весь разбор простыми словами · 1/2', 'Те же цифры без таблиц: продажи, закуп и остатки', `<div class="g2 even"><div>${q1}${q2}${q3}</div><div>${q4}${q5}${q6}</div></div>`)
  page('Простыми словами', 'Весь разбор простыми словами · 2/2', 'Ассортимент, завоз, замороженные деньги, цены и что делать', `<div class="g2 even"><div>${q7}${q8}${q9}${q12}</div><div>${q10}${q11}${todo}${how}</div></div>`)

  // Дата формирования — по Казахстану (UTC+5), сервер живёт в UTC.
  const generated = new Date(Date.parse(D.generatedAt) + 5 * 3_600_000)
  const stamp = `${String(generated.getUTCDate()).padStart(2, '0')}.${String(generated.getUTCMonth() + 1).padStart(2, '0')}.${generated.getUTCFullYear()}`
  const total = pages.length
  const body = pages
    .map((pg, i) => `<section class="page"><div class="hd"><div><h1>${pg.title}</h1><p>${pg.answer}</p></div><div class="r"><div class="br">ORDA CONTROL</div><div class="pg">${pg.section} · стр. ${i + 1} / ${total}</div></div></div><div class="bd">${pg.body}</div><div class="ft">Orda Control · магазин ${esc(D.storeName)} · разбор за ${CUR} ${year} · суммы в ₸ · сформирован ${stamp}</div></section>`)
    .join('')
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Магазин ${esc(D.storeName)} — разбор за ${CUR} ${year}</title><style>${opts.fontCss || ''}${CSS}</style></head><body>${body}</body></html>`
}

const CSS = `
@page{size:A4 landscape;margin:0}*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Inter,"Segoe UI",Arial,sans-serif;color:#0F172A;font-size:9.2pt;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{width:297mm;height:209.9mm;page-break-after:always;position:relative;background:#F4F6FA;overflow:hidden}
.hd{background:linear-gradient(135deg,#0B1F3B,#12305C);color:#fff;height:23mm;padding:5mm 9mm 0;display:flex;justify-content:space-between}
.hd h1{font-size:15pt;font-weight:700;letter-spacing:.2px}.hd p{font-size:8pt;color:#B6C4DA;margin-top:1.2mm}
.hd .r{text-align:right;white-space:nowrap}.hd .br{font-size:8pt;letter-spacing:3px;color:#7FB0FF;font-weight:700}.hd .pg{font-size:7.5pt;color:#B6C4DA;margin-top:1.5mm}
.bd{padding:4mm 9mm 0}.ft{position:absolute;bottom:2.5mm;left:0;right:0;text-align:center;font-size:6.8pt;color:#94A3B8}
.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:3.5mm;margin-bottom:3.5mm}
.tile{background:#fff;border:1px solid #E2E8F0;border-radius:3mm;padding:3mm 4mm}.tile.hl{background:#EFF5FF;border-color:#93C5FD}
.tl{font-size:7pt;letter-spacing:.8px;text-transform:uppercase;color:#64748B;font-weight:600}.tv{font-size:16pt;font-weight:700;margin:1mm 0 .6mm}.ts{font-size:7.6pt;color:#64748B}
.card{background:#fff;border:1px solid #E2E8F0;border-radius:3mm;padding:3mm 4mm;margin-bottom:3.5mm}.card.hlc{background:#EFF5FF;border-color:#93C5FD}
.ch{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:2mm}.ch span{font-weight:700;font-size:10pt}.ch em{font-style:normal;font-size:7.4pt;color:#94A3B8}
.g2{display:grid;grid-template-columns:1.15fr 1fr;gap:3.5mm}.g2.even{grid-template-columns:1fr 1fr}.g2.w64{grid-template-columns:1.6fr 1fr}.g3{display:grid;grid-template-columns:1.25fr 1fr 1fr;gap:3.5mm}.g3.e{grid-template-columns:1fr 1.05fr 1.2fr}.g3.e .t td{font-size:7.8pt;padding:1.15mm 1mm}
.g2>*,.g3>*{min-width:0}
.kl{list-style:none}.kl li{padding:1.3mm 0 1.3mm 4mm;position:relative;line-height:1.38;font-size:8.8pt;border-bottom:1px solid #F1F5F9}.kl li:last-child{border:0}.kl li:before{content:"";position:absolute;left:0;top:3.1mm;width:1.6mm;height:1.6mm;border-radius:50%;background:#2563EB}
.good{color:#15803D;font-weight:600}.bad{color:#DC2626;font-weight:600}.flat{color:#64748B}
table.t{width:100%;border-collapse:collapse;table-layout:fixed}.t th{font-size:6.6pt;letter-spacing:.5px;text-transform:uppercase;color:#64748B;font-weight:600;padding:1mm 1.5mm;border-bottom:1.5px solid #CBD5E1;line-height:1.15;vertical-align:bottom}
.t td{padding:1.15mm 1.5mm;border-bottom:1px solid #EEF2F7;font-size:8.2pt;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
.t.x td{padding:.72mm 1.5mm;font-size:7.9pt}.t.xx td{padding:.42mm 1.5mm;font-size:7.5pt;line-height:1.25}.l{text-align:left}.r{text-align:right}
tr.grp td{background:#EEF3FB;font-weight:600;color:#12305C;font-size:7.8pt}tr.tot td{font-weight:700;border-top:1.5px solid #CBD5E1;background:#F8FAFC}tr.muted td{color:#94A3B8;text-decoration:line-through}
tr.hlrow td{background:#FEF3C7}tr.grp2 td{background:#EEF3FB;font-weight:600}tr.bad-row td{background:#FEF2F2}
.hb{display:grid;grid-template-columns:36mm 1fr 46mm;align-items:center;gap:2mm;font-size:8.2pt;padding:.9mm 0}.hb b{text-align:right;font-weight:600}
.g3 .hb{grid-template-columns:22mm 1fr 36mm;font-size:7.6pt;padding:.5mm 0}
.bar{height:3mm;background:#EEF2F7;border-radius:2mm;overflow:hidden}.bar i{display:block;height:100%;border-radius:2mm}
.svg{width:100%;display:block}.ax{font-size:8.5px;fill:#94A3B8}.ax.we{fill:#0F172A;font-weight:700}.axb{font-size:9px;fill:#64748B;letter-spacing:2px;font-weight:600}.axv{font-size:10px;fill:#0F172A;font-weight:700}
.qa div{padding:1.4mm 0;border-bottom:1px solid #F1F5F9}.qa div:last-child{border:0}.qa q{font-weight:700;font-size:8.8pt;color:#12305C;quotes:"«" "»"}.qa p{font-size:8.5pt;line-height:1.36;margin-top:.6mm}
.kp{font-size:8.4pt;line-height:1.42;color:#334155}.pp{font-size:8.8pt;line-height:1.4;color:#1E293B;margin-bottom:1.4mm}.pp:last-child{margin-bottom:0}
.ol{padding-left:5mm;font-size:8.8pt;line-height:1.45}.ol li{padding:.5mm 0}
`
