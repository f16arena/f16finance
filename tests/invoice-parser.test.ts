/**
 * Накладная → товары. Охраняем то, что ломалось: угадывание «похожего» товара
 * без пометки, потерю строк и несошедшееся «Итого».
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyAiPicks,
  buildInvoiceConfirmationText,
  checkInvoiceTotals,
  findInvoiceSupplier,
  findSupplierIdByMemory,
  isConfidentMatch,
  matchInvoiceItems,
  normalizeParsedInvoice,
} from '@/lib/server/invoice-parser'
import { summarizePurchases } from '@/lib/server/repositories/invoice'

const catalog = [
  { id: 'a', name: 'Snickers Белый', barcode: '4607065730109', unit: 'шт', default_purchase_price: 485 },
  { id: 'b', name: 'Snickers  Супер 80г', barcode: '4660085515163', unit: 'шт', default_purchase_price: 485 },
  { id: 'c', name: 'Orbit bubblemint', barcode: '46141538', unit: 'шт', default_purchase_price: 195 },
]
const line = (invoice_name: string, quantity: number, unit_cost: number, barcode: string | null = null) => ({
  invoice_name, quantity, unit_cost, total_cost: quantity * unit_cost, barcode,
})

test('похожее название без ИИ не угадываем', () => {
  const [row] = matchInvoiceItems([line('Snickers', 32, 485)], catalog, [])
  assert.equal(row.matched_item_id, null)
})

test('память поставщика узнаёт строку при другом × и ё', () => {
  const [row] = matchInvoiceItems(
    [line('Скителс зеленый (1x12)', 24, 275)],
    catalog,
    [{ invoice_name: 'Скителс зелёный (1×12)', item_id: 'c', supplier_id: 's1' }],
    { supplierId: 's1' },
  )
  assert.equal(row.matched_item_id, 'c')
  assert.equal(row.match_source, 'mapping_supplier')
})

test('ответ ИИ: уверенный проходит, выдуманный номер отброшен', () => {
  const base = matchInvoiceItems([line('Сникерс белый (1×32)', 32, 485), line('Неизвестное', 1, 100)], catalog, [])
  const [ok, wrong] = applyAiPicks(base, catalog, [
    { row: 0, item: 0, confidence: 'high' },
    { row: 1, item: 999, confidence: 'high' },
  ])
  assert.equal(ok.matched_item_id, 'a')
  assert.ok(isConfidentMatch(ok))
  assert.equal(wrong.matched_item_id, null)
})

test('непохожая цена и один товар на две строки требуют проверки', () => {
  const base = matchInvoiceItems([line('Орбит', 30, 485)], catalog, [])
  assert.equal(applyAiPicks(base, catalog, [{ row: 0, item: 2, confidence: 'high' }])[0].match_confidence, 'low')

  const two = matchInvoiceItems([line('Сникерс белый', 32, 485), line('Сникерс супер', 32, 485)], catalog, [])
  const picked = applyAiPicks(two, catalog, [{ row: 0, item: 0, confidence: 'high' }, { row: 1, item: 0, confidence: 'high' }])
  assert.deepEqual(picked.map((it) => it.match_confidence), ['low', 'low'])
})

test('сверка с «Итого» ловит 24 вместо 30', () => {
  const ok = checkInvoiceTotals({ items: [line('Орбит', 30, 195)], invoice_total: 5850 })
  assert.equal(ok.diff, 0)
  const wrong = checkInvoiceTotals({ items: [{ ...line('Орбит', 24, 195), total_cost: 5850 }], invoice_total: 5850 })
  assert.equal(wrong.diff, 1170)
  assert.deepEqual(wrong.bad_lines, ['Орбит'])
  assert.equal(checkInvoiceTotals({ items: [line('Орбит', 30, 195)], invoice_total: null }).diff, null)
})

test('числа с пробелами и строки без количества', () => {
  const parsed = normalizeParsedInvoice({
    items: [{ invoice_name: 'Марс', quantity: '36', unit_cost: '315', total_cost: '11 340' }, { invoice_name: 'Пусто', quantity: 0 }],
    invoice_total: '132 920', invoice_date: '21.12.2026',
  })
  assert.equal(parsed.items.length, 1)
  assert.equal(parsed.items[0].total_cost, 11340)
  assert.equal(parsed.invoice_total, 132920)
  assert.equal(parsed.invoice_date, null)
})

test('текст бота: разметка экранирована, сомнительное отдельно, длина в лимите', () => {
  const items = Array.from({ length: 150 }, (_, i) => ({
    ...line(`Товар <b> & ${i}`, 1, 10), matched_item_id: 'a', matched_item_name: 'Snickers Белый',
    match_source: 'gpt' as const, match_confidence: 'low' as const,
  }))
  const text = buildInvoiceConfirmationText(items, { items, supplier_name: 'ТОО <Трейд>', invoice_number: null, invoice_date: null, invoice_total: 1500, raw_text: null }, 'Склад')
  assert.ok(text.length < 4000)
  assert.ok(text.includes('ТОО &lt;Трейд&gt;'))
  assert.ok(!text.includes('Готово к приёмке'))
})

test('упаковки и НДС превращаются в штуки и цену с НДС', () => {
  const parsed = normalizeParsedInvoice({
    items: [
      { invoice_name: 'КОКА КОЛА 600МЛ ПЭТ', quantity_text: '4 X 24', unit_cost: 7793.1, vat_amount: 4987.59, total_cost: 36160 },
      { invoice_name: 'ФАНТА ЖБ 450МЛ', quantity_text: '1 X 24', unit_cost: 7793.1, vat_amount: 1246.9, total_cost: 9040 },
    ],
    invoice_total: 45200,
  })
  assert.deepEqual(parsed.items.map((it) => [it.quantity, it.unit_cost]), [[96, 376.67], [24, 376.67]])
  const check = checkInvoiceTotals(parsed)
  assert.equal(check.diff, 0)
  assert.deepEqual(check.bad_lines, [])
})

test('неверно прочитанные упаковки не прячутся за делением суммы', () => {
  const parsed = normalizeParsedInvoice({
    items: [{ invoice_name: 'КОКА КОЛА', quantity_text: '1 X 24', unit_cost: 7793.1, vat_amount: 4987.59, total_cost: 36160 }],
    invoice_total: 36160,
  })
  assert.deepEqual(checkInvoiceTotals(parsed).bad_lines, ['КОКА КОЛА'])
})

test('поставщика узнаём по БИН, затем по названию без ТОО и кавычек', () => {
  const suppliers = [
    { id: 'v', name: 'ТОО "ВОСТОК СМАРТ ДИСТРИБЬЮШН"', bin_iin: '241040025333' },
    { id: 'l', name: 'ТОО "ЛИДЕР ВОСТОК"', bin_iin: '161240024187' },
  ]
  const find = (supplier_name: string | null, supplier_bin: string | null = null) =>
    findInvoiceSupplier({ supplier_name, supplier_bin }, suppliers)?.id
  assert.equal(find('что угодно', '161240024187'), 'l')
  assert.equal(find('Товарищество с ограниченной ответственностью «Восток Смарт Дистрибьюшн»'), 'v')
  assert.equal(find('ТОО «Восток»'), undefined)
  assert.equal(find(null), undefined)
})

test('история поставщика: последняя цена, бонус её не обнуляет', () => {
  assert.deepEqual(
    summarizePurchases([
      { item_id: 'a', quantity: 1, unit_cost: 0, is_bonus: true },
      { item_id: 'a', quantity: 24, unit_cost: 500 },
      { item_id: 'a', quantity: 12, unit_cost: 400 },
    ]),
    [{ item_id: 'a', times: 3, last_unit_cost: 500, last_quantity: 1 }],
  )
})

test('ящики из отдельной колонки умножаем, только если так сходится сумма', () => {
  const qty = (item: object) => {
    const [row] = normalizeParsedInvoice({ items: [{ invoice_name: 'x', ...item }] }).items
    return [row.quantity, row.unit_cost, row.line_mismatch ?? false]
  }
  assert.deepEqual(qty({ quantity_text: '30', boxes: 5, unit_cost: 510, total_cost: 15300 }), [30, 510, false])
  assert.deepEqual(qty({ quantity_text: '15', boxes: 5, unit_cost: 485, total_cost: 36375 }), [75, 485, false])
  assert.deepEqual(qty({ quantity_text: '20', boxes: null, unit_cost: 400, total_cost: 24000 }), [20, 400, true])
})

test('поставщика без имени узнаём по знакомым строкам, при ничьей не гадаем', () => {
  const items = [line('Мол чай', 75, 485), line('Бисквит', 20, 400), line('Новинка', 1, 10)]
  const memory = (supplier_id: string, invoice_name: string) => ({ supplier_id, invoice_name, item_id: 'a' })
  const known = [memory('s1', 'мол чай'), memory('s1', 'Бисквит'), memory('s2', 'Бисквит')]
  assert.equal(findSupplierIdByMemory(items, known), 's1')
  assert.equal(findSupplierIdByMemory(items, [...known, memory('s2', 'Мол чай')]), null)
  assert.equal(findSupplierIdByMemory(items, known.slice(2)), null)
})

test('доп. расход под таблицей объясняет разницу, но не прячет ошибку в строках', () => {
  const raw = {
    items: [{ invoice_name: 'Рис', quantity_text: '18', unit_cost: 1200, total_cost: 21600 }],
    invoice_total: '24 600',
    extra_charges: [{ name: 'Дополнительный расход', amount: '3 000' }],
  }
  const parsed = normalizeParsedInvoice(raw)
  const ok = checkInvoiceTotals(parsed)
  assert.deepEqual([ok.diff, ok.extra_total, ok.extra_name], [0, 3000, 'Дополнительный расход'])
  const text = buildInvoiceConfirmationText(matchInvoiceItems(parsed.items, catalog, []), parsed, 'Склад')
  assert.ok(text.includes('внесите отдельным расходом') && !text.includes('🔴'))

  const wrong = checkInvoiceTotals(normalizeParsedInvoice({ ...raw, invoice_total: 25800 }))
  assert.deepEqual([wrong.diff, wrong.extra_total], [4200, null])
  const inside = checkInvoiceTotals(normalizeParsedInvoice({ ...raw, invoice_total: 21600 }))
  assert.deepEqual([inside.diff, inside.extra_total], [0, null])
})

test('другой заводской штрихкод требует проверки, внутренний код — нет', () => {
  const items = [...catalog, { id: 'd', name: 'Чай', barcode: 'ST-15', unit: 'шт', default_purchase_price: 100 }]
  const base = matchInvoiceItems([line('Сникерс', 1, 485, '4607065730999'), line('Ассам', 1, 100, '6925303730574')], items, [])
  const [other, internal] = applyAiPicks(base, items, [
    { row: 0, item: 0, confidence: 'high' },
    { row: 1, item: 3, confidence: 'high' },
  ])
  assert.equal(other.match_confidence, 'low')
  assert.ok(other.match_note?.includes('4607065730999') && other.match_note.includes('4607065730109'))
  assert.equal(internal.match_confidence, 'high')
})

test('штрихкод с пробелами находит товар', () => {
  const [row] = matchInvoiceItems([line('Что-то', 1, 485, '4 607065 730109')], catalog, [])
  assert.equal(row.matched_item_id, 'a')
  assert.equal(row.match_source, 'barcode')
})
