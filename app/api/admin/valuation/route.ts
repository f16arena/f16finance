import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'
export const revalidate = 0

import { addDaysISO } from '@/lib/core/date'
import { buildProfitabilityReport } from '@/lib/domain/profitability-report'
import { computeValuation, type OwnerDependency } from '@/lib/domain/valuation'
import { splitIncomeKaspiByCalendarDay, type ReportIncomeCalendarRow } from '@/lib/reports/income-calendar-kaspi'
import { isExtraCompany } from '@/lib/reports/extra-company'
import { writeSystemErrorLogSafe } from '@/lib/server/audit'
import { requireCapability } from '@/lib/server/capabilities'
import { humanizeDbError } from '@/lib/server/db-error-humanize'
import { fetchAllRows } from '@/lib/server/forecast-inputs'
import { resolveCompanyScope } from '@/lib/server/organizations'
import { getRequestAccessContext } from '@/lib/server/request-auth'
import { createAdminSupabaseClient, hasAdminSupabaseCredentials } from '@/lib/server/supabase'

/**
 * Оценка стоимости бизнеса.
 *
 *   GET /api/admin/valuation[?owner=independent|partial|owner]
 *
 * Прибыль — из того же ОПиУ, что /profitability (buildProfitabilityReport),
 * за 24 полных месяца, заканчивая прошлым. К стоимости бизнеса добавляется
 * товар по закупочной цене и вычитаются открытые долги поставщикам — по тем
 * же точкам, что входят в итоги ОПиУ. Сама оценка — lib/domain/valuation.
 *
 * Любая ошибка выборки — ошибка страницы: без расходов оценка вышла бы
 * «выручка × мультипликатор», то есть в разы больше настоящей.
 */

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status })
}

const OWNER_VALUES: OwnerDependency[] = ['independent', 'partial', 'owner']

const shiftMonth = (month: string, offset: number) => {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + offset, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

const monthEnd = (month: string) => {
  const [y, m] = month.split('-').map(Number)
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
}

const num = (v: unknown) => {
  const x = Number(v || 0)
  return Number.isFinite(x) ? x : 0
}

export async function GET(req: Request) {
  try {
    const access = await getRequestAccessContext(req)
    if ('response' in access) return access.response
    // `valuation.view` выдаётся только явно (DENY_BY_DEFAULT_CAPABILITIES):
    // по умолчанию оценку видит только владелец.
    const denied = await requireCapability(access, 'valuation.view')
    if (denied) return denied

    if (!hasAdminSupabaseCredentials()) return json({ error: 'no admin supabase' }, 500)
    const supabase = createAdminSupabaseClient()

    const url = new URL(req.url)
    const ownerRaw = url.searchParams.get('owner') as OwnerDependency | null
    const ownerDependency = ownerRaw && OWNER_VALUES.includes(ownerRaw) ? ownerRaw : null

    const orgId = access.activeOrganization?.id || null
    const companyScope = await resolveCompanyScope({
      activeOrganizationId: orgId,
      isSuperAdmin: access.isSuperAdmin,
      companyRestriction: access.companyRestriction,
    })
    if (companyScope.allowedCompanyIds !== null && companyScope.allowedCompanyIds.length === 0) {
      return json({ ok: true, data: null })
    }
    if (!access.isSuperAdmin && !orgId) return json({ ok: true, data: null })
    const orgFilterId = orgId || '00000000-0000-0000-0000-000000000000'

    // ── Период: 24 полных месяца, заканчивая прошлым ─────────────────────────
    const now = new Date()
    const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    const lastMonth = shiftMonth(thisMonth, -1)
    const firstMonth = shiftMonth(lastMonth, -23)
    const months: string[] = []
    for (let i = 0; i < 24; i++) months.push(shiftMonth(firstMonth, i))
    const dateFrom = `${firstMonth}-01`
    const dateTo = monthEnd(lastMonth)

    const scopeIn = (q: any) => (companyScope.allowedCompanyIds !== null ? q.in('company_id', companyScope.allowedCompanyIds) : q)

    let companiesQ: any = supabase.from('companies').select('id, name, code, exclude_from_totals').order('name')
    if (companyScope.allowedCompanyIds !== null) companiesQ = companiesQ.in('id', companyScope.allowedCompanyIds)
    let categoriesQ: any = supabase.from('expense_categories').select('name, accounting_group')
    if (!access.isSuperAdmin) categoriesQ = categoriesQ.eq('organization_id', orgFilterId)
    else if (orgId) categoriesQ = categoriesQ.eq('organization_id', orgId)

    const [companiesRes, categoriesRes, incomes, expenses] = await Promise.all([
      companiesQ,
      categoriesQ,
      fetchAllRows<any>(() =>
        scopeIn(
          supabase
            .from('incomes')
            .select('id, date, company_id, shift, zone, comment, cash_amount, kaspi_amount, kaspi_before_midnight, card_amount, online_amount')
            .gte('date', addDaysISO(dateFrom, -1))
            .lte('date', dateTo)
            .order('date', { ascending: true })
            .order('id', { ascending: true }),
        ),
      ),
      fetchAllRows<any>(() =>
        scopeIn(
          supabase
            .from('expenses')
            .select('id, date, company_id, category, cash_amount, kaspi_amount, status, comment')
            .gte('date', dateFrom)
            .lte('date', dateTo)
            .order('date', { ascending: true })
            .order('id', { ascending: true }),
        ),
      ),
    ])
    if (companiesRes.error) throw companiesRes.error
    if (categoriesRes.error) throw categoriesRes.error

    const categoryGroups: Record<string, string | null> = {}
    for (const row of (categoriesRes.data || []) as any[]) {
      const key = String(row.name || '').trim().toLowerCase()
      if (key) categoryGroups[key] = row.accounting_group ?? null
    }

    const companies = (companiesRes.data || []) as any[]
    const report = buildProfitabilityReport({
      incomes: splitIncomeKaspiByCalendarDay(incomes as ReportIncomeCalendarRow[]),
      expenses,
      companies,
      categoryGroups,
      months,
      includeExtra: false,
    })

    // Точки в итогах — те же, что в ОПиУ: товар и долги считаем только по ним
    const totalsCompanyIds = companies.filter((c) => !isExtraCompany(c)).map((c) => String(c.id))

    // ── Товар на складах и витринах по закупочной цене ───────────────────────
    let stockValue = 0
    if (totalsCompanyIds.length > 0) {
      const { data: locations, error: locErr } = await supabase
        .from('inventory_locations')
        .select('id')
        .in('company_id', totalsCompanyIds)
      if (locErr) throw locErr
      const locationIds = ((locations || []) as any[]).map((l) => String(l.id))
      if (locationIds.length > 0) {
        const balances = await fetchAllRows<any>(() =>
          supabase
            .from('inventory_balances')
            .select('location_id, item_id, quantity, item:item_id(default_purchase_price)')
            .in('location_id', locationIds)
            .gt('quantity', 0)
            .order('location_id', { ascending: true })
            .order('item_id', { ascending: true }),
        )
        for (const b of balances) stockValue += num(b.quantity) * num(b.item?.default_purchase_price)
      }
    }

    // ── Открытые долги поставщикам ──────────────────────────────────────────
    let supplierDebt = 0
    if (totalsCompanyIds.length > 0) {
      let debtsQ: any = supabase
        .from('supplier_debts')
        .select('total_amount')
        .in('company_id', totalsCompanyIds)
        .in('status', ['open', 'pending'])
      if (!access.isSuperAdmin) debtsQ = debtsQ.eq('organization_id', orgFilterId)
      const { data: debts, error: debtErr } = await debtsQ
      if (debtErr) throw debtErr
      for (const d of (debts || []) as any[]) supplierDebt += num(d.total_amount)
    }

    const monthly = report.months.map((m) => ({
      // ОПиУ возвращает все 24 месяца по порядку
      month: m.month,
      revenue: Math.round(m.revenue),
      ebitda: Math.round(m.ebitda),
      netProfit: Math.round(m.netProfit),
    }))

    const v = computeValuation({ months: monthly, stockValue, supplierDebt, ownerDependency })
    const last12From = months[12]
    const companiesCount = report.companies.filter(
      (c) => c.inTotals && c.months.some((m) => m.month >= last12From && m.revenue > 0),
    ).length

    // Поля в snake_case и прежние имена (revenue_12mo, valuation, monthly[].net_profit…)
    // читают приложения iOS и Android — не переименовывать.
    return json({
      ok: true,
      data: {
        period: { start: `${last12From}-01`, end: dateTo },
        owner_dependency: ownerDependency,
        active_months: v.activeMonths,
        enough_history: v.enoughHistory,
        annualized: v.annualized,
        revenue_12mo: v.revenue12,
        ebitda_12mo: v.ebitda12,
        ebitda_prev_12mo: v.trend.previous,
        ebitda_comparable_12mo: v.trend.current,
        comparable_months: v.trend.comparableMonths,
        net_profit_12mo: v.net12,
        ebitda_margin: v.ebitdaMargin,
        trend_pct: v.trend.pct,
        margin_cv: v.marginCv,
        companies_count: companiesCount,
        profitable: v.profitable,
        multiple: v.multiple,
        business_value: v.business,
        stock_value: v.stockValue,
        supplier_debt: v.supplierDebt,
        // `valuation` — итоговая цена продажи (бизнес + товар − долги)
        valuation: v.price,
        payback_months: v.paybackMonths,
        factors: v.factors,
        monthly: monthly.slice(-12).map((m) => ({
          month: m.month,
          revenue: m.revenue,
          ebitda: m.ebitda,
          net_profit: m.netProfit,
          ebitda_margin: m.revenue > 0 ? Math.round((m.ebitda / m.revenue) * 1000) / 10 : 0,
        })),
        incomplete_months: report.incompleteMonths.filter((m) => m.month >= last12From),
      },
    })
  } catch (error: any) {
    await writeSystemErrorLogSafe({
      scope: 'server',
      area: 'api/admin/valuation.GET',
      message: error?.message || 'error',
    })
    return json({ error: humanizeDbError(error, 'Не удалось рассчитать оценку бизнеса') }, 500)
  }
}
