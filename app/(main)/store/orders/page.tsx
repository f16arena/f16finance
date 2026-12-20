'use client'

import { storeTab, storeTabList } from '@/components/store/store-ui'
import { usePersistentState } from '@/lib/client/use-persistent-state'
import dynamic from 'next/dynamic'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { ClipboardList, History, Truck } from 'lucide-react'
import { PageSkeleton } from '@/components/skeleton'

const fallback = () => <div className="app-page-wide py-4"><PageSkeleton stats={6} rows={8} cols={6} /></div>

const Requests = dynamic(() => import('@/app/(main)/store/requests/page'), { ssr: false, loading: fallback })
const Journal = dynamic(() => import('@/app/(main)/store/requests-journal/page'), { ssr: false, loading: fallback })
const Purchase = dynamic(() => import('@/app/(main)/store/purchase-orders/page'), { ssr: false, loading: fallback })

type Tab = 'requests' | 'journal' | 'purchase'
const TABS: { key: Tab; label: string; icon: any }[] = [
  { key: 'requests', label: 'Заявки', icon: ClipboardList },
  { key: 'journal', label: 'Журнал', icon: History },
  { key: 'purchase', label: 'Заявки поставщикам', icon: Truck },
]

export default function StoreOrdersPage() {
  const [tab, setTab] = usePersistentState<Tab>('store.orders.tab', 'requests')

  return (
    <div className="app-page-wide space-y-4">
      <AdminPageHeader
        title="Заявки"
        description="Заявки точек, журнал и заказы поставщикам"
        icon={<ClipboardList className="h-5 w-5" />}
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

      {tab === 'requests' && <Requests embedded />}
      {tab === 'journal' && <Journal embedded />}
      {tab === 'purchase' && <Purchase embedded />}
    </div>
  )
}
