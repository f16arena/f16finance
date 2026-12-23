import type { SupabaseClient } from '@supabase/supabase-js'
import { findInvoiceSupplier, findSupplierIdByMemory, type InvoiceSupplier, type MatchedInvoiceItem, type ParsedInvoice, type SupplierPurchase } from '@/lib/server/invoice-parser'

type AnySupabase = SupabaseClient<any, 'public', any>

export type InvoiceSessionData = {
  invoice: ParsedInvoice
  items: MatchedInvoiceItem[]
  /** Склады на выбор в кнопках бота; порядок = индекс в callback_data. */
  warehouses?: Array<{ id: string; name: string }>
}

// PostgREST молча режет ответ до 1000 строк — каталог/алиасы для матчинга
// накладных забираем постранично, иначе AI-разбор перестаёт находить товары.
const PAGE_SIZE = 1000
async function fetchAllPagesRows(buildQuery: (from: number, to: number) => any): Promise<any[]> {
  const out: any[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await buildQuery(from, from + PAGE_SIZE - 1)
    if (error) throw error
    const rows = data || []
    out.push(...rows)
    if (rows.length < PAGE_SIZE) break
  }
  return out
}

// ─── Name mappings ─────────────────────────────────────────────────────────────

export type InvoiceMappingRow = {
  invoice_name: string
  item_id: string
  supplier_id: string | null
  item_name?: string
  last_unit_cost?: number | null
  last_sale_price?: number | null
}

export async function fetchInvoiceNameMappings(
  supabase: AnySupabase,
  scope?: { organizationId?: string | null; supplierId?: string | null },
): Promise<InvoiceMappingRow[]> {
  const buildQuery = (from: number, to: number) => {
    let query: any = supabase
      .from('invoice_name_mappings')
      .select('invoice_name, item_id, supplier_id, last_unit_cost, last_sale_price, item:item_id(name)')
      .order('last_seen_at', { ascending: false, nullsFirst: false })
      .order('usage_count', { ascending: false })
      .order('id', { ascending: true })

    if (scope?.organizationId) {
      query = query.eq('organization_id', scope.organizationId)
    }
    // Supplier filter: if provided, fetch this supplier's mappings + global (null) ones as fallback.
    if (scope?.supplierId) {
      query = query.or(`supplier_id.eq.${scope.supplierId},supplier_id.is.null`)
    }
    return query.range(from, to)
  }

  const data = await fetchAllPagesRows(buildQuery)
  return (data || []).map((row: any) => ({
    invoice_name: row.invoice_name as string,
    item_id: row.item_id as string,
    supplier_id: (row.supplier_id || null) as string | null,
    item_name: row.item?.name as string | undefined,
    last_unit_cost: row.last_unit_cost == null ? null : Number(row.last_unit_cost),
    last_sale_price: row.last_sale_price == null ? null : Number(row.last_sale_price),
  }))
}

export async function upsertInvoiceNameMappings(
  supabase: AnySupabase,
  mappings: Array<{
    invoice_name: string
    item_id: string
    organization_id: string
    supplier_id?: string | null
    last_unit_cost?: number | null
    last_sale_price?: number | null
  }>,
) {
  if (mappings.length === 0) return

  const now = new Date().toISOString()
  for (const m of mappings) {
    const cleanName = String(m.invoice_name || '').trim()
    if (!cleanName || !m.item_id || !m.organization_id) continue

    let existingQuery: any = supabase
      .from('invoice_name_mappings')
      .select('id, usage_count')
      .eq('organization_id', m.organization_id)
      .ilike('invoice_name', cleanName)
      .limit(1)
    if (m.supplier_id) {
      existingQuery = existingQuery.eq('supplier_id', m.supplier_id)
    } else {
      existingQuery = existingQuery.is('supplier_id', null)
    }
    const { data: existing } = await existingQuery.maybeSingle()

    const updates: Record<string, unknown> = {
      item_id: m.item_id,
      updated_at: now,
      last_seen_at: now,
    }
    if (m.last_unit_cost != null) updates.last_unit_cost = m.last_unit_cost
    if (m.last_sale_price != null) updates.last_sale_price = m.last_sale_price

    if (existing?.id) {
      updates.usage_count = (Number(existing.usage_count || 0) + 1)
      await supabase.from('invoice_name_mappings').update(updates).eq('id', existing.id)
    } else {
      await supabase
        .from('invoice_name_mappings')
        .insert([
          {
            invoice_name: cleanName,
            item_id: m.item_id,
            organization_id: m.organization_id,
            supplier_id: m.supplier_id || null,
            usage_count: 1,
            last_unit_cost: m.last_unit_cost ?? null,
            last_sale_price: m.last_sale_price ?? null,
            last_seen_at: now,
          },
        ])
        .throwOnError()
    }
  }
}

// ─── Inventory items for matching ─────────────────────────────────────────────

export async function fetchInventoryItemsForMatching(
  supabase: AnySupabase,
  scope?: { organizationId?: string | null },
) {
  const buildQuery = (from: number, to: number) => {
    let query: any = supabase
      .from('inventory_items')
      .select('id, name, barcode, unit, default_purchase_price, organization_id')
      .eq('is_active', true)
      .order('name', { ascending: true })
      .order('id', { ascending: true })

    if (scope?.organizationId) {
      // Match org items + legacy null-org rows (kept for backward-compatibility).
      query = query.or(`organization_id.eq.${scope.organizationId},organization_id.is.null`)
    }
    return query.range(from, to)
  }

  const data = await fetchAllPagesRows(buildQuery)
  return (data || []).map((row: any) => ({
    id: row.id as string,
    name: row.name as string,
    barcode: row.barcode as string,
    unit: row.unit as string,
    default_purchase_price: row.default_purchase_price == null ? null : Number(row.default_purchase_price),
  })) as Array<{ id: string; name: string; barcode: string; unit: string; default_purchase_price: number | null }>
}

// ─── Supplier history ─────────────────────────────────────────────────────────

/** Сворачивает строки прошлых приёмок (новые первыми) в «что и почём берём у поставщика». */
export function summarizePurchases(
  rows: Array<{ item_id: string; quantity: unknown; unit_cost: unknown; is_bonus?: boolean | null }>,
): SupplierPurchase[] {
  const byItem = new Map<string, SupplierPurchase>()
  for (const row of rows) {
    const cost = row.is_bonus ? 0 : Number(row.unit_cost || 0)
    const known = byItem.get(row.item_id)
    if (!known) {
      byItem.set(row.item_id, { item_id: row.item_id, times: 1, last_unit_cost: cost, last_quantity: Number(row.quantity || 0) })
    } else {
      known.times += 1
      // Последней могла быть бонусная строка с нулевой ценой.
      if (!known.last_unit_cost) known.last_unit_cost = cost
    }
  }
  return [...byItem.values()].sort((a, b) => b.times - a.times)
}

/**
 * Узнаёт поставщика и поднимает его прошлые приёмки. Выбранный человеком важнее
 * напечатанного: на бумаге часто другое юрлицо. Без организации не ищем — иначе
 * подсказки пришли бы из приёмок чужого клиента.
 */
export async function fetchInvoiceSupplierContext(
  supabase: AnySupabase,
  scope: { organizationId: string | null; supplierId?: string | null; companyIds?: string[] | null },
  invoice: ParsedInvoice,
  mappings: InvoiceMappingRow[],
): Promise<{ supplier: InvoiceSupplier | null; purchases: SupplierPurchase[] }> {
  if (!scope.organizationId) return { supplier: null, purchases: [] }
  const suppliers = await fetchAllPagesRows((from, to) => {
    let query: any = supabase
      .from('inventory_suppliers')
      .select('id, name, organization_name, bin_iin, company_id')
      .eq('organization_id', scope.organizationId)
      .eq('is_active', true)
      .order('id', { ascending: true })
    if (scope.companyIds) query = query.or(`company_id.is.null,company_id.in.(${scope.companyIds.join(',') || '00000000-0000-0000-0000-000000000000'})`)
    return query.range(from, to)
  }) as InvoiceSupplier[]
  const byId = (id: string | null) => suppliers.find((s) => s.id === id) || null
  const supplier = scope.supplierId
    ? byId(scope.supplierId)
    : findInvoiceSupplier(invoice, suppliers) || byId(findSupplierIdByMemory(invoice.items, mappings))
  if (!supplier) return { supplier: null, purchases: [] }

  const { data: receipts, error } = await supabase
    .from('inventory_receipts')
    .select('received_at, created_at, items:inventory_receipt_items(item_id, quantity, unit_cost, is_bonus)')
    .eq('supplier_id', supplier.id)
    .eq('status', 'posted')
    .order('received_at', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(60)
  if (error) throw error
  return { supplier, purchases: summarizePurchases((receipts || []).flatMap((r: any) => r.items || [])) }
}

// ─── Warehouse location ────────────────────────────────────────────────────────

/** Склады для приёмки из бота. Первым — тот, куда приходовали в последний раз. */
export async function fetchInvoiceWarehouses(
  supabase: AnySupabase,
  scope: { organizationId: string | null; companyIds: string[] | null; restrictToCompanies: boolean },
) {
  let query: any = supabase
    .from('inventory_locations')
    .select('id, name, organization_id, company_id')
    .eq('location_type', 'warehouse')
    .eq('is_active', true)
    .order('name', { ascending: true })
  if (scope.organizationId) query = query.eq('organization_id', scope.organizationId)
  // Управляющий части точек не должен приходовать на чужой склад своей же организации.
  if (scope.restrictToCompanies && scope.companyIds) query = query.in('company_id', scope.companyIds)
  const { data, error } = await query
  if (error) throw error
  const warehouses = (data || []) as Array<{ id: string; name: string; organization_id: string | null }>
  if (warehouses.length < 2) return warehouses

  const { data: last } = await supabase
    .from('inventory_receipts')
    .select('location_id')
    .in('location_id', warehouses.map((w) => w.id))
    .eq('status', 'posted')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const lastId = (last as any)?.location_id
  return [...warehouses.filter((w) => w.id === lastId), ...warehouses.filter((w) => w.id !== lastId)]
}

// ─── Telegram invoice sessions ─────────────────────────────────────────────────

export async function createInvoiceSession(
  supabase: AnySupabase,
  params: {
    telegram_user_id: string
    chat_id: string
    message_id?: number | null
    parsed_data: InvoiceSessionData
    warehouse_location_id: string | null
  },
) {
  const { data, error } = await supabase
    .from('telegram_invoice_sessions')
    .insert([
      {
        telegram_user_id: params.telegram_user_id,
        chat_id: params.chat_id,
        message_id: params.message_id || null,
        parsed_data: params.parsed_data,
        warehouse_location_id: params.warehouse_location_id,
        status: 'pending',
      },
    ])
    .select('id')
    .single()

  if (error) throw error
  return data.id as string
}

export async function fetchInvoiceSession(supabase: AnySupabase, sessionId: string) {
  const { data, error } = await supabase
    .from('telegram_invoice_sessions')
    .select('*')
    .eq('id', sessionId)
    .maybeSingle()

  if (error) throw error
  return data
}

export async function cancelInvoiceSession(supabase: AnySupabase, sessionId: string) {
  await supabase.from('telegram_invoice_sessions').update({ status: 'cancelled' }).eq('id', sessionId).throwOnError()
}

export async function confirmInvoiceSession(
  supabase: AnySupabase,
  sessionId: string,
  receiptId: string,
) {
  await supabase
    .from('telegram_invoice_sessions')
    .update({ status: 'confirmed', receipt_id: receiptId })
    .eq('id', sessionId)
    .throwOnError()
}

export async function updateInvoiceSession(supabase: AnySupabase, sessionId: string, patch: Record<string, unknown>) {
  await supabase.from('telegram_invoice_sessions').update(patch).eq('id', sessionId).throwOnError()
}

/** Атомарно переводит сессию из pending: true получает только первое нажатие. */
export async function claimInvoiceSession(supabase: AnySupabase, sessionId: string) {
  const { data, error } = await supabase
    .from('telegram_invoice_sessions')
    .update({ status: 'confirmed' })
    .eq('id', sessionId)
    .eq('status', 'pending')
    .select('id')
  if (error) throw error
  return (data || []).length > 0
}
