import { describe, expect, it } from 'vitest';
import { reconstructPartialItems } from '../src/domain/ocrPartialReview';
import type { PositionedLine, PositionedWord } from '../src/domain/ocrLayout';

// Expected BEFORE execution: a subsequent table with a different, unrecognized header
// must not inherit the earlier table's column semantics. Evidence may remain raw.
const word = (text: string, x0: number, x1: number, y: number): PositionedWord => ({ text, x0, x1, y0: y - 8, y1: y + 8 });
const line = (text: string, y: number, boxes: PositionedWord[]): PositionedLine => ({ text, y, h: 16, x0: 0, x1: 245, source: 'original', kind: 'engine', wordBoxes: boxes });
const samples = [
  line('Description Qty Price', 20, [word('Description',0,80,20), word('Qty',110,135,20), word('Price',200,245,20)]),
  line('Bolt 2 3.00', 60, [word('Bolt',0,40,60), word('2',110,125,60), word('3.00',200,245,60)]),
  line('Service Hours Rate', 120, [word('Service',0,65,120), word('Hours',110,145,120), word('Rate',200,230,120)]),
  line('Repair 5 50.00', 160, [word('Repair',0,50,160), word('5',110,125,160), word('50.00',200,245,160)]),
];
describe('independent vertical table boundary', () => {
  it('does not turn the next table header and service row into invoice-item proposals', () => {
    const result = reconstructPartialItems(samples);
    expect(result.map(x => x.description.values)).toEqual([['Bolt']]);
  });
});
