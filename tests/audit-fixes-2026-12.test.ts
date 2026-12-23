import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isClientAbort, shouldLogRequestError } from '@/lib/core/request-error-log'
import { buildShiftEvents } from '@/lib/domain/calendar-shifts'
import { planOperatorPoints } from '@/lib/domain/operator-points'
import { seniorityTiersForCompany } from '@/lib/domain/salary'
import { renderPremiumHTML } from '@/lib/reports/orda-premium-pdf'
import { normalizeParsedExpense } from '@/lib/server/expense-receipt-parser'
import { isPdfRequestAllowed } from '@/lib/server/pdf-chromium'
import { cleanRichHtml } from '@/lib/server/rich-html'

describe('смены в календаре', () => {
  const companyNames = new Map([['a', 'Арена'], ['b', 'Рамен']])
  const base = { from: '2026-12-01', to: '2026-12-31', companyNames }
  const planned = { id: 1, date: '2026-12-10', shift_type: 'day', company_id: 'a', operator_id: 'o1', operator_name: 'Иван' }

  it('открытая смена не дублирует расписание, но показывается там, где его нет', () => {
    const events = buildShiftEvents({
      ...base,
      planned: [planned],
      actual: [
        { id: 2, opened_at: '2026-12-10T03:00:00Z', shift_type: 'day', status: 'closed', company_id: 'a' },
        { id: 3, opened_at: '2026-12-10T03:00:00Z', shift_type: 'day', status: 'closed', company_id: 'b' },
        { id: 4, opened_at: '2026-12-10T09:00:00Z', shift_type: 'day', status: 'open', company_id: 'b' },
      ],
    })
    assert.deepEqual(events.map((e) => e.subtitle), ['Иван · Арена', 'Рамен'])
  })

  it('ночь, открытая после полуночи по Алматы, относится к прошлому дню', () => {
    const night = (opened_at: string) =>
      buildShiftEvents({ ...base, planned: [], actual: [{ id: 5, opened_at, shift_type: 'night', status: 'open', company_id: 'a' }] })
    assert.equal(night('2026-12-10T20:30:00Z')[0].date, '2026-12-10') // 01:30 11-го
    assert.equal(night('2026-12-10T15:05:00Z')[0].date, '2026-12-10') // 20:05 10-го
    assert.equal(night('2026-11-30T20:30:00Z').length, 0) // ночь 30 ноября — вне месяца
  })
})

describe('точки оператора', () => {
  const rows = [
    { id: 'r1', company_id: 'a', is_primary: true, is_active: true },
    { id: 'r2', company_id: 'b', is_primary: false, is_active: true },
  ]
  it('тот же список ничего не меняет', () => {
    assert.deepEqual(planOperatorPoints(rows, ['b', 'a']), { removeIds: [], activateIds: [], addCompanyIds: [], primaryCompanyId: null })
  })
  it('убранная основная точка передаёт отметку', () => {
    assert.deepEqual(planOperatorPoints(rows, ['b', 'c']), { removeIds: ['r1'], activateIds: [], addCompanyIds: ['c'], primaryCompanyId: 'b' })
  })
  it('пустой список убирает все', () => {
    assert.deepEqual(planOperatorPoints(rows, []), { removeIds: ['r1', 'r2'], activateIds: [], addCompanyIds: [], primaryCompanyId: null })
  })
})

describe('стаж по организациям', () => {
  const companies = [{ id: 'a', code: 'a', organization_id: 'org1' }, { id: 'b', code: 'b', organization_id: 'org2' }]
  it('чужая ступень не действует', () => {
    const tiers = [
      { min_months: 12, bonus_percent: 5, organization_id: 'org1' },
      { min_months: 12, bonus_percent: 15, organization_id: 'org2' },
    ]
    assert.deepEqual(seniorityTiersForCompany(tiers, companies, 'a')?.map((t) => t.bonus_percent), [5])
  })
  it('до миграции ступени общие', () => {
    const tiers = [{ min_months: 12, bonus_percent: 5 }]
    assert.equal(seniorityTiersForCompany(tiers, companies, 'a'), tiers)
  })
})

describe('очистка регламентов', () => {
  it('убирает скрипты и обработчики', () => {
    const dirty = '<p onclick="x()">Текст</p><script>alert(1)</script><img src="x" onerror="x()"><a href="javascript:x()">тут</a><svg onload=x()>'
    assert.doesNotMatch(cleanRichHtml(dirty), /script|onclick|onerror|onload|svg/i)
    assert.match(cleanRichHtml(dirty), /<p>Текст<\/p>/)
  })
  it('сохраняет то, что умеет редактор', () => {
    const html = '<h2 style="text-align:center">А</h2><p><span style="color:#34d399">б</span> <mark data-color="#713f12" style="background-color:#713f12;color:inherit">в</mark></p><table><tbody><tr><td colspan="2"><p>г</p></td></tr></tbody></table><img src="data:image/png;base64,AAAA" />'
    assert.equal(cleanRichHtml(html), html)
  })
  it('обычный текст не трогает', () => {
    assert.equal(cleanRichHtml('t < 5 & сухо'), 't < 5 & сухо')
    assert.equal(cleanRichHtml(null), null)
  })
})

describe('чек из PDF', () => {
  it('без суммы — не расход', () => {
    assert.equal(normalizeParsedExpense('{"amount":0}', '2026-12-23'), null)
    assert.equal(normalizeParsedExpense('не json', '2026-12-23'), null)
  })
  it('сумма строкой и пустая дата', () => {
    const parsed = normalizeParsedExpense('```json\n{"amount":"12 500,50 ₸","payment_method":"x","date":null}\n```', '2026-12-23')
    assert.equal(parsed?.amount, 12500.5)
    assert.equal(parsed?.date, '2026-12-23')
    assert.equal(parsed?.payment_method, 'unknown')
    assert.equal(parsed?.category, 'Прочее')
  })
})

describe('PDF-отчёт', () => {
  it('чужой код в цвете и подписи не проходит', () => {
    const evil = '"><img src=http://10.0.0.1/x>'
    const html = renderPremiumHTML({
      meta: { title: evil },
      sections: [{ type: 'bars', title: 'а', items: [{ label: evil, amount: 1, ratio: 1, color: evil }] }, { type: 'split', title: 'б', parts: [{ label: 'x', pct: 50, color: evil }] }],
    } as any, { fontCss: '' })
    assert.doesNotMatch(html, /<img src=http/)
    assert.match(html, /&quot;&gt;&lt;img/)
  })
  it('из сети — только шрифты', () => {
    assert.equal(isPdfRequestAllowed('https://fonts.gstatic.com/s/a.woff2'), true)
    assert.equal(isPdfRequestAllowed('data:image/png;base64,AA'), true)
    for (const url of ['http://169.254.169.254/', 'http://localhost:8000/', 'file:///etc/passwd', 'https://fonts.gstatic.com.evil.kz/']) {
      assert.equal(isPdfRequestAllowed(url), false, url)
    }
  })
})

describe('журнал падений', () => {
  it('повтор не чаще раза в 10 минут', () => {
    assert.equal(shouldLogRequestError('k', 0), true)
    assert.equal(shouldLogRequestError('k', 60_000), false)
    assert.equal(shouldLogRequestError('k', 601_000), true)
  })
  it('закрытая вкладка — не поломка', () => {
    assert.equal(isClientAbort(Object.assign(new Error('aborted'), { code: 'ECONNRESET' })), true)
    assert.equal(isClientAbort(new Error('boom')), false)
  })
})
