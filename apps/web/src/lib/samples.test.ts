import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { leadsKindOf, parseLeads } from './parseLeads';

// Vitest runs from apps/web, so the samples are two folders up.
const sample = (name: string) =>
  readFileSync(resolve(process.cwd(), '../../samples', name), 'utf8');

/** The files in samples/ are what the README and the demo use, so their counts are part of the contract. */
describe('the sample lead files', () => {
  it('leads-20.csv has 20 addresses', () => {
    expect(parseLeads(sample('leads-20.csv'), leadsKindOf('leads-20.csv'))).toMatchObject({
      duplicates: 0,
      invalid: 0,
      valid: expect.any(Array),
    });
    expect(parseLeads(sample('leads-20.csv'), 'csv').valid).toHaveLength(20);
  });

  it('leads-1000.csv has 1,000 distinct addresses', () => {
    const result = parseLeads(sample('leads-1000.csv'), 'csv');
    expect(result.valid).toHaveLength(1000);
    expect(result.duplicates).toBe(0);
    expect(result.invalid).toBe(0);
  });

  it('leads-messy.txt has 7 good addresses, 2 repeats and 2 invalid ones', () => {
    expect(parseLeads(sample('leads-messy.txt'), 'txt')).toEqual({
      valid: [
        'ada@example.test',
        'grace@hopper.test',
        'alan@turing.test',
        'katherine.johnson@nasa.test',
        'dorothy@vaughan.test',
        'margaret.hamilton@mit.test',
        'tim@berners-lee.test',
      ],
      duplicates: 2,
      invalid: 2,
    });
  });
});
