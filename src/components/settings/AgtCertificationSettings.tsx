'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import db from '@/lib/db/sqlite';
import Card from '@/components/ui/Card';
import Button from '@/components/ui/Button';
import ConfirmationModal from '@/components/ui/ConfirmationModal';
import { useToast } from '@/components/ui/Toast';
import {
    AgtCertificationDocumentRecord,
    backfillAgtRegistryFromInvoices,
    listAgtCertificationDocuments,
    runAgtCertificationSeed,
} from '@/lib/db/seeds/agtCertificationSeed';
import { InvoiceRepository } from '@/lib/db/repositories/InvoiceRepository';
import { useAuthStore } from '@/store/authStore';
import { Download, ExternalLink, FileCheck2, Loader2, Printer, RefreshCw, ShieldCheck } from 'lucide-react';

/**
 * Painel SuperAdmin: gerar e consultar seeds de certificação AGT.
 * Documentos ficam na BD local para reimpressão / exportação SAF-T.
 */
const AgtCertificationSettings: React.FC = () => {
    const toast = useToast();
    const { user } = useAuthStore();
    const [docs, setDocs] = useState<AgtCertificationDocumentRecord[]>([]);
    const [isSeeding, setIsSeeding] = useState(false);
    const [showConfirm, setShowConfirm] = useState(false);
    const [isExporting, setIsExporting] = useState(false);

    const refreshRegistry = () => {
        try {
            backfillAgtRegistryFromInvoices();
            if (user?.organization_id) {
                InvoiceRepository.backfillAgtQrCodes(user.organization_id);
            }
            setDocs(listAgtCertificationDocuments());
        } catch (error) {
            console.error(error);
            setDocs([]);
        }
    };

    useEffect(() => {
        refreshRegistry();
    }, []);

    const downloadBackup = async (prefix: string) => {
        const blob = await db.exportDatabase();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${prefix}-${new Date().toISOString().split('T')[0]}.sqlite`;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);
    };

    const applySeed = async () => {
        setIsSeeding(true);
        try {
            const result = await runAgtCertificationSeed(false);
            refreshRegistry();
            db.save();

            if (result.alreadyApplied) {
                toast.info(
                    'Já aplicado neste SuperAdmin',
                    `${result.documents.length} documentos na BD. Use a lista abaixo para reimprimir.`
                );
            } else {
                toast.success(
                    'Seeds AGT aplicadas',
                    `${result.documents.length} documentos gravados (facturas, vendas, registo e auditoria).`
                );
                try {
                    await downloadBackup('agt-certificacao-backup');
                    toast.success('Backup', 'Ficheiro .sqlite descarregado para arquivo AGT.');
                } catch {
                    toast.error('Backup', 'Dados gravados, mas o download do .sqlite falhou.');
                }
            }
        } catch (error) {
            console.error(error);
            toast.error('Erro AGT', error instanceof Error ? error.message : 'Falha ao aplicar seeds.');
        } finally {
            setIsSeeding(false);
            setShowConfirm(false);
        }
    };

    const handleExportBackup = async () => {
        setIsExporting(true);
        try {
            await downloadBackup('agt-certificacao-backup');
            toast.success('Backup', 'Base de dados exportada.');
        } catch (error) {
            console.error(error);
            toast.error('Erro', 'Falha ao exportar backup.');
        } finally {
            setIsExporting(false);
        }
    };

    return (
        <div className="space-y-6">
            <ConfirmationModal
                isOpen={showConfirm}
                onClose={() => setShowConfirm(false)}
                onConfirm={applySeed}
                title="Aplicar Seeds de Certificação AGT?"
                message="Grava na base de dados local o pacote normativo (proformas, FT/FR/FS emitidas e anuladas do mês passado e corrente, NC/ND e vendas), com hash RSA. Depois pode reimprimir em Facturas. Só deve aplicar uma vez por organização."
                confirmLabel="Aplicar Seeds AGT"
                variant="warning"
                isLoading={isSeeding}
            />

            <Card>
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                    <div className="flex items-start gap-3">
                        <div className="rounded-lg bg-amber-50 p-2">
                            <ShieldCheck className="w-6 h-6 text-amber-700" />
                        </div>
                        <div>
                            <h2 className="text-lg font-semibold text-gray-900">Certificação AGT (SuperAdmin)</h2>
                            <p className="text-sm text-gray-500 mt-1 max-w-2xl">
                                Aplique aqui as seeds de teste para credenciamento junto da AGT (Decreto Executivo
                                n.º 74/19). Os documentos ficam registados na BD — abra-os depois em Facturas para
                                imprimir, PDF ou XML quando a AGT pedir.
                            </p>
                        </div>
                    </div>
                </div>

                <div className="mt-6 flex flex-wrap gap-3">
                    <Button
                        onClick={() => setShowConfirm(true)}
                        variant="primary"
                        isLoading={isSeeding}
                        className="bg-amber-600 hover:bg-amber-700 border-amber-600"
                    >
                        {isSeeding ? (
                            <Loader2 size={18} className="mr-2 animate-spin" />
                        ) : (
                            <FileCheck2 size={18} className="mr-2" />
                        )}
                        Aplicar Seeds AGT
                    </Button>
                    <Button onClick={refreshRegistry} variant="outline">
                        <RefreshCw size={18} className="mr-2" />
                        Actualizar lista
                    </Button>
                    <Button onClick={handleExportBackup} variant="outline" isLoading={isExporting}>
                        <Download size={18} className="mr-2" />
                        Baixar backup .sqlite
                    </Button>
                    <Link href="/dashboard/invoices">
                        <Button variant="outline">
                            <Printer size={18} className="mr-2" />
                            Ir para Facturas
                        </Button>
                    </Link>
                </div>

                <ol className="mt-6 text-sm text-gray-600 list-decimal list-inside space-y-1 bg-gray-50 rounded-lg border p-4">
                    <li>Clique em <strong>Aplicar Seeds AGT</strong> (uma vez).</li>
                    <li>Confirme a lista de documentos na tabela abaixo.</li>
                    <li>Abra cada documento e use Imprimir / PDF / XML.</li>
                    <li>Em <strong>Fiscal / SAF-T</strong>, exporte o XML do mês passado e do corrente.</li>
                </ol>
            </Card>

            <Card>
                <div className="flex items-center gap-2 mb-4">
                    <FileCheck2 className="w-5 h-5 text-amber-600" />
                    <h3 className="text-base font-semibold text-gray-900">
                        Documentos na base de dados ({docs.length})
                    </h3>
                </div>

                {docs.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-amber-200 bg-amber-50/50 p-8 text-center">
                        <p className="text-sm text-amber-900 font-medium">Ainda sem seeds aplicadas neste perfil.</p>
                        <p className="text-sm text-amber-800/80 mt-1">
                            Clique em <strong>Aplicar Seeds AGT</strong> acima para gravar os documentos de teste.
                        </p>
                    </div>
                ) : (
                    <div className="overflow-x-auto border rounded-lg">
                        <table className="w-full text-sm">
                            <thead className="bg-gray-50 text-left text-gray-600">
                                <tr>
                                    <th className="px-3 py-2 font-medium">Número</th>
                                    <th className="px-3 py-2 font-medium">Tipo</th>
                                    <th className="px-3 py-2 font-medium">Período</th>
                                    <th className="px-3 py-2 font-medium">Estado</th>
                                    <th className="px-3 py-2 font-medium">Total</th>
                                    <th className="px-3 py-2 font-medium">Acção</th>
                                </tr>
                            </thead>
                            <tbody>
                                {docs.map((doc) => (
                                    <tr key={doc.id} className="border-t">
                                        <td className="px-3 py-2 font-mono text-gray-900">{doc.invoice_number}</td>
                                        <td className="px-3 py-2 text-gray-700">{doc.document_type}</td>
                                        <td className="px-3 py-2 text-gray-600">
                                            {doc.period_label === 'previous_month' ? 'Mês passado' : 'Mês corrente'}
                                        </td>
                                        <td className="px-3 py-2">
                                            <span
                                                className={
                                                    doc.status === 'ANULADA'
                                                        ? 'text-red-600 font-medium'
                                                        : 'text-green-700 font-medium'
                                                }
                                            >
                                                {doc.status}
                                            </span>
                                        </td>
                                        <td className="px-3 py-2">
                                            {Number(doc.total_amount).toLocaleString('pt-AO', {
                                                minimumFractionDigits: 2,
                                            })}{' '}
                                            Kz
                                        </td>
                                        <td className="px-3 py-2">
                                            <Link
                                                href={`/dashboard/invoices/${doc.invoice_id}`}
                                                className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                                            >
                                                Abrir / Imprimir <ExternalLink size={14} />
                                            </Link>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </Card>
        </div>
    );
};

export default AgtCertificationSettings;
