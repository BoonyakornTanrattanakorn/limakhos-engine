/** Share links carry the position as `?fen=...` and open it on the analysis board. */

const FEN_RE = /^[WB]:[WB](?:K?\d{1,2}(?:,K?\d{1,2})*)?(?::[WB](?:K?\d{1,2}(?:,K?\d{1,2})*)?)?$/i;

/** Cheap syntactic check; the engine does the real validation when the FEN is loaded. */
export function looksLikeFen(raw: string): boolean {
  return FEN_RE.test(raw.trim());
}

/** Build a link to the analysis board at `fen`, keeping `base` (origin + path) as is. */
export function buildShareUrl(base: string, fen: string): string {
  const url = new URL(base);
  url.search = "";
  url.hash = "";
  url.searchParams.set("mode", "analysis");
  url.searchParams.set("fen", fen);
  return url.toString();
}

/** Read a valid FEN out of a query string, or `null`. */
export function parseShareFen(search: string): string | null {
  const raw = new URLSearchParams(search).get("fen")?.trim();
  return raw && looksLikeFen(raw) ? raw : null;
}
