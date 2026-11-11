import { Fragment } from 'react';

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Undoes the HTML escaping Elasticsearch applies (`&lt;`, `&#39;`, `&#x2F;` and so on). */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      return String.fromCodePoint(parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith('#')) return String.fromCodePoint(parseInt(entity.slice(1), 10));
    return NAMED[entity.toLowerCase()] ?? whole;
  });
}

export interface HighlightPart {
  text: string;
  match: boolean;
}

/**
 * Turns the API's highlight string (escaped text with matches wrapped in `<mark>`) into parts.
 * The result is rendered as React text nodes, never as HTML, so nothing in an email can inject markup.
 */
export function parseHighlight(html: string): HighlightPart[] {
  const parts: HighlightPart[] = [];
  const pattern = /<mark>(.*?)<\/mark>/gs;
  let last = 0;
  for (const found of html.matchAll(pattern)) {
    const start = found.index ?? 0;
    if (start > last) parts.push({ text: decodeEntities(html.slice(last, start)), match: false });
    parts.push({ text: decodeEntities(found[1] ?? ''), match: true });
    last = start + found[0].length;
  }
  if (last < html.length) parts.push({ text: decodeEntities(html.slice(last)), match: false });
  return parts;
}

interface HighlightedTextProps {
  /** The highlight string from the search API, or undefined to show `fallback`. */
  highlight?: string;
  fallback: string;
}

export function HighlightedText({ highlight, fallback }: HighlightedTextProps) {
  if (!highlight) return <>{fallback}</>;
  return (
    <>
      {parseHighlight(highlight).map((part, index) => (
        <Fragment key={index}>{part.match ? <mark>{part.text}</mark> : part.text}</Fragment>
      ))}
    </>
  );
}
