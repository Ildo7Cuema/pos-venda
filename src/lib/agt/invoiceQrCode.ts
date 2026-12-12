/**
 * QR Code AGT — Facturação Electrónica
 *
 * Especificação oficial (Quiosque AGT):
 * https://quiosqueagt.minfin.gov.ao/doc-agt/doc-agt/2/qrcode.html
 *
 * URL:
 * https://quiosqueagt.minfin.gov.ao/facturacao-eletronica/consultar-fe?emissor={NIF}&document={NºDocumento}
 *
 * Após credenciamento, o portal valida se a factura está registada.
 * Até lá, o QR já fica impresso e pronto para consulta.
 */

import QRCode from 'qrcode';

/** Portal de consulta de facturas electrónicas (AGT / MinFin) */
export const AGT_INVOICE_CONSULT_BASE_URL =
    'https://quiosqueagt.minfin.gov.ao/facturacao-eletronica/consultar-fe';

/**
 * Constrói o URL de consulta directa no portal AGT.
 * Espaços no número do documento → %20 (conforme especificação AGT).
 */
export function buildAgtConsultationUrl(issuerNif: string, documentNo: string): string {
    const emissor = (issuerNif || '').trim();
    const document = (documentNo || '').trim();

    if (!emissor) {
        throw new Error('NIF do emitente em falta para gerar QR Code AGT');
    }
    if (!document) {
        throw new Error('Número do documento em falta para gerar QR Code AGT');
    }

    // AGT: espaços no documentNo → %20 (encodeURIComponent já faz isso)
    const query =
        `emissor=${encodeURIComponent(emissor)}` +
        `&document=${encodeURIComponent(document).replace(/\+/g, '%20')}`;

    return `${AGT_INVOICE_CONSULT_BASE_URL}?${query}`;
}

/**
 * Gera PNG do QR Code (Model 2, ECC M, UTF-8) como data URL.
 * Tamanho alvo ~350px conforme especificação AGT.
 */
export async function generateAgtInvoiceQrDataUrl(
    issuerNif: string,
    documentNo: string
): Promise<{ url: string; dataUrl: string }> {
    const url = buildAgtConsultationUrl(issuerNif, documentNo);

    const dataUrl = await QRCode.toDataURL(url, {
        errorCorrectionLevel: 'M',
        type: 'image/png',
        margin: 1,
        width: 350,
        color: {
            dark: '#000000',
            light: '#FFFFFF',
        },
    });

    return { url, dataUrl };
}

/**
 * Indica se o tipo de documento deve levar QR Code fiscal AGT.
 */
export function shouldIncludeAgtQrCode(documentType: string, isFiscal: boolean): boolean {
    if (!isFiscal) return false;
    // Proforma nunca; restantes fiscais (FT, FR, FS, NC, ND) sim
    return documentType !== 'FACTURA_PROFORMA';
}
