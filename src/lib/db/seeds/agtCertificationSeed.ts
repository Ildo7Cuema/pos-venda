/**
 * Seeds de certificação AGT — Decreto Executivo n.º 74/19
 *
 * Gera apenas os espaços documentais necessários para apresentar / enviar
 * à AGT no processo de validação do software:
 *  - Facturas Proforma (não fiscais)
 *  - Facturas / FR / FS emitidas (mês passado e corrente)
 *  - Facturas anuladas (InvoiceStatus = A) nos dois períodos
 *  - Nota de Crédito e Nota de Débito (documentos rectificativos)
 *  - Vendas associadas às facturas fiscais
 *
 * Os documentos fiscais são assinados via InvoiceRepository (RSA-SHA1 / hash encadeado).
 */

import db from '@/lib/db/sqlite';
import { InvoiceRepository } from '@/lib/db/repositories/InvoiceRepository';
import { CustomerRepository } from '@/lib/db/repositories/CustomerRepository';
import { CategoryRepository } from '@/lib/db/repositories/CategoryRepository';
import { ProductRepository } from '@/lib/db/repositories/ProductRepository';
import { OrganizationRepository } from '@/lib/db/repositories/OrganizationRepository';
import {
    DocumentType,
    PaymentMethod,
    PaymentStatus,
    Product,
    Invoice,
} from '@/types';
import { v4 as uuidv4 } from 'uuid';
import { SOFTWARE_NAME, SOFTWARE_VALIDATION_NUMBER } from '@/lib/saft/softwareIdentity';

export const AGT_SEED_SETTING_KEY = 'agt_certification_seed_v1';
export const AGT_SEED_NOTE_TAG = '[AGT-CERT]';

export interface AgtCertificationDocumentRecord {
    id: string;
    organization_id: string;
    invoice_id: string;
    sale_id?: string | null;
    document_type: string;
    invoice_number: string;
    status: string;
    period_label: 'previous_month' | 'current_month';
    issue_date: string;
    total_amount: number;
    hash_preview?: string | null;
    purpose: string;
    created_at: string;
    updated_at: string;
}

export interface AgtSeedDocumentSummary {
    id: string;
    type: DocumentType;
    number: string;
    status: string;
    period: 'previous_month' | 'current_month';
    total: number;
    cancelled?: boolean;
}

export interface AgtSeedResult {
    alreadyApplied: boolean;
    organizationId: string;
    documents: AgtSeedDocumentSummary[];
    summary: {
        proformas: number;
        emitidas: number;
        anuladas: number;
        rectificativos: number;
        sales: number;
        previousMonth: number;
        currentMonth: number;
    };
    /** true quando o registo na tabela AGT foi criado/sincronizado nesta execução */
    registrySynced: boolean;
}

type LineItem = {
    product_id?: string;
    product_code: string;
    product_name: string;
    description?: string;
    quantity: number;
    unit_price: number;
    tax_rate: number;
    discount_amount: number;
};

type CustomerRef = {
    name: string;
    nif?: string;
    address?: string;
    phone?: string;
    email?: string;
};

function atLocalIso(year: number, monthIndex: number, day: number, hour = 10, minute = 0): string {
    const d = new Date(year, monthIndex, day, hour, minute, 0, 0);
    return d.toISOString();
}

function periodBounds(ref = new Date()) {
    const currentYear = ref.getFullYear();
    const currentMonth = ref.getMonth(); // 0-based

    const prevMonthDate = new Date(currentYear, currentMonth - 1, 1);
    const prevYear = prevMonthDate.getFullYear();
    const prevMonth = prevMonthDate.getMonth();
    const lastDayPrev = new Date(prevYear, prevMonth + 1, 0).getDate();

    const lastDayCurrent = new Date(currentYear, currentMonth + 1, 0).getDate();
    const today = Math.min(ref.getDate(), lastDayCurrent);

    return {
        previous: {
            label: 'previous_month' as const,
            mid: atLocalIso(prevYear, prevMonth, Math.min(12, lastDayPrev), 11, 15),
            late: atLocalIso(prevYear, prevMonth, Math.min(20, lastDayPrev), 14, 30),
            cancel: atLocalIso(prevYear, prevMonth, Math.min(22, lastDayPrev), 16, 0),
        },
        current: {
            label: 'current_month' as const,
            early: atLocalIso(currentYear, currentMonth, Math.min(2, today), 9, 30),
            mid: atLocalIso(currentYear, currentMonth, Math.min(Math.max(today - 1, 1), today), 11, 45),
            late: atLocalIso(currentYear, currentMonth, today, 13, 10),
            cancel: atLocalIso(currentYear, currentMonth, today, 15, 20),
        },
    };
}

function calcTotals(items: LineItem[]) {
    let subtotal = 0;
    let discount = 0;
    let tax = 0;
    for (const item of items) {
        const base = item.unit_price * item.quantity - item.discount_amount;
        subtotal += item.unit_price * item.quantity;
        discount += item.discount_amount;
        tax += base * (item.tax_rate / 100);
    }
    const net = subtotal - discount;
    return {
        subtotal: round2(subtotal),
        discount_amount: round2(discount),
        tax_amount: round2(tax),
        total_amount: round2(net + tax),
    };
}

function round2(n: number) {
    return Math.round(n * 100) / 100;
}

function getAuthContext(): { organizationId: string; userId: string } {
    let organizationId = 'default-org-001';
    let userId = '1';

    try {
        const storage = localStorage.getItem('pos-angola-auth');
        if (storage) {
            const parsed = JSON.parse(storage);
            organizationId = parsed.state?.user?.organization_id || organizationId;
            userId = parsed.state?.user?.id || userId;
        }
    } catch {
        // keep defaults
    }

    return { organizationId, userId };
}

function ensureOrganization(organizationId: string): void {
    const existing = OrganizationRepository.findById(organizationId);
    if (existing) {
        // Completar dados obrigatórios do emitente se estiverem em falta
        OrganizationRepository.update(organizationId, {
            name: existing.name || 'CIMD Demo — Certificação AGT',
            nif: existing.nif || '5002827247',
            address: existing.address || 'Av. 4 de Fevereiro, Luanda, Angola',
            phone: existing.phone || '+244 900 000 000',
            email: existing.email || 'fiscal@kambamoney.ao',
            fiscal_regime: existing.fiscal_regime || 'GERAL',
            is_active: true,
        });
        return;
    }

    const now = new Date().toISOString();
    db.run(
        `INSERT INTO organizations (id, name, nif, address, phone, email, fiscal_regime, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'GERAL', 1, ?, ?)`,
        [
            organizationId,
            'CIMD Demo — Certificação AGT',
            '5002827247',
            'Av. 4 de Fevereiro, Luanda, Angola',
            '+244 900 000 000',
            'fiscal@kambamoney.ao',
            now,
            now,
        ]
    );
}

function ensureUser(organizationId: string, userId: string): void {
    const existing = db.queryOne<{ id: string }>('SELECT id FROM users WHERE id = ?', [userId]);
    if (existing) return;

    const now = new Date().toISOString();
    db.run(
        `INSERT INTO users (id, organization_id, email, password_hash, full_name, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'SUPERADMIN', 1, ?, ?)`,
        [
            userId,
            organizationId,
            'agt.cert@kambamoney.ao',
            'agt-seed',
            'Operador Certificação AGT',
            now,
            now,
        ]
    );
}

function ensureAgtRegistryTable(): void {
    const tables = db.query<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name = 'agt_certification_documents'"
    );
    if (tables.length > 0) return;

    db.run(`
        CREATE TABLE IF NOT EXISTS agt_certification_documents (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            invoice_id TEXT NOT NULL,
            sale_id TEXT,
            document_type TEXT NOT NULL,
            invoice_number TEXT NOT NULL,
            status TEXT NOT NULL,
            period_label TEXT NOT NULL CHECK (period_label IN ('previous_month', 'current_month')),
            issue_date TEXT NOT NULL,
            total_amount REAL NOT NULL,
            hash_preview TEXT,
            purpose TEXT NOT NULL,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now')),
            UNIQUE(organization_id, invoice_id)
        )
    `);
    db.run(
        `CREATE INDEX IF NOT EXISTS idx_agt_cert_docs_org ON agt_certification_documents(organization_id)`
    );
}

function seedAlreadyApplied(organizationId: string): boolean {
    const row = db.queryOne<{ setting_value: string }>(
        `SELECT setting_value FROM system_settings
         WHERE organization_id = ? AND setting_key = ? LIMIT 1`,
        [organizationId, AGT_SEED_SETTING_KEY]
    );
    return !!row?.setting_value;
}

function markSeedApplied(organizationId: string): void {
    const now = new Date().toISOString();
    const existing = db.queryOne<{ id: string }>(
        `SELECT id FROM system_settings WHERE organization_id = ? AND setting_key = ? LIMIT 1`,
        [organizationId, AGT_SEED_SETTING_KEY]
    );

    if (existing) {
        db.run(
            `UPDATE system_settings SET setting_value = ?, updated_at = ? WHERE id = ?`,
            [now, now, existing.id]
        );
        return;
    }

    db.run(
        `INSERT INTO system_settings (id, organization_id, setting_key, setting_value, setting_type, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'STRING', ?, ?, ?)`,
        [
            uuidv4(),
            organizationId,
            AGT_SEED_SETTING_KEY,
            now,
            'Marcador de seeds de certificação AGT (não reaplicar)',
            now,
            now,
        ]
    );
}

function writeAuditLog(params: {
    organizationId: string;
    userId: string;
    entityId: string;
    action: 'CREATE' | 'UPDATE';
    values: Record<string, unknown>;
}): void {
    const now = new Date().toISOString();
    db.run(
        `INSERT INTO audit_logs (
            id, organization_id, user_id, entity_type, entity_id, action, new_values, created_at
        ) VALUES (?, ?, ?, 'INVOICE', ?, ?, ?, ?)`,
        [
            uuidv4(),
            params.organizationId,
            params.userId,
            params.entityId,
            params.action,
            JSON.stringify(params.values),
            now,
        ]
    );
}

function registerAgtDocument(params: {
    organizationId: string;
    userId: string;
    invoice: Invoice;
    period: 'previous_month' | 'current_month';
    purpose: string;
}): void {
    ensureAgtRegistryTable();
    const now = new Date().toISOString();
    const hashPreview = params.invoice.hash
        ? `${params.invoice.hash.substring(0, 1)}${params.invoice.hash.substring(10, 11)}${params.invoice.hash.substring(20, 21)}${params.invoice.hash.substring(30, 31)}`
        : null;

    const existing = db.queryOne<{ id: string }>(
        `SELECT id FROM agt_certification_documents
         WHERE organization_id = ? AND invoice_id = ? LIMIT 1`,
        [params.organizationId, params.invoice.id]
    );

    if (existing) {
        db.run(
            `UPDATE agt_certification_documents
             SET status = ?, hash_preview = ?, purpose = ?, updated_at = ?
             WHERE id = ?`,
            [
                params.invoice.status || 'EMITIDA',
                hashPreview,
                params.purpose,
                now,
                existing.id,
            ]
        );
    } else {
        db.run(
            `INSERT INTO agt_certification_documents (
                id, organization_id, invoice_id, sale_id, document_type, invoice_number,
                status, period_label, issue_date, total_amount, hash_preview, purpose,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                uuidv4(),
                params.organizationId,
                params.invoice.id,
                params.invoice.sale_id || null,
                params.invoice.document_type,
                params.invoice.invoice_number,
                params.invoice.status || 'EMITIDA',
                params.period,
                params.invoice.issue_date,
                params.invoice.total_amount,
                hashPreview,
                params.purpose,
                now,
                now,
            ]
        );
    }

    writeAuditLog({
        organizationId: params.organizationId,
        userId: params.userId,
        entityId: params.invoice.id,
        action: 'CREATE',
        values: {
            tag: AGT_SEED_NOTE_TAG,
            invoice_number: params.invoice.invoice_number,
            document_type: params.invoice.document_type,
            status: params.invoice.status,
            period: params.period,
            purpose: params.purpose,
            persisted_for_reprint: true,
        },
    });
}

function updateAgtRegistryStatus(invoiceId: string, status: string): void {
    ensureAgtRegistryTable();
    const now = new Date().toISOString();
    db.run(
        `UPDATE agt_certification_documents SET status = ?, updated_at = ? WHERE invoice_id = ?`,
        [status, now, invoiceId]
    );
}

/**
 * Lista documentos AGT persistidos na BD (para reimpressão / entrega à AGT).
 */
export function listAgtCertificationDocuments(
    organizationId?: string
): AgtCertificationDocumentRecord[] {
    ensureAgtRegistryTable();
    const { organizationId: fallbackOrg } = getAuthContext();
    const orgId = organizationId || fallbackOrg;

    return db.query<AgtCertificationDocumentRecord>(
        `SELECT * FROM agt_certification_documents
         WHERE organization_id = ?
         ORDER BY issue_date ASC, invoice_number ASC`,
        [orgId]
    );
}

/**
 * Sincroniza o registo AGT a partir das facturas já gravadas com a tag [AGT-CERT].
 * Útil quando as seeds já existiam antes da tabela de registo.
 */
export function backfillAgtRegistryFromInvoices(organizationId?: string): number {
    ensureAgtRegistryTable();
    const { organizationId: fallbackOrg, userId } = getAuthContext();
    const orgId = organizationId || fallbackOrg;
    const now = new Date().toISOString();

    const invoices = db.query<Invoice>(
        `SELECT * FROM invoices
         WHERE organization_id = ? AND notes LIKE ?
         ORDER BY issue_date ASC, sequence_number ASC`,
        [orgId, `%${AGT_SEED_NOTE_TAG}%`]
    );

    let synced = 0;
    for (const invoice of invoices) {
        const issue = new Date(invoice.issue_date);
        const today = new Date();
        const period: 'previous_month' | 'current_month' =
            issue.getFullYear() === today.getFullYear() && issue.getMonth() === today.getMonth()
                ? 'current_month'
                : 'previous_month';

        const existing = db.queryOne<{ id: string }>(
            `SELECT id FROM agt_certification_documents
             WHERE organization_id = ? AND invoice_id = ? LIMIT 1`,
            [orgId, invoice.id]
        );
        if (existing) {
            db.run(
                `UPDATE agt_certification_documents
                 SET status = ?, updated_at = ? WHERE id = ?`,
                [invoice.status, now, existing.id]
            );
            continue;
        }

        const hashPreview = invoice.hash
            ? `${invoice.hash.substring(0, 1)}${invoice.hash.substring(10, 11)}${invoice.hash.substring(20, 21)}${invoice.hash.substring(30, 31)}`
            : null;

        db.run(
            `INSERT INTO agt_certification_documents (
                id, organization_id, invoice_id, sale_id, document_type, invoice_number,
                status, period_label, issue_date, total_amount, hash_preview, purpose,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                uuidv4(),
                orgId,
                invoice.id,
                invoice.sale_id || null,
                invoice.document_type,
                invoice.invoice_number,
                invoice.status,
                period,
                invoice.issue_date,
                invoice.total_amount,
                hashPreview,
                `Registo AGT para reimpressão — ${invoice.invoice_number}`,
                now,
                now,
            ]
        );
        writeAuditLog({
            organizationId: orgId,
            userId,
            entityId: invoice.id,
            action: 'UPDATE',
            values: {
                tag: AGT_SEED_NOTE_TAG,
                action: 'backfill_registry',
                invoice_number: invoice.invoice_number,
                persisted_for_reprint: true,
            },
        });
        synced += 1;
    }

    db.save();
    return synced;
}

async function ensureMasterData(organizationId: string) {
    let category = (await CategoryRepository.findAll(organizationId)).find((c) =>
        c.name.includes('AGT')
    );
    if (!category) {
        category = await CategoryRepository.create({
            organization_id: organizationId,
            name: 'Produtos AGT Certificação',
            description: 'Catálogo mínimo para casos de teste AGT',
            is_active: true,
        });
    }

    const catalog: Array<Omit<Product, 'id' | 'created_at' | 'updated_at'>> = [
        {
            organization_id: organizationId,
            category_id: category.id,
            code: 'AGT-P001',
            barcode: '5609990000001',
            name: 'Água Mineral 1.5L',
            description: 'Produto de teste AGT — IVA normal 14%',
            unit_price: 150,
            cost_price: 80,
            tax_rate: 14,
            unit_type: 'UN',
            current_stock: 500,
            min_stock: 20,
            is_active: true,
        },
        {
            organization_id: organizationId,
            category_id: category.id,
            code: 'AGT-P002',
            barcode: '5609990000002',
            name: 'Arroz Branco 1Kg',
            description: 'Produto de teste AGT — venda a retalho',
            unit_price: 450,
            cost_price: 300,
            tax_rate: 14,
            unit_type: 'UN',
            current_stock: 400,
            min_stock: 30,
            is_active: true,
        },
        {
            organization_id: organizationId,
            category_id: category.id,
            code: 'AGT-S001',
            barcode: '5609990000003',
            name: 'Serviço de Consultoria Fiscal',
            description: 'Serviço de teste AGT — valor elevado com NIF',
            unit_price: 25000,
            cost_price: 10000,
            tax_rate: 14,
            unit_type: 'SERVICO',
            current_stock: 999,
            min_stock: 0,
            is_active: true,
        },
    ];

    const products: Product[] = [];
    for (const spec of catalog) {
        const existing = await ProductRepository.findByCode(spec.code, organizationId);
        if (existing) {
            products.push(existing);
        } else {
            products.push(await ProductRepository.create(spec));
        }
    }

    const customersSpec = [
        {
            organization_id: organizationId,
            name: 'Comércio Geral Kilamba, Lda',
            nif: '5417000000',
            email: 'compras@kilamba.ao',
            phone: '+244 923 000 001',
            address: 'Kilamba Kiaxi, Luanda',
            notes: `${AGT_SEED_NOTE_TAG} Cliente com NIF (obrigatório > 10.000 Kz)`,
            is_active: true,
        },
        {
            organization_id: organizationId,
            name: 'Consumidor Final',
            nif: '999999999',
            phone: '+244 900 111 222',
            address: 'Luanda',
            notes: `${AGT_SEED_NOTE_TAG} Consumidor final (FS)`,
            is_active: true,
        },
    ];

    const customers: CustomerRef[] = [];
    for (const spec of customersSpec) {
        const found = await CustomerRepository.findAll(organizationId, { search: spec.nif || spec.name });
        const match = found.find((c) => c.nif === spec.nif || c.name === spec.name);
        if (match) {
            customers.push({
                name: match.name,
                nif: match.nif,
                address: match.address,
                phone: match.phone,
                email: match.email,
            });
        } else {
            const created = await CustomerRepository.create(spec);
            customers.push({
                name: created.name,
                nif: created.nif,
                address: created.address,
                phone: created.phone,
                email: created.email,
            });
        }
    }

    return { products, customers, corporate: customers[0], consumer: customers[1] };
}

async function createSaleRecord(params: {
    organizationId: string;
    userId: string;
    saleDate: string;
    customer: CustomerRef;
    totals: ReturnType<typeof calcTotals>;
    paymentMethod: PaymentMethod;
    paymentStatus: PaymentStatus;
    items: LineItem[];
}): Promise<string> {
    const id = uuidv4();
    const now = new Date().toISOString();
    const year = new Date(params.saleDate).getFullYear();
    const count =
        db.queryOne<{ c: number }>(
            `SELECT COUNT(*) as c FROM sales WHERE organization_id = ?`,
            [params.organizationId]
        )?.c || 0;
    const saleNumber = `VND${year}/${String(count + 1).padStart(6, '0')}`;

    db.run(
        `INSERT INTO sales (
            id, organization_id, sale_number, user_id,
            customer_name, customer_nif, customer_phone, customer_email,
            subtotal, tax_amount, discount_amount, total_amount,
            payment_method, payment_status, sale_date, notes,
            is_synced, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
            id,
            params.organizationId,
            saleNumber,
            params.userId,
            params.customer.name,
            params.customer.nif || null,
            params.customer.phone || null,
            params.customer.email || null,
            params.totals.subtotal,
            params.totals.tax_amount,
            params.totals.discount_amount,
            params.totals.total_amount,
            params.paymentMethod,
            params.paymentStatus,
            params.saleDate,
            `${AGT_SEED_NOTE_TAG} Venda de certificação AGT — ${SOFTWARE_NAME}`,
            now,
            now,
        ]
    );

    for (const item of params.items) {
        if (!item.product_id) continue;
        const taxAmount =
            (item.unit_price * item.quantity - item.discount_amount) * (item.tax_rate / 100);
        const lineTotal =
            item.unit_price * item.quantity - item.discount_amount + taxAmount;
        db.run(
            `INSERT INTO sale_items (
                id, sale_id, product_id, product_name, product_code,
                quantity, unit_price, tax_rate, tax_amount, discount_amount, line_total, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                uuidv4(),
                id,
                item.product_id,
                item.product_name,
                item.product_code,
                item.quantity,
                item.unit_price,
                item.tax_rate,
                round2(taxAmount),
                item.discount_amount,
                round2(lineTotal),
                now,
            ]
        );
    }

    return id;
}

async function emitDocument(params: {
    organizationId: string;
    userId: string;
    documentType: DocumentType;
    issueDate: string;
    customer: CustomerRef;
    items: LineItem[];
    paymentMethod?: PaymentMethod;
    paymentStatus?: PaymentStatus;
    withSale?: boolean;
    sourceId?: string;
    notes: string;
    period: 'previous_month' | 'current_month';
    result: AgtSeedResult;
}): Promise<Invoice> {
    const totals = calcTotals(params.items);
    let saleId: string | undefined;

    if (params.withSale) {
        saleId = await createSaleRecord({
            organizationId: params.organizationId,
            userId: params.userId,
            saleDate: params.issueDate,
            customer: params.customer,
            totals,
            paymentMethod: params.paymentMethod || 'DINHEIRO',
            paymentStatus: params.paymentStatus || 'PAID',
            items: params.items,
        });
        params.result.summary.sales += 1;
    }

    const invoice = await InvoiceRepository.create(
        {
            organization_id: params.organizationId,
            sale_id: saleId,
            source_id: params.sourceId,
            document_type: params.documentType,
            is_fiscal: params.documentType !== 'FACTURA_PROFORMA',
            issue_date: params.issueDate,
            system_entry_date: params.issueDate,
            tax_date: params.issueDate.split('T')[0],
            customer_name: params.customer.name,
            customer_nif: params.customer.nif,
            customer_address: params.customer.address,
            customer_phone: params.customer.phone,
            customer_email: params.customer.email,
            subtotal: totals.subtotal,
            tax_amount: totals.tax_amount,
            discount_amount: totals.discount_amount,
            total_amount: totals.total_amount,
            status: 'EMITIDA',
            payment_method: params.paymentMethod,
            payment_status: params.paymentStatus || (params.documentType === 'FACTURA_PROFORMA' ? 'PENDING' : 'PAID'),
            notes: `${AGT_SEED_NOTE_TAG} ${params.notes} | Programa: ${SOFTWARE_NAME} | Validação: ${SOFTWARE_VALIDATION_NUMBER}`,
            user_id: params.userId,
        },
        params.items
    );

    registerAgtDocument({
        organizationId: params.organizationId,
        userId: params.userId,
        invoice,
        period: params.period,
        purpose: params.notes,
    });

    params.result.documents.push({
        id: invoice.id,
        type: params.documentType,
        number: invoice.invoice_number,
        status: invoice.status || 'EMITIDA',
        period: params.period,
        total: invoice.total_amount,
    });

    if (params.documentType === 'FACTURA_PROFORMA') {
        params.result.summary.proformas += 1;
    } else if (params.documentType === 'NOTA_CREDITO' || params.documentType === 'NOTA_DEBITO') {
        params.result.summary.rectificativos += 1;
        params.result.summary.emitidas += 1;
    } else {
        params.result.summary.emitidas += 1;
    }

    if (params.period === 'previous_month') params.result.summary.previousMonth += 1;
    else params.result.summary.currentMonth += 1;

    return invoice;
}

function linesFromProducts(
    products: Product[],
    picks: Array<{ code: string; qty: number; discount?: number }>
): LineItem[] {
    return picks.map((pick) => {
        const product = products.find((p) => p.code === pick.code);
        if (!product) throw new Error(`Produto seed em falta: ${pick.code}`);
        return {
            product_id: product.id,
            product_code: product.code,
            product_name: product.name,
            description: product.description,
            quantity: pick.qty,
            unit_price: product.unit_price,
            tax_rate: product.tax_rate,
            discount_amount: pick.discount || 0,
        };
    });
}

/**
 * Aplica seeds de certificação AGT (idempotente por organização).
 */
export async function runAgtCertificationSeed(force = false): Promise<AgtSeedResult> {
    const { organizationId, userId } = getAuthContext();
    ensureAgtRegistryTable();
    ensureOrganization(organizationId);
    ensureUser(organizationId, userId);

    const result: AgtSeedResult = {
        alreadyApplied: false,
        organizationId,
        documents: [],
        summary: {
            proformas: 0,
            emitidas: 0,
            anuladas: 0,
            rectificativos: 0,
            sales: 0,
            previousMonth: 0,
            currentMonth: 0,
        },
        registrySynced: false,
    };

    if (!force && seedAlreadyApplied(organizationId)) {
        const backfilled = backfillAgtRegistryFromInvoices(organizationId);
        const registry = listAgtCertificationDocuments(organizationId);
        result.alreadyApplied = true;
        result.registrySynced = backfilled > 0 || registry.length > 0;
        result.documents = registry.map((row) => ({
            id: row.invoice_id,
            type: row.document_type as DocumentType,
            number: row.invoice_number,
            status: row.status,
            period: row.period_label,
            total: row.total_amount,
            cancelled: row.status === 'ANULADA',
        }));
        result.summary.proformas = registry.filter((r) => r.document_type === 'FACTURA_PROFORMA').length;
        result.summary.anuladas = registry.filter((r) => r.status === 'ANULADA').length;
        result.summary.rectificativos = registry.filter((r) =>
            r.document_type === 'NOTA_CREDITO' || r.document_type === 'NOTA_DEBITO'
        ).length;
        result.summary.emitidas = registry.filter((r) => r.status === 'EMITIDA').length;
        result.summary.previousMonth = registry.filter((r) => r.period_label === 'previous_month').length;
        result.summary.currentMonth = registry.filter((r) => r.period_label === 'current_month').length;
        result.summary.sales = registry.filter((r) => !!r.sale_id).length;
        return result;
    }

    const { products, corporate, consumer } = await ensureMasterData(organizationId);
    const periods = periodBounds();

    // ——— MÊS PASSADO ———
    // 1) Proforma (não fiscal)
    await emitDocument({
        organizationId,
        userId,
        documentType: 'FACTURA_PROFORMA',
        issueDate: periods.previous.mid,
        customer: corporate,
        items: linesFromProducts(products, [{ code: 'AGT-S001', qty: 1 }]),
        notes: 'Proforma mês anterior — SEM VALOR FISCAL (orçamento)',
        period: 'previous_month',
        result,
    });

    // 2) Factura (FT) emitida + venda
    const ftPrev = await emitDocument({
        organizationId,
        userId,
        documentType: 'FACTURA',
        issueDate: periods.previous.mid,
        customer: corporate,
        items: linesFromProducts(products, [
            { code: 'AGT-P001', qty: 10 },
            { code: 'AGT-P002', qty: 5 },
        ]),
        paymentMethod: 'TRANSFERENCIA',
        paymentStatus: 'PENDING',
        withSale: true,
        notes: 'Factura (FT) emitida — mês anterior',
        period: 'previous_month',
        result,
    });

    // 3) Factura-Recibo (FR) emitida + venda
    await emitDocument({
        organizationId,
        userId,
        documentType: 'FACTURA_RECIBO',
        issueDate: periods.previous.late,
        customer: corporate,
        items: linesFromProducts(products, [{ code: 'AGT-P002', qty: 8 }]),
        paymentMethod: 'TPA',
        paymentStatus: 'PAID',
        withSale: true,
        notes: 'Factura-Recibo (FR) emitida — mês anterior',
        period: 'previous_month',
        result,
    });

    // 4) Factura Simplificada (FS) — consumidor final
    await emitDocument({
        organizationId,
        userId,
        documentType: 'FACTURA_SIMPLIFICADA',
        issueDate: periods.previous.late,
        customer: consumer,
        items: linesFromProducts(products, [{ code: 'AGT-P001', qty: 2 }]),
        paymentMethod: 'DINHEIRO',
        paymentStatus: 'PAID',
        withSale: true,
        notes: 'Factura Simplificada (FS) — consumidor final — mês anterior',
        period: 'previous_month',
        result,
    });

    // 5) FR a anular no mês anterior
    const frAnulPrev = await emitDocument({
        organizationId,
        userId,
        documentType: 'FACTURA_RECIBO',
        issueDate: periods.previous.mid,
        customer: corporate,
        items: linesFromProducts(products, [{ code: 'AGT-P001', qty: 4 }]),
        paymentMethod: 'DINHEIRO',
        paymentStatus: 'PAID',
        withSale: true,
        notes: 'Factura-Recibo emitida para anulação — mês anterior',
        period: 'previous_month',
        result,
    });
    await InvoiceRepository.cancel(
        frAnulPrev.id,
        'Anulação de teste AGT — erro de emissão (mês anterior)',
        userId,
        organizationId,
        periods.previous.cancel
    );
    updateAgtRegistryStatus(frAnulPrev.id, 'ANULADA');
    writeAuditLog({
        organizationId,
        userId,
        entityId: frAnulPrev.id,
        action: 'UPDATE',
        values: { tag: AGT_SEED_NOTE_TAG, status: 'ANULADA', period: 'previous_month' },
    });
    result.summary.anuladas += 1;
    result.summary.emitidas -= 1;
    const frAnulDoc = result.documents.find((d) => d.number === frAnulPrev.invoice_number);
    if (frAnulDoc) {
        frAnulDoc.status = 'ANULADA';
        frAnulDoc.cancelled = true;
    }

    // 6) FT a anular no mês anterior
    const ftAnulPrev = await emitDocument({
        organizationId,
        userId,
        documentType: 'FACTURA',
        issueDate: periods.previous.late,
        customer: corporate,
        items: linesFromProducts(products, [{ code: 'AGT-S001', qty: 1 }]),
        paymentMethod: 'TRANSFERENCIA',
        paymentStatus: 'PENDING',
        withSale: true,
        notes: 'Factura (FT) emitida para anulação — mês anterior',
        period: 'previous_month',
        result,
    });
    await InvoiceRepository.cancel(
        ftAnulPrev.id,
        'Anulação de teste AGT — operação não concretizada (mês anterior)',
        userId,
        organizationId,
        periods.previous.cancel
    );
    updateAgtRegistryStatus(ftAnulPrev.id, 'ANULADA');
    writeAuditLog({
        organizationId,
        userId,
        entityId: ftAnulPrev.id,
        action: 'UPDATE',
        values: { tag: AGT_SEED_NOTE_TAG, status: 'ANULADA', period: 'previous_month' },
    });
    result.summary.anuladas += 1;
    result.summary.emitidas -= 1;
    const ftAnulDoc = result.documents.find((d) => d.number === ftAnulPrev.invoice_number);
    if (ftAnulDoc) {
        ftAnulDoc.status = 'ANULADA';
        ftAnulDoc.cancelled = true;
    }

    // ——— MÊS CORRENTE ———
    // 7) Proforma corrente
    await emitDocument({
        organizationId,
        userId,
        documentType: 'FACTURA_PROFORMA',
        issueDate: periods.current.early,
        customer: corporate,
        items: linesFromProducts(products, [
            { code: 'AGT-P001', qty: 20 },
            { code: 'AGT-P002', qty: 10 },
        ]),
        notes: 'Proforma mês corrente — SEM VALOR FISCAL',
        period: 'current_month',
        result,
    });

    // 8) FT corrente
    const ftCurr = await emitDocument({
        organizationId,
        userId,
        documentType: 'FACTURA',
        issueDate: periods.current.early,
        customer: corporate,
        items: linesFromProducts(products, [{ code: 'AGT-S001', qty: 1 }]),
        paymentMethod: 'TRANSFERENCIA',
        paymentStatus: 'PENDING',
        withSale: true,
        notes: 'Factura (FT) emitida — mês corrente',
        period: 'current_month',
        result,
    });

    // 9) FR corrente
    await emitDocument({
        organizationId,
        userId,
        documentType: 'FACTURA_RECIBO',
        issueDate: periods.current.mid,
        customer: corporate,
        items: linesFromProducts(products, [
            { code: 'AGT-P001', qty: 6 },
            { code: 'AGT-P002', qty: 3 },
        ]),
        paymentMethod: 'MULTICAIXA',
        paymentStatus: 'PAID',
        withSale: true,
        notes: 'Factura-Recibo (FR) emitida — mês corrente',
        period: 'current_month',
        result,
    });

    // 10) FS corrente
    await emitDocument({
        organizationId,
        userId,
        documentType: 'FACTURA_SIMPLIFICADA',
        issueDate: periods.current.mid,
        customer: consumer,
        items: linesFromProducts(products, [{ code: 'AGT-P001', qty: 1 }]),
        paymentMethod: 'DINHEIRO',
        paymentStatus: 'PAID',
        withSale: true,
        notes: 'Factura Simplificada (FS) — mês corrente',
        period: 'current_month',
        result,
    });

    // 11) FR anulada no mês corrente
    const frAnulCurr = await emitDocument({
        organizationId,
        userId,
        documentType: 'FACTURA_RECIBO',
        issueDate: periods.current.early,
        customer: corporate,
        items: linesFromProducts(products, [{ code: 'AGT-P002', qty: 2 }]),
        paymentMethod: 'TPA',
        paymentStatus: 'PAID',
        withSale: true,
        notes: 'Factura-Recibo emitida para anulação — mês corrente',
        period: 'current_month',
        result,
    });
    await InvoiceRepository.cancel(
        frAnulCurr.id,
        'Anulação de teste AGT — duplicação de documento (mês corrente)',
        userId,
        organizationId,
        periods.current.cancel
    );
    updateAgtRegistryStatus(frAnulCurr.id, 'ANULADA');
    writeAuditLog({
        organizationId,
        userId,
        entityId: frAnulCurr.id,
        action: 'UPDATE',
        values: { tag: AGT_SEED_NOTE_TAG, status: 'ANULADA', period: 'current_month' },
    });
    result.summary.anuladas += 1;
    result.summary.emitidas -= 1;
    const frAnulCurrDoc = result.documents.find((d) => d.number === frAnulCurr.invoice_number);
    if (frAnulCurrDoc) {
        frAnulCurrDoc.status = 'ANULADA';
        frAnulCurrDoc.cancelled = true;
    }

    // 12) Nota de Crédito — rectifica FT do mês anterior (normativo: References)
    await emitDocument({
        organizationId,
        userId,
        documentType: 'NOTA_CREDITO',
        issueDate: periods.current.late,
        customer: corporate,
        items: linesFromProducts(products, [{ code: 'AGT-P001', qty: 2 }]),
        paymentMethod: 'TRANSFERENCIA',
        paymentStatus: 'PAID',
        sourceId: ftPrev.id,
        notes: `Nota de Crédito (NC) — rectifica ${ftPrev.invoice_number}`,
        period: 'current_month',
        result,
    });

    // 13) Nota de Débito — acresce FT do mês corrente
    await emitDocument({
        organizationId,
        userId,
        documentType: 'NOTA_DEBITO',
        issueDate: periods.current.late,
        customer: corporate,
        items: linesFromProducts(products, [{ code: 'AGT-P002', qty: 1 }]),
        paymentMethod: 'TRANSFERENCIA',
        paymentStatus: 'PENDING',
        sourceId: ftCurr.id,
        notes: `Nota de Débito (ND) — acresce ${ftCurr.invoice_number}`,
        period: 'current_month',
        result,
    });

    markSeedApplied(organizationId);
    result.registrySynced = true;
    db.save();

    return result;
}
