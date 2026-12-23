import 'server-only'

import { isAdminEmail } from '@/lib/server/admin'

// Связь сотрудника (staff) с аккаунтом входа (auth.users) — только по email:
// колонки staff.user_id в базе нет и не было. Запросы с ней падали
// («column staff.user_id does not exist»), из-за чего не работало увольнение в «Кадрах».

type AnySupabase = any

export type StaffByAuthUser = {
  id: string
  full_name: string | null
  short_name: string | null
  role: string | null
  email: string | null
  phone: string | null
}

const normalizeEmail = (value: unknown) => String(value || '').trim().toLowerCase()

/** id аккаунта входа сотрудника по его email; null — аккаунта нет. */
export async function findAuthUserIdByEmail(supabase: AnySupabase, email: string | null | undefined) {
  const target = normalizeEmail(email)
  if (!target) return null
  try {
    const { data } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 })
    const match = (data?.users || []).find((u: any) => normalizeEmail(u.email) === target)
    return match?.id ? String(match.id) : null
  } catch {
    return null
  }
}

/** Экранирование для ilike: «_» и «%» в адресе — обычные буквы, а не шаблон. */
const likeExact = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`)

/** Занят ли адрес другой действующей карточкой сотрудника (в любой организации). */
export async function isStaffEmailTaken(supabase: AnySupabase, email: string | null | undefined, exceptStaffId?: string | null) {
  const target = normalizeEmail(email)
  if (!target) return false
  let query = supabase.from('staff').select('id').ilike('email', likeExact(target)).or('is_active.is.null,is_active.eq.true').limit(1)
  if (exceptStaffId) query = query.neq('id', exceptStaffId)
  const { data, error } = await query
  if (error) throw error
  return (data || []).length > 0
}

/**
 * Аккаунт входа, который можно менять, блокировать и приглашать от имени этой карточки.
 *
 * auth.users общий на все организации, а связь с карточкой — только адрес почты,
 * который вписывает сам управляющий. Поэтому чужой адрес в карточке не должен
 * давать власти над чужим входом: null, если адресом пользуется супер-админ,
 * другая карточка или оператор другой организации.
 */
export async function findOwnStaffAuthUserId(
  supabase: AnySupabase,
  params: { email: string | null | undefined; staffId: string; organizationId: string | null },
): Promise<string | null> {
  const email = normalizeEmail(params.email)
  if (!email || isAdminEmail(email)) return null
  const userId = await findAuthUserIdByEmail(supabase, email)
  if (!userId) return null
  if (await isStaffEmailTaken(supabase, email, params.staffId)) return null

  const { data: logins, error } = await supabase.from('operator_auth').select('operator_id').eq('user_id', userId)
  if (error) throw error
  const operatorIds = (logins || []).map((row: any) => String(row.operator_id)).filter(Boolean)
  if (operatorIds.length > 0) {
    const { data: operators, error: operatorsError } = await supabase.from('operators').select('id, organization_id').in('id', operatorIds)
    if (operatorsError) throw operatorsError
    if ((operators || []).some((row: any) => row.organization_id && String(row.organization_id) !== String(params.organizationId || ''))) return null
  }
  return userId
}

/** Сотрудники по id аккаунтов входа (для подписей «кто сделал»). */
export async function findStaffByAuthUserIds(supabase: AnySupabase, userIds: string[]) {
  const result = new Map<string, StaffByAuthUser>()
  const ids = Array.from(new Set(userIds.filter(Boolean).map(String)))
  if (ids.length === 0) return result

  const emailByUserId = new Map<string, string>()
  await Promise.all(
    ids.map(async (id) => {
      try {
        const { data } = await supabase.auth.admin.getUserById(id)
        const email = normalizeEmail(data?.user?.email)
        if (email) emailByUserId.set(id, email)
      } catch { /* аккаунт удалён — подписи не будет */ }
    }),
  )
  if (emailByUserId.size === 0) return result

  const { data: staffRows } = await supabase
    .from('staff')
    .select('id, full_name, short_name, role, email, phone')
    .not('email', 'is', null)
  const staffByEmail = new Map<string, StaffByAuthUser>()
  for (const row of (staffRows || []) as any[]) {
    const email = normalizeEmail(row.email)
    if (email && !staffByEmail.has(email)) staffByEmail.set(email, row as StaffByAuthUser)
  }
  for (const [userId, email] of emailByUserId) {
    const staff = staffByEmail.get(email)
    if (staff) result.set(userId, staff)
  }
  return result
}
