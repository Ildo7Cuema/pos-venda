import forge from 'node-forge';
import { Invoice } from '@/types';

/**
 * Interface for Signing Keys
 */
export interface SigningKeys {
    privateKey: string;
    publicKey: string;
    keyVersion: string;
}

/**
 * Assinatura fiscal AGT (Decreto Presidencial 312/18 / DE 74/19)
 * Usa RSA-SHA1 com node-forge — Web Crypto rejeita SHA-1 em vários browsers.
 *
 * Formato a assinar: Date;SystemEntryDate;InvoiceNo;GrossTotal;PreviousHash
 */
export class InvoiceSigner {
    private static formatPayload(invoice: Invoice, previousHash: string = ''): string {
        const issueRaw = invoice.issue_date;
        const entryRaw = invoice.system_entry_date || invoice.issue_date;

        const issueDate = new Date(issueRaw);
        const entryDate = new Date(entryRaw);

        if (Number.isNaN(issueDate.getTime())) {
            throw new Error(`Data de emissão inválida: ${issueRaw}`);
        }
        if (Number.isNaN(entryDate.getTime())) {
            throw new Error(`SystemEntryDate inválida: ${entryRaw}`);
        }
        if (typeof invoice.total_amount !== 'number' || Number.isNaN(invoice.total_amount)) {
            throw new Error(`Total do documento inválido: ${invoice.total_amount}`);
        }
        if (!invoice.invoice_number) {
            throw new Error('Número de factura em falta para assinatura');
        }

        const invoiceDate = issueDate.toISOString().split('T')[0];
        // SAF-T: YYYY-MM-DDThh:mm:ss (sem milissegundos / Z)
        const systemEntryDate = entryDate.toISOString().replace(/\.\d{3}Z$/, '');
        const grossTotal = invoice.total_amount.toFixed(2);

        return `${invoiceDate};${systemEntryDate};${invoice.invoice_number};${grossTotal};${previousHash || ''}`;
    }

    private static normalizePem(pem: string): string {
        if (!pem || typeof pem !== 'string') {
            throw new Error('Chave privada em falta ou inválida');
        }
        // Aceitar PEM colado com "\n" literais vindos de env
        let normalized = pem.trim().replace(/\\n/g, '\n').replace(/\r\n/g, '\n');
        if (!normalized.includes('BEGIN') || !normalized.includes('PRIVATE KEY')) {
            throw new Error('Chave privada não está em formato PEM PKCS#8');
        }
        return normalized;
    }

    /**
     * Gera a assinatura RSA-SHA1 (Base64) do documento.
     */
    static async generateHash(
        invoice: Invoice,
        previousHash: string = '',
        privateKeyPem: string
    ): Promise<string> {
        try {
            const dataToSign = this.formatPayload(invoice, previousHash);
            const pem = this.normalizePem(privateKeyPem);
            const privateKey = forge.pki.privateKeyFromPem(pem);
            const md = forge.md.sha1.create();
            md.update(dataToSign, 'utf8');
            const signature = privateKey.sign(md);
            return forge.util.encode64(signature);
        } catch (error) {
            console.error('Error generating hash:', error);
            throw new Error(`Failed to generate invoice hash: ${(error as Error).message}`);
        }
    }

    /**
     * Verifica a assinatura com a chave pública PEM (SPKI).
     */
    static async verifyHash(
        invoice: Invoice,
        previousHash: string = '',
        signatureB64: string,
        publicKeyPem: string
    ): Promise<boolean> {
        try {
            const dataVerifiable = this.formatPayload(invoice, previousHash);
            const publicKey = forge.pki.publicKeyFromPem(publicKeyPem.trim().replace(/\\n/g, '\n'));
            const md = forge.md.sha1.create();
            md.update(dataVerifiable, 'utf8');
            const signature = forge.util.decode64(signatureB64);
            return publicKey.verify(md.digest().bytes(), signature);
        } catch (error) {
            console.error('Error verifying hash:', error);
            return false;
        }
    }
}
