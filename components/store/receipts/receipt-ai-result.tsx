'use client'

import { useState } from 'react'
import { Loader2, Plus, Sparkles } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { ReceiptAiNewItem } from '@/components/store/receipts/receipt-ai-new-item'
import { useCapabilities } from '@/lib/client/use-capabilities'
import type { ReceiptForm } from '@/components/store/receipts/use-receipt-form'
import { formatMoney } from '@/lib/core/format'
import type { InventoryItem } from '@/components/store/receipts/types'

/** Результат ИИ-разбора накладной: сводка, COGS-подсказка, ручное сопоставление строк. */
export function ReceiptAiResult({ form, items }: { form: ReceiptForm; items: InventoryItem[] }) {
  const {
    aiParseResult, aiParsing, runAiInvoiceParse, applyAiParseResult, applyAiCogsCategory,
    applySpecificCogsCategory, setAiManualItem, spreadExtra, setSpreadExtra, cogsConfidenceLabel, cogsConfidenceClass,
  } = form
  const { can } = useCapabilities()
  const [creatingIndex, setCreatingIndex] = useState<number | null>(null)
  if (!aiParseResult) return null

  const learned = aiParseResult.items.filter((it) => it.match_source === 'mapping_supplier').length

  // Строки на проверку остаются видимыми и после выбора, чтобы можно было передумать.
  const needsReview = aiParseResult.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !item.matched_item_id || item.match_confidence === 'low')
  const totals = aiParseResult.totals

  return (
    <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] p-3 text-xs text-emerald-900 dark:text-emerald-100">
      <div className="flex items-start justify-between gap-2">
        <p className="font-medium">
          ИИ-черновик: найдено {aiParseResult.items.length} строк, сопоставлено {aiParseResult.matched_count}, без совпадения {aiParseResult.unmatched_count}.
        </p>
        {aiParseResult.unmatched_count > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 text-[11px] gap-1"
            onClick={() => void runAiInvoiceParse()}
            disabled={aiParsing}
          >
            {aiParsing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
            Дораспознать
          </Button>
        ) : null}
      </div>
      {learned > 0 ? (
        <p className="text-[11px] text-emerald-700/90 dark:text-emerald-200/90">🎯 Узнано по предыдущим приёмкам этого поставщика: {learned}</p>
      ) : null}
      <p className="mt-1 text-emerald-700/90 dark:text-emerald-200/90">
        {aiParseResult.supplier_name ? `Поставщик: ${aiParseResult.supplier_name}. ` : ''}
        {aiParseResult.history_count ? `Учтены его прошлые приёмки: товаров ${aiParseResult.history_count}. ` : ''}
        {aiParseResult.invoice_number ? `Номер: ${aiParseResult.invoice_number}. ` : ''}
        {aiParseResult.invoice_date ? `Дата: ${aiParseResult.invoice_date}.` : ''}
      </p>
      {totals?.diff === 0 ? (
        <>
          <p className="mt-1 font-medium">Сумма строк сходится с «Итого»: {formatMoney(totals.lines_total)}</p>
          {totals.extra_total ? (
            <div className="mt-2 text-foreground">
              <p>Ещё в накладной {formatMoney(totals.extra_total)}: {totals.extra_name || 'доп. расход'}.</p>
              <label className="mt-1 flex items-center gap-2 font-medium">
                <input type="checkbox" checked={spreadExtra} onChange={(event) => setSpreadExtra(event.target.checked)} />
                Распределить {formatMoney(totals.extra_total)} на товары
              </label>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {spreadExtra
                  ? `Закупка каждого товара вырастет на ${((totals.extra_total / totals.lines_total) * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%, приёмка будет на ${formatMoney(totals.lines_total + totals.extra_total)}. Отдельным расходом эту сумму не вносите.`
                  : 'В приёмку эта сумма не войдёт. Внесите её отдельным расходом.'}
                {' '}Поменяли галочку — нажмите «Применить в форму» ещё раз.
              </p>
            </div>
          ) : null}
        </>
      ) : totals?.diff != null ? (
        <p className="mt-1 font-medium text-rose-700 dark:text-rose-300">
          Сумма не сходится: в накладной {formatMoney(totals.invoice_total || 0)}, по строкам {formatMoney(totals.lines_total)}. Сверьте количество и цены с бумагой.
        </p>
      ) : null}
      {totals && totals.bad_lines.length > 0 ? (
        <p className="mt-1 text-rose-700 dark:text-rose-300">Проверьте количество и цену: {totals.bad_lines.join('; ')}</p>
      ) : null}
      {aiParseResult.match_error ? (
        <p className="mt-1 text-rose-700 dark:text-rose-300">Строки прочитаны, но товары подобрать не удалось: {aiParseResult.match_error}. Нажмите «Дораспознать».</p>
      ) : null}
      {aiParseResult.cogs_suggestion?.recommended_category_name ? (
        <div className="mt-2 rounded-lg border border-emerald-300/20 bg-slate-50 dark:bg-black/20 px-2 py-2 text-[11px] text-emerald-900 dark:text-emerald-100">
          <p>
            Рекомендованная COGS-категория: <span className="font-medium">{aiParseResult.cogs_suggestion.recommended_category_name}</span>
          </p>
          <p className={`mt-1 inline-flex rounded-full border px-2 py-0.5 ${cogsConfidenceClass}`}>
            {cogsConfidenceLabel}
          </p>
          {aiParseResult.cogs_suggestion.reason ? (
            <p className="mt-1 text-emerald-700/85 dark:text-emerald-200/85">{aiParseResult.cogs_suggestion.reason}</p>
          ) : null}
          <div className="mt-2">
            <Button type="button" variant="outline" size="sm" className="h-7 text-[11px]" onClick={applyAiCogsCategory}>
              Применить категорию
            </Button>
          </div>
          {(aiParseResult.cogs_suggestion.alternatives || []).length > 0 ? (
            <div className="mt-2 space-y-1">
              <p className="text-emerald-700/80 dark:text-emerald-200/80">Альтернативы:</p>
              <div className="flex flex-wrap gap-1.5">
                {(aiParseResult.cogs_suggestion.alternatives || []).map((alt) => (
                  <Button
                    key={alt.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-[11px]"
                    onClick={() => applySpecificCogsCategory(alt.id, alt.name)}
                  >
                    {alt.name}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="mt-2">
        <Button type="button" size="sm" className="h-8 bg-amber-600 hover:bg-amber-700" onClick={applyAiParseResult}>
          Применить в форму
        </Button>
      </div>
      {needsReview.length > 0 ? (
        <div className="mt-3 space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-2">
          <p className="text-[11px] font-medium text-amber-800 dark:text-amber-200">Проверьте товар в этих строках, потом нажмите «Применить в форму»:</p>
          {needsReview.map(({ item, index }) => (
            <div key={`${item.invoice_name}-${index}`} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(240px,320px)]">
              <div className="min-w-0 text-foreground">
                <p>{item.invoice_name} · {item.quantity} × {formatMoney(item.unit_cost)}</p>
                <p className="text-[11px] text-muted-foreground">{item.matched_item_id ? item.match_note || 'ИИ не уверен' : item.manual_item_id ? 'Товар выбран' : 'Товар не найден в каталоге'}</p>
                {can('store-catalog.create') && creatingIndex !== index ? (
                  <Button type="button" variant="outline" size="sm" className="mt-1 h-7 gap-1 text-[11px]" onClick={() => setCreatingIndex(index)}>
                    <Plus className="h-3 w-3" />
                    Создать товар
                  </Button>
                ) : null}
              </div>
              <NativeSelect
                value={item.manual_item_id || ''}
                onChange={(event) => setAiManualItem(index, event.target.value)}
                className="h-8 text-xs"
                aria-label={`Товар для строки ${item.invoice_name}`}
              >
                <option value="">Не добавлять</option>
                {items.map((catalogItem) => (
                  <option key={catalogItem.id} value={catalogItem.id} title={`${catalogItem.name} · ${catalogItem.barcode}`}>
                    {catalogItem.name} · {catalogItem.barcode}
                  </option>
                ))}
              </NativeSelect>
              {creatingIndex === index ? (
                <ReceiptAiNewItem
                  item={item}
                  onCreate={(payload) => form.createItemFromAiRow(index, payload)}
                  onClose={() => setCreatingIndex(null)}
                />
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
