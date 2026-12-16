import { ReceiptData } from '../types/receiptTypes';

export function documentDisposition(receipt?: ReceiptData | null) {
  const documentType = receipt?.documentType ?? 'unknown';
  const discarded = documentType === 'information_slip';
  return {
    documentType,
    discarded,
    discardReason: discarded ? 'INFORMATION_SLIP' : null,
    discardMessage: discarded ? 'Bilgi fişi. Dijital e-Fatura/e-Arşiv belgesini kullanın.' : null,
  };
}
