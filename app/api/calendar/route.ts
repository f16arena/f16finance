/**
 * Единый календарь — агрегатор событий за период:
 * - Смены (shifts — расписание, point_shifts — открытые на кассе)
 * - Дни рождения операторов (operator_profiles.birth_date)
 * - Праздники РК (kz_holidays)
 * - Объявления / закрепления (team_chat_messages)
 *
 * GET ?from=YYYY-MM-DD&to=YYYY-MM-DD&operatorId=X (опционально)
 */

import { NextResponse } from 'next/server'
import { getRequestAccessContext } from '@/lib/server/request-auth'
import { addDaysISO } from '@/lib/core/date'
import { buildShiftEvents } from '@/lib/domain/calendar-shifts'
import { describeError, writeSystemErrorLogSafe } from '@/lib/server/audit'
import { listOrganizationOperatorIds, resolveCompanyScope } from '@/lib/server/organizations'
import { createAdminSupabaseClient, hasAdminSupabaseCredentials } from '@/lib/server/supabase'

export const runtime = 'nodejs'

type CalendarEvent = {
  date: string
  type: 'shift' | 'birthday' | 'holiday' | 'announcement'
  title: string
  subtitle?: string | null
  color?: string | null
  meta?: Record<string, any>
}

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status })
}

export async function GET(request: Request) {
  const access = await getRequestAccessContext(request)
  if ('response' in access) return access.response

  const url = new URL(request.url)
  const from = url.searchParams.get('from') || new Date().toISOString().slice(0, 10)
  const to = url.searchParams.get('to') || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)
  const operatorId = url.searchParams.get('operatorId')

  const supabase = hasAdminSupabaseCredentials() ? createAdminSupabaseClient() : access.supabase

  // Изоляция: календарь показывает PII/расписания/объявления ТОЛЬКО своей орг.
  const orgId = access.activeOrganization?.id || null
  const allowedOperatorIds = await listOrganizationOperatorIds({
    activeOrganizationId: orgId,
    isSuperAdmin: access.isSuperAdmin,
    companyRestriction: access.companyRestriction,
  })

  const events: CalendarEvent[] = []

  // 1. Праздники РК
  const { data: holidays } = await supabase
    .from('kz_holidays')
    .select('date, name, description')
    .gte('date', from)
    .lte('date', to)
  for (const h of holidays || []) {
    events.push({
      date: String((h as any).date).slice(0, 10),
      type: 'holiday',
      title: (h as any).name,
      subtitle: (h as any).description || null,
      color: '#F97316',
    })
  }

  // 2. Дни рождения операторов
  // Берём всех активных операторов, фильтруем по месяцу/дню в диапазоне
  let profilesQuery = supabase
    .from('operator_profiles')
    .select('operator_id, full_name, birth_date')
    .not('birth_date', 'is', null)
  if (allowedOperatorIds) profilesQuery = profilesQuery.in('operator_id', allowedOperatorIds)
  const { data: profiles } = await profilesQuery
  const fromDate = new Date(from + 'T00:00:00Z')
  const toDate = new Date(to + 'T23:59:59Z')
  for (const p of profiles || []) {
    const bd = (p as any).birth_date as string | null
    if (!bd) continue
    // Match same month-day in any year inside range
    const cursor = new Date(fromDate)
    while (cursor <= toDate) {
      const month = cursor.getUTCMonth() + 1
      const day = cursor.getUTCDate()
      const bdMonth = parseInt(bd.slice(5, 7))
      const bdDay = parseInt(bd.slice(8, 10))
      if (month === bdMonth && day === bdDay) {
        const iso = cursor.toISOString().slice(0, 10)
        events.push({
          date: iso,
          type: 'birthday',
          title: `🎂 День рождения`,
          subtitle: (p as any).full_name || null,
          color: '#EC4899',
          meta: { operatorId: (p as any).operator_id },
        })
        break
      }
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    }
  }

  // 3. Смены: расписание (shifts) плюс фактически открытые (point_shifts), если
  // на этот день и смену расписания у точки нет.
  const { allowedCompanyIds } = await resolveCompanyScope({
    activeOrganizationId: orgId,
    isSuperAdmin: access.isSuperAdmin,
    companyRestriction: access.companyRestriction,
  })
  if (!allowedCompanyIds || allowedCompanyIds.length > 0) {
    let plannedQuery = supabase
      .from('shifts')
      .select('id, date, shift_type, company_id, operator_id, operator_name')
      .gte('date', from)
      .lte('date', to)
      .order('date', { ascending: true })
    // Ночная смена, открытая после полуночи, относится к прошлому дню — берём сутки с запасом.
    let actualQuery = supabase
      .from('point_shifts')
      .select('id, opened_at, shift_type, status, company_id')
      .gte('opened_at', `${from}T00:00:00+05:00`)
      .lte('opened_at', `${addDaysISO(to, 1)}T12:00:00+05:00`)
      .order('opened_at', { ascending: true })
    let companiesQuery = supabase.from('companies').select('id, name')
    if (operatorId) plannedQuery = plannedQuery.eq('operator_id', operatorId)
    if (allowedCompanyIds) {
      plannedQuery = plannedQuery.in('company_id', allowedCompanyIds)
      actualQuery = actualQuery.in('company_id', allowedCompanyIds)
      companiesQuery = companiesQuery.in('id', allowedCompanyIds)
    }
    const [planned, actual, companies] = await Promise.all([
      plannedQuery,
      // В открытых сменах нет оператора: под фильтр по человеку они не подходят.
      operatorId ? Promise.resolve({ data: [], error: null }) : actualQuery,
      companiesQuery,
    ])
    // Раньше ошибка здесь терялась, и календарь молча жил без смен.
    const failed = planned.error || actual.error || companies.error
    if (failed) {
      await writeSystemErrorLogSafe({ scope: 'server', area: 'api/calendar:shifts', message: describeError(failed) })
    }
    events.push(
      ...buildShiftEvents({
        from,
        to,
        planned: (planned.data || []) as any[],
        actual: (actual.data || []) as any[],
        companyNames: new Map(((companies.data || []) as any[]).map((c) => [String(c.id), String(c.name || '')])),
      }),
    )
  }

  // 4. Объявления — последние 10
  let annQuery = supabase
    .from('team_chat_messages')
    .select('id, sender_name, message, created_at')
    .eq('is_announcement', true)
    .is('deleted_at', null)
    .gte('created_at', from + 'T00:00:00Z')
    .lte('created_at', to + 'T23:59:59Z')
    .order('created_at', { ascending: false })
    .limit(10)
  if (!access.isSuperAdmin && orgId) annQuery = annQuery.eq('organization_id', orgId)
  const { data: announcements } = await annQuery
  for (const a of announcements || []) {
    events.push({
      date: String((a as any).created_at).slice(0, 10),
      type: 'announcement',
      title: '📢 Объявление',
      subtitle: (a as any).message?.slice(0, 80) + ((a as any).message?.length > 80 ? '…' : ''),
      color: '#FFB36B',
      meta: { messageId: (a as any).id, author: (a as any).sender_name },
    })
  }

  events.sort((a, b) => a.date.localeCompare(b.date))
  return json({ events, from, to })
}
