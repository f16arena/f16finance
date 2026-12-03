'use client'

import { useEffect, useState } from 'react'
import { Boxes, CalendarRange, Coins, Download, Loader2, Skull, TrendingUp, Truck } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { StoreSection, StoreStat, StoreStatGrid } from '@/components/store/store-ui'
import { useStoreScope } from '@/components/store/store-scope'

// Отчёт за месяц на странице «AI-разбор магазина»: главные цифры месяца против
// предыдущего и кнопка «Скачать PDF» с полным разбором (закуп, остатки по дням,
// новинки, мёртвый груз, цены, объяснение простыми словами). Отчёт строится по
// запросу за любой завершённый месяц — с 1-го числа прошлый месяц уже готов.

type Side = {
  revenue: number; perDay: number; checks: number; avgCheck: number; gp: number; margin: number
  purchase: number; posting: number; manual: number; inflow: number
  stockStart: number; stockEnd: number; debtTotal: number
}
type Summary = {
  ok: boolean
  error?: string
  months: string[]
  month: string
  storeName: string
  cur: Side
  prev: Side
  peak: { date: string; value: number }
  stock: { showcase: number; warehouse: number; skus: number }
  dead: { count: number; value: number }
  slow: { count: number; value: number }
  outOfStock: number
  monthBuy: { received: number; left: number }
  fresh: { count: number; cost: number; revenue: number }
  prices: { compared: number; up: number; down: number; upImpact: number; downImpact: number }
}

const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
const monthLabel = (m: string) => {
  const [y, mm] = m.split('-').map(Number)
  const name = MONTHS[mm - 1] || m
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${y}`
}
const fmt = (v: number) => new Intl.NumberFormat('ru-RU').format(Math.round(v || 0))
const money = (v: number) => fmt(v) + ' ₸'
const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`

/** «было X · +4,6%» — словами и с разницей, цвет плитки задаётся отдельно по смыслу. */
function was(prev: number, cur: number) {
  if (!prev) return 'в прошлом месяце не было'
  const pct = ((cur - prev) / prev) * 100
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : ''
  return `было ${money(prev)} · ${sign}${Math.abs(pct).toFixed(1).replace('.', ',')}%`
}
const toneUp = (prev: number, cur: number) => (!prev || cur === prev ? 'neutral' : cur > prev ? 'emerald' : 'rose') as 'neutral' | 'emerald' | 'rose'

export function StoreMonthlyReportCard() {
  const { storeCompanyId } = useStoreScope()
  const [month, setMonth] = useState('')
  const [data, setData] = useState<Summary | null>(null)
  const [loading, setLoading] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const query = (extra = '') => {
    const p = new URLSearchParams()
    if (month) p.set('month', month)
    if (storeCompanyId) p.set('company_id', storeCompanyId)
    return `/api/admin/store/monthly-report?${p.toString()}${extra}`
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    fetch(query(), { cache: 'no-store' })
      .then(async (res) => {
        const j = (await res.json().catch(() => null)) as Summary | null
        if (cancelled) return
        if (!res.ok || !j?.ok) {
          setError(j?.error || 'Не удалось построить отчёт за месяц')
          setData(null)
        } else {
          setData(j)
        }
      })
      .catch(() => { if (!cancelled) { setError('Сеть недоступна'); setData(null) } })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, storeCompanyId])

  const download = async () => {
    setDownloading(true)
    setError(null)
    try {
      const res = await fetch(query('&format=pdf'), { cache: 'no-store' })
      if (!res.ok) {
        const j = await res.json().catch(() => null)
        throw new Error(j?.error || 'Не удалось сформировать PDF')
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `Магазин_разбор_${monthLabel(data?.month || month).replace(' ', '_')}.pdf`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (e: any) {
      setError(e?.message || 'Не удалось сформировать PDF')
    } finally {
      setDownloading(false)
    }
  }

  const months = data?.months || []
  const selected = data?.month || month
  const c = data?.cur
  const p = data?.prev

  return (
    <StoreSection
      title="Отчёт за месяц"
      subtitle="Продажи, закуп и остатки против прошлого месяца — полный разбор в PDF"
      icon={<CalendarRange className="h-4 w-4" />}
      action={
        <div className="flex items-center gap-2">
          <NativeSelect
            aria-label="Месяц отчёта"
            className="w-40"
            value={selected}
            onChange={(e) => setMonth(e.target.value)}
            disabled={loading || !months.length}
          >
            {months.length ? months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>) : <option value="">—</option>}
          </NativeSelect>
          <Button size="sm" onClick={download} disabled={downloading || loading || !data}>
            {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{downloading ? 'Формирую…' : 'Скачать PDF'}</span>
          </Button>
        </div>
      }
    >
      {error ? (
        <div className="mb-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-700 dark:text-rose-200">{error}</div>
      ) : null}
      {loading && !data ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Считаю месяц…
        </div>
      ) : c && p && data ? (
        <div className={`space-y-3 ${loading ? 'opacity-60' : ''}`}>
          <StoreStatGrid cols={3}>
            <StoreStat label="Выручка" value={money(c.revenue)} tone={toneUp(p.revenue, c.revenue)} icon={<Coins className="h-4 w-4" />} hint={was(p.revenue, c.revenue)} />
            <StoreStat label="Валовая прибыль" value={money(c.gp)} tone={toneUp(p.gp, c.gp)} icon={<TrendingUp className="h-4 w-4" />} hint={`маржа ${c.margin.toFixed(1).replace('.', ',')}% · ${was(p.gp, c.gp)}`} />
            <StoreStat label="Завезли товара" value={money(c.inflow)} icon={<Truck className="h-4 w-4" />} hint={`${was(p.inflow, c.inflow)} · из завоза ещё лежит ${money(data.monthBuy.left)}`} />
            <StoreStat label="Товара на конец месяца" value={money(c.stockEnd)} icon={<Boxes className="h-4 w-4" />} hint={`витрина ${money(data.stock.showcase)} · склад ${money(data.stock.warehouse)} · пик ${dm(data.peak.date)} — ${money(data.peak.value)}`} />
            <StoreStat label="Не двигается" value={money(data.dead.value + data.slow.value)} tone={data.dead.value + data.slow.value > 0 ? 'amber' : 'neutral'} icon={<Skull className="h-4 w-4" />} hint={`${data.dead.count} поз. без продаж · ${data.slow.count} поз. с запасом на 90+ дней`} />
            <StoreStat
              label="Закупочные цены"
              value={data.prices.compared ? `${data.prices.up} ↑ · ${data.prices.down} ↓` : '—'}
              tone={data.prices.upImpact + data.prices.downImpact > 0 ? 'rose' : 'neutral'}
              hint={data.prices.compared ? `из ${data.prices.compared} повторных товаров · переплата ${money(data.prices.upImpact)}, экономия ${money(-data.prices.downImpact)}` : 'повторных завозов не было'}
            />
          </StoreStatGrid>
          <p className="text-xs text-muted-foreground">
            В PDF — все приёмки и их состав, остатки витрины и склада на каждый день, новинки, мёртвый груз, что закончилось, долги и объяснение простыми словами. Закуп и остатки — в закупочных ценах, ревизии не учитываются.
          </p>
        </div>
      ) : null}
    </StoreSection>
  )
}
