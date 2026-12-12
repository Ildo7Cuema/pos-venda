'use client';

import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { buildAgtConsultationUrl } from '@/lib/agt/invoiceQrCode';

interface InvoiceAgtQrCodeProps {
    /** URL já gravada em invoices.qr_code (preferencial) */
    qrCodeUrl?: string | null;
    issuerNif?: string | null;
    documentNo: string;
    sizeMm?: number;
}

/**
 * QR Code AGT para impressão / PDF — consulta no portal com NIF + nº documento.
 */
const InvoiceAgtQrCode: React.FC<InvoiceAgtQrCodeProps> = ({
    qrCodeUrl,
    issuerNif,
    documentNo,
    sizeMm = 28,
}) => {
    const [dataUrl, setDataUrl] = useState<string | null>(null);
    const [consultUrl, setConsultUrl] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;

        const run = async () => {
            try {
                let url = (qrCodeUrl || '').trim();
                if (!url.startsWith('http') && issuerNif) {
                    url = buildAgtConsultationUrl(issuerNif, documentNo);
                }
                if (!url.startsWith('http')) return;

                const png = await QRCode.toDataURL(url, {
                    errorCorrectionLevel: 'M',
                    type: 'image/png',
                    margin: 1,
                    width: 350,
                    color: { dark: '#000000', light: '#FFFFFF' },
                });

                if (!cancelled) {
                    setConsultUrl(url);
                    setDataUrl(png);
                }
            } catch (e) {
                console.error('[InvoiceAgtQrCode]', e);
            }
        };

        void run();
        return () => {
            cancelled = true;
        };
    }, [qrCodeUrl, issuerNif, documentNo]);

    if (!dataUrl) return null;

    return (
        <div style={{ textAlign: 'center', maxWidth: `${sizeMm + 4}mm` }}>
            <img
                src={dataUrl}
                alt="QR Code AGT — consulta de factura"
                width={Math.round(sizeMm * 3.78)}
                height={Math.round(sizeMm * 3.78)}
                style={{
                    width: `${sizeMm}mm`,
                    height: `${sizeMm}mm`,
                    display: 'block',
                    margin: '0 auto',
                }}
            />
            <p
                style={{
                    fontSize: '5.5pt',
                    color: '#6b7280',
                    margin: '1.5mm 0 0 0',
                    lineHeight: 1.2,
                }}
            >
                Consulte no portal AGT
            </p>
            {consultUrl && (
                <p
                    style={{
                        fontSize: '4.5pt',
                        color: '#9ca3af',
                        margin: '0.5mm 0 0 0',
                        wordBreak: 'break-all',
                        lineHeight: 1.2,
                        maxWidth: `${sizeMm + 8}mm`,
                    }}
                >
                    {consultUrl.replace(/^https?:\/\//, '')}
                </p>
            )}
        </div>
    );
};

export default InvoiceAgtQrCode;
