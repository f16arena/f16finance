'use client'

/**
 * Выгрузка зарплаты операторов по точкам — по начислению, а не по сумме к выплате.
 *
 * Начислено = оплата за смены + бонусы − штрафы. Долги и авансы не вычитаются:
 * это удержания из уже начисленного, точке они расход не уменьшают.
 * Цифры — те же разбивки по точкам, что в карточке оператора (companyAllocations).
 */

import { useMemo, useState } from 'react'
import { Download, Loader2, Store } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { toast } from '@/components/ui/use-toast'
import { downloadReportPdf } from '@/lib/client/download-pdf'
import { getOperatorDisplayName } from '@/lib/core/operator-name'

type AccrualAllocation = { companyId: string; companyCode: string | null; companyName: string | null; accruedAmount: number; bonusAmount: number; fineAmount: number; manualDebtAmount?: number }
type AccrualOperator = {
  operator: { id: string; name: string; short_name: string | null; full_name: string | null }
  week: { companyAllocations: AccrualAllocation[]; shifts: Array<{ companyCode: string | null; companyName: string | null }> }
}

type Row = { id: string; name: string; shifts: number; base: number; bonus: number; fine: number; accrued: number }
type Point = { id: string; name: string; rows: Row[]; total: Row }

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

export function buildAccrualByPoint(operators: AccrualOperator[]): Point[] {
  const points = new Map<string, { name: string; rows: Row[] }>()
  for (const { operator, week } of operators) {
    for (const a of week.companyAllocations) {
      // Ручной долг исторически лежит внутри штрафов — в начисление он не входит
      const fine = Math.max(0, a.fineAmount - (a.manualDebtAmount || 0))
      const shifts = week.shifts.filter((s) => (a.companyCode ? s.companyCode === a.companyCode : s.companyName === a.companyName)).length
      const accrued = a.accruedAmount + a.bonusAmount - fine
      if (!shifts && !Math.round(a.accruedAmount) && !Math.round(a.bonusAmount) && !Math.round(fine)) continue
      const point = points.get(a.companyId) || { name: a.companyName || a.companyCode || 'Без точки', rows: [] }
      point.rows.push({ id: operator.id, name: getOperatorDisplayName(operator), shifts, base: a.accruedAmount, bonus: a.bonusAmount, fine, accrued })
      points.set(a.companyId, point)
    }
  }
  return Array.from(points, ([id, p]) => {
    const rows = p.rows.sort((x, y) => y.accrued - x.accrued || x.name.localeCompare(y.name, 'ru'))
    return { id, name: p.name, rows, total: sumRows(id, p.name, rows) }
  }).sort((x, y) => y.total.accrued - x.total.accrued)
}

export function AccrualByPoint({ operators, period, fileTag, canExport, loading }: { operators: AccrualOperator[]; period: string; fileTag: string; canExport: boolean; loading: boolean }) {
  const points = useMemo(() => buildAccrualByPoint(operators), [operators])
  const grand = useMemo(() => sumRows('total', 'Итого', points.map((p) => p.total)), [points])
  const [busy, setBusy] = useState<string | null>(null)

  const exportPdf = async (only?: Point) => {
    const list = only ? [only] : points
    setBusy(only ? only.id : 'all')
    try {
      const right = 'right' as const
      const columns = [
        { key: 'name', label: 'Оператор' },
        { key: 'shifts', label: 'Смен', align: right },
        { key: 'base', label: 'За смены', align: right },
        { key: 'bonus', label: 'Бонусы', align: right },
        { key: 'fine', label: 'Штрафы', align: right },
        { key: 'accrued', label: 'Начислено', align: right },
      ]
      const line = (r: Row, name = r.name) => ({ name, shifts: r.shifts, base: Math.round(r.base), bonus: Math.round(r.bonus), fine: Math.round(r.fine), accrued: Math.round(r.accrued) })
      const sections = [
        ...(list.length > 1
          ? [{ title: 'Сводно по точкам', columns: [{ key: 'name', label: 'Точка' }, ...columns.slice(1)], rows: list.map((p) => line(p.total)), total: line(grand, 'ИТОГО') }]
          : []),
        ...list.map((p) => ({ title: `${p.name} — начислено операторам`, dense: true, columns, rows: p.rows.map((r) => line(r)), total: line(p.total, 'ИТОГО') })),
      ]
      const tail = only ? `_${only.name.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 40)}` : ''
      await downloadReportPdf(
        'table',
        { meta: { title: only ? `Начислено операторам — ${only.name}` : 'Начислено операторам по точкам', period, generated: new Date().toLocaleString('ru-RU') }, sections },
        `Nachisleno_po_tochkam_${fileTag}${tail}`,
      )
    } catch (e: any) {
      toast({ title: 'Не удалось сформировать PDF', description: e?.message, variant: 'destructive' })
    } finally {
      setBusy(null)
    }
  }

  const cells = (r: Row, strong = false) => (
    <>
      <td className={tdr}>{r.shifts || '—'}</td>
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
        <th className={thr}>Смен</th>
        <th className={thr}>За смены</th>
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
    return <Card className="p-6 text-sm text-muted-foreground">{loading ? 'Считаем…' : `За период ${period} начислений операторам нет.`}</Card>
  }

  return (
    <div className={loading ? 'space-y-5 opacity-60' : 'space-y-5'}>
      <Card className="gap-0 p-5">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Store className="h-4 w-4 text-violet-500" /> Начислено операторам по точкам
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">{period}. Начислено = за смены + бонусы − штрафы. Долги и авансы не вычитаются — это уже удержания, а не расход точки.</p>
          </div>
          {pdfButton('all', 'PDF по всем точкам', () => void exportPdf())}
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
              {head('Оператор')}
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
