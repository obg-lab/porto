// Spec 008: direct sign-in returns only to these internal paths and their subpaths.
const allowedPath = /^\/(?:admin|account)(?:\/[A-Za-z0-9_~-][A-Za-z0-9_.~-]*)*\/?$/;
// The query is data: printable ASCII without spaces, fragments, or backslashes.
const allowedQuery = /^[!"$-[\]-~]*$/;

/** The destination when it is allowed, unchanged. Anything else is rejected, not repaired. */
export function returnPath(value: unknown) {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  const mark = value.indexOf("?");
  const path = mark < 0 ? value : value.slice(0, mark);
  const query = mark < 0 ? "" : value.slice(mark + 1);
  // `$` alone would accept a final newline.
  return allowedPath.exec(path)?.[0] === path && allowedQuery.exec(query)?.[0] === query ? value : undefined;
}
