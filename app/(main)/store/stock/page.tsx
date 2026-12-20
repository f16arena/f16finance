'use client'

import { storeTab, storeTabList } from '@/components/store/store-ui'
import { usePersistentState } from '@/lib/client/use-persistent-state'
import dynamic from 'next/dynamic'
import { AdminPageHeader } from '@/components/admin/admin-page-header'
import { Warehouse, Store, History, Tags, Sparkles } from 'lucide-react'
import { PageSkeleton } from '@/components/skeleton'

const fallback = () => <PageSkeleton stats={0} rows={8} cols={5} />

const WarehouseTab = dynamic(() => import('@/app/(main)/store/warehouse/page'), { ssr: false, loading: fallback })
const Showcase = dynamic(() => import('@/app/(main)/store/showcase/page'), { ssr: false, loading: fallback })
const Movements = dynamic(() => import('@/app/(main)/store/movements/page'), { ssr: false, loading: fallback })
const Services = dynamic(() => import('@/components/store/services-tab').then((m) => m.ServicesTab), { ssr: false, loading: fallback })
const Catalog = dynamic(() => import('@/components/store/catalog-page').then((m) => m.CatalogPageContent), { ssr: false, loading: fallback })

type Tab = 'warehouse' | 'showcase' | 'movements' | 'catalog' | 'services'
const TABS: { key: Tab; label: string; icon: any }[] = [
  { key: 'warehouse', label: 'Склад', icon: Warehouse },
  { key: 'showcase', label: 'Витрина', icon: Store },
  { key: 'movements', label: 'Движения', icon: History },
  { key: 'catalog', label: 'Каталог', icon: Tags },
  { key: 'services', label: 'Услуги', icon: Sparkles },
]

export default function StoreStockPage() {
  const [tab, setTab] = usePersistentState<Tab>('store.stock.tab', 'warehouse')

  return (
    <div className="app-page-wide space-y-4">
      <AdminPageHeader
        title="Склад"
        description="Склад, витрина, движения, каталог и услуги"
        icon={<Warehouse className="h-5 w-5" />}
        accent="emerald"
        backHref="/store"
        toolbar={
          <div data-tour="store-tabs" className={storeTabList}>
            {TABS.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                data-tour={`store-tab-${key}`}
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

      {tab === 'warehouse' && <WarehouseTab embedded />}
      {tab === 'showcase' && <Showcase embedded />}
      {tab === 'movements' && <Movements embedded />}
      {tab === 'catalog' && <Catalog embedded />}
      {tab === 'services' && <Services />}
    </div>
  )
}
