'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import Card from '@/components/ui/Card';
import { Download, FileCode, CheckCircle, AlertTriangle, Loader2, ShieldCheck } from 'lucide-react';
import { SaftGenerator } from '@/lib/saft/xmlGenerator';
import { useAuthStore } from '@/store/authStore';
import { OrganizationRepository, type Organization } from '@/lib/db/repositories/OrganizationRepository';

export default function SaftExport() {
    const { user } = useAuthStore();
    const isSuperAdmin = user?.role === 'SUPERADMIN';
    const [isLoading, setIsLoading] = useState(false);
    const [organization, setOrganization] = useState<Organization | null>(null);
    const [startDate, setStartDate] = useState(() => {
        const date = new Date();
        date.setDate(1); // First day of current month
        return date.toISOString().split('T')[0];
    });
    const [endDate, setEndDate] = useState(() => {
        const date = new Date(); // Today
        return date.toISOString().split('T')[0];
    });
    const [successMessage, setSuccessMessage] = useState('');
    const [error, setError] = useState('');

    // Carregar dados da organização ao montar
    useEffect(() => {
        if (user?.organization_id) {
            const org = OrganizationRepository.findById(user.organization_id);
            setOrganization(org);
        }
    }, [user?.organization_id]);

    const handleExport = async () => {
        if (!user?.organization_id) return;

        if (!organization) {
            setError('Dados da organização não encontrados. Configure a empresa nas definições.');
            return;
        }

        setIsLoading(true);
        setError('');
        setSuccessMessage('');

        try {
            const generator = new SaftGenerator();

            const xml = await generator.generate(user.organization_id, startDate, endDate, organization as any);

            // Trigger Download
            const blob = new Blob([xml], { type: 'application/xml' });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `SAFT_AO_${startDate}_${endDate}.xml`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            window.URL.revokeObjectURL(url);

            setSuccessMessage('Ficheiro SAF-T gerado com sucesso!');
        } catch (err) {
            console.error(err);
            setError('Erro ao gerar ficheiro SAF-T: ' + (err as Error).message);
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="space-y-6">
            {isSuperAdmin && (
                <Card>
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        <div className="flex items-start gap-3">
                            <ShieldCheck className="w-5 h-5 text-amber-700 mt-0.5" />
                            <div>
                                <h3 className="font-semibold text-gray-900">Seeds de Certificação AGT</h3>
                                <p className="text-sm text-gray-500 mt-1">
                                    Antes de exportar o SAF-T de teste, aplique as seeds no menu Certificação AGT.
                                </p>
                            </div>
                        </div>
                        <Link
                            href="/dashboard/settings?tab=agt"
                            className="inline-flex items-center justify-center rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700"
                        >
                            Abrir Certificação AGT
                        </Link>
                    </div>
                </Card>
            )}
        <Card>
            <div className="flex items-center gap-3 mb-6 border-b pb-4">
                <FileCode className="w-6 h-6 text-blue-600" />
                <div>
                    <h2 className="text-lg font-bold text-gray-900">Exportação SAF-T (AO)</h2>
                    <p className="text-sm text-gray-500">Decreto Presidencial n.º 312/18</p>
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Data Início</label>
                    <input
                        type="date"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                        className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Data Fim</label>
                    <input
                        type="date"
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                    />
                </div>
            </div>

            {error && (
                <div className="mb-4 p-3 bg-red-50 text-red-700 rounded-lg text-sm flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4" />
                    {error}
                </div>
            )}

            {successMessage && (
                <div className="mb-4 p-3 bg-green-50 text-green-700 rounded-lg text-sm flex items-center gap-2">
                    <CheckCircle className="w-4 h-4" />
                    {successMessage}
                </div>
            )}

            <button
                onClick={handleExport}
                disabled={isLoading}
                className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
                {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : <Download className="w-5 h-5" />}
                <span>Gerar e Descarregar XML</span>
            </button>
        </Card>
        </div>
    );
}
