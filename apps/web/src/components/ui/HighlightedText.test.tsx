import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HighlightedText, parseHighlight } from './HighlightedText';

describe('parseHighlight', () => {
  it('splits matched and unmatched text', () => {
    expect(parseHighlight('<mark>alice</mark>@acme.test')).toEqual([
      { text: 'alice', match: true },
      { text: '@acme.test', match: false },
    ]);
  });

  it('undoes the HTML escaping Elasticsearch applies', () => {
    expect(
      parseHighlight('a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39; &#x2F; <mark>e</mark>'),
    ).toEqual([
      { text: 'a <b> & "c" \'d\' / ', match: false },
      { text: 'e', match: true },
    ]);
  });

  it('handles several matches and text with no match at all', () => {
    expect(parseHighlight('x <mark>a</mark> y <mark>b</mark>').map((p) => p.match)).toEqual([
      false,
      true,
      false,
      true,
    ]);
    expect(parseHighlight('plain')).toEqual([{ text: 'plain', match: false }]);
    expect(parseHighlight('')).toEqual([]);
  });

  it('leaves an unknown entity as it was', () => {
    expect(parseHighlight('&nope;')).toEqual([{ text: '&nope;', match: false }]);
  });
});

describe('<HighlightedText>', () => {
  it('renders matches as <mark> and everything else as text', () => {
    render(<HighlightedText highlight="Hello <mark>there</mark>" fallback="ignored" />);
    expect(screen.getByText('there').tagName).toBe('MARK');
  });

  it('never turns email content into markup, even if the escaped text looks like a tag', () => {
    const { container } = render(
      <HighlightedText
        highlight="&lt;img src=x onerror=alert(1)&gt; <mark>hi</mark>"
        fallback=""
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('<img src=x onerror=alert(1)> hi');
  });

  it('shows the fallback when there is no highlight', () => {
    render(<HighlightedText fallback="plain subject" />);
    expect(screen.getByText('plain subject')).toBeInTheDocument();
  });
});
