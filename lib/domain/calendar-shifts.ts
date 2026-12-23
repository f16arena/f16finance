import { resolveKzShift } from '@/lib/core/kz-shift'

type PlannedShift = {
  id: string | number
  date: string
  shift_type: string | null
  company_id: string | null
  operator_id: string | null
  operator_name: string | null
}
type ActualShift = { id: string | number; opened_at: string; shift_type: string | null; status: string | null; company_id: string | null }

export type CalendarShiftEvent = {
  date: string
  type: 'shift'
  title: string
  subtitle: string | null
  color: string
  meta: Record<string, unknown>
}

/** Смены для календаря: расписание, а где его нет — смена, реально открытая на кассе. */
export function buildShiftEvents(params: {
  from: string
  to: string
  planned: PlannedShift[]
  actual: ActualShift[]
  companyNames: Map<string, string>
}): CalendarShiftEvent[] {
  const slots = new Set<string>()
  const slot = (date: string, type: string, companyId: string | null) => `${date}|${type}|${companyId || ''}`
  const event = (date: string, type: string, subtitle: string, meta: Record<string, unknown>): CalendarShiftEvent => ({
    date,
    type: 'shift',
    title: type === 'night' ? '🌙 Ночь' : '☀️ День',
    subtitle: subtitle || null,
    color: type === 'night' ? '#5F8CFF' : '#FFB36B',
    meta,
  })
  const company = (id: string | null) => params.companyNames.get(String(id || '')) || ''

  const events = params.planned.map((row) => {
    const date = String(row.date).slice(0, 10)
    const type = row.shift_type === 'night' ? 'night' : 'day'
    slots.add(slot(date, type, row.company_id))
    return event(date, type, [row.operator_name?.trim(), company(row.company_id)].filter(Boolean).join(' · '), {
      shiftId: row.id,
      status: 'planned',
      operatorId: row.operator_id,
      companyId: row.company_id,
    })
  })

  for (const row of params.actual) {
    const { date, shift } = resolveKzShift(new Date(row.opened_at), row.shift_type)
    if (date < params.from || date > params.to) continue
    const key = slot(date, shift, row.company_id)
    // Одну смену могли закрыть и открыть заново — в календаре она одна.
    if (slots.has(key)) continue
    slots.add(key)
    events.push(event(date, shift, company(row.company_id), { shiftId: row.id, status: row.status, operatorId: null, companyId: row.company_id }))
  }
  return events
}
