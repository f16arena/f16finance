'use client'

import { storeTab, storeTabList } from '@/components/store/store-ui'
import { usePersistentState } from '@/lib/client/use-persistent-state'
import dynamic from 'next/dynamic'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { Receipt, RotateCcw, Clapperboard } from 'lucide-react'
import { PageSkeleton } from '@/components/skeleton'

const fallback = () => <div className="app-page-wide py-4"><PageSkeleton stats={3} rows={8} cols={6} /></div>

const Receipts = dynamic(() => import('@/app/(main)/pos-receipts/page'), { ssr: false, loading: fallback })
const Returns = dynamic(() => import('@/app/(main)/pos-returns/page'), { ssr: false, loading: fallback })
const Advertising = dynamic(() => import('@/app/(main)/store/advertising/page'), { ssr: false, loading: fallback })

type Tab = 'receipts' | 'returns' | 'advertising'
const TABS: { key: Tab; label: string; icon: any }[] = [
  { key: 'receipts', label: 'История чеков', icon: Receipt },
  { key: 'returns', label: 'Возврат товара', icon: RotateCcw },
  { key: 'advertising', label: 'Реклама', icon: Clapperboard },
]

export default function StoreCashboxPage() {
  const [tab, setTab] = usePersistentState<Tab>('store.cashbox.tab', 'receipts')

  return (
    <div className="app-page-wide space-y-4">
      <AdminPageHeader
        title="Касса"
        description="Чеки, возвраты и реклама на экране клиента"
        icon={<Receipt className="h-5 w-5" />}
        accent="emerald"
        backHref="/store"
        toolbar={
          <div className={storeTabList}>
            {TABS.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                onClick={() => setTab(key)}
                className={storeTab(tab === key)}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
          </div>
        }
      />

      {tab === 'receipts' && <Receipts embedded />}
      {tab === 'returns' && <Returns embedded />}
      {tab === 'advertising' && <Advertising embedded />}
    </div>
  )
}
