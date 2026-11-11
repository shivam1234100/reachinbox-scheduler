import { describe, expect, it } from 'vitest';
import { leadsKindOf, parseLeads } from './parseLeads';

describe('parseLeads (CSV)', () => {
  it('finds addresses in any column, whatever the header says', () => {
    const csv = 'name,email,company\nAda,ada@x.com,Analytical\nGrace,grace@y.org,Navy\n';
    expect(parseLeads(csv, 'csv')).toEqual({
      valid: ['ada@x.com', 'grace@y.org'],
      duplicates: 0,
      invalid: 0,
    });
  });

  it('ignores header cells and names: they are not addresses, so they are not "invalid" either', () => {
    expect(parseLeads('Email Address,Full Name\nada@x.com,Ada Lovelace', 'csv').invalid).toBe(0);
  });

  it('handles quoted cells that contain commas and several addresses in one cell', () => {
    const csv = '"Lovelace, Ada","ada@x.com; ada.l@x.com",ok\n';
    expect(parseLeads(csv, 'csv').valid).toEqual(['ada@x.com', 'ada.l@x.com']);
  });

  it('pulls the address out of "Name <address>"', () => {
    expect(parseLeads('"Ada Lovelace <ada@x.com>"', 'csv').valid).toEqual(['ada@x.com']);
  });

  it('trims, lowercases and dedupes, counting the repeats', () => {
    const csv = 'a@x.com\n  A@X.COM  \nb@x.com\na@x.com\n';
    expect(parseLeads(csv, 'csv')).toEqual({
      valid: ['a@x.com', 'b@x.com'],
      duplicates: 2,
      invalid: 0,
    });
  });

  it('counts things that look like an address but are not valid', () => {
    const result = parseLeads('good@x.com,bad@nodot,@nolocal.com,two@@x.com', 'csv');
    expect(result.valid).toEqual(['good@x.com']);
    expect(result.invalid).toBe(3);
  });

  it('keeps the order in which addresses first appear', () => {
    expect(parseLeads('c@x.com\na@x.com\nb@x.com', 'csv').valid).toEqual([
      'c@x.com',
      'a@x.com',
      'b@x.com',
    ]);
  });

  it('copes with Windows line endings, a BOM, blank lines and an empty file', () => {
    expect(parseLeads('﻿email\r\nada@x.com\r\n\r\ngrace@y.org\r\n', 'csv').valid).toEqual([
      'ada@x.com',
      'grace@y.org',
    ]);
    expect(parseLeads('', 'csv')).toEqual({ valid: [], duplicates: 0, invalid: 0 });
  });
});

describe('parseLeads (text)', () => {
  it('splits on new lines, commas and semicolons', () => {
    const text = 'a@x.com\nb@x.com, c@x.com;d@x.com\r\n\r\ne@x.com';
    expect(parseLeads(text, 'txt').valid).toEqual([
      'a@x.com',
      'b@x.com',
      'c@x.com',
      'd@x.com',
      'e@x.com',
    ]);
  });

  it('finds addresses inside sentences and drops trailing punctuation', () => {
    expect(parseLeads('Please write to ada@x.com. Also (grace@y.org).', 'txt').valid).toEqual([
      'ada@x.com',
      'grace@y.org',
    ]);
  });

  it('is the default kind', () => {
    expect(parseLeads('a@x.com b@x.com').valid).toEqual(['a@x.com', 'b@x.com']);
  });

  it('copes with a big list quickly', () => {
    const text = Array.from({ length: 20_000 }, (_, i) => `lead${i}@example.com`).join('\n');
    const started = performance.now();
    expect(parseLeads(text, 'txt').valid).toHaveLength(20_000);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('leadsKindOf', () => {
  it('uses CSV parsing for .csv files in any case, and plain parsing otherwise', () => {
    expect(leadsKindOf('leads.csv')).toBe('csv');
    expect(leadsKindOf('LEADS.CSV')).toBe('csv');
    expect(leadsKindOf('leads.txt')).toBe('txt');
    expect(leadsKindOf('leads')).toBe('txt');
  });
});
