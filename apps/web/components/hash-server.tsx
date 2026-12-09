import { shortHash, txUrl } from "@/lib/format";

/** Static hash link for server components (no copy button). */
export function HashServer({ value }: { value: string }) {
  return (
    <a className="mono link" href={txUrl(value)} target="_blank" rel="noreferrer" title={value} aria-label={`Transaction ${value}, opens explorer`}>
      {shortHash(value)}
    </a>
  );
}
