import { cn } from '../../lib/cn';

/**
 * 5 x 7 pixel letters for the "ONB" wordmark. This is a stand-in drawn in the same pixel style
 * as the Figma logo, which could not be exported (see design/tokens.md). To use the real artwork,
 * replace the contents of this component with an <img> of the exported SVG.
 */
const GLYPHS: Record<string, string[]> = {
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
};

const PIXEL = 4;
const GAP = 4; // between letters, in pixels of the artwork

export function Logo({ className }: { className?: string }) {
  const letters = [...'ONB'];
  const width = letters.length * 5 * PIXEL + (letters.length - 1) * GAP;
  const height = 7 * PIXEL;
  return (
    <svg
      role="img"
      aria-label="ONB"
      viewBox={`0 0 ${width} ${height}`}
      width={76}
      height={32}
      className={cn('text-ink', className)}
      fill="currentColor"
      shapeRendering="crispEdges"
    >
      {letters.flatMap((letter, index) =>
        GLYPHS[letter]!.flatMap((row, y) =>
          [...row].map((cell, x) =>
            cell === '#' ? (
              <rect
                key={`${index}-${x}-${y}`}
                x={index * (5 * PIXEL + GAP) + x * PIXEL}
                y={y * PIXEL}
                width={PIXEL}
                height={PIXEL}
              />
            ) : null,
          ),
        ),
      )}
    </svg>
  );
}
