import { expect, it } from '@jest/globals';
import type { Block } from '@aws-sdk/client-textract';
import { reconstructTextractLines } from './textractLines';
const line = (Text: string, Top: number, Left: number, Page = 1): Block => ({
  BlockType: 'LINE', Text, Page, Geometry: { BoundingBox: { Top, Left, Height: 0.01, Width: 0.1 } },
});
it('reconstructs VAT columns in row order even when provider returns column order', () => {
  expect(reconstructTextractLines([
    line('10', .2, .1), line('20', .22, .1),
    line('10,00', .2, .4), line('800,00', .22, .4),
    line('0,91', .201, .7), line('133,33', .221, .7),
    line('TOPKDV', .25, .1), line('134,24', .25, .7),
    line('TOPLAM', .27, .1), line('810,00', .27, .7),
  ])).toEqual(['10 | 10,00 | 0,91', '20 | 800,00 | 133,33', 'TOPKDV | 134,24', 'TOPLAM | 810,00']);
});
it('does not merge different pages or adjacent rows', () => {
  expect(reconstructTextractLines([line('A', .1, .1), line('B', .12, .1), line('C', .1, .5, 2)]))
    .toEqual(['A', 'B', 'C']);
});
it('keeps provider order when geometry is missing', () => {
  expect(reconstructTextractLines([{ BlockType: 'LINE', Text: 'TOPLAM' }, { BlockType: 'LINE', Text: '810,00' }]))
    .toEqual(['TOPLAM', '810,00']);
});
