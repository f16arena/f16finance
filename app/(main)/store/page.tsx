'use client'

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import {
  ArrowRight, Boxes, ClipboardList, FileText, History, Package,
  Search, Warehouse, Building2, Activity, Receipt, Users2,
  PackagePlus, ArchiveX, ScanSearch, Scale, PackageX, Store,
  Banknote, CalendarDays, Coins, ChevronDown, Trophy, Zap,
} from 'lucide-react'
import { Skeleton } from '@/components/skeleton'

import { isAbortError } from '@/lib/is-abort-error'
import { formatMoney } from '@/lib/core/format'
import { SupplierDebtsWidget } from '@/components/store/supplier-debts-widget'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { useStoreApiUrl } from '@/components/store/store-scope'
import { readApiCache, useApiCache, writeApiCache } from '@/lib/client/use-api-cache'
import {
  StoreAttention, StoreEmpty, StoreSection, StoreStat, StoreStatGrid, plural, storeCard, type StoreTodo,
} from '@/components/store/store-ui'

type LowStockRow = {
  item_id: string; name: string; quantity: number; threshold: number
  location_name: string | null; location_kind?: 'warehouse' | 'showcase' | null
  backroom_qty?: number
}
type StoreOverviewMetrics = {
  pendingRequests: number
  disputedRequests: number
  showcases: number
  receipts: number
  unresolvedWriteoffs: number
  lowStock: number
  lowStockTop: LowStockRow[]
  // Поля новее страницы: в кэше браузера может лежать ответ без них.
  outOfStock?: number
  outOfStockInBackroom?: number
  stockValue?: { warehouse: number; showcase: number; positions: number }
  unpaidSupplierDebts?: { count: number; sum: number; overdueCount: number; overdueSum: number }
}
type AuditTimelineEntry = {
  id: string; entity_type: string; entity_id: string; action: string; created_at: string
  payload?: Record<string, any> | null
  actor_user_id: string | null; actor_staff?: { full_name: string | null; role: string | null } | null
}
type SearchResult = { type: string; title: string; subtitle: string; href: string; score: number }

/** Продажи за неделю — тот же ответ, что у монитора продаж в «Аналитике». */
type SalesWeek = {
  totals: { amount: number; count: number; avg_check: number }
  prev: { amount: number; delta_pct: number | null }
  by_day: Array<{ date: string; amount: number; count: number }>
  top_items: Array<{ name: string; qty: number; revenue: number }>
}

/** Сколько строк остатков показываем сразу: список не должен вытеснять всё остальное. */
const STOCK_ROWS_COLLAPSED = 7
/** Сколько последних действий на обзоре; полный журнал — в «Движениях». */
const ACTIVITY_ROWS = 8

// То, что делают руками каждый день. Разделы целиком есть в меню слева —
// на обзоре они нужны только телефону, где меню спрятано.
const QUICK_ACTIONS = [
  { href: '/store/receipts', label: 'Приёмка', note: 'Принять товар от поставщика', icon: PackagePlus },
  { href: '/store/requests', label: 'Заявка на витрину', note: 'Выставить товар из подсобки', icon: ClipboardList },
  { href: '/store/writeoffs', label: 'Списание', note: 'Брак, просрочка, недостача', icon: ArchiveX },
  { href: '/store/revisions', label: 'Ревизия', note: 'Пересчитать и сверить остатки', icon: ScanSearch },
]

const HUBS = [
  { href: '/store/stock', label: 'Склад', note: 'Остатки, витрина, движения, каталог', icon: Warehouse },
  { href: '/store/documents', label: 'Документы', note: 'Приёмка, оприходование, списания, ревизия', icon: FileText },
  { href: '/store/orders', label: 'Заявки', note: 'Заявки точек и заказы поставщикам', icon: ClipboardList },
  { href: '/store/vendors', label: 'Поставщики', note: 'Поставщики, долги, расходники', icon: Building2 },
  { href: '/store/sales', label: 'Аналитика', note: 'Продажи, товары, ABC, прогноз', icon: Activity },
  { href: '/store/cashbox', label: 'Касса', note: 'Чеки, возвраты, реклама', icon: Receipt },
  { href: '/store/clients', label: 'Клиенты', note: 'Клиенты и скидки', icon: Users2 },
]

/** Сегодняшняя дата в Алматы и дата N дней назад, обе как YYYY-MM-DD. */
function almatyDay(offsetDays = 0) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Almaty' })
  if (!offsetDays) return today
  const d = new Date(`${today}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + offsetDays)
  return d.toISOString().slice(0, 10)
}

const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']

export default function StoreOverviewPage() {
  const storeUrl = useStoreApiUrl()
  const [overview, setOverview] = useState<StoreOverviewMetrics | null>(null)
  const [timeline, setTimeline] = useState<AuditTimelineEntry[]>([])
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchResults, setSearchResults] = useState<SearchResult[]>([])
  const [showAllStock, setShowAllStock] = useState(false)

  useEffect(() => {
    if (!q.trim()) { setSearchResults([]); return }
    const ac = new AbortController()
    const timer = setTimeout(async () => {
      setSearching(true)
      try {
        const res = await fetch(storeUrl(`/api/admin/store/global-search?q=${encodeURIComponent(q.trim())}`), { cache: 'no-store', signal: ac.signal })
        const json = await res.json().catch(() => null)
        if (ac.signal.aborted) return
        setSearchResults(res.ok && json?.ok && Array.isArray(json?.data?.results) ? json.data.results : [])
      } catch (e) { if (!isAbortError(e) && !ac.signal.aborted) setSearchResults([]) }
      finally { if (!ac.signal.aborted) setSearching(false) }
    }, 250)
    return () => { clearTimeout(timer); ac.abort() }
  }, [q, storeUrl])

  const overviewUrl = storeUrl('/api/admin/store/overview')
  const timelineUrl = storeUrl('/api/admin/store/audit-timeline?limit=12')
  // Суффикс ключа: в кэше лежат только счётчики, а ответ содержит ещё списки
  // для мобильных приложений — путать эти два вида одним ключом нельзя.
  const overviewCacheKey = `${overviewUrl}#metrics`

  useEffect(() => {
    // Главная магазина открывается чаще всех остальных страниц раздела: прошлые
    // цифры показываем сразу, свежие подтягиваем фоном.
    const cachedOverview = readApiCache<StoreOverviewMetrics>(overviewCacheKey)
    if (cachedOverview) setOverview(cachedOverview)
    const cachedTimeline = readApiCache<AuditTimelineEntry[]>(timelineUrl)
    if (cachedTimeline) setTimeline(cachedTimeline)

    const ac = new AbortController()
    async function load() {
      try {
        const [resOverview, resTimeline] = await Promise.all([
          fetch(overviewUrl, { cache: 'no-store', signal: ac.signal }),
          fetch(timelineUrl, { cache: 'no-store', signal: ac.signal }),
        ])
        if (ac.signal.aborted) return
        const jsonOverview = await resOverview.json().catch(() => null)
        if (resOverview.ok && jsonOverview?.ok) {
          const d = jsonOverview.data
          const metrics: StoreOverviewMetrics = {
            pendingRequests: d.pendingRequests, disputedRequests: d.disputedRequests, showcases: d.showcases,
            receipts: d.receipts, unresolvedWriteoffs: d.unresolvedWriteoffs, lowStock: d.lowStock,
            lowStockTop: d.lowStockTop || [], outOfStock: d.outOfStock, outOfStockInBackroom: d.outOfStockInBackroom, stockValue: d.stockValue, unpaidSupplierDebts: d.unpaidSupplierDebts,
          }
          writeApiCache(overviewCacheKey, metrics)
          setOverview(metrics)
        }
        const jsonTimeline = await resTimeline.json().catch(() => null)
        if (ac.signal.aborted) return
        if (resTimeline.ok && jsonTimeline?.ok) {
          const timeline = Array.isArray(jsonTimeline?.data?.timeline) ? jsonTimeline.data.timeline : []
          writeApiCache(timelineUrl, timeline)
          setTimeline(timeline)
        }
      } catch (e) {
        // Фоновая ошибка при живом кэше не должна стирать экран.
        if (!isAbortError(e) && !ac.signal.aborted && !cachedOverview) { setOverview(null); setTimeline([]) }
      }
    }
    void load()
    return () => ac.abort()
  }, [overviewUrl, timelineUrl, overviewCacheKey])

  const loaded = overview !== null
  const lowRows = overview?.lowStockTop || []
  const outRows = lowRows.filter((r) => r.quantity <= 0)
  const fewRows = lowRows.filter((r) => r.quantity > 0)
  const outOfStock = overview?.outOfStock ?? outRows.length
  const inBackroom = overview?.outOfStockInBackroom ?? outRows.filter((r) => (r.backroom_qty || 0) > 0).length
  const toBuy = Math.max(0, outOfStock - inBackroom)
  const fewCount = Math.max(0, (overview?.lowStock ?? 0) - outOfStock)

  // Только то, что ждёт человека. Нули не показываем — они не требуют действия.
  const todo: StoreTodo[] = []
  if (overview) {
    if (overview.pendingRequests > 0) todo.push({ key: 'req', icon: ClipboardList, tone: 'amber', text: `${overview.pendingRequests} ${plural(overview.pendingRequests, ['заявка ждёт', 'заявки ждут', 'заявок ждут'])} решения`, href: '/store/orders', cta: 'Решить' })
    if (overview.disputedRequests > 0) todo.push({ key: 'disp', icon: Scale, tone: 'rose', text: `${overview.disputedRequests} ${plural(overview.disputedRequests, ['спорная заявка', 'спорные заявки', 'спорных заявок'])}: пришло не столько, сколько выдали`, href: '/store/orders', cta: 'Разобрать' })
    if (inBackroom > 0) todo.push({ key: 'shelf', icon: Store, tone: 'amber', text: `${inBackroom} ${plural(inBackroom, ['позиция пустая', 'позиции пустые', 'позиций пустые'])} на витрине, но есть в подсобке — выставить`, href: '/store/orders', cta: 'Заявка' })
    if (toBuy > 0) todo.push({ key: 'out', icon: PackageX, tone: 'rose', text: `${toBuy} ${plural(toBuy, ['позиция закончилась', 'позиции закончились', 'позиций закончились'])} совсем — закупить`, href: '/store/purchase-plan', cta: 'В план закупа' })
    const od = overview.unpaidSupplierDebts
    if (od && od.overdueCount > 0) todo.push({ key: 'debt', icon: Building2, tone: 'rose', text: `Просрочена оплата поставщикам: ${od.overdueCount} ${plural(od.overdueCount, ['накладная', 'накладные', 'накладных'])} на ${formatMoney(od.overdueSum)}`, href: '/store/vendors', cta: 'Оплатить' })
    if (overview.unresolvedWriteoffs > 0) todo.push({ key: 'wo', icon: ArchiveX, tone: 'amber', text: `${overview.unresolvedWriteoffs} ${plural(overview.unresolvedWriteoffs, ['списание', 'списания', 'списаний'])} без причины за 90 дней`, href: '/store/documents', cta: 'Указать' })
  }

  const value = overview?.stockValue
  const valueTotal = value ? value.warehouse + value.showcase : 0

  // Продажи за 7 дней одним запросом: из него и «сегодня», и неделя, и топ товаров.
  // Нет права на аналитику — запрос вернёт отказ, и блок продаж просто не рисуется.
  const weekFrom = almatyDay(-6)
  const weekTo = almatyDay()
  const { data: sales, loading: salesLoading } = useApiCache<SalesWeek>(
    storeUrl(`/api/admin/sales-monitor?from=${weekFrom}&to=${weekTo}`),
  )
  const week = useMemo(() => {
    const byDate = new Map((sales?.by_day || []).map((d) => [String(d.date).slice(0, 10), d]))
    // Дни без продаж в ответе могут отсутствовать — подставляем нули, чтобы столбиков всегда было семь.
    return Array.from({ length: 7 }, (_, i) => {
      const date = almatyDay(i - 6)
      const row = byDate.get(date)
      return { date, amount: Number(row?.amount || 0), count: Number(row?.count || 0) }
    })
  }, [sales])
  const today = week[week.length - 1]
  const weekMax = Math.max(1, ...week.map((d) => d.amount))
  const showSales = salesLoading || sales !== null
  const delta = sales?.prev?.delta_pct ?? null
  const weekDiff = sales ? sales.totals.amount - sales.prev.amount : 0

  const stockRows = [...outRows, ...fewRows]
  const visibleStock = showAllStock ? stockRows : stockRows.slice(0, STOCK_ROWS_COLLAPSED)
  const hiddenStock = stockRows.length - visibleStock.length
  // Сколько позиций не поместилось даже в полный список с сервера.
  const beyondList = Math.max(0, (overview?.lowStock ?? 0) - lowRows.length)

  // Последние действия — по дням: «Сегодня», «Вчера», дальше датой.
  const activityGroups = useMemo(() => {
    const todayKey = almatyDay()
    const yesterdayKey = almatyDay(-1)
    const groups: Array<{ key: string; label: string; rows: AuditTimelineEntry[] }> = []
    for (const e of timeline.slice(0, ACTIVITY_ROWS)) {
      const key = new Date(e.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Almaty' })
      let g = groups[groups.length - 1]
      if (!g || g.key !== key) {
        const label = key === todayKey ? 'Сегодня' : key === yesterdayKey ? 'Вчера'
          : new Date(e.created_at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'Asia/Almaty' })
        g = { key, label, rows: [] }
        groups.push(g)
      }
      g.rows.push(e)
    }
    return groups
  }, [timeline])

  return (
    <div className="app-page-wide space-y-5">
      <AdminPageHeader
        title="Обзор магазина"
        description="Сколько продали, что требует внимания и сколько денег лежит в товаре"
        icon={<Boxes className="h-5 w-5" />}
        accent="blue"
        backHref="/"
        toolbar={
          <div className="relative w-full max-w-xl">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Поиск по магазину: товар, штрихкод, заявка, приёмка…"
              className="w-full rounded-xl border border-border bg-white py-2.5 pl-10 pr-3 text-sm text-foreground placeholder-slate-500 focus:border-blue-400/50 focus:outline-none focus:ring-2 focus:ring-blue-500/15 dark:bg-slate-950/50"
            />
            {(searching || searchResults.length > 0) && q.trim() && (
              <div className="absolute z-20 mt-2 w-full overflow-hidden rounded-xl border border-border bg-white shadow-2xl backdrop-blur dark:bg-slate-950/95">
                <div className="px-3 py-2 text-[11px] text-slate-500">{searching ? 'Ищу…' : `Найдено: ${searchResults.length}`}</div>
                <div className="max-h-72 overflow-y-auto">
                  {searchResults.slice(0, 10).map((row, idx) => (
                    <Link key={`${row.type}-${idx}`} href={row.href} className="flex items-center justify-between gap-3 px-3 py-2 text-sm text-body hover:bg-slate-100 dark:hover:bg-white/5">
                      <span className="truncate">{row.title}</span>
                      <span className="shrink-0 text-xs text-slate-500">{row.subtitle}</span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
        }
      />

      {/* Главные цифры: деньги пришли — деньги лежат — чего нет */}
      <StoreStatGrid cols={showSales ? 4 : 3}>
        {showSales && (
          <>
            <StoreStat label="Продажи сегодня" tone={today.amount > 0 ? 'emerald' : 'neutral'} icon={<Banknote className="h-3.5 w-3.5" />}
              href="/store/sales" loading={salesLoading && !sales}
              value={formatMoney(today.amount)}
              hint={today.count > 0
                ? `${today.count} ${plural(today.count, ['чек', 'чека', 'чеков'])} · средний ${formatMoney(Math.round(today.amount / today.count))}`
                : 'продаж пока не было'} />
            <StoreStat label="За 7 дней" icon={<CalendarDays className="h-3.5 w-3.5" />}
              href="/store/sales" loading={salesLoading && !sales}
              value={formatMoney(sales?.totals.amount || 0)}
              hint={sales && sales.prev.amount > 0 && delta !== null ? (
                <>
                  было {formatMoney(sales.prev.amount)} ·{' '}
                  <span className={weekDiff >= 0 ? 'font-medium text-emerald-600 dark:text-emerald-300' : 'font-medium text-rose-600 dark:text-rose-300'}>
                    {weekDiff >= 0 ? '+' : '−'}{formatMoney(Math.abs(weekDiff))} ({delta > 0 ? '+' : ''}{delta}%)
                  </span>
                </>
              ) : `${sales?.totals.count || 0} ${plural(sales?.totals.count || 0, ['чек', 'чека', 'чеков'])}`} />
          </>
        )}
        <StoreStat label="Деньги в товаре" tone="sky" icon={<Coins className="h-3.5 w-3.5" />}
          href="/store/stock" loading={!loaded}
          value={formatMoney(valueTotal)}
          hint={value ? `подсобка ${formatMoney(value.warehouse)} · витрина ${formatMoney(value.showcase)}` : 'по закупочной цене'} />
        <StoreStat label="Закончилось" tone={outOfStock > 0 ? 'rose' : 'neutral'} icon={<PackageX className="h-3.5 w-3.5" />}
          href="/store/purchase-plan" loading={!loaded}
          value={outOfStock.toLocaleString('ru-RU')}
          hint={outOfStock === 0 && fewCount === 0
            ? 'всё выше порога'
            : `${plural(outOfStock, ['позиция', 'позиции', 'позиций'])}${fewCount > 0 ? ` · ещё ${fewCount} на исходе` : ''}`} />
      </StoreStatGrid>

      <StoreAttention
        loading={!loaded}
        items={todo}
        calm={<><span className="font-semibold">Всё спокойно.</span> Заявки разобраны, списания с причинами, ничего не закончилось.</>}
      />

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          {/* Остатки под контролем */}
          <StoreSection
            flush
            title="Остатки под контролем"
            subtitle={loaded
              ? overview!.lowStock === 0 ? 'Всё выше порога' : `Закончилось ${outOfStock} · на исходе ${fewCount}`
              : 'Считаю…'}
            action={
              <Link href="/store/purchase-plan" className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-body transition-colors hover:bg-slate-50 dark:hover:bg-white/5">
                План закупа <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            }
          >
            {!loaded ? (
              <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
            ) : stockRows.length === 0 ? (
              <StoreEmpty
                icon={<Package className="h-5 w-5" />}
                title="Ни один товар не опустился ниже порога"
                hint="Порог задаётся в карточке товара — «Минимальный остаток»."
              />
            ) : (
              <div className="divide-y divide-border">
                {visibleStock.map((row) => <StockRow key={row.item_id} row={row} />)}
                {(hiddenStock > 0 || showAllStock) && stockRows.length > STOCK_ROWS_COLLAPSED && (
                  <button
                    type="button"
                    onClick={() => setShowAllStock((v) => !v)}
                    className="flex w-full items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-500/[0.06] dark:text-blue-300"
                  >
                    {showAllStock ? 'Свернуть' : `Показать ещё ${hiddenStock}`}
                    <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showAllStock ? 'rotate-180' : ''}`} />
                  </button>
                )}
                {beyondList > 0 && (showAllStock || stockRows.length <= STOCK_ROWS_COLLAPSED) && (
                  <Link href="/store/stock" className="block px-4 py-2.5 text-center text-xs font-medium text-muted-foreground hover:text-foreground">
                    Ещё {beyondList} — на складе
                  </Link>
                )}
              </div>
            )}
          </StoreSection>

          {/* Последние действия */}
          <StoreSection
            flush
            icon={<History className="h-4 w-4" />}
            title="Последние действия"
            action={
              <Link href="/store/movements" className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-foreground">
                Все движения <ArrowRight className="h-3 w-3" />
              </Link>
            }
          >
            {!loaded ? (
              <div className="space-y-3 px-4 py-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-3">
                    <Skeleton className="h-8 w-8 rounded-lg" />
                    <Skeleton className="h-4 flex-1" />
                    <Skeleton className="h-3 w-16" />
                  </div>
                ))}
              </div>
            ) : timeline.length === 0 ? (
              <StoreEmpty title="Действий пока нет" hint="Здесь появятся приёмки, заявки, списания и ревизии." />
            ) : (
              <div>
                {activityGroups.map((g) => (
                  <div key={g.key}>
                    <div className="border-b border-border bg-slate-50/70 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-white/[0.02]">{g.label}</div>
                    <div className="divide-y divide-border border-b border-border last:border-b-0">
                      {g.rows.map((e) => {
                        const m = activityMeta(e.entity_type, e.action)
                        const actor = (e.actor_staff?.full_name || '').trim()
                        const detail = activityDetail(e)
                        const Icon = m.icon
                        return (
                          <div key={e.id} className="flex items-center gap-3 px-4 py-2.5">
                            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-slate-100 dark:bg-white/5"><Icon className={`h-4 w-4 ${m.color}`} /></span>
                            <div className="min-w-0 flex-1 truncate text-sm text-body">
                              {m.phrase}
                              {detail ? <span className="text-muted-foreground"> · {detail}</span> : null}
                              {/* Без исполнителя — действие пришло с кассы или из Telegram; слово «Система» в каждой строке ничего не сообщает. */}
                              {actor ? <span className="text-muted-foreground"> · {actor}</span> : null}
                            </div>
                            <span className="shrink-0 text-xs tabular-nums text-slate-500">{new Date(e.created_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' })}</span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </StoreSection>
        </div>

        <div className="space-y-5">
          {/* Продажи за неделю */}
          {showSales && (
            <StoreSection
              icon={<Activity className="h-4 w-4" />}
              title="Продажи за неделю"
              subtitle={sales ? `${sales.totals.count} ${plural(sales.totals.count, ['чек', 'чека', 'чеков'])} · средний ${formatMoney(sales.totals.avg_check)}` : 'Считаю…'}
              action={
                <Link href="/store/sales" className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-foreground">
                  Аналитика <ArrowRight className="h-3 w-3" />
                </Link>
              }
            >
              {!sales ? (
                <Skeleton className="h-36 w-full" />
              ) : (
                <>
                  <div className="flex h-24 items-end gap-1.5">
                    {week.map((d, i) => {
                      const isToday = i === week.length - 1
                      return (
                        <div key={d.date} className="flex h-full flex-1 flex-col justify-end" title={`${new Date(`${d.date}T00:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })}: ${formatMoney(d.amount)} · ${d.count} ${plural(d.count, ['чек', 'чека', 'чеков'])}`}>
                          <div
                            className={`w-full rounded-md ${isToday ? 'bg-blue-600 dark:bg-blue-500' : 'bg-blue-500/25 dark:bg-blue-400/25'}`}
                            style={{ height: `${Math.max(d.amount > 0 ? 6 : 2, (d.amount / weekMax) * 100)}%` }}
                          />
                        </div>
                      )
                    })}
                  </div>
                  <div className="mt-1.5 flex gap-1.5">
                    {week.map((d, i) => (
                      <div key={d.date} className={`flex-1 text-center text-[10px] uppercase ${i === week.length - 1 ? 'font-semibold text-foreground' : 'text-slate-500'}`}>
                        {WEEKDAYS[new Date(`${d.date}T00:00:00Z`).getUTCDay()]}
                      </div>
                    ))}
                  </div>
                  {sales.top_items.length > 0 && (
                    <div className="mt-4 border-t border-border pt-3">
                      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <Trophy className="h-3 w-3" /> Лучше всего продаётся
                      </div>
                      <div className="space-y-1.5">
                        {sales.top_items.slice(0, 5).map((it, i) => (
                          <div key={it.name} className="flex items-center gap-2 text-sm">
                            <span className="w-4 shrink-0 text-xs tabular-nums text-slate-400">{i + 1}</span>
                            <span className="min-w-0 flex-1 truncate text-body" title={it.name}>{it.name}</span>
                            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{Number(it.qty).toLocaleString('ru-RU')} шт</span>
                            <span className="w-20 shrink-0 text-right font-medium tabular-nums text-foreground">{formatMoney(it.revenue)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </StoreSection>
          )}

          {/* Быстрые действия */}
          <StoreSection flush icon={<Zap className="h-4 w-4" />} title="Быстрые действия">
            <div className="divide-y divide-border">
              {QUICK_ACTIONS.map((a) => (
                <Link key={a.href} href={a.href} className="group flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-slate-50 dark:hover:bg-white/[0.03]">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-blue-500/10 text-blue-700 dark:text-blue-300"><a.icon className="h-4 w-4" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-foreground">{a.label}</div>
                    <div className="truncate text-[11px] text-muted-foreground">{a.note}</div>
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-foreground" />
                </Link>
              ))}
            </div>
          </StoreSection>

          <SupplierDebtsWidget />
        </div>
      </div>

      {/* Разделы — только там, где меню слева спрятано (телефон, узкий планшет) */}
      <div className="md:hidden">
        <div className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Разделы</div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {HUBS.map((h) => (
            <Link key={h.href} href={h.href} className={`${storeCard} flex flex-col gap-2.5 p-3.5 transition active:scale-[0.98]`}>
              <div className="grid h-9 w-9 place-items-center rounded-xl bg-blue-500/10 text-blue-700 dark:text-blue-300"><h.icon className="h-4 w-4" /></div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-foreground">{h.label}</div>
                <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{h.note}</div>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  )
}

function StockRow({ row }: { row: LowStockRow }) {
  const out = row.quantity <= 0
  const pct = row.threshold > 0 ? Math.max(0, Math.min(100, (row.quantity / row.threshold) * 100)) : 0
  const where = row.location_kind === 'warehouse' ? 'подсобка' : row.location_kind === 'showcase' ? 'витрина' : null
  return (
    <div className="flex items-center gap-3 px-4 py-2.5">
      <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${out ? 'bg-rose-500/10 text-rose-600 dark:text-rose-300' : 'bg-amber-500/10 text-amber-600 dark:text-amber-300'}`}>
        {out ? <PackageX className="h-4 w-4" /> : <Package className="h-4 w-4" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-foreground">{row.name}</div>
        <div className="truncate text-[11px] text-muted-foreground">
          {[where, row.location_name].filter(Boolean).join(' · ') || '—'}
          {(row.backroom_qty || 0) > 0 ? <span className="ml-1.5 rounded bg-sky-500/10 px-1.5 py-px font-medium text-sky-700 dark:text-sky-300">в подсобке {row.backroom_qty}</span> : null}
        </div>
      </div>
      <div className="w-28 shrink-0 sm:w-36">
        <div className="flex items-baseline justify-end gap-1 text-sm tabular-nums">
          <span className={`font-semibold ${out ? 'text-rose-600 dark:text-rose-300' : 'text-amber-600 dark:text-amber-300'}`}>{out ? 'нет' : row.quantity}</span>
          <span className="text-[11px] text-muted-foreground">/ порог {row.threshold}</span>
        </div>
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-slate-100 dark:bg-white/5">
          <div className={`h-full rounded-full ${out ? 'bg-rose-500' : 'bg-amber-500'}`} style={{ width: `${pct}%` }} />
        </div>
      </div>
    </div>
  )
}

const ACTIVITY_PHRASE: Record<string, string> = {
  'inventory-receipt:create': 'Приёмка создана',
  'inventory-receipt:create_posting': 'Оприходование',
  'inventory-receipt:update': 'Приёмка изменена',
  'inventory-receipt:delete': 'Приёмка удалена',
  'inventory-writeoff:create': 'Списание создано',
  'inventory-writeoff:cancel': 'Списание отменено',
  'inventory-request:create': 'Заявка создана',
  'inventory-request:approve': 'Заявка одобрена',
  'inventory-request:reject': 'Заявка отклонена',
  'inventory-request:issue': 'Заявка выдана',
  'inventory-request:receive': 'Заявка получена',
  'inventory-request:bulk-approve-full': 'Заявки одобрены пакетом',
  'inventory-request:bulk-approve': 'Заявки одобрены пакетом',
  'inventory-request:bulk-reject': 'Заявки отклонены пакетом',
  'inventory-request:bulk-issue': 'Заявки выданы пакетом',
  'inventory-request:bulk-receive': 'Заявки приняты пакетом',
  'inventory-revision:create': 'Ревизия создана',
  'inventory-revision:apply': 'Ревизия проведена',
  'inventory-audit-act:open': 'Ревизия начата',
  'inventory-audit-act:close': 'Ревизия закрыта',
  'inventory-audit-act:cancel': 'Ревизия отменена',
  'inventory-posting:create': 'Оприходование',
  'inventory-showcase-alloc:set_showcase': 'Остаток витрины изменён',
  'inventory-warehouse-alloc:set_warehouse': 'Остаток подсобки изменён',
  'inventory_warehouse_alloc:set_warehouse': 'Остаток подсобки изменён',
  'inventory-warehouse-alloc:backroom_bulk_upload': 'Подсобка загружена из Excel',
  'inventory-warehouse-stock:set_stock': 'Подсобка синхронизирована',
  'inventory-warehouse:alloc': 'Склад точки назначен',
}
const ENTITY_META: Record<string, { label: string; icon: any; color: string }> = {
  'inventory-receipt': { label: 'Приёмка', icon: PackagePlus, color: 'text-sky-500 dark:text-sky-300' },
  'inventory-writeoff': { label: 'Списание', icon: ArchiveX, color: 'text-rose-500 dark:text-rose-300' },
  'inventory-request': { label: 'Заявка', icon: ClipboardList, color: 'text-violet-500 dark:text-violet-300' },
  'inventory-revision': { label: 'Ревизия', icon: ScanSearch, color: 'text-amber-500 dark:text-amber-300' },
  'inventory-audit-act': { label: 'Ревизия', icon: ScanSearch, color: 'text-amber-500 dark:text-amber-300' },
  'inventory-posting': { label: 'Оприходование', icon: Package, color: 'text-emerald-500 dark:text-emerald-300' },
  'inventory-showcase-alloc': { label: 'Витрина', icon: Store, color: 'text-emerald-500 dark:text-emerald-300' },
  'inventory-warehouse-alloc': { label: 'Склад', icon: Warehouse, color: 'text-sky-500 dark:text-sky-300' },
  'inventory_warehouse_alloc': { label: 'Склад', icon: Warehouse, color: 'text-sky-500 dark:text-sky-300' },
  'inventory-warehouse-stock': { label: 'Склад', icon: Warehouse, color: 'text-sky-500 dark:text-sky-300' },
  'inventory-warehouse': { label: 'Склад', icon: Warehouse, color: 'text-sky-500 dark:text-sky-300' },
}
const ACTION_FALLBACK: Record<string, string> = {
  create: 'создано', create_posting: 'оприходование', approve: 'одобрено', reject: 'отклонено',
  cancel: 'отменено', update: 'изменено', delete: 'удалено', issue: 'выдано', receive: 'получено',
  apply: 'проведено', close: 'закрыто', open: 'открыто',
  'bulk-approve-full': 'одобрены пакетом', 'bulk-approve': 'одобрены пакетом',
  'bulk-reject': 'отклонены пакетом', 'bulk-issue': 'выданы пакетом', 'bulk-receive': 'приняты пакетом',
  set_warehouse: 'назначен', alloc: 'назначен',
}
function activityMeta(entity: string, action: string): { phrase: string; icon: any; color: string } {
  const meta = ENTITY_META[entity] || { label: String(entity || '').replace(/[-_]/g, ' '), icon: History, color: 'text-muted-foreground' }
  const phrase = ACTIVITY_PHRASE[`${entity}:${action}`] || `${meta.label} · ${ACTION_FALLBACK[action] || action}`
  return { phrase, icon: meta.icon, color: meta.color }
}

/** Короткая подробность из payload журнала: сумма, поставщик, сколько штук. */
function activityDetail(e: AuditTimelineEntry): string | null {
  const p = e.payload || {}
  const parts: string[] = []
  if (p.supplier_name) parts.push(String(p.supplier_name))
  if (p.company_name && !p.supplier_name) parts.push(String(p.company_name))
  const total = Number(p.total_amount ?? 0)
  if (total > 0) parts.push(formatMoney(total))
  if (Array.isArray(p.succeeded) && p.succeeded.length > 1) parts.push(`${p.succeeded.length} шт`)
  if (e.action === 'open' && Number(p.items) > 0) parts.push(`${p.items} позиций`)
  if ((e.action === 'set_showcase' || e.action === 'set_warehouse') && p.quantity != null) parts.push(`→ ${p.quantity}`)
  return parts.length ? parts.join(' · ') : null
}
