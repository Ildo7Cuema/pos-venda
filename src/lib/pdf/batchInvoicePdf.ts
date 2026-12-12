/**
 * Exportação / impressão em lote de facturas (lista filtrada).
 * Exportação: um PDF por factura, empacotados num único .zip.
 */

import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import JSZip from 'jszip';
import { createRoot, Root } from 'react-dom/client';
import React from 'react';
import { DocumentType, Invoice, InvoiceWithItems, Organization } from '@/types';
import { InvoiceRepository } from '@/lib/db/repositories/InvoiceRepository';
import InvoiceDocument from '@/components/invoices/InvoiceDocument';

function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

const getDocTypeName = (type: DocumentType): string => {
    const names: Record<DocumentType, string> = {
        FACTURA: 'Factura',
        FACTURA_RECIBO: 'Factura-Recibo',
        FACTURA_SIMPLIFICADA: 'Factura Simplificada',
        FACTURA_PROFORMA: 'Factura Proforma',
        NOTA_CREDITO: 'Nota de Crédito',
        NOTA_DEBITO: 'Nota de Débito',
    };
    return names[type] || type;
};

function safeFileName(invoice: InvoiceWithItems): string {
    const type = getDocTypeName(invoice.document_type).replace(/\s+/g, '-');
    const number = invoice.invoice_number.replace(/\//g, '-');
    return `${type}_${number}.pdf`;
}

async function waitForQrReady(container: HTMLElement, timeoutMs = 4000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const imgs = Array.from(container.querySelectorAll('img')) as HTMLImageElement[];
        const qr = imgs.find((img) => /QR|AGT/i.test(img.alt || '') || (img.src || '').startsWith('data:image'));
        if (qr && qr.complete && qr.naturalWidth > 0) return;
        // Facturas sem QR (proforma) — não bloquear indefinidamente
        const isProforma = container.textContent?.includes('ESTE DOCUMENTO NÃO SERVE DE FACTURA');
        if (isProforma && Date.now() - start > 400) return;
        await sleep(150);
    }
}

async function renderInvoiceOffscreen(
    invoice: InvoiceWithItems,
    organization: Organization | null,
    operatorName: string
): Promise<{ host: HTMLDivElement; root: Root }> {
    const host = document.createElement('div');
    host.style.cssText =
        'position:fixed;left:-10000px;top:0;width:210mm;background:#fff;z-index:-1;pointer-events:none;';
    document.body.appendChild(host);

    const root = createRoot(host);
    root.render(
        React.createElement(InvoiceDocument, {
            invoice,
            organization,
            operatorName,
            isReprint: true,
        })
    );

    await sleep(100);
    await waitForQrReady(host);
    await sleep(100);

    return { host, root };
}

function cleanupRender(host: HTMLDivElement, root: Root) {
    try {
        root.unmount();
    } catch {
        // ignore
    }
    host.remove();
}

async function captureElement(element: HTMLElement): Promise<HTMLCanvasElement> {
    return html2canvas(element, {
        scale: 2,
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#ffffff',
        logging: false,
        windowWidth: 794,
        windowHeight: 1123,
    });
}

function buildPdfFromCanvas(canvas: HTMLCanvasElement): jsPDF {
    const pdfWidth = 210;
    const pdfHeight = 297;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const imgData = canvas.toDataURL('image/png', 1.0);
    const imgWidth = pdfWidth;
    const imgHeight = (canvas.height * pdfWidth) / canvas.width;

    let heightLeft = imgHeight;
    let position = 0;

    doc.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
    heightLeft -= pdfHeight;

    while (heightLeft > 0) {
        position = heightLeft - imgHeight;
        doc.addPage();
        doc.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
        heightLeft -= pdfHeight;
    }

    return doc;
}

function downloadBlob(blob: Blob, fileName: string) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
}

export interface BatchExportProgress {
    current: number;
    total: number;
    invoiceNumber?: string;
    phase?: 'pdf' | 'zip';
}

/**
 * Gera um PDF por factura e arquiva todos num único ficheiro .zip.
 */
export async function exportInvoicesToPdf(
    invoices: Invoice[],
    organization: Organization | null,
    operatorName: string,
    onProgress?: (p: BatchExportProgress) => void
): Promise<void> {
    if (invoices.length === 0) {
        throw new Error('Não há facturas na lista para exportar.');
    }

    const zip = new JSZip();
    const usedNames = new Set<string>();
    let exported = 0;

    for (let i = 0; i < invoices.length; i++) {
        const meta = invoices[i];
        onProgress?.({
            current: i + 1,
            total: invoices.length,
            invoiceNumber: meta.invoice_number,
            phase: 'pdf',
        });

        const full = await InvoiceRepository.findByIdWithItems(meta.id);
        if (!full) continue;

        const { host, root } = await renderInvoiceOffscreen(full, organization, operatorName);
        try {
            const el = host.querySelector('.invoice-document') as HTMLElement | null;
            if (!el) continue;

            const canvas = await captureElement(el);
            const doc = buildPdfFromCanvas(canvas);
            const arrayBuffer = doc.output('arraybuffer');

            let fileName = safeFileName(full);
            if (usedNames.has(fileName)) {
                const base = fileName.replace(/\.pdf$/i, '');
                let n = 2;
                while (usedNames.has(`${base}_${n}.pdf`)) n += 1;
                fileName = `${base}_${n}.pdf`;
            }
            usedNames.add(fileName);

            zip.file(fileName, arrayBuffer);
            exported += 1;
            await InvoiceRepository.incrementPrintCount(full.id);
        } finally {
            cleanupRender(host, root);
        }
    }

    if (exported === 0) {
        throw new Error('Não foi possível gerar nenhum PDF das facturas da lista.');
    }

    onProgress?.({
        current: invoices.length,
        total: invoices.length,
        phase: 'zip',
        invoiceNumber: 'A criar ZIP…',
    });

    const zipBlob = await zip.generateAsync({
        type: 'blob',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
    });

    const date = new Date().toISOString().split('T')[0];
    downloadBlob(zipBlob, `facturas-export-${date}.zip`);
}

/**
 * Abre janela de impressão com todas as facturas da lista.
 */
export async function printInvoicesBatch(
    invoices: Invoice[],
    organization: Organization | null,
    operatorName: string,
    onProgress?: (p: BatchExportProgress) => void
): Promise<void> {
    if (invoices.length === 0) {
        throw new Error('Não há facturas na lista para imprimir.');
    }

    const printRoot = document.createElement('div');
    printRoot.id = 'batch-invoice-print-root';
    printRoot.style.cssText = 'position:fixed;inset:0;background:#fff;z-index:99999;overflow:auto;padding:0;';
    document.body.appendChild(printRoot);

    const style = document.createElement('style');
    style.textContent = `
      @media print {
        body > *:not(#batch-invoice-print-root) { display: none !important; }
        #batch-invoice-print-root { position: static !important; inset: auto !important; overflow: visible !important; }
        .batch-invoice-sheet { page-break-after: always; break-after: page; }
        .batch-invoice-sheet:last-child { page-break-after: auto; break-after: auto; }
      }
      #batch-invoice-print-root .batch-toolbar {
        position: sticky; top: 0; z-index: 2; background: #111827; color: #fff;
        padding: 12px 16px; display: flex; gap: 12px; align-items: center; justify-content: space-between;
      }
      @media print { #batch-invoice-print-root .batch-toolbar { display: none !important; } }
    `;
    document.head.appendChild(style);

    const toolbar = document.createElement('div');
    toolbar.className = 'batch-toolbar';
    toolbar.innerHTML = `
      <span>Pré-visualização: ${invoices.length} documento(s)</span>
      <span>
        <button type="button" id="batch-print-go" style="margin-right:8px;padding:8px 12px;border-radius:8px;border:0;background:#2563eb;color:#fff;cursor:pointer;">Imprimir</button>
        <button type="button" id="batch-print-close" style="padding:8px 12px;border-radius:8px;border:0;background:#6b7280;color:#fff;cursor:pointer;">Fechar</button>
      </span>
    `;
    printRoot.appendChild(toolbar);

    const sheetsHost = document.createElement('div');
    printRoot.appendChild(sheetsHost);

    const roots: Root[] = [];

    try {
        for (let i = 0; i < invoices.length; i++) {
            const meta = invoices[i];
            onProgress?.({ current: i + 1, total: invoices.length, invoiceNumber: meta.invoice_number });

            const full = await InvoiceRepository.findByIdWithItems(meta.id);
            if (!full) continue;

            const sheet = document.createElement('div');
            sheet.className = 'batch-invoice-sheet';
            sheetsHost.appendChild(sheet);

            const root = createRoot(sheet);
            roots.push(root);
            root.render(
                React.createElement(InvoiceDocument, {
                    invoice: full,
                    organization,
                    operatorName,
                    isReprint: true,
                })
            );
            await sleep(120);
            await waitForQrReady(sheet);
        }

        await new Promise<void>((resolve) => {
            const cleanup = () => {
                roots.forEach((r) => {
                    try {
                        r.unmount();
                    } catch {
                        // ignore
                    }
                });
                style.remove();
                printRoot.remove();
                resolve();
            };

            printRoot.querySelector('#batch-print-close')?.addEventListener('click', cleanup);
            printRoot.querySelector('#batch-print-go')?.addEventListener('click', () => {
                window.print();
                for (const inv of invoices) {
                    void InvoiceRepository.incrementPrintCount(inv.id);
                }
            });
        });
    } catch (e) {
        roots.forEach((r) => {
            try {
                r.unmount();
            } catch {
                // ignore
            }
        });
        style.remove();
        printRoot.remove();
        throw e;
    }
}
