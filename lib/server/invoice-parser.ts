/**
 * Накладная → строки → товары каталога. Общий код сайта и Telegram-бота.
 *
 * Два отдельных запроса к ИИ: сначала прочитать фото, потом сопоставить
 * названия со ВСЕМ каталогом. Вместе не работало: каталог обрезался до 200
 * товаров, а ответ ИИ о товаре никуда не попадал.
 */

export type ParsedInvoiceItem = {
  invoice_name: string
  quantity: number
  unit_cost: number
  total_cost: number
  barcode: string | null
  /** Упаковки × цена (+ НДС) не дают сумму строки — какое-то число прочитано неверно. */
  line_mismatch?: boolean
}

export type ParsedInvoice = {
  items: ParsedInvoiceItem[]
  supplier_name: string | null
  /** БИН/ИИН поставщика с бумаги — надёжнее названия. */
  supplier_bin?: string | null
  invoice_number: string | null
  invoice_date: string | null
  /** «Итого» с бумаги — для сверки с суммой строк. */
  invoice_total?: number | null
  /** Доставка, доп. расход и прочее под таблицей: в «к оплате» входит, а товаром не является. */
  extra_total?: number | null
  extra_name?: string | null
  raw_text: string | null
}

export type MatchConfidence = 'high' | 'low'

export type MatchedInvoiceItem = ParsedInvoiceItem & {
  matched_item_id: string | null
  matched_item_name: string | null
  match_source: 'barcode' | 'mapping_supplier' | 'mapping_global' | 'mapping' | 'gpt' | null
  /** 'low' — ИИ не уверен, строку должен проверить человек. */
  match_confidence?: MatchConfidence | null
  match_note?: string | null
  last_unit_cost?: number | null
  last_sale_price?: number | null
  unit_cost_change_pct?: number | null
}

type InventoryItemShort = {
  id: string
  name: string
  barcode: string
  unit: string
  default_purchase_price?: number | null
}

/** Что уже покупали у этого поставщика — главная подсказка при подборе. */
export type SupplierPurchase = {
  item_id: string
  times: number
  last_unit_cost: number
  last_quantity: number
}

type NameMapping = {
  invoice_name: string
  item_id: string
  item_name?: string
  supplier_id?: string | null
  last_unit_cost?: number | null
  last_sale_price?: number | null
}

const OPENAI_API_URL = 'https://api.openai.com/v1/chat/completions'

/**
 * Download a Telegram file and return it as a base64 data URL.
 * file_path comes from Telegram getFile API.
 */
export async function downloadTelegramFileAsBase64(filePath: string): Promise<string> {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN not configured')

  const url = `https://api.telegram.org/file/bot${token}/${filePath}`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to download Telegram file: ${res.status}`)

  const buffer = await res.arrayBuffer()
  const base64 = Buffer.from(buffer).toString('base64')
  const mime = filePath.endsWith('.jpg') || filePath.endsWith('.jpeg') ? 'image/jpeg' : 'image/jpeg'
  return `data:${mime};base64,${base64}`
}

export function invoiceAiModel() {
  return process.env.OPENAI_MODEL || 'gpt-4o'
}

function toNumber(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  const cleaned = String(value ?? '').replace(/[^\d.,-]/g, '').replace(',', '.')
  const parsed = Number(cleaned)
  return Number.isFinite(parsed) ? parsed : 0
}

function toText(value: unknown): string | null {
  const text = String(value ?? '').trim()
  return text && text.toLowerCase() !== 'null' ? text : null
}

/** Запрос к ИИ, который обязан вернуть JSON. Обрыв по длине — явная ошибка, а не «битый JSON». */
async function askJson(content: unknown, maxTokens: number): Promise<any> {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw new Error('OPENAI_API_KEY not configured')
  const model = invoiceAiModel()

  const response = await fetch(OPENAI_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({
      model,
      ...(model.startsWith('gpt-5') ? { reasoning_effort: 'low' } : { temperature: 0 }),
      max_completion_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content }],
    }),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || result?.error) {
    throw new Error(`Ошибка ИИ (${response.status}): ${result?.error?.message || 'нет ответа'}`)
  }
  const choice = result?.choices?.[0]
  if (choice?.finish_reason === 'length') {
    throw new Error('Накладная слишком длинная для одного распознавания. Загрузите её частями.')
  }
  try {
    return JSON.parse(String(choice?.message?.content || ''))
  } catch {
    throw new Error('ИИ вернул неразборчивый ответ. Попробуйте ещё раз.')
  }
}

const READ_RULES = `Прочитай накладную поставщика и верни JSON.
Правила:
1. Верни ВСЕ строки товаров по порядку, ни одной не пропускай и не объединяй.
2. Копируй числа ровно как напечатано, ничего не считай и не пересчитывай.
   quantity_text — ячейка количества дословно: «30», «4 X 24», «120,00». Если колонок несколько, бери штуки или бутылки («К-во», «Бутылок», «отпущено»), а не вес и не ящики. Числа из названия товара — «(1×24)», «1X12», «*36» — это не количество.
   boxes — число из отдельной колонки ящиков или коробок, если она есть, иначе null.
   unit_cost — цена из колонки цены. total_cost — последняя, полная сумма строки (с НДС, если он выделен). vat_amount — сумма НДС строки, если есть такая колонка, иначе null.
3. invoice_name — текст из колонки товара этой строки, дословно. Заголовок документа, номер накладной и раздел таблицы — не название. Фото может быть повёрнуто набок: читай по направлению текста. Не можешь прочитать название — "?".
4. invoice_total — полная сумма из строки «Итого» / «Всего» (с НДС, если он выделен). На фото несколько накладных — сложи их итоги. Нет такой строки — null. Если ниже есть «Итого к оплате» с доставкой или другими расходами — бери его.
   extra_charges — напечатанные вне таблицы товаров суммы, которые прибавлены к оплате: доставка, дополнительный расход, услуги. НДС, скидки, долги и промежуточные итоги сюда не входят. Нет таких — [].
5. Цены в тенге. Если цена не указана — 0. Языки: русский, казахский.
6. invoice_number — только если номер напечатан, иначе null.
7. supplier_name и supplier_bin (12 цифр БИН/ИИН) — поставщика, а не покупателя. Не напечатано — null.

Формат:
{"items":[{"invoice_name":"...","quantity_text":"1","boxes":null,"unit_cost":0,"vat_amount":null,"total_cost":0,"barcode":null}],"supplier_name":null,"supplier_bin":null,"invoice_number":null,"invoice_date":"YYYY-MM-DD или null","invoice_total":null,"extra_charges":[{"name":"...","amount":0}]}`

const round2 = (value: number) => Math.round(value * 100) / 100

/** «4 X 24» → 4 упаковки по 24. Разбирает код, а не ИИ: тот путал упаковки с весом и ящиками. */
function parseQuantityText(value: unknown) {
  const packs = String(value ?? '').match(/^\s*(\d+)\s*[xхX×Х*]\s*(\d+)\s*(?:шт\.?)?\s*$/i)
  if (packs) return { count: Number(packs[1]), packSize: Number(packs[2]) }
  return { count: toNumber(value), packSize: 1 }
}

/**
 * Упаковки, ящики и НДС → штуки и цена за штуку с НДС: остатки ведём в штуках,
 * а платим сумму с НДС. Цену выводим из суммы строки, только если арифметика
 * бумаги сошлась, — иначе неверно прочитанное количество прошло бы молча.
 */
function toPieces(count: number, packSize: number, boxes: number, price: number, vat: number, total: number) {
  const equalsTotal = (sum: number) => Math.abs(sum - total) < 1 || (vat > 0 && Math.abs(sum + vat - total) < 1)
  let quantity = count * packSize
  if (total <= 0 || quantity <= 0) return { quantity, unitCost: price, mismatch: false }
  if (price > 0 && equalsTotal(quantity * price)) {
    return { quantity, unitCost: Math.abs(quantity * price - total) < 1 ? price : round2(total / quantity), mismatch: false }
  }
  // Рукописные: «5 | 15 | 485 | 36 375» — пять коробок по 15.
  if (price > 0 && packSize === 1 && boxes > 1 && equalsTotal(boxes * quantity * price)) {
    quantity *= boxes
    return { quantity, unitCost: round2(total / quantity), mismatch: false }
  }
  if (packSize > 1) return { quantity, unitCost: round2(total / quantity), mismatch: price > 0 && !equalsTotal(count * price) }
  return { quantity, unitCost: price, mismatch: price > 0 }
}

export function normalizeParsedInvoice(raw: any): ParsedInvoice {
  const items = (Array.isArray(raw?.items) ? raw.items : [])
    .map((item: any) => {
      const totalCost = toNumber(item?.total_cost)
      const { count, packSize } = parseQuantityText(item?.quantity_text ?? item?.quantity)
      const pieces = toPieces(count, packSize, toNumber(item?.boxes), toNumber(item?.unit_cost), toNumber(item?.vat_amount), totalCost)
      const quantity = pieces.quantity
      const unitCost = pieces.unitCost || (quantity > 0 ? round2(totalCost / quantity) : 0)
      return {
        invoice_name: String(item?.invoice_name || '').trim(),
        quantity,
        unit_cost: unitCost,
        total_cost: totalCost || round2(quantity * unitCost),
        barcode: toText(item?.barcode),
        ...(pieces.mismatch ? { line_mismatch: true } : {}),
      }
    })
    .filter((item: ParsedInvoiceItem) => item.invoice_name && item.quantity > 0)
  const date = toText(raw?.invoice_date)
  const extras = (Array.isArray(raw?.extra_charges) ? raw.extra_charges : [])
    .map((it: any) => ({ name: toText(it?.name), amount: toNumber(it?.amount) }))
    .filter((it: { amount: number }) => it.amount > 0)
  return {
    items,
    supplier_name: toText(raw?.supplier_name),
    supplier_bin: String(raw?.supplier_bin ?? '').replace(/\D/g, '').match(/^\d{12}$/)?.[0] || null,
    invoice_number: toText(raw?.invoice_number),
    invoice_date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    invoice_total: toNumber(raw?.invoice_total) || null,
    extra_total: round2(extras.reduce((sum: number, it: { amount: number }) => sum + it.amount, 0)) || null,
    extra_name: extras.map((it: { name: string | null }) => it.name).filter(Boolean).join(', ') || null,
    raw_text: null,
  }
}

/** «ТОО "АКВАСЕЙЛ"», «Аквасейл ЖШС» → «аквасейл». */
function supplierNameKey(name: unknown) {
  return String(name || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/товарищество с ограниченной ответственностью|индивидуальный предприниматель/g, ' ')
    .split(/[^a-zа-я0-9әғқңөұүһі]+/)
    .filter((word) => word && !['тоо', 'жшс', 'ип', 'жк', 'ао', 'ооо'].includes(word))
    .join(' ')
}

export type InvoiceSupplier = { id: string; name: string; organization_name?: string | null; bin_iin?: string | null }

/** Поставщик из справочника по БИН, затем по названию. Похожее, но не равное не угадываем. */
export function findInvoiceSupplier<T extends InvoiceSupplier>(
  invoice: Pick<ParsedInvoice, 'supplier_name' | 'supplier_bin'>,
  suppliers: T[],
): T | null {
  const byBin = invoice.supplier_bin ? suppliers.find((s) => s.bin_iin === invoice.supplier_bin) : undefined
  if (byBin) return byBin
  const key = supplierNameKey(invoice.supplier_name)
  if (!key) return null
  const byName = suppliers.filter((s) => supplierNameKey(s.name) === key || supplierNameKey(s.organization_name) === key)
  return byName.length === 1 ? byName[0] : null
}

/**
 * На бумаге часто другое юрлицо или поставщика нет вовсе (рукописные). Тогда
 * узнаём его по памяти: чьи названия строк уже встречались. Нужны хотя бы две
 * строки, половина накладной и явный перевес над остальными.
 */
export function findSupplierIdByMemory(items: ParsedInvoiceItem[], mappings: NameMapping[]): string | null {
  const names = new Set(items.map((it) => invoiceNameKey(it.invoice_name)))
  const hits = new Map<string, Set<string>>()
  for (const m of mappings) {
    const key = invoiceNameKey(m.invoice_name)
    if (!m.supplier_id || !names.has(key)) continue
    hits.set(m.supplier_id, (hits.get(m.supplier_id) || new Set<string>()).add(key))
  }
  const [best, second] = [...hits].map(([id, keys]) => ({ id, count: keys.size })).sort((a, b) => b.count - a.count)
  if (!best || best.count < 2 || best.count < names.size / 2 || best.count === second?.count) return null
  return best.id
}

/**
 * Фото или PDF накладной → строки. Каталог здесь не нужен: сопоставление идёт
 * отдельно. PDF читает сам ИИ: библиотека pdf-parse на сервере не запускалась и
 * роняла весь роут, даже когда загружали обычное фото.
 */
export async function parseInvoiceWithGPT(dataUrl: string): Promise<ParsedInvoice> {
  const file = dataUrl.startsWith('data:application/pdf')
    ? { type: 'file', file: { filename: 'invoice.pdf', file_data: dataUrl } }
    // 'high' ужимает фото, и мелкие колонки путались; полный размер есть только у gpt-5.
    : { type: 'image_url', image_url: { url: dataUrl, detail: invoiceAiModel().startsWith('gpt-5') ? 'original' : 'high' } }
  return normalizeParsedInvoice(await askJson([file, { type: 'text', text: READ_RULES }], 12_000))
}

export type InvoiceTotalsCheck = {
  invoice_total: number | null
  lines_total: number
  /** Итого минус сумма строк (и доп. расход, если он объясняет разницу); null — на бумаге нет «Итого». */
  diff: number | null
  /** Доп. расход с бумаги — только когда именно он и есть вся разница. */
  extra_total: number | null
  extra_name: string | null
  /** Строки, где количество × цена не равно сумме. */
  bad_lines: string[]
}

/** Цена за штуку округлена до тиына, поэтому на 96 штуках строка расходится на копейки. */
const roundingTolerance = (quantity: number) => Math.max(1, quantity * 0.005 + 0.01)

/** Сверка с бумагой: ловит неверно прочитанное количество и пропущенные строки. */
export function checkInvoiceTotals(invoice: Pick<ParsedInvoice, 'items' | 'invoice_total' | 'extra_total' | 'extra_name'>): InvoiceTotalsCheck {
  const linesTotal = Math.round(invoice.items.reduce((sum, it) => sum + it.quantity * it.unit_cost, 0) * 100) / 100
  const total = invoice.invoice_total || null
  const diff = total == null ? null : Math.round((total - linesTotal) * 100) / 100
  const tolerance = roundingTolerance(invoice.items.reduce((sum, it) => sum + it.quantity, 0))
  const matches = diff != null && Math.abs(diff) < tolerance
  // Доп. расход засчитываем, только если он закрывает разницу целиком: иначе он спрятал бы ошибку в строках.
  const extra = invoice.extra_total || 0
  const explained = !matches && diff != null && extra > 0 && Math.abs(diff - extra) < tolerance
  return {
    invoice_total: total,
    lines_total: linesTotal,
    diff: matches || explained ? 0 : diff,
    extra_total: explained ? extra : null,
    extra_name: explained ? invoice.extra_name || null : null,
    bad_lines: invoice.items
      .filter((it) => it.line_mismatch || (it.unit_cost > 0 && Math.abs(it.quantity * it.unit_cost - it.total_cost) >= roundingTolerance(it.quantity)))
      .map((it) => it.invoice_name),
  }
}

/**
 * Ключ для памяти названий. ИИ читает одну и ту же строку то как «(1×24)», то
 * как «(1x24)», «зелёный» и «зеленый» — без нормализации память не срабатывает.
 */
export function invoiceNameKey(name: unknown) {
  return String(name || '').toLowerCase().replace(/ё/g, 'е').replace(/[×х](?=\s*\d)/g, 'x').replace(/\s+/g, '')
}

/** Заводской штрихкод (EAN/UPC) без пробелов и ведущих нулей; внутренние коды магазина — null. */
function factoryBarcode(value: unknown): string | null {
  const text = String(value ?? '').replace(/[\s-]/g, '')
  return /^(\d{8}|\d{12,14})$/.test(text) ? text.replace(/^0+/, '') || null : null
}

/**
 * Match parsed invoice items to inventory items.
 * Priority: 1. barcode  2. supplier-scoped learned mapping  3. global learned mapping  4. точное совпадение названия.
 * Похожие, но не одинаковые названия здесь НЕ угадываем — это делает matchInvoiceItemsWithAi.
 * Also surfaces last known unit_cost / sale_price from the supplier alias for pre-fill and price-change highlighting.
 */
export function matchInvoiceItems(
  parsedItems: ParsedInvoiceItem[],
  inventoryItems: InventoryItemShort[],
  mappings: NameMapping[],
  context?: { supplierId?: string | null },
): MatchedInvoiceItem[] {
  const supplierId = context?.supplierId || null
  const barcodeMap = new Map(inventoryItems.map((it) => [it.barcode, it]))
  const factoryMap = new Map<string, InventoryItemShort>()
  for (const it of inventoryItems) {
    const code = factoryBarcode(it.barcode)
    if (code) factoryMap.set(code, it)
  }
  const nameMap = new Map(inventoryItems.map((it) => [invoiceNameKey(it.name), it]))

  // Build two maps: supplier-specific and global (supplier_id IS NULL).
  const supplierMap = new Map<string, NameMapping>()
  const globalMap = new Map<string, NameMapping>()
  for (const m of mappings) {
    const key = invoiceNameKey(m.invoice_name)
    if (!key) continue
    if (m.supplier_id && supplierId && String(m.supplier_id) === String(supplierId)) {
      // Строки идут от свежих к старым: первая и есть последняя версия.
      if (!supplierMap.has(key)) supplierMap.set(key, m)
    } else if (!m.supplier_id) {
      // Don't overwrite an existing global with a stale duplicate.
      if (!globalMap.has(key)) globalMap.set(key, m)
    }
  }

  return parsedItems.map((item) => {
    // 1. Barcode match — strongest signal.
    if (item.barcode) {
      const found = barcodeMap.get(item.barcode) || factoryMap.get(factoryBarcode(item.barcode) || '')
      if (found) {
        return { ...item, matched_item_id: found.id, matched_item_name: found.name, match_source: 'barcode' as const }
      }
    }

    const mappingKey = invoiceNameKey(item.invoice_name)

    // 2. Supplier-scoped mapping wins over global if both exist.
    const supplierMapping = supplierMap.get(mappingKey)
    if (supplierMapping) {
      const foundItem = inventoryItems.find((it) => it.id === supplierMapping.item_id)
      const last = supplierMapping.last_unit_cost ?? null
      const change =
        last != null && Number(last) > 0 && Number(item.unit_cost || 0) > 0
          ? ((Number(item.unit_cost) - Number(last)) / Number(last)) * 100
          : null
      return {
        ...item,
        matched_item_id: supplierMapping.item_id,
        matched_item_name: foundItem?.name || supplierMapping.item_name || null,
        match_source: 'mapping_supplier' as const,
        last_unit_cost: last,
        last_sale_price: supplierMapping.last_sale_price ?? null,
        unit_cost_change_pct: change == null ? null : Math.round(change * 10) / 10,
      }
    }

    // 3. Global mapping fallback.
    const globalMapping = globalMap.get(mappingKey)
    if (globalMapping) {
      const foundItem = inventoryItems.find((it) => it.id === globalMapping.item_id)
      return {
        ...item,
        matched_item_id: globalMapping.item_id,
        matched_item_name: foundItem?.name || globalMapping.item_name || null,
        match_source: 'mapping_global' as const,
        last_unit_cost: globalMapping.last_unit_cost ?? null,
        last_sale_price: globalMapping.last_sale_price ?? null,
      }
    }

    // 4. Название совпало дословно.
    const exact = nameMap.get(mappingKey)
    if (exact) {
      return { ...item, matched_item_id: exact.id, matched_item_name: exact.name, match_source: 'gpt' as const, match_confidence: 'high' as const }
    }

    return { ...item, matched_item_id: null, matched_item_name: null, match_source: null }
  })
}

type AiPick = { row: number; item: number | null; confidence?: string }

/** Закупка отличается от прошлой в полтора раза — скорее всего, не тот товар или не та фасовка. */
const PRICE_JUMP = 1.5

/**
 * Накладывает ответ ИИ на несопоставленные строки. Чистая функция: номера вне
 * списка отбрасываются, а сомнительное (ИИ не уверен, цена не похожа, один
 * товар на две строки) помечается 'low', чтобы проверил человек.
 */
export function applyAiPicks(
  matched: MatchedInvoiceItem[],
  inventoryItems: InventoryItemShort[],
  picks: AiPick[],
  purchases: SupplierPurchase[] = [],
): MatchedInvoiceItem[] {
  const lastCost = new Map(purchases.map((p) => [p.item_id, p.last_unit_cost]))
  const byRow = new Map<number, AiPick>()
  for (const pick of picks) byRow.set(Number(pick?.row), pick)

  const result = matched.map((item, row) => {
    if (item.matched_item_id) return item
    const pick = byRow.get(row)
    const found = pick?.item != null ? inventoryItems[Number(pick.item)] : undefined
    if (!found) return item

    let confidence: MatchConfidence = pick?.confidence === 'high' ? 'high' : 'low'
    let note: string | null = confidence === 'low' ? 'ИИ не уверен' : null
    const known = Number(lastCost.get(found.id) || found.default_purchase_price || 0)
    if (known > 0 && item.unit_cost > 0) {
      const ratio = item.unit_cost / known
      if (ratio > PRICE_JUMP || ratio < 1 / PRICE_JUMP) {
        confidence = 'low'
        note = `Цена сильно отличается: было ${known} ₸`
      }
    }
    return {
      ...item,
      matched_item_id: found.id,
      matched_item_name: found.name,
      match_source: 'gpt' as const,
      match_confidence: confidence,
      match_note: note,
    }
  })

  // Один товар двумя строками бывает (акция), но при разных названиях это обычно ошибка ИИ.
  const names = new Map<string, Set<string>>()
  for (const it of result) {
    if (!it.matched_item_id) continue
    const set = names.get(it.matched_item_id) || new Set<string>()
    set.add(invoiceNameKey(it.invoice_name))
    names.set(it.matched_item_id, set)
  }
  const catalogById = new Map(inventoryItems.map((it) => [it.id, it]))
  return result.map((it) => {
    if (it.match_source !== 'gpt' || !it.matched_item_id) return it
    const notes: string[] = []
    // Разные заводские штрихкоды — обычно другой вкус или фасовка, хотя название похоже.
    const catalogBarcode = catalogById.get(it.matched_item_id)?.barcode
    const paper = factoryBarcode(it.barcode)
    const known = factoryBarcode(catalogBarcode)
    if (paper && known && paper !== known) notes.push(`Другой штрихкод: в накладной ${it.barcode}, у товара ${catalogBarcode}`)
    if ((names.get(it.matched_item_id)?.size || 0) > 1) notes.push('Один товар выбран для разных строк')
    if (notes.length === 0) return it
    if (it.match_note && it.match_note !== 'ИИ не уверен') notes.push(it.match_note)
    return { ...it, match_confidence: 'low' as const, match_note: notes.join('. ') }
  })
}

/**
 * Полное сопоставление: штрихкод и память — кодом, остальное — ИИ по всему
 * каталогу. Сбой ИИ не теряет прочитанные строки: они останутся без товара,
 * а причина вернётся в aiError.
 */
export async function matchInvoiceItemsWithAi(
  parsedItems: ParsedInvoiceItem[],
  inventoryItems: InventoryItemShort[],
  mappings: NameMapping[],
  context?: { supplierId?: string | null; purchases?: SupplierPurchase[] },
): Promise<{ items: MatchedInvoiceItem[]; aiError: string | null }> {
  const matched = matchInvoiceItems(parsedItems, inventoryItems, mappings, context)
  const rows = matched.map((item, row) => ({ item, row })).filter(({ item }) => !item.matched_item_id)
  if (rows.length === 0 || inventoryItems.length === 0) return { items: matched, aiError: null }

  // Короткие номера вместо uuid: каталог целиком влезает в запрос, и ИИ не путает символы id.
  const catalog = inventoryItems
    .map((it, i) => `${i}|${String(it.name || '').replace(/\s+/g, ' ').slice(0, 90)}|${Number(it.default_purchase_price || 0) || '-'}`)
    .join('\n')
  const purchases = context?.purchases || []
  const itemIndex = new Map(inventoryItems.map((it, i) => [it.id, i]))
  // Как этот товар назывался на бумаге раньше. ИИ читает одно слово по-разному
  // («Halal» / «Hall»), поэтому точного ключа памяти мало — показываем и ему.
  const paperNames = new Map<string, string[]>()
  for (const m of mappings) {
    if (!context?.supplierId || m.supplier_id !== context.supplierId) continue
    const names = paperNames.get(m.item_id) || []
    if (names.length < 3) paperNames.set(m.item_id, [...names, m.invoice_name.replace(/\s+/g, ' ').slice(0, 90)])
  }
  const known: SupplierPurchase[] = [
    ...purchases,
    ...[...paperNames.keys()]
      .filter((id) => !purchases.some((p) => p.item_id === id))
      .map((id) => ({ item_id: id, times: 1, last_unit_cost: 0, last_quantity: 0 })),
  ]
  const history = known
    .filter((p) => itemIndex.has(p.item_id))
    .map((p) => {
      const i = itemIndex.get(p.item_id)!
      const name = String(inventoryItems[i].name || '').replace(/\s+/g, ' ').slice(0, 90)
      return `${i}|${name}|${p.times}|${p.last_unit_cost || '-'}|${p.last_quantity || '-'}|${(paperNames.get(p.item_id) || []).join(' ; ') || '-'}`
    })
    .join('\n')
  const prompt = `Сопоставь строки накладной с товарами каталога магазина.

КАТАЛОГ (номер|название|прошлая закупочная цена):
${catalog}

${history ? `РАНЬШЕ ПОКУПАЛИ У ЭТОГО ПОСТАВЩИКА (номер из каталога|название|сколько раз|последняя цена|последнее количество|как назывался в его накладных):\n${history}\n\n` : ''}СТРОКИ НАКЛАДНОЙ (номер|название|цена|количество):
${rows.map(({ item, row }) => `${row}|${item.invoice_name}|${item.unit_cost || '-'}|${item.quantity}`).join('\n')}

Правила:
1. Названия могут быть на разных языках, с сокращениями и опечатками: «Сникерс» = Snickers, «Твикс» = Twix.
2. Товар должен совпасть по бренду, вкусу или виду И по фасовке. Разница в 1–3 г допустима. «(1×24)» — штук в коробке, это не фасовка.
3. Цена — подсказка при выборе между похожими, но не доказательство.
4. confidence: "high" — уверен; "low" — вероятно, но есть похожие варианты или что-то не сходится.
5. Подходящего товара нет — item: null. Не подставляй просто похожий.
6. Верни каждую строку накладной ровно один раз.${history ? `
7. Сначала ищи среди того, что раньше покупали у этого поставщика: магазин обычно берёт те же товары. Если в названии каталога не указан объём или вес, а бренд и вид совпали и цена близка к прошлой, это тот самый товар — "high". Если бренд, вкус или фасовка явно другие, ищи во всём каталоге.
8. Название строки совпало с «как назывался в его накладных» с точностью до опечатки — это тот самый товар, "high", даже если название в каталоге совсем другое: так его принял человек.` : ''}
По одной только цене и количеству товар не выбирай: название «?» или непонятное — item: null.

Верни JSON: {"matches":[{"row":0,"item":12,"confidence":"high"}]}`

  try {
    const raw = await askJson(prompt, 12_000)
    return { items: applyAiPicks(matched, inventoryItems, Array.isArray(raw?.matches) ? raw.matches : [], purchases), aiError: null }
  } catch (error: any) {
    return { items: matched, aiError: error?.message || 'ИИ не смог сопоставить товары' }
  }
}

function escapeHtml(value: unknown) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Строка готова к проведению без человека: товар найден и сомнений нет. */
export function isConfidentMatch(item: MatchedInvoiceItem) {
  return Boolean(item.matched_item_id) && item.match_confidence !== 'low'
}

/** Текст подтверждения в Telegram. Сомнительные и ненайденные строки не проводятся. */
export function buildInvoiceConfirmationText(
  items: MatchedInvoiceItem[],
  invoice: ParsedInvoice,
  warehouseName: string,
): string {
  const ready = items.filter(isConfidentMatch)
  const doubtful = items.filter((it) => it.matched_item_id && !isConfidentMatch(it))
  const missing = items.filter((it) => !it.matched_item_id)
  const money = (value: number) => `${value.toLocaleString('ru-RU')} ₸`
  const readyTotal = ready.reduce((sum, it) => sum + it.quantity * it.unit_cost, 0)
  const check = checkInvoiceTotals(invoice)

  const lines: string[] = ['<b>📦 Накладная прочитана</b>', '']
  if (invoice.supplier_name) lines.push(`🏢 Поставщик: <b>${escapeHtml(invoice.supplier_name)}</b>`)
  if (invoice.invoice_number) lines.push(`📋 Номер: <b>${escapeHtml(invoice.invoice_number)}</b>`)
  if (invoice.invoice_date) lines.push(`📅 Дата: <b>${escapeHtml(invoice.invoice_date)}</b>`)
  lines.push(`🏪 Склад: <b>${escapeHtml(warehouseName)}</b>`)

  if (ready.length > 0) {
    lines.push('', `<b>✅ Готово к приёмке: ${ready.length} из ${items.length}</b>`)
    for (const it of ready) {
      lines.push(`• ${escapeHtml((it.matched_item_name || '').slice(0, 60))} — ${it.quantity} × ${money(it.unit_cost)}`)
    }
    lines.push(`💰 Сумма: <b>${money(readyTotal)}</b>`)
  }
  if (doubtful.length > 0) {
    lines.push('', `<b>⚠️ Не уверен, в приёмку не войдут: ${doubtful.length}</b>`)
    for (const it of doubtful) {
      lines.push(`• «${escapeHtml(it.invoice_name)}» → ${escapeHtml((it.matched_item_name || '').slice(0, 60))}? ${it.match_note ? `<i>${escapeHtml(it.match_note)}</i>` : ''}`)
    }
  }
  if (missing.length > 0) {
    lines.push('', `<b>❓ Нет в каталоге, в приёмку не войдут: ${missing.length}</b>`)
    for (const it of missing) lines.push(`• ${escapeHtml(it.invoice_name)} — ${it.quantity} шт`)
  }

  lines.push('')
  if (check.diff === 0) lines.push(`✅ Строки сходятся с «Итого»: ${money(check.lines_total)}`)
  if (check.extra_total) lines.push(`➕ ${escapeHtml(check.extra_name || 'Доп. расход')}: ${money(check.extra_total)} — бот в закупку не добавляет. Чтобы распределить на товары, загрузите фото на сайте`)
  if (check.diff) lines.push(`🔴 Строки не сходятся с «Итого»: в накладной ${money(check.invoice_total || 0)}, по строкам ${money(check.lines_total)}`)
  if (check.bad_lines.length > 0) lines.push(`🔴 Проверьте количество и цену: ${escapeHtml(check.bad_lines.join('; '))}`)
  if (doubtful.length + missing.length > 0) {
    lines.push('Чтобы принять накладную целиком, загрузите фото на сайте: «Магазин → Приёмка».')
  }

  // Лимит Telegram — 4096 символов; рамка и кнопки берут немного сверху.
  let text = ''
  for (const line of lines) {
    if (text.length + line.length > 3700) return `${text}\n… список сокращён`
    text += (text ? '\n' : '') + line
  }
  return text
}
