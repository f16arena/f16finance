'use client'

import { useId, useState, type KeyboardEvent } from 'react'
import { Loader2 } from 'lucide-react'

import type { AiParseItem } from '@/components/store/receipts/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MoneyInput } from '@/components/ui/money-input'

type NewItem = { name: string; barcode: string; default_purchase_price: number; sale_price: number; requires_expiry: boolean }

/** Новый товар из строки накладной: название, штрихкод и закупка уже заполнены. */
export function ReceiptAiNewItem({
  item,
  onCreate,
  onClose,
}: {
  item: AiParseItem
  onCreate: (payload: NewItem) => Promise<string | null>
  onClose: () => void
}) {
  const id = useId()
  const [name, setName] = useState(item.invoice_name)
  const [barcode, setBarcode] = useState(item.barcode || '')
  const [cost, setCost] = useState(item.unit_cost > 0 ? String(item.unit_cost) : '')
  const [price, setPrice] = useState('')
  const [requiresExpiry, setRequiresExpiry] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    if (saving) return
    if (!name.trim() || !barcode.trim()) return setError('Заполните название и штрихкод.')
    // Товар сразу появляется на кассе, поэтому без цены продажи его не создаём.
    if (!(Number(price) > 0)) return setError('Укажите цену продажи: товар сразу появится на кассе.')
    setSaving(true)
    setError(null)
    const failed = await onCreate({
      name: name.trim(),
      barcode: barcode.trim(),
      default_purchase_price: Number(cost) || 0,
      sale_price: Number(price),
      requires_expiry: requiresExpiry,
    })
    setSaving(false)
    if (failed) setError(failed)
    else onClose()
  }

  // Поля стоят внутри формы приёмки: Enter здесь не должен её провести.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    void save()
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-3 text-foreground md:col-span-2">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`${id}-name`}>Название</Label>
          <Input id={`${id}-name`} value={name} onChange={(event) => setName(event.target.value)} onKeyDown={onKeyDown} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-barcode`}>Штрихкод</Label>
          <Input id={`${id}-barcode`} value={barcode} onChange={(event) => setBarcode(event.target.value)} onKeyDown={onKeyDown} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-cost`}>Закупка, ₸</Label>
          <MoneyInput id={`${id}-cost`} value={cost} onValueChange={setCost} onKeyDown={onKeyDown} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-price`}>Цена продажи, ₸</Label>
          <MoneyInput id={`${id}-price`} value={price} onValueChange={setPrice} onKeyDown={onKeyDown} autoFocus />
        </div>
      </div>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={requiresExpiry} onChange={(event) => setRequiresExpiry(event.target.checked)} />
        Требует срок годности
      </label>
      {error ? <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
          Создать товар
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onClose} disabled={saving}>
          Отмена
        </Button>
      </div>
    </div>
  )
}
