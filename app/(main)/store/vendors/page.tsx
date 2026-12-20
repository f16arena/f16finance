'use client'

import { storeTab, storeTabList } from '@/components/store/store-ui'
import { usePersistentState } from '@/lib/client/use-persistent-state'
import dynamic from 'next/dynamic'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { Building2, Wallet, Package2 } from 'lucide-react'
import { PageSkeleton } from '@/components/skeleton'

const fallback = () => <PageSkeleton stats={0} rows={8} cols={5} />

const Suppliers = dynamic(() => import('@/app/(main)/store/suppliers/page'), { ssr: false, loading: fallback })
const Billing = dynamic(() => import('@/app/(main)/store/billing/page'), { ssr: false, loading: fallback })
const Consumables = dynamic(() => import('@/components/store/consumables-page').then((m) => m.ConsumablesPageContent), { ssr: false, loading: fallback })

type Tab = 'suppliers' | 'billing' | 'consumables'
const TABS: { key: Tab; label: string; icon: any }[] = [
  { key: 'suppliers', label: 'Поставщики', icon: Building2 },
  { key: 'billing', label: 'Долги и накладные', icon: Wallet },
  { key: 'consumables', label: 'Расходники', icon: Package2 },
]

export default function StoreVendorsPage() {
  const [tab, setTab] = usePersistentState<Tab>('store.vendors.tab', 'suppliers')

  return (
    <div className="app-page-wide space-y-4">
      <AdminPageHeader
        title="Поставщики"
        description="Поставщики, долги, накладные и расходники"
        icon={<Building2 className="h-5 w-5" />}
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

      {tab === 'suppliers' && <Suppliers embedded />}
      {tab === 'billing' && <Billing embedded />}
      {tab === 'consumables' && <Consumables embedded />}
    </div>
  )
}
