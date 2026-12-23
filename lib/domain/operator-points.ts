export type OperatorPointRow = { id: string; company_id: string; is_primary: boolean; is_active: boolean }

/**
 * Что изменить в точках оператора, чтобы список стал таким, как выбрали.
 * Строки, которые остаются, не трогаем: в них роль старшего и должность с доплатой.
 */
export function planOperatorPoints(existing: OperatorPointRow[], requested: string[]) {
  const wanted = Array.from(new Set(requested.map(String).filter(Boolean)))
  const byCompany = new Map(existing.map((row) => [String(row.company_id), row]))
  const kept = wanted.map((id) => byCompany.get(id)).filter((row): row is OperatorPointRow => Boolean(row))
  const hasPrimary = kept.some((row) => row.is_primary && row.is_active)
  return {
    removeIds: existing.filter((row) => !wanted.includes(String(row.company_id))).map((row) => String(row.id)),
    activateIds: kept.filter((row) => !row.is_active).map((row) => String(row.id)),
    addCompanyIds: wanted.filter((id) => !byCompany.has(id)),
    /** Кого сделать основной; null — основная уже есть или точек не осталось. */
    primaryCompanyId: hasPrimary ? null : wanted[0] || null,
  }
}
