import { NextResponse } from 'next/server'

import { assertOrganizationLimitAvailable, ensureOrganizationStaffAccess, listOrganizationCompanyIds, listOrganizationOperatorIds, listOrganizationStaffIds } from '@/lib/server/organizations'
import { writeAuditLog, writeSystemErrorLogSafe } from '@/lib/server/audit'
import { requireCapability, canAssignStaffRole, isOwnerActor } from '@/lib/server/capabilities'
import { createRequestSupabaseClient, getRequestAccessContext, requireStaffCapabilityRequest } from '@/lib/server/request-auth'
import { findOwnStaffAuthUserId, isStaffEmailTaken } from '@/lib/server/staff-auth-users'
import { createAdminSupabaseClient, hasAdminSupabaseCredentials } from '@/lib/server/supabase'

type StaffRole = string
type PaySlot = 'first' | 'second' | 'other'

type Body =
  | {
      action: 'createStaff'
      payload: {
        full_name: string
        short_name?: string | null
        role: StaffRole
        monthly_salary: number
        phone?: string | null
        email?: string | null
        hire_date?: string | null
      }
    }
  | {
      action: 'createPayment'
      payload: {
        staff_id: string
        pay_date: string
        slot: PaySlot
        amount: number
        comment?: string | null
      }
    }
  | {
      /** Охват сотрудника по точкам: null или [] — все точки организации. */
      action: 'setStaffCompanies'
      staffId: string
      companyIds: string[] | null
    }
  | {
      action: 'toggleStaffStatus'
      staffId: string
      is_active: boolean
    }
  | {
      action: 'deletePayment'
      paymentId: number
    }
  | {
      action: 'updateStaff'
      staffId: string
      payload: {
        full_name: string
        short_name?: string | null
        role: StaffRole
        monthly_salary: number
        phone?: string | null
        email?: string | null
      }
    }

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status })
}

/**
 * operator_staff_links НЕ орг-скоупная таблица: по связи оттуда сюда мог
 * прийти оператор ЧУЖОЙ организации, а дальше мы гасили/оживляли ему
 * operator_auth и банили/разбанивали его auth-пользователя. Оставляем только
 * пересечение со своими операторами.
 */
async function scopeOperatorIdsToOrganization(params: {
  operatorIds: string[]
  activeOrganizationId: string | null
  isSuperAdmin: boolean
}) {
  const { operatorIds, activeOrganizationId, isSuperAdmin } = params
  if (operatorIds.length === 0) return []
  if (isSuperAdmin && !activeOrganizationId) return operatorIds
  const ownIds = await listOrganizationOperatorIds({
    activeOrganizationId,
    isSuperAdmin,
    includeInactive: true,
    // Здесь граница — организация (связь оператор↔сотрудник), не охват по точкам.
    companyRestriction: null,
  })
  const ownSet = new Set((ownIds || []).map((v) => String(v)))
  return operatorIds.filter((id) => ownSet.has(id))
}

export async function GET(req: Request) {
  try {
    const guard = await requireStaffCapabilityRequest(req, 'staff')
    if (guard) return guard
    const access = await getRequestAccessContext(req)
    if ('response' in access) return access.response
    // Чтение данных сотрудников — требует доступ к странице /staff.
    const denied = await requireCapability(access, 'staff.view')
    if (denied) return denied

    const url = new URL(req.url)
    const from = url.searchParams.get('from')
    const to = url.searchParams.get('to')

    const supabase = hasAdminSupabaseCredentials()
      ? createAdminSupabaseClient()
      : createRequestSupabaseClient(req)

    const allowedStaffIds = await listOrganizationStaffIds({
      activeOrganizationId: access.activeOrganization?.id || null,
      isSuperAdmin: access.isSuperAdmin,
      companyRestriction: access.companyRestriction,
    })

    let staffQuery = supabase
      .from('staff')
      .select('id, full_name, role, short_name, monthly_salary, is_active, phone, email')
      .order('full_name')

    let paymentsQuery = supabase
      .from('staff_salary_payments')
      .select('id, staff_id, pay_date, slot, amount, comment, created_at')
      .order('pay_date', { ascending: true })

    if (from) paymentsQuery = paymentsQuery.gte('pay_date', from)
    if (to) paymentsQuery = paymentsQuery.lte('pay_date', to)

    if (allowedStaffIds) {
      if (allowedStaffIds.length === 0) return json({ staff: [], payments: [] })
      staffQuery = staffQuery.in('id', allowedStaffIds)
      paymentsQuery = paymentsQuery.in('staff_id', allowedStaffIds)
    }

    const [staffRes, paymentsRes] = await Promise.all([staffQuery, paymentsQuery])
    if (staffRes.error) throw staffRes.error
    if (paymentsRes.error) throw paymentsRes.error

    // Охват по точкам — отдельным запросом: пока колонки staff.company_ids нет
    // (миграция не накатана), страница сотрудников работает как раньше.
    const staffRows = (staffRes.data ?? []) as any[]
    const companyIdsByStaff = new Map<string, string[] | null>()
    if (staffRows.length > 0) {
      const { data: scopeRows, error: scopeError } = await supabase
        .from('staff')
        .select('id, company_ids')
        .in('id', staffRows.map((row) => String(row.id)))
      if (!scopeError) {
        for (const row of (scopeRows || []) as any[]) {
          const ids = Array.isArray(row.company_ids) ? row.company_ids.map(String) : []
          companyIdsByStaff.set(String(row.id), ids.length ? ids : null)
        }
      }
    }

    return json({
      staff: staffRows.map((row) => ({ ...row, company_ids: companyIdsByStaff.get(String(row.id)) ?? null })),
      payments: paymentsRes.data ?? [],
    })
  } catch (error: any) {
    await writeSystemErrorLogSafe({ scope: 'server', area: 'api/admin/staff GET', message: error?.message || 'error' })
    return json({ error: error?.message || 'Ошибка сервера' }, 500)
  }
}

export async function POST(req: Request) {
  try {
    const guard = await requireStaffCapabilityRequest(req, 'staff')
    if (guard) return guard
    const access = await getRequestAccessContext(req)
    if ('response' in access) return access.response

    const requestClient = createRequestSupabaseClient(req)
    const {
      data: { user },
    } = await requestClient.auth.getUser()

    const supabase = hasAdminSupabaseCredentials()
      ? createAdminSupabaseClient()
      : requestClient

    const body = (await req.json().catch(() => null)) as Body | null
    if (!body?.action) return json({ error: 'Неверный формат запроса' }, 400)
    const activeOrganizationId = access.activeOrganization?.id || null

    if (body.action === 'createStaff') {
      const denied = await requireCapability(access, 'staff.create')
      if (denied) return denied as any
      const payload = body.payload
      // Назначать административную должность (owner/manager/…) может только владелец.
      if (!canAssignStaffRole(access, payload.role)) {
        return json({ error: 'Назначать административную должность может только владелец', reason: 'owner-only-role' }, 403)
      }
      if (!payload.full_name?.trim()) {
        return json({ error: 'ФИО обязательно' }, 400)
      }
      if (!Number.isFinite(payload.monthly_salary) || payload.monthly_salary <= 0) {
        return json({ error: 'Оклад должен быть больше нуля' }, 400)
      }

      if (await isStaffEmailTaken(supabase, payload.email)) {
        return json({ error: 'Этот email уже указан у другого сотрудника' }, 409)
      }

      await assertOrganizationLimitAvailable({
        activeOrganizationId: access.activeOrganization?.id || null,
        isSuperAdmin: access.isSuperAdmin,
        activeSubscription: access.activeSubscription,
        key: 'staff',
      })

      const { data, error } = await supabase
        .from('staff')
        .insert([
          {
            full_name: payload.full_name.trim(),
            short_name: payload.short_name?.trim() || null,
            role: payload.role,
            monthly_salary: Math.round(payload.monthly_salary),
            phone: payload.phone?.trim() || null,
            email: payload.email?.trim() || null,
            is_active: true,
            // Привязка к организации — иначе сотрудник «ничей»: не пройдёт RLS
            // staff_select_own_org и не попадёт в listOrganizationStaffIds.
            organization_id: activeOrganizationId,
            // Сотрудник, заведённый управляющим части точек, получает его охват — иначе видел бы всё.
            ...(access.companyRestriction ? { company_ids: access.companyRestriction } : {}),
          },
        ])
        .select('*')
        .single()

      if (error) throw error

      if (activeOrganizationId) {
        const { error: membershipError } = await supabase.from('organization_members').insert([
          {
            organization_id: activeOrganizationId,
            staff_id: data.id,
            email: data.email || null,
            role: data.role,
            status: data.is_active === false ? 'inactive' : 'active',
            is_default: true,
            metadata: { bootstrap_source: 'staff-create' },
          },
        ])
        if (membershipError) throw membershipError
      }

      await writeAuditLog(supabase, {
        actorUserId: user?.id || null,
        entityType: 'staff',
        entityId: String(data.id),
        action: 'create',
        payload: { full_name: data.full_name, role: data.role, monthly_salary: data.monthly_salary },
      })

      return json({ ok: true, data })
    }

    if (body.action === 'updateStaff') {
      const denied = await requireCapability(access, 'staff.edit')
      if (denied) return denied as any
      const payload = body.payload
      if (!body.staffId?.trim()) {
        return json({ error: 'staffId обязателен' }, 400)
      }
      await ensureOrganizationStaffAccess({
        activeOrganizationId,
        isSuperAdmin: access.isSuperAdmin,
        companyRestriction: access.companyRestriction,
        staffId: body.staffId,
      })
      if (!payload.full_name?.trim()) {
        return json({ error: 'ФИО обязательно' }, 400)
      }
      if (!Number.isFinite(payload.monthly_salary) || payload.monthly_salary <= 0) {
        return json({ error: 'Оклад должен быть больше нуля' }, 400)
      }

      const { data: existing, error: existingError } = await supabase
        .from('staff')
        .select('*')
        .eq('id', body.staffId)
        .single()
      if (existingError) throw existingError

      if (String(existing.role || '') === 'owner' && !isOwnerActor(access)) {
        return json({ error: 'Карточку владельца меняет только владелец' }, 403)
      }
      const newEmail = payload.email?.trim().toLowerCase() || ''
      if (newEmail && newEmail !== String(existing.email || '').trim().toLowerCase() && (await isStaffEmailTaken(supabase, newEmail, body.staffId))) {
        return json({ error: 'Этот email уже указан у другого сотрудника' }, 409)
      }

      // Смена должности сотрудника — только владелец. Не-владелец правит остальные
      // поля, но не роль (иначе повысил бы до owner или понизил владельца).
      if (!isOwnerActor(access) && String(payload.role || '') !== String(existing.role || '')) {
        return json({ error: 'Менять должность сотрудника может только владелец', reason: 'owner-only-role' }, 403)
      }

      const { data, error } = await supabase
        .from('staff')
        .update({
          full_name: payload.full_name.trim(),
          short_name: payload.short_name?.trim() || null,
          role: payload.role,
          monthly_salary: Math.round(payload.monthly_salary),
          phone: payload.phone?.trim() || null,
          email: payload.email?.trim() || null,
        })
        .eq('id', body.staffId)
        .select('*')
        .single()

      if (error) throw error

      if (activeOrganizationId) {
        const { error: membershipError } = await supabase
          .from('organization_members')
          .update({
            email: data.email || null,
            role: data.role,
            status: data.is_active === false ? 'inactive' : 'active',
          })
          .eq('organization_id', activeOrganizationId)
          .eq('staff_id', body.staffId)
        if (membershipError) throw membershipError
      }

      await writeAuditLog(supabase, {
        actorUserId: user?.id || null,
        entityType: 'staff',
        entityId: String(body.staffId),
        action: 'update',
        payload: {
          previous: {
            full_name: existing.full_name,
            short_name: existing.short_name,
            role: existing.role,
            monthly_salary: existing.monthly_salary,
            phone: existing.phone,
            email: existing.email,
          },
          next: {
            full_name: data.full_name,
            short_name: data.short_name,
            role: data.role,
            monthly_salary: data.monthly_salary,
            phone: data.phone,
            email: data.email,
          },
        },
      })

      return json({ ok: true, data })
    }

    // ── Охват по точкам: какие точки организации видит сотрудник ──
    // Это граница доступа, поэтому — только владелец. Владельцу охват не задаётся.
    if (body.action === 'setStaffCompanies') {
      if (!isOwnerActor(access)) {
        return json({ error: 'Задавать точки сотрудника может только владелец', reason: 'owner-only' }, 403)
      }
      if (!body.staffId?.trim()) return json({ error: 'staffId обязателен' }, 400)
      await ensureOrganizationStaffAccess({
        activeOrganizationId,
        isSuperAdmin: access.isSuperAdmin,
        companyRestriction: null,
        staffId: body.staffId,
      })
      const { data: target, error: targetError } = await supabase
        .from('staff')
        .select('id, full_name, role, company_ids')
        .eq('id', body.staffId)
        .single()
      if (targetError) throw targetError
      if (String((target as any).role || '') === 'owner') {
        return json({ error: 'Владелец видит все точки — ограничить его нельзя' }, 400)
      }

      const requested = Array.isArray(body.companyIds) ? Array.from(new Set(body.companyIds.map(String).filter(Boolean))) : []
      if (requested.length > 0) {
        const orgCompanyIds = new Set(
          await listOrganizationCompanyIds({ activeOrganizationId, isSuperAdmin: access.isSuperAdmin, companyRestriction: null }),
        )
        if (requested.some((id) => !orgCompanyIds.has(id))) {
          return json({ error: 'Точка не из вашей организации' }, 403)
        }
      }
      const nextCompanyIds = requested.length > 0 ? requested : null

      const { error: updateError } = await supabase
        .from('staff')
        .update({ company_ids: nextCompanyIds })
        .eq('id', body.staffId)
      if (updateError) throw updateError

      await writeAuditLog(supabase, {
        actorUserId: user?.id || null,
        entityType: 'staff',
        entityId: String(body.staffId),
        action: 'set-companies',
        payload: { full_name: (target as any).full_name, before: (target as any).company_ids || null, after: nextCompanyIds },
      })
      return json({ ok: true, data: { company_ids: nextCompanyIds } })
    }

    if (body.action === 'toggleStaffStatus') {
      const denied = await requireCapability(access, 'staff.toggle_status')
      if (denied) return denied as any
      if (!body.staffId?.trim()) {
        return json({ error: 'staffId обязателен' }, 400)
      }
      await ensureOrganizationStaffAccess({
        activeOrganizationId,
        isSuperAdmin: access.isSuperAdmin,
        companyRestriction: access.companyRestriction,
        staffId: body.staffId,
      })

      const { data: toggleTarget, error: toggleTargetError } = await supabase.from('staff').select('role').eq('id', body.staffId).single()
      if (toggleTargetError) throw toggleTargetError
      if (String((toggleTarget as any).role || '') === 'owner' && !isOwnerActor(access)) {
        return json({ error: 'Карточку владельца меняет только владелец' }, 403)
      }

      const { data: toggledStaff, error } = await supabase
        .from('staff')
        .update({ is_active: body.is_active })
        .eq('id', body.staffId)
        .select('id, email')
        .single()

      if (error) throw error

      if (activeOrganizationId) {
        const { error: membershipError } = await supabase
          .from('organization_members')
          .update({ status: body.is_active ? 'active' : 'inactive' })
          .eq('organization_id', activeOrganizationId)
          .eq('staff_id', body.staffId)
        if (membershipError) throw membershipError
      }

      // При архивировании отзываем активные сессии Supabase Auth и гасим
      // operator_auth, иначе уволенный продолжает заходить со старой сессии
      // (и через operator-аккаунт, если он был привязан).
      if (!body.is_active) {
        const staffUserId = await findOwnStaffAuthUserId(supabase, {
          email: (toggledStaff as any)?.email,
          staffId: body.staffId,
          organizationId: activeOrganizationId,
        })

        if (staffUserId) {
          // Полная блокировка: ban на 100 лет → /login сразу отклоняет даже
          // с правильным паролем. signOut закрывает текущие токены.
          try {
            await (supabase as any).auth.admin.updateUserById(staffUserId, { ban_duration: '876000h' })
          } catch { /* not critical */ }
          try { await (supabase as any).auth.admin.signOut(staffUserId, 'global') } catch { /* not critical */ }
        }

        // Отзываем operator_auth по связи operator_staff_links.staff_id → operator_id
        try {
          const { data: links } = await supabase
            .from('operator_staff_links')
            .select('operator_id')
            .eq('staff_id', body.staffId)
          const opIds = await scopeOperatorIdsToOrganization({
            operatorIds: (links || []).map((r: any) => String(r.operator_id)).filter(Boolean),
            activeOrganizationId,
            isSuperAdmin: access.isSuperAdmin,
          })
          if (opIds.length) {
            const { data: opAuthRows } = await supabase
              .from('operator_auth')
              .update({ is_active: false })
              .in('operator_id', opIds)
              .select('user_id')
            for (const row of (opAuthRows || []) as any[]) {
              if (row?.user_id) {
                try {
                  await (supabase as any).auth.admin.updateUserById(String(row.user_id), { ban_duration: '876000h' })
                } catch { /* not critical */ }
                try { await (supabase as any).auth.admin.signOut(String(row.user_id), 'global') } catch { /* not critical */ }
              }
            }
          }
        } catch { /* not critical */ }
      } else {
        // Восстановление: снимаем бан с auth.user, оживляем operator_auth
        const staffUserId = await findOwnStaffAuthUserId(supabase, {
          email: (toggledStaff as any)?.email,
          staffId: body.staffId,
          organizationId: activeOrganizationId,
        })
        if (staffUserId) {
          try {
            await (supabase as any).auth.admin.updateUserById(staffUserId, { ban_duration: 'none' })
          } catch { /* not critical */ }
        }
        try {
          const { data: links } = await supabase
            .from('operator_staff_links')
            .select('operator_id')
            .eq('staff_id', body.staffId)
          const opIds = await scopeOperatorIdsToOrganization({
            operatorIds: (links || []).map((r: any) => String(r.operator_id)).filter(Boolean),
            activeOrganizationId,
            isSuperAdmin: access.isSuperAdmin,
          })
          if (opIds.length) {
            const { data: opAuthRows } = await supabase
              .from('operator_auth')
              .update({ is_active: true })
              .in('operator_id', opIds)
              .select('user_id')
            for (const row of (opAuthRows || []) as any[]) {
              if (row?.user_id) {
                try {
                  await (supabase as any).auth.admin.updateUserById(String(row.user_id), { ban_duration: 'none' })
                } catch { /* not critical */ }
              }
            }
          }
        } catch { /* not critical */ }
      }

      await writeAuditLog(supabase, {
        actorUserId: user?.id || null,
        entityType: 'staff',
        entityId: String(body.staffId),
        action: body.is_active ? 'activate' : 'archive',
        payload: { is_active: body.is_active },
      })

      return json({ ok: true })
    }

    if (body.action === 'deletePayment') {
      const paymentId = Number(body.paymentId)
      if (!Number.isFinite(paymentId)) {
        return json({ error: 'paymentId обязателен' }, 400)
      }

      const { data: existing, error: existingError } = await supabase
        .from('staff_salary_payments')
        .select('*')
        .eq('id', paymentId)
        .single()
      if (existingError) throw existingError
      await ensureOrganizationStaffAccess({
        activeOrganizationId,
        isSuperAdmin: access.isSuperAdmin,
        companyRestriction: access.companyRestriction,
        staffId: String(existing.staff_id),
      })

      const { error } = await supabase.from('staff_salary_payments').delete().eq('id', paymentId)
      if (error) throw error

      await writeAuditLog(supabase, {
        actorUserId: user?.id || null,
        entityType: 'staff-payment',
        entityId: String(paymentId),
        action: 'delete',
        payload: {
          staff_id: existing.staff_id,
          amount: existing.amount,
          slot: existing.slot,
          pay_date: existing.pay_date,
        },
      })

      return json({ ok: true })
    }

    const payload = body.payload
    if (!payload.staff_id || !payload.pay_date) {
      return json({ error: 'staff_id и pay_date обязательны' }, 400)
    }
    await ensureOrganizationStaffAccess({
      activeOrganizationId,
      isSuperAdmin: access.isSuperAdmin,
      companyRestriction: access.companyRestriction,
      staffId: payload.staff_id,
    })
    if (!Number.isFinite(payload.amount) || payload.amount <= 0) {
      return json({ error: 'Сумма выплаты должна быть больше нуля' }, 400)
    }

    const { data, error } = await supabase
      .from('staff_salary_payments')
      .insert([
        {
          staff_id: payload.staff_id,
          pay_date: payload.pay_date,
          slot: payload.slot,
          amount: Math.round(payload.amount),
          comment: payload.comment?.trim() || null,
        },
      ])
      .select('*')
      .single()

    if (error) throw error

    await writeAuditLog(supabase, {
      actorUserId: user?.id || null,
      entityType: 'staff-payment',
      entityId: String(data.id),
      action: 'create',
      payload: { staff_id: payload.staff_id, amount: data.amount, slot: data.slot, pay_date: data.pay_date },
    })

    return json({ ok: true, data })
  } catch (error: any) {
    console.error('Admin staff mutation error', error)
    await writeSystemErrorLogSafe({
      scope: 'server',
      area: 'api/admin/staff',
      message: error?.message || 'Admin staff mutation error',
    })
    return json({ error: error?.message || 'Ошибка сервера' }, 500)
  }
}
