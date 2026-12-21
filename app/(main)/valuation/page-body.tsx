'use client'

import { useCallback, useEffect, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AlertTriangle, Building2, Loader2, Minus, RefreshCw, TrendingDown, TrendingUp } from 'lucide-react'

import { Card } from '@/components/ui/card'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { formatMoney } from '@/lib/core/format'

type Factor = {
  key: string
  label: string
  status: 'good' | 'neutral' | 'bad'
  effect: number
  note: string
}

type MonthRow = { month: string; revenue: number; ebitda: number; net_profit: number; ebitda_margin: number }
type Range = { low: number; mid: number; high: number }
type OwnerDependency = 'independent' | 'partial' | 'owner'

type ValuationData = {
  period: { start: string; end: string }
  owner_dependency: OwnerDependency | null
  active_months: number
  enough_history: boolean
  annualized: boolean
  revenue_12mo: number
  ebitda_12mo: number
  ebitda_prev_12mo: number
  ebitda_comparable_12mo: number
  comparable_months: number
  net_profit_12mo: number
  ebitda_margin: number
  trend_pct: number | null
  margin_cv: number | null
  profitable: boolean
  multiple: { base: number; low: number; mid: number; high: number }
  business_value: Range
  stock_value: number
  supplier_debt: number
  valuation: Range
  payback_months: number | null
  factors: Factor[]
  monthly: MonthRow[]
  incomplete_months: Array<{ month: string; company: string; days: number; expectedDays: number }>
}

const OWNER_KEY = 'orda:valuation:owner'
const OWNER_OPTIONS: Array<{ value: OwnerDependency; label: string; hint: string }> = [
  { value: 'independent', label: 'Да, работает без меня', hint: 'есть управляющие и процессы' },
  { value: 'partial', label: 'Частично', hint: 'ключевые решения на мне' },
  { value: 'owner', label: 'Нет, всё на мне', hint: 'без меня встанет' },
]

const MONTHS_SHORT = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек']

function fmtMonth(key: string) {
  const [y, m] = key.split('-')
  return `${MONTHS_SHORT[Number(m) - 1] || m} ${String(y).slice(2)}`
}
function fmtMln(v: number) {
  return `${(v / 1_000_000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} млн ₸`
}
function fmtDate(iso: string) {
  const [y, m, d] = iso.split('-')
  return `${d}.${m}.${y}`
}
function fmtPayback(months: number) {
  if (months < 12) return `${months} мес.`
  const years = months / 12
  return `${months} мес. (≈ ${years.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} года)`
}

export default function ValuationPage() {
  const [owner, setOwner] = useState<OwnerDependency | null>(null)
  const [ownerReady, setOwnerReady] = useState(false)
  const [data, setData] = useState<ValuationData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const saved = window.localStorage.getItem(OWNER_KEY) as OwnerDependency | null
    if (saved && OWNER_OPTIONS.some((o) => o.value === saved)) setOwner(saved)
    setOwnerReady(true)
  }, [])

  const load = useCallback(async (ownerValue: OwnerDependency | null) => {
    setLoading(true)
    setError(null)
    try {
      const qs = ownerValue ? `?owner=${ownerValue}` : ''
      const res = await fetch(`/api/admin/valuation${qs}`, { cache: 'no-store' })
      const json = await res.json().catch(() => null)
      if (!res.ok || !json?.ok) throw new Error(json?.error || 'Не удалось загрузить оценку')
      setData(json.data || null)
    } catch (err: any) {
      setError(err?.message || 'Ошибка загрузки')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (ownerReady) void load(owner)
  }, [ownerReady, owner, load])

  const chooseOwner = (value: OwnerDependency) => {
    setOwner(value)
    window.localStorage.setItem(OWNER_KEY, value)
  }

  if (loading && !data) {
    return (
      <div className="app-page-wide flex items-center justify-center py-24">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="app-page-wide space-y-4">
        <Card className="border-rose-500/30 bg-rose-500/10 p-5 text-sm text-rose-700 dark:text-rose-200">
          {error || 'Недостаточно данных для оценки бизнеса. Нужна история доходов и расходов хотя бы за полгода.'}
        </Card>
      </div>
    )
  }

  const trend = data.trend_pct
  const trendColor =
    trend == null || trend === 0
      ? 'text-muted-foreground'
      : trend > 0
        ? 'text-emerald-600 dark:text-emerald-300'
        : 'text-rose-600 dark:text-rose-300'
  const chartData = data.monthly.map((m) => ({ month: fmtMonth(m.month), EBITDA: m.ebitda }))

  return (
    <div className="app-page-wide space-y-6">
      <AdminPageHeader
        title="Оценка бизнеса"
        description={`За сколько можно продать · по ОПиУ за ${fmtDate(data.period.start)} — ${fmtDate(data.period.end)}`}
        icon={<Building2 className="h-5 w-5" />}
        accent="emerald"
        backHref="/"
        actions={
          <button
            onClick={() => void load(owner)}
            className="grid h-10 w-10 place-items-center rounded-xl border border-border bg-slate-50 dark:bg-white/[0.04] text-muted-foreground transition hover:bg-slate-100 dark:hover:bg-white/[0.08] hover:text-foreground"
            title="Обновить"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          </button>
        }
      />

      {/* Цена продажи */}
      <Card className="overflow-hidden border-amber-500/30 bg-gradient-to-br from-amber-500/[0.08] to-blue-600/[0.03] p-6">
        <p className="text-[11px] uppercase tracking-widest text-amber-700 dark:text-amber-300/80">Ориентировочная цена продажи</p>
        {!data.enough_history ? (
          <p className="mt-2 text-lg font-semibold text-foreground">
            Мало истории: выручка есть только за {data.active_months} мес. из последних 12. Для оценки нужно хотя бы полгода учёта.
          </p>
        ) : !data.profitable ? (
          <>
            <p className="mt-2 text-lg font-semibold text-rose-700 dark:text-rose-200">
              Бизнес убыточен на уровне EBITDA — по прибыли его не оценить, покупатель заплатит только за имущество.
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Товар на складах и витринах: <span className="font-semibold text-foreground">{formatMoney(data.stock_value)}</span>
              {data.supplier_debt > 0 && <> · долги поставщикам: {formatMoney(data.supplier_debt)}</>}
            </p>
          </>
        ) : (
          <>
            <p className="mt-2 text-2xl font-bold tabular-nums text-amber-700 dark:text-amber-200 sm:text-4xl">
              {fmtMln(data.valuation.low)} — {fmtMln(data.valuation.high)}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Скорее всего: <span className="font-semibold text-foreground">{formatMoney(data.valuation.mid)}</span>
              {data.payback_months != null && (
                <>
                  {' '}· окупится у покупателя за <span className="font-semibold text-foreground">{fmtPayback(data.payback_months)}</span>
                </>
              )}
            </p>
            {data.annualized && (
              <p className="mt-2 text-xs text-muted-foreground">
                Учёт ведётся {data.active_months} мес. — годовые цифры досчитаны по среднему месяцу.
              </p>
            )}
          </>
        )}
      </Card>

      {/* Из чего складывается цена */}
      {data.enough_history && (
        <Card className="border-border bg-white p-5 dark:bg-white/[0.02]">
          <h2 className="text-sm font-semibold">Из чего складывается цена</h2>
          <div className="mt-3 divide-y divide-border text-sm">
            <div className="flex items-center justify-between gap-3 py-2">
              <span>
                Сам бизнес
                <span className="block text-[11px] text-muted-foreground">
                  EBITDA за год {formatMoney(data.ebitda_12mo)} × {data.multiple.mid}
                </span>
              </span>
              <span className="font-semibold tabular-nums">{formatMoney(data.business_value.mid)}</span>
            </div>
            <div className="flex items-center justify-between gap-3 py-2">
              <span>
                + Товар на складах и витринах
                <span className="block text-[11px] text-muted-foreground">по закупочной цене, оплачивается отдельно</span>
              </span>
              <span className="font-semibold tabular-nums text-emerald-600 dark:text-emerald-300">+{formatMoney(data.stock_value)}</span>
            </div>
            <div className="flex items-center justify-between gap-3 py-2">
              <span>
                − Долги поставщикам
                <span className="block text-[11px] text-muted-foreground">открытые, переходят покупателю или гасятся из цены</span>
              </span>
              <span className={`font-semibold tabular-nums ${data.supplier_debt > 0 ? 'text-rose-600 dark:text-rose-300' : 'text-muted-foreground'}`}>
                {data.supplier_debt > 0 ? `−${formatMoney(data.supplier_debt)}` : 'нет'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 pt-3">
              <span className="font-semibold">Цена продажи</span>
              <span className="text-lg font-bold tabular-nums text-amber-700 dark:text-amber-200">{formatMoney(data.valuation.mid)}</span>
            </div>
          </div>
        </Card>
      )}

      {/* Показатели */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card className="border-border bg-white p-4 dark:bg-white/[0.02]">
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground">EBITDA за 12 мес</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{formatMoney(data.ebitda_12mo)}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Выручка {formatMoney(data.revenue_12mo)} · чистая прибыль {formatMoney(data.net_profit_12mo)}
          </p>
        </Card>
        <Card className="border-border bg-white p-4 dark:bg-white/[0.02]">
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground">EBITDA-маржа</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{data.ebitda_margin}%</p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {data.margin_cv != null
              ? `Стабильность: ${data.margin_cv < 0.2 ? 'высокая' : data.margin_cv > 0.5 ? 'низкая' : 'средняя'}`
              : 'Стабильность: мало данных'}
          </p>
        </Card>
        <Card className="border-border bg-white p-4 dark:bg-white/[0.02]">
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground">Тренд год к году</p>
          {trend == null ? (
            <>
              <p className="mt-1 flex items-center gap-1.5 text-2xl font-bold text-muted-foreground">
                <Minus className="h-5 w-5" /> мало истории
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                С прошлым годом сравнимы {data.comparable_months} мес., нужно хотя бы 6
              </p>
            </>
          ) : (
            <>
              <p className={`mt-1 flex items-center gap-1.5 text-2xl font-bold tabular-nums ${trendColor}`}>
                {trend > 0 ? <TrendingUp className="h-5 w-5" /> : trend < 0 ? <TrendingDown className="h-5 w-5" /> : <Minus className="h-5 w-5" />}
                {trend > 0 ? '+' : ''}
                {trend}%
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                EBITDA за {data.comparable_months} мес.: было {formatMoney(data.ebitda_prev_12mo)} → стало {formatMoney(data.ebitda_comparable_12mo)}
              </p>
            </>
          )}
        </Card>
      </div>

      {/* Работает ли бизнес без владельца */}
      <Card className="border-border bg-white p-5 dark:bg-white/[0.02]">
        <h2 className="text-sm font-semibold">Бизнес работает без вас?</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Система этого не видит, а покупатель смотрит в первую очередь: от ответа мультипликатор меняется на ±0,5.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
          {OWNER_OPTIONS.map((o) => {
            const active = owner === o.value
            return (
              <button
                key={o.value}
                type="button"
                onClick={() => chooseOwner(o.value)}
                className={`rounded-xl border px-3 py-2.5 text-left transition ${
                  active
                    ? 'border-amber-500/60 bg-amber-500/10'
                    : 'border-border bg-slate-50 hover:bg-slate-100 dark:bg-white/[0.02] dark:hover:bg-white/[0.05]'
                }`}
              >
                <span className="block text-sm font-medium">{o.label}</span>
                <span className="block text-[11px] text-muted-foreground">{o.hint}</span>
              </button>
            )
          })}
        </div>
      </Card>

      {/* Как сложился мультипликатор */}
      <Card className="border-border bg-white p-5 dark:bg-white/[0.02]">
        <h2 className="text-sm font-semibold">Как сложился мультипликатор</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          База {data.multiple.base}× годовой EBITDA, поправки ниже, итог в пределах 1,5–4× → {data.multiple.mid}× (вилка {data.multiple.low}–{data.multiple.high}×)
        </p>
        <div className="mt-4 space-y-2">
          {data.factors.map((f) => {
            const dot = f.status === 'good' ? 'bg-emerald-400' : f.status === 'bad' ? 'bg-rose-400' : 'bg-slate-300 dark:bg-white/30'
            const effectText = f.effect === 0 ? '—' : `${f.effect > 0 ? '+' : ''}${f.effect}×`
            const effectColor =
              f.effect > 0 ? 'text-emerald-600 dark:text-emerald-300' : f.effect < 0 ? 'text-rose-600 dark:text-rose-300' : 'text-muted-foreground'
            return (
              <div key={f.key} className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/[0.06] dark:bg-white/[0.02]">
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dot}`} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium">{f.label}</p>
                    <span className={`shrink-0 text-sm font-bold tabular-nums ${effectColor}`}>{effectText}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">{f.note}</p>
                </div>
              </div>
            )
          })}
        </div>
      </Card>

      {/* EBITDA по месяцам */}
      <Card className="border-border bg-white p-5 dark:bg-white/[0.02]">
        <h2 className="text-sm font-semibold">EBITDA по месяцам</h2>
        <div className="mt-3 h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.35} vertical={false} />
              <XAxis dataKey="month" stroke="#94a3b8" fontSize={10} tickLine={false} axisLine={false} interval="preserveStartEnd" />
              <YAxis stroke="#94a3b8" fontSize={10} tickLine={false} axisLine={false} width={48} tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`} />
              <Tooltip formatter={(v: any) => formatMoney(Number(v))} />
              <Bar dataKey="EBITDA" radius={[4, 4, 0, 0]}>
                {chartData.map((entry, i) => (
                  <Cell key={i} fill={entry.EBITDA >= 0 ? '#10b981' : '#f43f5e'} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        {data.incomplete_months.length > 0 && (
          <p className="mt-3 flex items-start gap-2 text-[11px] text-amber-700 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              Есть месяцы с неполной выручкой:{' '}
              {data.incomplete_months.map((m) => `${fmtMonth(m.month)} ${m.company} (${m.days} из ${m.expectedDays} дн.)`).join(', ')}. Оценка
              по ним занижена.
            </span>
          </p>
        )}
      </Card>

      <Card className="border-border bg-white p-4 text-[11px] leading-relaxed text-muted-foreground dark:bg-white/[0.02]">
        <p className="font-medium text-foreground/80">Как читать эту оценку</p>
        <p className="mt-1">
          Это ориентир, а не официальная оценка. Малый бизнес в Казахстане обычно продают за окупаемость 1,5–3 года, поэтому
          мультипликатор держится в пределах 1,5–4× годовой EBITDA. Реальная цена зависит и от того, что система не видит:
          договор аренды и его срок, состояние оборудования, бренд, прозрачность учёта (недокументированный нал в оценку не
          идёт).
        </p>
        <p className="mt-1.5">
          Прибыль — та же, что на странице «Прибыльность»: EBITDA = выручка − себестоимость − операционные расходы − ФОТ и
          налоги на зарплату − комиссии POS. Товар — остатки по закупочной цене. Долги — открытые долги поставщикам.
        </p>
      </Card>
    </div>
  )
}
