'use client';

import React, { useEffect, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { usePermissions } from '@/hooks/usePermissions';
import OrganizationSettings from '@/components/settings/OrganizationSettings';
import UserSettings from '@/components/settings/UserSettings';
import PrinterSettings from '@/components/settings/PrinterSettings';
import SystemSettings from '@/components/settings/SystemSettings';
import CategorySettings from '@/components/settings/CategorySettings';
import DatabaseSettings from '@/components/settings/DatabaseSettings';
import UsersManagement from '@/components/settings/UsersManagement';
import AgtCertificationSettings from '@/components/settings/AgtCertificationSettings';
import SaftExport from '@/components/saft/SaftExport';
import SubscriptionSettings from '@/components/settings/SubscriptionSettings';
import ActivationManager from '@/components/settings/ActivationManager';
import PlanPricingSettings from '@/components/settings/PlanPricingSettings';
import { Building, User, Printer, Database, Layers, HardDrive, FileCode, Users, CreditCard, Key, Tag, ShieldCheck } from 'lucide-react';
import { useAuthStore } from '@/store/authStore';

type SettingsTab =
    | 'organization'
    | 'subscription'
    | 'activations'
    | 'plan-pricing'
    | 'categories'
    | 'users'
    | 'user'
    | 'printer'
    | 'database'
    | 'system'
    | 'compliance'
    | 'agt';

const VALID_TABS: SettingsTab[] = [
    'organization',
    'subscription',
    'activations',
    'plan-pricing',
    'categories',
    'users',
    'user',
    'printer',
    'database',
    'system',
    'compliance',
    'agt',
];

export default function SettingsPage() {
    const searchParams = useSearchParams();
    const router = useRouter();
    const [activeTab, setActiveTab] = useState<SettingsTab>('organization');
    const { isAdmin } = usePermissions();
    const { user } = useAuthStore();
    const isSuperAdmin = user?.role === 'SUPERADMIN';

    const baseTabs: { id: SettingsTab; label: string; icon: any; adminOnly?: boolean; superAdminOnly?: boolean }[] = [
        { id: 'organization', label: 'Organização', icon: Building },
        { id: 'agt', label: 'Certificação AGT', icon: ShieldCheck, superAdminOnly: true },
        { id: 'subscription', label: 'Assinatura', icon: CreditCard },
        { id: 'activations', label: 'Activações', icon: Key, superAdminOnly: true },
        { id: 'plan-pricing', label: 'Preços Licenças', icon: Tag, superAdminOnly: true },
        { id: 'categories', label: 'Categorias', icon: Layers },
        { id: 'users', label: 'Utilizadores', icon: Users, adminOnly: true },
        { id: 'user', label: 'Meu Perfil', icon: User },
        { id: 'printer', label: 'Impressora', icon: Printer },
        { id: 'database', label: 'Base de Dados', icon: HardDrive, superAdminOnly: true },
        { id: 'system', label: 'Sistema', icon: Database },
        { id: 'compliance', label: 'Fiscal / SAF-T', icon: FileCode },
    ];

    const tabs = baseTabs.filter((tab) => {
        if (tab.superAdminOnly && !isSuperAdmin) return false;
        if (tab.adminOnly && !isAdmin) return false;
        return true;
    });

    useEffect(() => {
        const tabParam = searchParams.get('tab') as SettingsTab | null;
        if (tabParam && VALID_TABS.includes(tabParam)) {
            if (tabParam === 'agt' && !isSuperAdmin) return;
            if (tabParam === 'database' && !isSuperAdmin) return;
            if (tabParam === 'activations' && !isSuperAdmin) return;
            if (tabParam === 'plan-pricing' && !isSuperAdmin) return;
            if (tabParam === 'users' && !isAdmin) return;
            setActiveTab(tabParam);
        }
    }, [searchParams, isSuperAdmin, isAdmin]);

    const selectTab = (tab: SettingsTab) => {
        setActiveTab(tab);
        router.replace(`/dashboard/settings?tab=${tab}`, { scroll: false });
    };

    return (
        <div className="space-y-6">
            <div>
                <h1 className="text-2xl font-bold text-gray-900">Configurações</h1>
                <p className="text-gray-500">Gerir definições da organização, categorias, perfil e sistema.</p>
                {isSuperAdmin && (
                    <p className="mt-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 inline-block">
                        SuperAdmin: para seeds de certificação use o menu{' '}
                        <button
                            type="button"
                            onClick={() => selectTab('agt')}
                            className="font-semibold underline underline-offset-2"
                        >
                            Certificação AGT
                        </button>
                        .
                    </p>
                )}
            </div>

            <div className="flex flex-col lg:flex-row gap-6">
                <div className="lg:w-64 flex-shrink-0">
                    <nav className="bg-white rounded-lg shadow-sm border p-2 space-y-1">
                        {tabs.map((tab) => (
                            <button
                                key={tab.id}
                                onClick={() => selectTab(tab.id)}
                                className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all text-left ${
                                    activeTab === tab.id
                                        ? tab.id === 'agt'
                                            ? 'bg-amber-50 text-amber-900 font-medium'
                                            : 'bg-blue-50 text-blue-700 font-medium'
                                        : 'text-gray-600 hover:bg-gray-50'
                                }`}
                            >
                                <tab.icon
                                    className={`w-5 h-5 ${
                                        activeTab === tab.id
                                            ? tab.id === 'agt'
                                                ? 'text-amber-700'
                                                : 'text-blue-600'
                                            : 'text-gray-400'
                                    }`}
                                />
                                {tab.label}
                            </button>
                        ))}
                    </nav>
                </div>

                <div className="flex-1">
                    {activeTab === 'organization' && <OrganizationSettings />}
                    {activeTab === 'agt' && isSuperAdmin && <AgtCertificationSettings />}
                    {activeTab === 'subscription' && <SubscriptionSettings />}
                    {activeTab === 'activations' && isSuperAdmin && <ActivationManager />}
                    {activeTab === 'plan-pricing' && isSuperAdmin && <PlanPricingSettings />}
                    {activeTab === 'categories' && <CategorySettings />}
                    {activeTab === 'users' && isAdmin && <UsersManagement />}
                    {activeTab === 'user' && <UserSettings onOpenAgtTab={() => selectTab('agt')} />}
                    {activeTab === 'printer' && <PrinterSettings />}
                    {activeTab === 'database' && <DatabaseSettings />}
                    {activeTab === 'system' && <SystemSettings />}
                    {activeTab === 'compliance' && <SaftExport />}
                </div>
            </div>
        </div>
    );
}
