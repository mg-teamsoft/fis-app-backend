import { expect, it, jest } from '@jest/globals';
import { validateReceiptWithRules } from './rulesValidator';
it('reports rule checks without logging receipt content or rule values', () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const result = validateReceiptWithRules({ businessName: 'PRIVATE_BUSINESS', receiptNumber: 'PRIVATE_RECEIPT',
      totalAmount: 12345, transactionType: { type: 'PRIVATE_CATEGORY', kdvRate: 20 } } as any, { MAX_AMOUNT_LIMIT: 9999 });
    expect(result.ok).toBe(false);
    const output = JSON.stringify(log.mock.calls);
    for (const privateValue of ['PRIVATE_BUSINESS', 'PRIVATE_RECEIPT', 'PRIVATE_CATEGORY', '12345', '9999'])
      expect(output).not.toContain(privateValue);
    expect(output).toContain('receipt.rule_checked');
  } finally { log.mockRestore(); }
});
