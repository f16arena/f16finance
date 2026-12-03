import { NextResponse } from 'next/server'

import { MONTHS_NOM } from '@/lib/domain/store-monthly-report'
import { PDF_OPTIONS, renderStoreMonthlyHTML } from '@/lib/reports/store-monthly-pdf'
import { writeSystemErrorLogSafe } from '@/lib/server/audit'
import { resolveCompanyScope } from '@/lib/server/organizations'
import { pdfChromiumArgs } from '@/lib/server/pdf-chromium'
import { checkRateLimit, getClientIp } from '@/lib/server/rate-limit'
import { getRequestAccessContext } from '@/lib/server/request-auth'
import { isStoreManager } from '@/lib/server/store-access'
import { availableMonths, lastFinishedMonth, loadStoreMonthlyReport } from '@/lib/server/store-monthly-report'
import { createAdminSupabaseClient, hasAdminSupabaseCredentials } from '@/lib/server/supabase'

// Месячный разбор магазина: тот же расчёт отдаётся цифрами для страницы
// (format=json) и готовым PDF (format=pdf). Отчёт строится за любой из
// двенадцати последних завершённых месяцев — заранее его формировать не нужно:
// с первого числа прошлый месяц уже доступен.
export const maxDuration = 120
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const CHROMIUM_PACK_URL =
  'https://github.com/Sparticuz/chromium/releases/download/v148.0.0/chromium-v148.0.0-pack.x64.tar'
const FONT_CSS = "@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap');"

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status })
}

export async function GET(request: Request) {
  let browser: Awaited<ReturnType<typeof import('puppeteer-core').default.launch>> | null = null
  try {
    const access = await getRequestAccessContext(request)
    if ('response' in access) return access.response
    if (!isStoreManager(access)) return json({ error: 'forbidden' }, 403)

    const organizationId = access.activeOrganization?.id || null
    if (!organizationId) return json({ error: 'Выберите организацию' }, 400)

    const url = new URL(request.url)
    const wantsPdf = url.searchParams.get('format') === 'pdf'
    const rl = checkRateLimit(`store-monthly-report:${access.user?.id || getClientIp(request)}`, wantsPdf ? 6 : 20, 60_000)
    if (!rl.allowed) return json({ error: 'Слишком часто. Подождите минуту.' }, 429)

    const months = availableMonths()
    const requested = String(url.searchParams.get('month') || '')
    const month = months.includes(requested) ? requested : lastFinishedMonth()

    const supabase = hasAdminSupabaseCredentials() ? createAdminSupabaseClient() : access.supabase
    const scope = await resolveCompanyScope({
      activeOrganizationId: organizationId,
      requestedCompanyId: url.searchParams.get('company_id') || null,
      isSuperAdmin: access.isSuperAdmin,
      companyRestriction: access.companyRestriction,
    })
    // null здесь значит «все точки организации» — разворачиваем в явный список,
    // чтобы ни один запрос отчёта не ушёл без фильтра по точкам.
    let companyIds = scope.allowedCompanyIds
    if (companyIds === null) {
      const { data, error } = await (supabase as any).from('companies').select('id').eq('organization_id', organizationId)
      if (error) throw error
      companyIds = ((data || []) as any[]).map((c) => String(c.id))
    }
    if (!companyIds.length) return json({ error: 'Нет доступных точек' }, 403)

    const report = await loadStoreMonthlyReport(supabase as any, { organizationId, companyIds, month })

    if (!wantsPdf) {
      const total = (p: { wh: { cost: number }; sh: { cost: number } }) => p.wh.cost + p.sh.cost
      const pick = (s: typeof report.cur) => ({
        revenue: s.revenue, perDay: s.perDay, checks: s.checks, avgCheck: s.avgCheck, gp: s.gp, margin: s.margin,
        purchase: s.purchase.total, posting: s.posting.total, manual: s.manual, inflow: s.inflow,
        stockStart: total(s.stockStart), stockEnd: total(s.stockEnd), debtTotal: s.debtTotal,
      })
      return json({
        ok: true,
        months,
        month,
        storeName: report.storeName,
        cur: pick(report.cur),
        prev: pick(report.prev),
        peak: { date: report.peak.d, value: total(report.peak) },
        stock: { showcase: report.cur.stockEnd.sh.cost, warehouse: report.cur.stockEnd.wh.cost, skus: report.cur.stockEnd.skus },
        dead: { count: report.dead.length, value: report.deadValue },
        slow: { count: report.slow.length, value: report.slowValue },
        outOfStock: report.outOfStockN,
        monthBuy: { received: report.monthBuy.recvCost, left: report.monthBuy.leftCost },
        fresh: { count: report.newReceived.n, cost: report.newReceived.cost, revenue: report.newReceived.rev },
        prices: { compared: report.prices.n, up: report.prices.up.length, down: report.prices.down.length, upImpact: report.prices.upImpact, downImpact: report.prices.downImpact },
      })
    }

    const html = renderStoreMonthlyHTML(report, { fontCss: FONT_CSS })
    const [{ default: puppeteer }, { default: chromium }] = await Promise.all([
      import('puppeteer-core'),
      import('@sparticuz/chromium-min'),
    ])
    browser = await puppeteer.launch({
      args: pdfChromiumArgs(chromium.args),
      executablePath: process.env.CHROMIUM_PATH || (await chromium.executablePath(CHROMIUM_PACK_URL)),
      headless: true,
    })
    const page = await browser.newPage()
    await page.setContent(html, { waitUntil: 'load', timeout: 60_000 })
    try { await page.evaluate(() => (document as any).fonts?.ready) } catch { /* шрифты не критичны */ }
    const pdfBuffer = await page.pdf(PDF_OPTIONS as any)

    const [year, monthNumber] = month.split('-').map(Number)
    const filename = `Магазин_разбор_${MONTHS_NOM[monthNumber - 1]}_${year}.pdf`
    return new NextResponse(pdfBuffer as any, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error: any) {
    if (error?.message === 'company-out-of-scope') return json({ error: 'Нет доступа к этой точке' }, 403)
    await writeSystemErrorLogSafe({
      scope: 'server',
      area: 'api/admin/store/monthly-report.GET',
      message: [error?.message || 'Store monthly report error', error?.cause?.code || error?.cause?.message].filter(Boolean).join(' · '),
    })
    return json({ error: error?.message || 'Не удалось построить отчёт за месяц' }, 500)
  } finally {
    if (browser) {
      try { await browser.close() } catch { /* ignore */ }
    }
  }
}
