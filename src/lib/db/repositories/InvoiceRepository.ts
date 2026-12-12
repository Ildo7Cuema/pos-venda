/**
 * Invoice Repository
 * Gestão de facturas no SQLite
 */

import db from '../sqlite';
import { Invoice, InvoiceItem, InvoiceWithItems, DocumentType, InvoiceStatus } from '@/types';
import { InvoiceSigner } from '@/lib/security/signer';
import { getPrivateKey } from '@/lib/security/keyManager';
import { buildAgtConsultationUrl, shouldIncludeAgtQrCode } from '@/lib/agt/invoiceQrCode';
import { OrganizationRepository } from '@/lib/db/repositories/OrganizationRepository';
import { v4 as uuidv4 } from 'uuid';


export interface InvoiceFilters {
    documentType?: DocumentType;
    status?: InvoiceStatus;
    startDate?: string;
    endDate?: string;
    customerSearch?: string;
    /** 0 = sem limite (exportação SAF-T). Por omissão 100. */
    limit?: number;
}

export interface InvoiceStats {
    total: number;
    emitidas: number;
    canceladas: number;
    pendingPayment: number;
    todayTotal: number;
    monthTotal: number;
}

export class InvoiceRepository {
    /**
     * Gerar próximo número de factura
     * A série inclui o ano fiscal da data de emissão (normativo AGT: ano na série, não na sequência).
     */
    static async getNextInvoiceNumber(
        organizationId: string,
        documentType: DocumentType,
        issueDate?: string
    ): Promise<{ number: string; sequence: number; series: string }> {
        const refDate = issueDate ? new Date(issueDate) : new Date();
        const year = Number.isNaN(refDate.getTime()) ? new Date().getFullYear() : refDate.getFullYear();
        const typePrefix = this.getDocTypePrefix(documentType);
        const series = `${typePrefix}${year}`;

        const sql = `
            SELECT COALESCE(MAX(sequence_number), 0) + 1 as next_sequence 
            FROM invoices 
            WHERE organization_id = ? AND invoice_series = ?
        `;

        const result = await db.queryOne<{ next_sequence: number }>(sql, [organizationId, series]);
        const sequence = result?.next_sequence || 1;
        const number = `${series}/${String(sequence).padStart(6, '0')}`;

        return { number, sequence, series };
    }

    /**
     * Prefixo por tipo de documento
     */
    private static getDocTypePrefix(type: DocumentType): string {
        const prefixes: Record<DocumentType, string> = {
            'FACTURA': 'FT',
            'FACTURA_RECIBO': 'FR',
            'FACTURA_SIMPLIFICADA': 'FS',
            'FACTURA_PROFORMA': 'PF',
            'NOTA_CREDITO': 'NC',
            'NOTA_DEBITO': 'ND'
        };
        return prefixes[type] || 'FT';
    }

    /**
     * Criar factura com itens
     */
    static async create(
        invoice: Omit<Invoice, 'id' | 'invoice_number' | 'invoice_series' | 'sequence_number' | 'created_at' | 'updated_at'>,
        items: Array<{
            product_id?: string;
            product_code: string;
            product_name: string;
            description?: string;
            quantity: number;
            unit_price: number;
            tax_rate: number;
            discount_amount: number;
            tax_exemption_code?: string;
            tax_exemption_reason?: string;
        }>
    ): Promise<Invoice> {
        const id = uuidv4();
        const now = new Date().toISOString();
        const systemEntryDate = invoice.system_entry_date || now;
        const { number, sequence, series } = await this.getNextInvoiceNumber(
            invoice.organization_id,
            invoice.document_type,
            invoice.issue_date
        );

        // Determinar se é fiscal
        const isFiscal = invoice.document_type !== 'FACTURA_PROFORMA';
        // ATCUD provisório até código oficial da AGT (formato CódigoValidação-Sequência)
        const atcud = invoice.atcud || (isFiscal ? `0-${String(sequence).padStart(5, '0')}` : undefined);

        // 1. Get Previous Hash
        const previousInvoiceSql = `
            SELECT hash FROM invoices 
            WHERE organization_id = ? AND invoice_series = ? AND document_type = ?
            ORDER BY sequence_number DESC LIMIT 1
        `;
        const previousInvoice = await db.queryOne<{ hash: string }>(previousInvoiceSql, [
            invoice.organization_id,
            series,
            invoice.document_type
        ]);
        const previousHash = previousInvoice?.hash || '';

        // 2. Prepare Data for Signing
        const incompleteInvoice = {
            ...invoice,
            id,
            invoice_number: number,
            invoice_series: series,
            sequence_number: sequence,
            is_fiscal: isFiscal,
            issue_date: invoice.issue_date,
            system_entry_date: systemEntryDate,
            total_amount: invoice.total_amount
        } as Invoice;

        // 3. Generate Hash if Fiscal
        let hash = '';
        let hashControl = '';

        if (isFiscal) {
            try {
                // Carregar chave de forma segura via keyManager
                const privateKey = getPrivateKey();
                hash = await InvoiceSigner.generateHash(incompleteInvoice, previousHash, privateKey);
                hashControl = '1'; // Key Version
            } catch (err) {
                console.error('Failed to sign invoice:', err);
                const detail = err instanceof Error ? err.message : String(err);
                throw new Error(`Erro ao assinar documento fiscal: ${detail}`);
            }
        }

        // 3b. QR Code AGT — URL de consulta (NIF emitente + nº documento)
        let qrCode = invoice.qr_code || '';
        if (!qrCode && shouldIncludeAgtQrCode(invoice.document_type, isFiscal)) {
            try {
                const org = OrganizationRepository.findById(invoice.organization_id);
                const issuerNif = (org?.nif || '').trim();
                if (issuerNif) {
                    qrCode = buildAgtConsultationUrl(issuerNif, number);
                } else {
                    console.warn('[Invoice] QR AGT não gerado: organização sem NIF');
                }
            } catch (qrErr) {
                console.error('[Invoice] Falha ao gerar URL QR AGT:', qrErr);
            }
        }

        // 4. Insert Invoice
        const invoiceSql = `
            INSERT INTO invoices (
                id, organization_id, sale_id, source_id, document_type, is_fiscal,
                invoice_number, invoice_series, sequence_number,
                issue_date, system_entry_date, due_date, tax_date,
                customer_name, customer_nif, customer_address, customer_phone, customer_email,
                subtotal, tax_amount, discount_amount, total_amount,
                hash, hash_control, qr_code, atcud,
                status, payment_method, payment_status, notes, user_id,
                is_synced, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;

        db.run(invoiceSql, [
            id,
            invoice.organization_id,
            invoice.sale_id || null,
            invoice.source_id || null, // New field
            invoice.document_type,
            isFiscal ? 1 : 0,
            number,
            series,
            sequence,
            invoice.issue_date,
            systemEntryDate,
            invoice.due_date || null,
            invoice.tax_date,
            invoice.customer_name,
            invoice.customer_nif || null,
            invoice.customer_address || null,
            invoice.customer_phone || null,
            invoice.customer_email || null,
            invoice.subtotal,
            invoice.tax_amount,
            invoice.discount_amount,
            invoice.total_amount,
            hash || null,
            hashControl || null,
            qrCode || null,
            atcud || null,
            invoice.status || 'EMITIDA',
            invoice.payment_method || null,
            invoice.payment_status,
            invoice.notes || null,
            invoice.user_id,
            0, // is_synced
            now,
            now
        ]);

        // 5. Insert invoice items
        for (const item of items) {
            const itemId = uuidv4();
            const taxAmount = (item.unit_price * item.quantity - item.discount_amount) * (item.tax_rate / 100);
            const lineTotal = item.unit_price * item.quantity - item.discount_amount + taxAmount;

            const itemSql = `
                INSERT INTO invoice_items (
                    id, invoice_id, product_id, product_code, product_name,
                    description, quantity, unit_price, tax_rate, tax_exemption_code, tax_exemption_reason,
                    tax_amount, discount_amount, line_total, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             `;

            db.run(itemSql, [
                itemId,
                id,
                item.product_id || null,
                item.product_code,
                item.product_name,
                item.description || null,
                item.quantity,
                item.unit_price,
                item.tax_rate,
                item.tax_exemption_code || null,
                item.tax_exemption_reason || null,
                taxAmount,
                item.discount_amount,
                lineTotal,
                now
            ]);
        }

        return {
            ...invoice,
            id,
            invoice_number: number,
            invoice_series: series,
            sequence_number: sequence,
            is_fiscal: isFiscal,
            system_entry_date: systemEntryDate,
            hash: hash || undefined,
            hash_control: hashControl || undefined,
            qr_code: qrCode || undefined,
            atcud,
            created_at: now,
            updated_at: now
        } as Invoice;
    }

    /**
     * Preenche qr_code AGT em facturas fiscais antigas sem QR (reimpressão / certificação).
     */
    static backfillAgtQrCodes(organizationId: string): number {
        const org = OrganizationRepository.findById(organizationId);
        const issuerNif = (org?.nif || '').trim();
        if (!issuerNif) return 0;

        const missing = db.query<{ id: string; invoice_number: string; document_type: string; is_fiscal: number }>(
            `SELECT id, invoice_number, document_type, is_fiscal FROM invoices
             WHERE organization_id = ?
               AND (qr_code IS NULL OR qr_code = '')
               AND document_type != 'FACTURA_PROFORMA'
               AND is_fiscal = 1`,
            [organizationId]
        );

        let updated = 0;
        for (const row of missing) {
            try {
                const url = buildAgtConsultationUrl(issuerNif, row.invoice_number);
                db.run(`UPDATE invoices SET qr_code = ?, updated_at = ? WHERE id = ?`, [
                    url,
                    new Date().toISOString(),
                    row.id,
                ]);
                updated += 1;
            } catch (e) {
                console.warn('[Invoice] backfill QR falhou para', row.invoice_number, e);
            }
        }
        return updated;
    }

    /**
     * Buscar todas as facturas com filtros
     */
    static async findAll(organizationId: string, filters?: InvoiceFilters): Promise<Invoice[]> {
        let sql = `
            SELECT * FROM invoices 
            WHERE organization_id = ?
        `;
        const params: any[] = [organizationId];

        if (filters?.documentType) {
            sql += ` AND document_type = ?`;
            params.push(filters.documentType);
        }

        if (filters?.status) {
            sql += ` AND status = ?`;
            params.push(filters.status);
        }

        if (filters?.startDate) {
            sql += ` AND date(issue_date) >= date(?)`;
            params.push(filters.startDate);
        }

        if (filters?.endDate) {
            sql += ` AND date(issue_date) <= date(?)`;
            params.push(filters.endDate);
        }

        if (filters?.customerSearch) {
            sql += ` AND (customer_name LIKE ? OR customer_nif LIKE ?)`;
            const search = `%${filters.customerSearch}%`;
            params.push(search, search);
        }

        sql += ` ORDER BY issue_date ${filters?.limit === 0 ? 'ASC' : 'DESC'}`;

        const limit = filters?.limit;
        if (limit !== 0) {
            sql += ` LIMIT ?`;
            params.push(limit ?? 100);
        }

        return db.query<Invoice>(sql, params);
    }

    /**
     * Buscar factura por ID
     */
    static async findById(id: string): Promise<Invoice | null> {
        const sql = `SELECT * FROM invoices WHERE id = ? LIMIT 1`;
        return db.queryOne<Invoice>(sql, [id]);
    }

    /**
     * Buscar factura com itens
     */
    static async findByIdWithItems(id: string): Promise<InvoiceWithItems | null> {
        const invoice = await this.findById(id);
        if (!invoice) return null;

        const items = await this.findItems(id);
        return { ...invoice, items };
    }

    /**
     * Buscar itens de uma factura
     */
    static async findItems(invoiceId: string): Promise<InvoiceItem[]> {
        const sql = `SELECT * FROM invoice_items WHERE invoice_id = ?`;
        return db.query<InvoiceItem>(sql, [invoiceId]);
    }

    /**
     * Anular factura (estado SAF-T InvoiceStatus = A)
     * @param cancelledAt — opcional; permite datar anulações em seeds/testes de certificação
     */
    static async cancel(
        id: string,
        reason: string,
        userId: string,
        organizationId: string,
        cancelledAt?: string
    ): Promise<void> {
        const now = new Date().toISOString();
        const statusDate = cancelledAt || now;

        // 1. Get invoice items to restore stock
        const items = await this.findItems(id);

        // 2. Restore stock for each item
        const { StockRepository } = await import('./StockRepository'); // Dynamic import to avoid circular dependency if any

        for (const item of items) {
            if (item.product_id) {
                await StockRepository.createMovement({
                    organization_id: organizationId,
                    product_id: item.product_id,
                    movement_type: 'DEVOLUCAO', // Restores stock
                    quantity: item.quantity,
                    user_id: userId,
                    movement_date: statusDate,
                    notes: `Anulação da factura ${id}: ${reason}`,
                    reference_id: id,
                    reference_type: 'VENDA'
                });
            }
        }

        // 3. Update invoice status
        const sql = `
            UPDATE invoices 
            SET status = 'ANULADA', 
                cancellation_reason = ?, 
                cancelled_at = ?,
                updated_at = ?
            WHERE id = ?
        `;
        db.run(sql, [reason, statusDate, now, id]);
    }

    /**
     * Estatísticas de facturas
     */
    static async getStats(organizationId: string): Promise<InvoiceStats> {
        const today = new Date().toISOString().split('T')[0];
        const firstDayOfMonth = today.substring(0, 8) + '01';

        // Total de facturas
        const totalSql = `SELECT COUNT(*) as count FROM invoices WHERE organization_id = ?`;
        const totalResult = await db.queryOne<{ count: number }>(totalSql, [organizationId]);

        // Emitidas
        const emitidasSql = `SELECT COUNT(*) as count FROM invoices WHERE organization_id = ? AND status = 'EMITIDA'`;
        const emitidasResult = await db.queryOne<{ count: number }>(emitidasSql, [organizationId]);

        // Canceladas
        const canceladasSql = `SELECT COUNT(*) as count FROM invoices WHERE organization_id = ? AND status = 'CANCELADA'`;
        const canceladasResult = await db.queryOne<{ count: number }>(canceladasSql, [organizationId]);

        // Pendentes de pagamento
        const pendingSql = `SELECT COUNT(*) as count FROM invoices WHERE organization_id = ? AND payment_status = 'PENDING'`;
        const pendingResult = await db.queryOne<{ count: number }>(pendingSql, [organizationId]);

        // Total hoje
        const todaySql = `
            SELECT COALESCE(SUM(total_amount), 0) as total 
            FROM invoices 
            WHERE organization_id = ? AND date(issue_date) = date(?) AND status = 'EMITIDA'
        `;
        const todayResult = await db.queryOne<{ total: number }>(todaySql, [organizationId, today]);

        // Total do mês
        const monthSql = `
            SELECT COALESCE(SUM(total_amount), 0) as total 
            FROM invoices 
            WHERE organization_id = ? AND date(issue_date) >= date(?) AND status = 'EMITIDA'
        `;
        const monthResult = await db.queryOne<{ total: number }>(monthSql, [organizationId, firstDayOfMonth]);

        return {
            total: totalResult?.count || 0,
            emitidas: emitidasResult?.count || 0,
            canceladas: canceladasResult?.count || 0,
            pendingPayment: pendingResult?.count || 0,
            todayTotal: todayResult?.total || 0,
            monthTotal: monthResult?.total || 0
        };
    }
    /**
     * Incrementar contador de impressões
     */
    static async incrementPrintCount(id: string): Promise<void> {
        const sql = `
            UPDATE invoices 
            SET print_count = COALESCE(print_count, 0) + 1,
                updated_at = ?
            WHERE id = ?
        `;
        db.run(sql, [new Date().toISOString(), id]);
    }
}
