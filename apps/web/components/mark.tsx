/** Wordmark glyph: a cue bar split into segments, the last one paid. */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" aria-hidden="true">
      <rect x="1" y="7" width="6" height="8" rx="1.5" fill="#fafafa" />
      <rect x="8.5" y="7" width="6" height="8" rx="1.5" fill="none" stroke="#fafafa" strokeWidth="1.5" />
      <rect x="16" y="7" width="5" height="8" rx="1.5" fill="#F08A52" />
    </svg>
  );
}
