/**
 * Чек или квитанция из Telegram (фото или PDF) → расход.
 * PDF читает сам ИИ: библиотека pdf-parse на сервере не запускается.
 */

const OPENAI_API_URL = 'https://api.openai.com/v1/chat/completions'

export type ParsedExpense = {
  amount: number
  payment_method: 'cash' | 'kaspi' | 'card' | 'unknown'
  category: string
  date: string // YYYY-MM-DD
  vendor: string | null
  comment: string | null
  raw_text: string
}

const KNOWN_CATEGORIES = [
  'Зарплата', 'Аванс', 'Электроэнергия', 'Аренда', 'Ремонт новой зоны',
  'Ремонт / техобслуживание', 'Хозтовары', 'Уборщица', 'Дворник',
  'Покупка ПК / апгрейд', 'Инкассация / эквайринг', 'Развозка персонала',
  'Закуп товара', 'Доставка', 'Интернет', 'Вода / питание', 'Реклама',
  'Кофе / расходники', 'FoodMaster', 'Списание / брак', 'Прочее',
]

/** Ответ ИИ → расход; null, если суммы нет: сохранять расход «0 ₸» нельзя. */
export function normalizeParsedExpense(raw: string, today: string): ParsedExpense | null {
  let data: any
  try {
    data = JSON.parse(raw.replace(/```json|```/g, '').trim())
  } catch {
    return null
  }
  const amount = typeof data?.amount === 'number' ? data.amount : Number(String(data?.amount ?? '').replace(/[\s\u00a0₸]/g, '').replace(',', '.'))
  if (!Number.isFinite(amount) || amount <= 0) return null
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null)
  return {
    amount,
    payment_method: ['cash', 'kaspi', 'card'].includes(data.payment_method) ? data.payment_method : 'unknown',
    category: text(data.category) || 'Прочее',
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(data.date || '')) ? data.date : today,
    vendor: text(data.vendor),
    comment: text(data.comment),
    raw_text: '',
  }
}

function receiptPrompt(today: string) {
  return `Ты — финансовый аналитик. Перед тобой чек или квитанция об оплате.

Извлеки данные и верни строго JSON (без markdown):
{
  "amount": <итоговая сумма числом>,
  "payment_method": "cash" | "kaspi" | "card" | "unknown",
  "category": "<категория из списка ниже>",
  "date": "<YYYY-MM-DD, дата из чека или ${today} если нет>",
  "vendor": "<название организации/магазина или null>",
  "comment": "<что куплено/оплачено, кратко или null>"
}

Категории: ${KNOWN_CATEGORIES.join(', ')}`
}

async function askReceipt(model: string, file: Record<string, unknown>, apiKey: string, today: string): Promise<ParsedExpense | null> {
  const res = await fetch(OPENAI_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      // У gpt-5 в этот же лимит входят размышления: при 400 ответ приходил пустым.
      ...(model.startsWith('gpt-5') ? { max_completion_tokens: 2000, reasoning_effort: 'low' } : { max_completion_tokens: 400, temperature: 0 }),
      messages: [{ role: 'user', content: [{ type: 'text', text: receiptPrompt(today) }, file] }],
    }),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(data?.error?.message || `ИИ ответил ${res.status}`)
  return normalizeParsedExpense(String(data?.choices?.[0]?.message?.content || ''), today)
}

export async function parseExpenseFromPdf(pdf: Buffer, apiKey: string, today: string): Promise<ParsedExpense | null> {
  const file = { type: 'file', file: { filename: 'receipt.pdf', file_data: `data:application/pdf;base64,${pdf.toString('base64')}` } }
  return askReceipt(process.env.OPENAI_MODEL || 'gpt-4o-mini', file, apiKey, today)
}

export async function parseExpenseFromImage(imageDataUrl: string, apiKey: string, today: string): Promise<ParsedExpense | null> {
  try {
    return await askReceipt('gpt-4o', { type: 'image_url', image_url: { url: imageDataUrl, detail: 'high' } }, apiKey, today)
  } catch {
    return null
  }
}
