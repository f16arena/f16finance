'use client'

/**
 * Выгрузка зарплаты операторов и административных сотрудников по точкам — по начислению, а не по сумме к выплате.
 *
 * Начислено = оплата за смены + бонусы − штрафы. Долги и авансы не вычитаются:
 * это удержания из уже начисленного, точке они расход не уменьшают.
 * Операторов считает сервер (view=accrual) теми же расчётными периодами, что ведомость;
 * административных — эта страница: оклад за месяцы периода и корректировки по дате.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, Download, Loader2, Store } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { toast } from '@/components/ui/use-toast'
import { downloadReportPdf } from '@/lib/client/download-pdf'
import { NativeSelect } from '@/components/ui/native-select'
import { KIND_LABEL, KIND_SIZE, blockOptions, blockStart, currentMonth, monthLabel, monthOptions, monthsOfRange, periodDates, rangeLabel, shiftMonth, type PeriodKind } from '@/lib/core/month-period'
import { DEFAULT_STAFF_PAY_SCHEDULE, type StaffPaySchedule } from '@/lib/core/org-settings'
import { getStaffPeriodForMonth, slotAccrualBase } from '@/lib/domain/staff-salary-slot'

export type AccrualKind = {
  /** Заголовок блока и PDF: «Начислено операторам» */
  title: string
  /** Колонка с человеком: «Оператор» / «Сотрудник» */
  person: string
  /** Колонка постоянной части: «За смены» / «Оклад» */
  base: string
  /** Колонка «Смен» — у окладных её нет */
  shifts: boolean
  formula: string
  file: string
}
export const OPERATOR_ACCRUAL: AccrualKind = {
  title: 'Начислено операторам',
  person: 'Оператор',
  base: 'За смены',
  shifts: true,
  formula: 'Начислено = за смены + бонусы − штрафы. Долги и авансы не вычитаются — это уже удержания, а не расход точки.',
  file: 'Nachisleno_operatory',
}
export const STAFF_ACCRUAL: AccrualKind = {
  title: 'Начислено административным сотрудникам',
  person: 'Сотрудник',
  base: 'Оклад',
  shifts: false,
  formula: 'Начислено = оклад за месяцы периода + бонусы и доп. выходы − штрафы. Долги и авансы не вычитаются. Точка сотрудника — та, с которой проведена его последняя выплата зарплаты.',
  file: 'Nachisleno_administraciya',
}

/** Административные сотрудники: оклад за месяцы периода и корректировки по дате, точка — по последней выплате */
export function buildStaffAccrualByPoint(input: {
  staff: Array<{ id: string; name: string; base: number }>
  adjustments: Array<{ staff_id: string; kind: string; amount: number; date: string; status: string; source_payment_id?: string | number | null }>
  /** Месяцы периода, 'YYYY-MM' */
  months: string[]
  staffCompanyIds: Record<string, string>
  companyName: (id: string) => string
}): Point[] {
  const points = new Map<string, { name: string; rows: Row[] }>()
  for (const s of input.staff) {
    // Остаток и переплата по выплате (source_payment_id) — расчёты с человеком, а не начисление
    const own = input.adjustments.filter((a) => a.staff_id === s.id && a.status !== 'voided' && !a.source_payment_id && input.months.includes(String(a.date).slice(0, 7)))
    const sumOf = (kind: string) => own.filter((a) => a.kind === kind).reduce((sum, a) => sum + Number(a.amount || 0), 0)
    const bonus = sumOf('bonus')
    const fine = sumOf('fine')
    if (!Math.round(s.base) && !Math.round(bonus) && !Math.round(fine)) continue
    const companyId = input.staffCompanyIds[s.id] || ''
    const key = companyId || 'none'
    const point = points.get(key) || { name: companyId ? input.companyName(companyId) || 'Точка' : 'Точка не определена — выплат ещё не было', rows: [] }
    point.rows.push({ id: s.id, name: s.name, shifts: 0, base: s.base, bonus, fine, accrued: s.base + bonus - fine })
    points.set(key, point)
  }
  return Array.from(points, ([id, p]) => {
    const rows = p.rows.sort((x, y) => y.accrued - x.accrued || x.name.localeCompare(y.name, 'ru'))
    return { id, name: p.name, rows, total: sumRows(id, p.name, rows) }
  }).sort((x, y) => Number(x.id === 'none') - Number(y.id === 'none') || y.total.accrued - x.total.accrued)
}

type Row = { id: string; name: string; shifts: number; base: number; bonus: number; fine: number; accrued: number }
export type Point = { id: string; name: string; rows: Row[]; total: Row }

const money = (v: number) => `${Math.round(v || 0).toLocaleString('ru-RU')} ₸`
const th = 'px-3 py-2 text-left text-xs font-medium text-muted-foreground'
const thr = 'px-3 py-2 text-right text-xs font-medium text-muted-foreground'
const td = 'px-3 py-2 text-sm'
const tdr = 'px-3 py-2 text-right text-sm tabular-nums whitespace-nowrap'

const sumRows = (id: string, name: string, rows: Row[]): Row =>
  rows.reduce((acc, r) => ({ ...acc, shifts: acc.shifts + r.shifts, base: acc.base + r.base, bonus: acc.bonus + r.bonus, fine: acc.fine + r.fine, accrued: acc.accrued + r.accrued }), {
    id,
    name,
    shifts: 0,
    base: 0,
    bonus: 0,
    fine: 0,
    accrued: 0,
  })

export function AccrualByPoint({
  points,
  kind,
  period,
  fileTag,
  canExport,
  loading,
  toolbar,
}: {
  points: Point[]
  kind: AccrualKind
  period: string
  fileTag: string
  canExport: boolean
  loading: boolean
  toolbar?: ReactNode
}) {
  const grand = useMemo(() => sumRows('total', 'Итого', points.map((p) => p.total)), [points])
  const [busy, setBusy] = useState<string | null>(null)

  const exportPdf = async (only?: Point) => {
    const list = only ? [only] : points
    setBusy(only ? only.id : 'all')
    try {
      const right = 'right' as const
      const columns = [
        { key: 'name', label: kind.person },
        ...(kind.shifts ? [{ key: 'shifts', label: 'Смен', align: right }] : []),
        { key: 'base', label: kind.base, align: right },
        { key: 'bonus', label: 'Бонусы', align: right },
        { key: 'fine', label: 'Штрафы', align: right },
        { key: 'accrued', label: 'Начислено', align: right },
      ]
      const line = (r: Row, name = r.name) => ({ name, shifts: r.shifts, base: Math.round(r.base), bonus: Math.round(r.bonus), fine: Math.round(r.fine), accrued: Math.round(r.accrued) })
      const sections = [
        ...(list.length > 1
          ? [{ title: 'Сводно по точкам', columns: [{ key: 'name', label: 'Точка' }, ...columns.slice(1)], rows: list.map((p) => line(p.total)), total: line(grand, 'ИТОГО') }]
          : []),
        ...list.map((p) => ({ title: p.name, dense: true, columns, rows: p.rows.map((r) => line(r)), total: line(p.total, 'ИТОГО') })),
      ]
      const tail = only ? `_${only.name.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 40)}` : ''
      await downloadReportPdf(
        'table',
        { meta: { title: only ? `${kind.title} — ${only.name}` : `${kind.title} по точкам`, period, generated: new Date().toLocaleString('ru-RU') }, sections },
        `${kind.file}_${fileTag}${tail}`,
      )
    } catch (e: any) {
      toast({ title: 'Не удалось сформировать PDF', description: e?.message, variant: 'destructive' })
    } finally {
      setBusy(null)
    }
  }

  const cells = (r: Row, strong = false) => (
    <>
      {kind.shifts ? <td className={tdr}>{r.shifts || '—'}</td> : null}
      <td className={tdr}>{money(r.base)}</td>
      <td className={`${tdr} ${Math.round(r.bonus) ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'}`}>{Math.round(r.bonus) ? `+${money(r.bonus)}` : '—'}</td>
      <td className={`${tdr} ${Math.round(r.fine) ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'}`}>{Math.round(r.fine) ? `−${money(r.fine)}` : '—'}</td>
      <td className={`${tdr} ${strong ? 'font-bold' : 'font-semibold'}`}>{money(r.accrued)}</td>
    </>
  )
  const head = (first: string) => (
    <thead className="bg-surface-muted">
      <tr>
        <th className={th}>{first}</th>
        {kind.shifts ? <th className={thr}>Смен</th> : null}
        <th className={thr}>{kind.base}</th>
        <th className={thr}>Бонусы</th>
        <th className={thr}>Штрафы</th>
        <th className={thr}>Начислено</th>
      </tr>
    </thead>
  )
  const pdfButton = (key: string, label: string, onClick: () => void) =>
    canExport ? (
      <Button variant="outline" size="sm" disabled={busy !== null || loading} onClick={onClick}>
        {busy === key ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} {label}
      </Button>
    ) : null

  if (!points.length) {
    return (
      <Card className="gap-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Store className="h-4 w-4 text-violet-500" /> {kind.title} по точкам
          </h2>
          {toolbar}
        </div>
        <p className="text-sm text-muted-foreground">{loading ? 'Считаем…' : `${period}: начислений нет.`}</p>
      </Card>
    )
  }

  return (
    <div className={loading ? 'space-y-5 opacity-60' : 'space-y-5'}>
      <Card className="gap-0 p-5">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Store className="h-4 w-4 text-violet-500" /> {kind.title} по точкам
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">{period}. {kind.formula}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {toolbar}
            {pdfButton('all', 'PDF по всем точкам', () => void exportPdf())}
          </div>
        </div>
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[640px]">
            {head('Точка')}
            <tbody>
              {points.map((p) => (
                <tr key={p.id} className="border-b border-border">
                  <td className={`${td} font-medium`}>
                    {p.name} <span className="text-xs font-normal text-muted-foreground">· {p.rows.length} чел.</span>
                  </td>
                  {cells(p.total)}
                </tr>
              ))}
              <tr className="bg-surface-muted/60">
                <td className={`${td} font-bold`}>Итого</td>
                {cells(grand, true)}
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      {points.map((p) => (
        <Card key={p.id} className="gap-0 p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold">{p.name}</h2>
            {pdfButton(p.id, 'PDF точки', () => void exportPdf(p))}
          </div>
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full min-w-[640px]">
              {head(kind.person)}
              <tbody>
                {p.rows.map((r) => (
                  <tr key={r.id} className="border-b border-border">
                    <td className={`${td} font-medium`}>{r.name}</td>
                    {cells(r)}
                  </tr>
                ))}
                <tr className="bg-surface-muted/60">
                  <td className={`${td} font-bold`}>Итого по точке</td>
                  {cells(p.total, true)}
                </tr>
              </tbody>
            </table>
          </div>
        </Card>
      ))}
    </div>
  )
}

// ─── Вкладка: период как в ОПиУ, операторы и административные сотрудники ─────

type TabStaffMember = { id: string; full_name: string; short_name: string | null; monthly_salary: number; source_type?: 'staff' | 'operator'; dismissed_at?: string | null; dismissal_date?: string | null }
type TabStaffData = {
  staff: TabStaffMember[]
  adjustments: Array<{ staff_id: string; kind: string; amount: number; date: string; status: string; source_payment_id?: string | number | null }>
  payments: Array<{ staff_id: string; pay_date: string; period_month?: string | null }>
  paySchedule?: StaffPaySchedule
  staffCompanyIds?: Record<string, string>
}

/**
 * Оклад сотрудника за месяцы периода. Даты приёма в базе нет, поэтому начисляем
 * с первого месяца, где у человека есть выплата или корректировка (у нового —
 * с текущего), и не дальше текущего месяца; уволенному — по день увольнения.
 */
export function staffBaseForMonths(s: TabStaffMember, months: string[], data: Pick<TabStaffData, 'adjustments' | 'payments' | 'paySchedule'>, today = currentMonth()): number {
  const schedule = data.paySchedule || DEFAULT_STAFF_PAY_SCHEDULE
  const seen = [
    ...data.payments.filter((p) => p.staff_id === s.id).map((p) => String(p.period_month || p.pay_date).slice(0, 7)),
    ...data.adjustments.filter((a) => a.staff_id === s.id).map((a) => String(a.date).slice(0, 7)),
  ].filter((m) => /^\d{4}-\d{2}$/.test(m))
  const first = seen.length ? seen.reduce((a, b) => (a < b ? a : b)) : today
  const slots = schedule.kind === 'monthly' ? (['first'] as const) : (['first', 'second'] as const)
  let base = 0
  for (const month of months) {
    if (month < first || month > today) continue
    for (const slot of slots) base += slotAccrualBase(s, getStaffPeriodForMonth(month, slot, schedule))
  }
  return base
}

export function AccrualTab({ companies, staffData, canExport }: { companies: Array<{ id: string; name: string | null; code: string | null }>; staffData: TabStaffData | null; canExport: boolean }) {
  const MONTH_OPTIONS = useMemo(() => monthOptions(), [])
  const [kind, setKind] = useState<PeriodKind>('month')
  const [anchor, setAnchor] = useState(currentMonth())
  const [customFrom, setCustomFrom] = useState(currentMonth())
  const [customTo, setCustomTo] = useState(currentMonth())
  const [from, to] = kind === 'custom' ? (customFrom <= customTo ? [customFrom, customTo] : [customTo, customFrom]) : [anchor, shiftMonth(anchor, KIND_SIZE[kind] - 1)]
  const period = rangeLabel(from, to)
  const fileTag = from === to ? from : `${from}_${to}`

  const changeKind = (next: PeriodKind) => {
    const ref = to > currentMonth() ? currentMonth() : to
    if (next === 'custom') {
      setCustomFrom(from)
      setCustomTo(ref < from ? from : ref)
    } else setAnchor(blockStart(ref, KIND_SIZE[next]))
    setKind(next)
  }

  const [points, setPoints] = useState<Point[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    const { dateFrom, dateTo } = periodDates(from, to)
    fetch(`/api/admin/salary?view=accrual&dateFrom=${dateFrom}&dateTo=${dateTo}`, { cache: 'no-store' })
      .then(async (res) => {
        const body = await res.json().catch(() => null)
        if (!res.ok || !body?.ok) throw new Error(body?.error || 'Не удалось посчитать начисления')
        if (!cancelled) setPoints(body.data.points || [])
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message || 'Ошибка загрузки')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [from, to])

  const staffPoints = useMemo(() => {
    if (!staffData) return null
    const months = monthsOfRange(from, to)
    return buildStaffAccrualByPoint({
      // Строки «из операторов» — учётки операторов для долгов кассы, оклада у них нет
      staff: staffData.staff.filter((s) => s.source_type !== 'operator').map((s) => ({ id: s.id, name: s.full_name || s.short_name || s.id, base: staffBaseForMonths(s, months, staffData) })),
      adjustments: staffData.adjustments,
      months,
      staffCompanyIds: staffData.staffCompanyIds || {},
      companyName: (id) => companies.find((c) => c.id === id)?.name || companies.find((c) => c.id === id)?.code || '',
    })
  }, [staffData, from, to, companies])

  return (
    <div className="space-y-5">
      <Card className="flex-row flex-wrap items-center gap-2 p-4">
        <span className="text-sm text-muted-foreground">Период начисления:</span>
        <NativeSelect className="h-9 w-auto" value={kind} onChange={(e) => changeKind(e.target.value as PeriodKind)} aria-label="Вид периода">
          {(Object.keys(KIND_LABEL) as PeriodKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </NativeSelect>
        {kind === 'custom' ? (
          <>
            <NativeSelect className="h-9 w-auto" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} aria-label="С месяца">
              {MONTH_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  с {monthLabel(m).toLowerCase()}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect className="h-9 w-auto" value={customTo} onChange={(e) => setCustomTo(e.target.value)} aria-label="По месяц">
              {MONTH_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  по {monthLabel(m).toLowerCase()}
                </option>
              ))}
            </NativeSelect>
          </>
        ) : (
          <NativeSelect className="h-9 w-auto" value={anchor} onChange={(e) => setAnchor(e.target.value)} aria-label="Период">
            {blockOptions(kind).map((start) => (
              <option key={start} value={start}>
                {rangeLabel(start, shiftMonth(start, KIND_SIZE[kind] - 1))}
              </option>
            ))}
          </NativeSelect>
        )}
        {loading ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
      </Card>

      {error ? (
        <Card className="flex-row items-center gap-2 border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-700 dark:text-rose-300">
          <AlertTriangle className="h-4 w-4 shrink-0" /> {error}
        </Card>
      ) : (
        <AccrualByPoint points={points} kind={OPERATOR_ACCRUAL} period={period} fileTag={fileTag} canExport={canExport} loading={loading} />
      )}

      {staffPoints ? <AccrualByPoint points={staffPoints} kind={STAFF_ACCRUAL} period={period} fileTag={fileTag} canExport={canExport} loading={false} /> : null}
    </div>
  )
}
