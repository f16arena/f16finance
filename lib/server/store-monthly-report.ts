import 'server-only'

// ─────────────────────────────────────────────────────────────────────────────
// Месячный разбор магазина — загрузка данных.
//
// Собирает сырые строки для lib/domain/store-monthly-report.ts. Всё читается
// только по точкам из allowedCompanyIds и их локациям: чужие продажи, приёмки
// и остатки в выборку не попадают. Пустой список точек — пустой отчёт нельзя,
// вызывающий обязан вернуть ошибку раньше (см. роут).
//
// PostgREST режет любой ответ до 1000 строк, поэтому каждая растущая таблица
// читается страницами, а выборки «по списку id» — чанками по 200.
// ─────────────────────────────────────────────────────────────────────────────

import {
  computeStoreMonthlyReport,
  kzMidnightMs,
  monthBounds,
  previousMonth,
  type StoreMonthlyRaw,
} from '@/lib/domain/store-monthly-report'

type AnySupabase = any

const PAGE = 1000
const ID_CHUNK = 200

async function pageAll<T = any>(build: (from: number, to: number) => any): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    if (error) throw error
    const batch = (data || []) as T[]
    out.push(...batch)
    if (batch.length < PAGE) break
  }
  return out
}

async function byIds<T = any>(ids: string[], build: (chunk: string[], from: number, to: number) => any): Promise<T[]> {
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += ID_CHUNK) chunks.push(ids.slice(i, i + ID_CHUNK))
  const out: T[] = []
  // Не больше шести запросов разом — чтобы не упереться в лимит соединений.
  for (let i = 0; i < chunks.length; i += 6) {
    const parts = await Promise.all(chunks.slice(i, i + 6).map((chunk) => pageAll<T>((from, to) => build(chunk, from, to))))
    for (const part of parts) out.push(...part)
  }
  return out
}

const n = (v: unknown) => Number(v || 0)

/** Последний полностью завершённый месяц по Казахстану, 'YYYY-MM'. */
export function lastFinishedMonth(now: Date = new Date()) {
  const kz = new Date(now.getTime() + 5 * 3_600_000)
  return previousMonth(`${kz.getUTCFullYear()}-${String(kz.getUTCMonth() + 1).padStart(2, '0')}`)
}

/** Месяцы, за которые можно построить отчёт: последние 12 завершённых. */
export function availableMonths(now: Date = new Date()) {
  const out: string[] = []
  let month = lastFinishedMonth(now)
  for (let i = 0; i < 12; i++) {
    out.push(month)
    month = previousMonth(month)
  }
  return out
}

export async function loadStoreMonthlyReport(
  supabase: AnySupabase,
  params: { organizationId: string; companyIds: string[]; month: string },
) {
  const { organizationId, companyIds, month } = params
  if (!companyIds.length) throw new Error('store-monthly-report: пустой список точек')

  const cur = monthBounds(month)
  const prev = monthBounds(previousMonth(month))
  const sinceIso = new Date(kzMidnightMs(prev.start)).toISOString()
  const untilIso = new Date(kzMidnightMs(cur.next)).toISOString()

  const [{ data: companies, error: companiesError }, { data: locationRows, error: locationsError }] = await Promise.all([
    supabase.from('companies').select('id, name').in('id', companyIds),
    supabase.from('inventory_locations').select('id, location_type, company_id').in('company_id', companyIds).in('location_type', ['warehouse', 'point_display']),
  ])
  if (companiesError) throw companiesError
  if (locationsError) throw locationsError

  const locations = ((locationRows || []) as any[]).map((l) => ({ id: String(l.id), kind: l.location_type === 'warehouse' ? ('warehouse' as const) : ('showcase' as const) }))
  const locationIds = locations.map((l) => l.id)
  const noLocations = locationIds.length === 0
  const locFilter = `from_location_id.in.(${locationIds.join(',')}),to_location_id.in.(${locationIds.join(',')})`

  const [items, balances, movements, sales, receipts, writeoffs, returns, debts, operators] = await Promise.all([
    pageAll((from, to) =>
      supabase.from('inventory_items').select('id, name, sale_price, default_purchase_price, created_at, category:category_id(name)').eq('organization_id', organizationId).order('id').range(from, to)),
    noLocations ? [] : pageAll((from, to) =>
      supabase.from('inventory_balances').select('location_id, item_id, quantity').in('location_id', locationIds).order('location_id').order('item_id').range(from, to)),
    noLocations ? [] : pageAll((from, to) =>
      supabase.from('inventory_movements').select('id, item_id, movement_type, from_location_id, to_location_id, quantity, reference_type, created_at')
        .gte('created_at', sinceIso).not('movement_type', 'in', '(reservation,reservation_release)').or(locFilter)
        .order('created_at').order('id').range(from, to)),
    pageAll((from, to) =>
      supabase.from('point_sales').select('id, company_id, sale_date, shift, total_amount, cash_amount, sold_at, operator_id').in('company_id', companyIds)
        .gte('sale_date', prev.start).lte('sale_date', cur.end).order('sale_date').order('id').range(from, to)),
    noLocations ? [] : pageAll((from, to) =>
      supabase.from('inventory_receipts').select('id, location_id, received_at, invoice_number, total_amount, status, kind, created_at, supplier:supplier_id(name)')
        .in('location_id', locationIds).order('received_at').order('id').range(from, to)),
    noLocations ? [] : pageAll((from, to) =>
      supabase.from('inventory_writeoffs').select('id, written_at, total_amount').in('location_id', locationIds).eq('status', 'posted')
        .gte('written_at', prev.start).lte('written_at', cur.end).order('written_at').order('id').range(from, to)),
    pageAll((from, to) =>
      supabase.from('point_returns').select('id, return_date, total_amount').in('company_id', companyIds)
        .gte('return_date', prev.start).lte('return_date', cur.end).order('return_date').order('id').range(from, to)),
    pageAll((from, to) =>
      supabase.from('point_debt_items').select('id, operator_id, client_name, quantity, total_amount, status, created_at, inventory_item_id').in('company_id', companyIds)
        .gte('created_at', sinceIso).lt('created_at', untilIso).order('created_at').order('id').range(from, to)),
    pageAll((from, to) => supabase.from('operators').select('id, name, short_name').eq('organization_id', organizationId).order('id').range(from, to)),
  ])

  const [saleItems, receiptItems] = await Promise.all([
    byIds((sales as any[]).map((s) => String(s.id)), (chunk, from, to) =>
      supabase.from('point_sale_items').select('id, sale_id, item_id, quantity, total_price, universal_name, service_variant_id').in('sale_id', chunk).order('id').range(from, to)),
    byIds((receipts as any[]).map((r) => String(r.id)), (chunk, from, to) =>
      supabase.from('inventory_receipt_items').select('id, receipt_id, item_id, quantity, unit_cost, total_cost, is_bonus').in('receipt_id', chunk).order('id').range(from, to)),
  ])

  // В шапку — только точки, где за эти два месяца были продажи: у организации
  // бывают точки без магазина, и перечислять их в названии отчёта незачем.
  const sellingIds = new Set((sales as any[]).map((s) => String(s.company_id)))
  const companyList = (companies || []) as any[]
  const named = companyList.filter((c) => sellingIds.has(String(c.id)))
  const storeName = (named.length ? named : companyList).map((c) => String(c.name)).join(', ') || 'Магазин'

  const raw: StoreMonthlyRaw = {
    month,
    storeName,
    generatedAt: new Date().toISOString(),
    items: (items as any[]).map((i) => ({ id: String(i.id), name: String(i.name || '—'), category: i.category?.name || null, sale_price: n(i.sale_price), default_purchase_price: n(i.default_purchase_price), created_at: i.created_at || null })),
    locations,
    balances: (balances as any[]).map((b) => ({ location_id: String(b.location_id), item_id: String(b.item_id), quantity: n(b.quantity) })),
    movements: (movements as any[]).map((mv) => ({ item_id: String(mv.item_id), movement_type: String(mv.movement_type), from_location_id: mv.from_location_id || null, to_location_id: mv.to_location_id || null, quantity: n(mv.quantity), reference_type: mv.reference_type || null, created_at: String(mv.created_at) })),
    sales: (sales as any[]).map((s) => ({ id: String(s.id), sale_date: String(s.sale_date), shift: s.shift || null, total_amount: n(s.total_amount), cash_amount: n(s.cash_amount), sold_at: s.sold_at || null, operator_id: s.operator_id || null })),
    saleItems: (saleItems as any[]).map((si) => ({ sale_id: String(si.sale_id), item_id: si.item_id || null, quantity: n(si.quantity), total_price: n(si.total_price), universal_name: si.universal_name || null, service_variant_id: si.service_variant_id || null })),
    receipts: (receipts as any[]).map((r) => ({ id: String(r.id), location_id: String(r.location_id), supplier: r.supplier?.name || null, received_at: String(r.received_at), invoice_number: r.invoice_number || null, total_amount: n(r.total_amount), status: String(r.status || ''), kind: r.kind || null, created_at: String(r.created_at) })),
    receiptItems: (receiptItems as any[]).map((ri) => ({ receipt_id: String(ri.receipt_id), item_id: String(ri.item_id), quantity: n(ri.quantity), unit_cost: n(ri.unit_cost), total_cost: n(ri.total_cost), is_bonus: !!ri.is_bonus })),
    writeoffs: (writeoffs as any[]).map((w) => ({ written_at: String(w.written_at), total_amount: n(w.total_amount) })),
    returns: (returns as any[]).map((r) => ({ return_date: String(r.return_date), total_amount: n(r.total_amount) })),
    debts: (debts as any[]).map((d) => ({ operator_id: d.operator_id || null, client_name: d.client_name || null, quantity: n(d.quantity), total_amount: n(d.total_amount), status: d.status || null, created_at: String(d.created_at), inventory_item_id: d.inventory_item_id || null })),
    operators: (operators as any[]).map((o) => ({ id: String(o.id), name: String(o.short_name || o.name || '—') })),
  }

  return computeStoreMonthlyReport(raw)
}
