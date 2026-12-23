import { PDFParse } from 'pdf-parse'

import { logAiUsageSafe } from '@/lib/ai/usage-tracker'
import { requireCapability } from '@/lib/server/capabilities'
import { requireOrgFeature } from '@/lib/server/entitlements'
import {
  checkInvoiceTotals,
  invoiceAiModel,
  matchInvoiceItemsWithAi,
  parseInvoiceTextWithGPT,
  parseInvoiceWithGPT,
  type ParsedInvoice,
} from '@/lib/server/invoice-parser'
import { fetchInventoryItemsForMatching, fetchInvoiceNameMappings, fetchInvoiceSupplierContext } from '@/lib/server/repositories/invoice'
import { resolveCompanyScope } from '@/lib/server/organizations'
import { createRequestSupabaseClient, getRequestAccessContext } from '@/lib/server/request-auth'
import { checkRateLimit, getClientIp } from '@/lib/server/rate-limit'
import { createAdminSupabaseClient, hasAdminSupabaseCredentials } from '@/lib/server/supabase'
import { json } from '@/lib/server/api-response'

type Body = {
  invoice_file_url?: string
  supplier_id?: string | null
}

type CogsSuggestion = {
  recommended_category_id: string | null
  recommended_category_name: string | null
  reason: string | null
  confidence: 'high' | 'medium' | 'low' | null
  alternatives: Array<{ id: string; name: string }>
}

function detectMimeFromUrl(url: string) {
  const lower = url.toLowerCase()
  if (lower.includes('.png')) return 'image/png'
  if (lower.includes('.webp')) return 'image/webp'
  if (lower.includes('.pdf')) return 'application/pdf'
  return 'image/jpeg'
}

async function urlToDataUrl(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Не удалось скачать файл накладной (${response.status})`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const mime = detectMimeFromUrl(url)
  const base64 = Buffer.from(bytes).toString('base64')
  return { dataUrl: `data:${mime};base64,${base64}`, bytes, mime }
}

function parseAiJson<T>(text: string): T {
  const cleaned = String(text || '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim()
  return JSON.parse(cleaned) as T
}

async function suggestCogsCategory(params: {
  apiKey: string
  model: string
  categories: Array<{ id: string; name: string }>
  supplierName: string | null
  invoiceNumber: string | null
  invoiceDate: string | null
  parsedItems: Array<{ invoice_name: string; quantity: number; unit_cost: number; total_cost: number }>
}): Promise<CogsSuggestion> {
  try {
    if (!params.categories.length) {
      return { recommended_category_id: null, recommended_category_name: null, reason: null, confidence: null, alternatives: [] }
    }
    const categoriesBlock = params.categories.map((c) => `- ${c.id} | ${c.name}`).join('\n')
    const itemsBlock = params.parsedItems
      .slice(0, 40)
      .map((it) => `- ${it.invoice_name} | qty=${it.quantity} | unit=${it.unit_cost} | total=${it.total_cost}`)
      .join('\n')

    const prompt = [
      'Выбери наиболее подходящую категорию COGS из списка для данной приемки.',
      'Верни только JSON: {"recommended_category_id":"...", "alternatives":["id1","id2"], "confidence":"high|medium|low", "reason":"..."}',
      'Нельзя придумывать id, бери только из списка.',
      'alternatives: до 2 id, не дублируй recommended_category_id.',
      '',
      `Поставщик: ${params.supplierName || '(не указан)'}`,
      `Накладная: ${params.invoiceNumber || '(не указан)'}`,
      `Дата: ${params.invoiceDate || '(не указана)'}`,
      '',
      'Строки накладной:',
      itemsBlock || '(строк нет)',
      '',
      'Категории COGS:',
      categoriesBlock,
    ].join('\n')

    const openaiRes = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        ...(params.model.startsWith('gpt-5') ? { reasoning_effort: 'low' } : { temperature: 0.1 }),
        max_completion_tokens: 220,
        messages: [{ role: 'user', content: prompt }],
      }),
    })
    const openaiJson = await openaiRes.json().catch(() => null)
    if (!openaiRes.ok || openaiJson?.error) {
      return { recommended_category_id: null, recommended_category_name: null, reason: null, confidence: null, alternatives: [] }
    }
    const content = String(openaiJson?.choices?.[0]?.message?.content || '').trim()
    const parsed = parseAiJson<{ recommended_category_id?: string; alternatives?: string[]; confidence?: string; reason?: string }>(content)
    const pickedId = String(parsed?.recommended_category_id || '').trim()
    const found = params.categories.find((c) => c.id === pickedId) || null
    if (!found) return { recommended_category_id: null, recommended_category_name: null, reason: null, confidence: null, alternatives: [] }
    const altIds = Array.isArray(parsed?.alternatives)
      ? parsed.alternatives.map((v) => String(v || '').trim()).filter(Boolean)
      : []
    const alternatives = altIds
      .filter((id) => id && id !== found.id)
      .map((id) => params.categories.find((c) => c.id === id))
      .filter((row): row is { id: string; name: string } => !!row)
      .slice(0, 2)
    const parsedConfidence = String(parsed?.confidence || '').trim().toLowerCase()
    const confidence: 'high' | 'medium' | 'low' | null =
      parsedConfidence === 'high' || parsedConfidence === 'medium' || parsedConfidence === 'low'
        ? (parsedConfidence as 'high' | 'medium' | 'low')
        : alternatives.length > 0
          ? 'medium'
          : 'high'
    return {
      recommended_category_id: found.id,
      recommended_category_name: found.name,
      reason: String(parsed?.reason || '').trim() || null,
      confidence,
      alternatives,
    }
  } catch {
    return { recommended_category_id: null, recommended_category_name: null, reason: null, confidence: null, alternatives: [] }
  }
}

async function parseInvoiceFromPdfText(pdfBytes: Uint8Array): Promise<ParsedInvoice> {
  const parser = new PDFParse({ data: Buffer.from(pdfBytes) })
  let parsedPdf: { text?: string } | null = null
  try {
    parsedPdf = await parser.getText()
  } finally {
    await parser.destroy()
  }
  const rawText = String(parsedPdf?.text || '').trim()
  if (!rawText || rawText.length < 20) {
    throw new Error('PDF пустой или текст не распознан. Попробуйте фото накладной.')
  }

  return parseInvoiceTextWithGPT(rawText)
}

export async function POST(req: Request) {
  try {
    const access = await getRequestAccessContext(req)
    if ('response' in access) return access.response
    const denied = await requireCapability(access, 'store-receipts.ai_parse')
    if (denied) return denied

    const ip = getClientIp(req)
    const rl = checkRateLimit(`ai-store-receipts-parse:${access.user?.id || ip}`, 30, 60_000)
    if (!rl.allowed) return json({ error: 'too-many-requests' }, 429)

    // Capability checks выше уже отсеивают; здесь — любой staff
    if (!access.isSuperAdmin && !access.staffRole) {
      return json({ error: 'forbidden' }, 403)
    }
    const entitlementGuard = await requireOrgFeature(access, 'shop.catalog')
    if (entitlementGuard) return entitlementGuard

    const body = (await req.json().catch(() => null)) as Body | null
    const invoiceFileUrl = String(body?.invoice_file_url || '').trim()
    if (!invoiceFileUrl) return json({ error: 'invoice_file_url обязателен' }, 400)
    const supplierId = String(body?.supplier_id || '').trim() || null

    const supabase = hasAdminSupabaseCredentials()
      ? createAdminSupabaseClient()
      : createRequestSupabaseClient(req)

    // NEVER-pattern: не-супер без активной орг → нулевой uuid. Иначе весь каталог
    // и справочники ВСЕХ арендаторов уходили в подбор позиций и в промпт AI.
    const orgId =
      access.activeOrganization?.id || (access.isSuperAdmin ? null : '00000000-0000-0000-0000-000000000000')
    const companyScope = await resolveCompanyScope({
      activeOrganizationId: access.activeOrganization?.id || null,
      isSuperAdmin: access.isSuperAdmin,
      companyRestriction: access.companyRestriction,
    })

    const [inventoryItems, nameMappings, fileData] = await Promise.all([
      fetchInventoryItemsForMatching(supabase as any, { organizationId: orgId }),
      fetchInvoiceNameMappings(supabase as any, { organizationId: orgId }),
      urlToDataUrl(invoiceFileUrl),
    ])
    const apiKey = process.env.OPENAI_API_KEY
    const model = invoiceAiModel()

    const parsed = fileData.mime === 'application/pdf'
      ? await parseInvoiceFromPdfText(fileData.bytes)
      : await parseInvoiceWithGPT(fileData.dataUrl)
    if (parsed.items.length === 0) {
      throw new Error('На файле не нашлось строк с товарами. Сфотографируйте накладную целиком и ровно.')
    }
    // Поставщика узнаём по накладной, а его прошлые приёмки подсказывают ИИ товар.
    const { supplier, purchases } = await fetchInvoiceSupplierContext(
      supabase as any,
      { organizationId: orgId, supplierId, companyIds: companyScope.allowedCompanyIds },
      parsed,
      nameMappings,
    )
    const matchSupplierId = supplier?.id || null
    const { items: matched, aiError } = await matchInvoiceItemsWithAi(parsed.items, inventoryItems, nameMappings, { supplierId: matchSupplierId, purchases })
    const totals = checkInvoiceTotals(parsed)
    // Изоляция: справочник COGS-категорий тенантный — без фильтра названия
    // категорий чужих организаций уходили в промпт AI и в ответ (cogs_suggestion).
    let cogsQuery: any = supabase
      .from('expense_categories')
      .select('id,name,accounting_group')
      .order('name', { ascending: true })
    if (orgId) cogsQuery = cogsQuery.eq('organization_id', orgId)
    const cogsRes = await cogsQuery
    const cogsCategories = ((cogsRes.data || []) as any[])
      .filter((row: any) => String(row?.accounting_group || '').trim().toLowerCase() === 'cogs')
      .map((row: any) => ({ id: String(row.id), name: String(row.name || '').trim() }))
      .filter((row) => row.id && row.name)
    const cogsSuggestion = apiKey
      ? await suggestCogsCategory({
          apiKey,
          model,
          categories: cogsCategories,
          supplierName: parsed.supplier_name || null,
          invoiceNumber: parsed.invoice_number || null,
          invoiceDate: parsed.invoice_date || null,
          parsedItems: (parsed.items || []).map((item) => ({
            invoice_name: item.invoice_name,
            quantity: Number(item.quantity || 0),
            unit_cost: Number(item.unit_cost || 0),
            total_cost: Number(item.total_cost || 0),
          })),
        })
      : { recommended_category_id: null, recommended_category_name: null, reason: null, confidence: null, alternatives: [] }

    const matchedCount = matched.filter((item) => !!item.matched_item_id).length
    const unmatchedCount = matched.length - matchedCount
    const total = matched.reduce((sum, item) => sum + Number(item.total_cost || Number(item.quantity || 0) * Number(item.unit_cost || 0)), 0)

    await logAiUsageSafe(supabase, {
      userId: access.user?.id || null,
      endpoint: '/api/admin/store/receipts/ai-parse',
      model,
      payload: { mime: fileData.mime, matchedCount, unmatchedCount, totalsDiff: totals.diff, matchError: aiError },
    })

    return json({
      ok: true,
      data: {
        supplier_name: parsed.supplier_name || null,
        supplier_id: matchSupplierId,
        history_count: purchases.length,
        invoice_number: parsed.invoice_number || null,
        invoice_date: parsed.invoice_date || null,
        raw_text: parsed.raw_text || null,
        total_amount: total,
        matched_count: matchedCount,
        unmatched_count: unmatchedCount,
        totals,
        match_error: aiError,
        cogs_suggestion: cogsSuggestion,
        items: matched.map((item) => ({
          invoice_name: item.invoice_name,
          quantity: Number(item.quantity || 0),
          unit_cost: Number(item.unit_cost || 0),
          total_cost: Number(item.total_cost || 0),
          barcode: item.barcode || null,
          matched_item_id: item.matched_item_id || null,
          matched_item_name: item.matched_item_name || null,
          match_source: item.match_source || null,
          match_confidence: item.match_confidence || null,
          match_note: item.match_note || null,
          last_unit_cost: item.last_unit_cost ?? null,
          last_sale_price: item.last_sale_price ?? null,
          unit_cost_change_pct: item.unit_cost_change_pct ?? null,
        })),
      },
    })
  } catch (error: any) {
    const access = await getRequestAccessContext(req).catch(() => null)
    if (access && !('response' in access)) {
      await logAiUsageSafe(access.supabase, {
        userId: access.user?.id || null,
        endpoint: '/api/admin/store/receipts/ai-parse',
        model: invoiceAiModel(),
        status: 'error',
        error: error?.message || String(error),
      })
    }
    return json({ error: error?.message || 'Не удалось распознать накладную' }, 500)
  }
}
