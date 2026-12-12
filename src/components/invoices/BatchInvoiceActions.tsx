'use client';

import React, { useState } from 'react';
import { Download, Printer, FileStack, Loader2 } from 'lucide-react';
import Button from '@/components/ui/Button';
import Dropdown from '@/components/ui/Dropdown';
import { useToast } from '@/components/ui/Toast';
import { useInvoiceStore } from '@/store/invoiceStore';
import { useAuthStore } from '@/store/authStore';
import { OrganizationRepository } from '@/lib/db/repositories/OrganizationRepository';
import { exportInvoicesToPdf, printInvoicesBatch } from '@/lib/pdf/batchInvoicePdf';

const MAX_BATCH_WARN = 30;

const BatchInvoiceActions: React.FC = () => {
    const toast = useToast();
    const { user } = useAuthStore();
    const { invoices, isLoading } = useInvoiceStore();
    const [busy, setBusy] = useState(false);
    const [progressLabel, setProgressLabel] = useState<string | null>(null);

    const count = invoices.length;
    const disabled = busy || isLoading || count === 0;

    const resolveOrganization = () => {
        if (!user?.organization_id) return null;
        try {
            return OrganizationRepository.findById(user.organization_id);
        } catch {
            return null;
        }
    };

    const confirmLargeBatch = (): boolean => {
        if (count <= MAX_BATCH_WARN) return true;
        return window.confirm(
            `A lista filtrada tem ${count} facturas. Continuar com a exportação/impressão de todas?`
        );
    };

    const handleExportPdf = async () => {
        if (disabled) return;
        if (!confirmLargeBatch()) return;

        setBusy(true);
        setProgressLabel(`A preparar PDF (0/${count})…`);
        try {
            const organization = resolveOrganization();
            await exportInvoicesToPdf(
                invoices,
                organization,
                user?.full_name || 'Operador',
                ({ current, total, invoiceNumber, phase }) => {
                    if (phase === 'zip') {
                        setProgressLabel('A criar ficheiro ZIP…');
                        return;
                    }
                    setProgressLabel(`PDF ${current}/${total}${invoiceNumber ? ` — ${invoiceNumber}` : ''}`);
                }
            );
            toast.success(
                'Exportação concluída',
                `${count} PDF(s) empacotado(s) num ficheiro .zip.`
            );
        } catch (error) {
            toast.error(
                'Erro ao exportar',
                error instanceof Error ? error.message : 'Não foi possível gerar o ZIP.'
            );
        } finally {
            setBusy(false);
            setProgressLabel(null);
        }
    };

    const handlePrintAll = async () => {
        if (disabled) return;
        if (!confirmLargeBatch()) return;

        setBusy(true);
        setProgressLabel(`A preparar impressão (0/${count})…`);
        try {
            const organization = resolveOrganization();
            await printInvoicesBatch(
                invoices,
                organization,
                user?.full_name || 'Operador',
                ({ current, total, invoiceNumber }) => {
                    setProgressLabel(`Impressão ${current}/${total}${invoiceNumber ? ` — ${invoiceNumber}` : ''}`);
                }
            );
        } catch (error) {
            toast.error(
                'Erro ao imprimir',
                error instanceof Error ? error.message : 'Não foi possível preparar a impressão.'
            );
        } finally {
            setBusy(false);
            setProgressLabel(null);
        }
    };

    const triggerLabel = busy
        ? 'A processar…'
        : `Exportar / Imprimir${count > 0 ? ` (${count})` : ''}`;

    return (
        <div className="flex items-center gap-2">
            {progressLabel && (
                <span className="hidden sm:inline text-xs text-gray-500 max-w-[220px] truncate" title={progressLabel}>
                    {progressLabel}
                </span>
            )}
            {disabled ? (
                <Button variant="outline" disabled isLoading={busy}>
                    {busy ? (
                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    ) : (
                        <FileStack className="w-4 h-4 mr-2" />
                    )}
                    {triggerLabel}
                </Button>
            ) : (
                <Dropdown
                    align="right"
                    trigger={
                        <Button variant="outline">
                            <FileStack className="w-4 h-4 mr-2" />
                            {triggerLabel}
                        </Button>
                    }
                    items={[
                        {
                            label: `Exportar ZIP (${count} PDFs)`,
                            icon: <Download className="w-4 h-4" />,
                            onClick: () => {
                                void handleExportPdf();
                            },
                        },
                        {
                            label: `Imprimir todas (${count})`,
                            icon: <Printer className="w-4 h-4" />,
                            onClick: () => {
                                void handlePrintAll();
                            },
                        },
                    ]}
                />
            )}
        </div>
    );
};

export default BatchInvoiceActions;
