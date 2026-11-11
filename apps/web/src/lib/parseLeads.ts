import { normaliseRecipients } from '@reachinbox/shared';
import Papa from 'papaparse';

export interface ParsedLeads {
  /** Trimmed, lowercased, deduplicated, valid addresses, in the order they first appear. */
  valid: string[];
  /** Repeats that were dropped. */
  duplicates: number;
  /** Tokens that look like an email address (they contain "@") but are not valid. */
  invalid: number;
}

/**
 * Anything shaped like `something@something`, so "Ada <ada@x.com>" gives "ada@x.com". The part before
 * the @ may be empty, so "@nolocal.com" is found, and then counted as invalid.
 */
const EMAIL_LIKE = /[^\s<>()[\]"'`,;:]*@[^\s<>()[\]"'`,;:]+/g;

const TRAILING_PUNCTUATION = /[.\-_]+$/;

function* cellsOf(text: string, kind: 'csv' | 'txt'): Generator<string> {
  if (kind === 'csv') {
    // papaparse copes with quoted cells that contain commas or line breaks.
    const { data } = Papa.parse<string[]>(text, { skipEmptyLines: true });
    for (const row of data) for (const cell of row) yield String(cell ?? '');
    return;
  }
  // A plain list: one address per line, or separated by commas or semicolons.
  yield* text.split(/[\n\r,;]+/);
}

/**
 * Finds every email address in a CSV or text file, whatever the header or columns are. Names,
 * header cells and other words are ignored (they have no "@"), so they never count as invalid.
 */
export function parseLeads(text: string, kind: 'csv' | 'txt' = 'txt'): ParsedLeads {
  const candidates: string[] = [];
  for (const cell of cellsOf(text, kind)) {
    for (const match of cell.match(EMAIL_LIKE) ?? []) {
      candidates.push(match.replace(TRAILING_PUNCTUATION, ''));
    }
  }
  const { valid, duplicates, invalid } = normaliseRecipients(candidates);
  return { valid, duplicates, invalid: invalid.length };
}

/** Picks CSV parsing for `.csv` files and plain splitting for everything else (`.txt`). */
export const leadsKindOf = (fileName: string): 'csv' | 'txt' =>
  fileName.toLowerCase().endsWith('.csv') ? 'csv' : 'txt';
