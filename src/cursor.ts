// Opaque page cursors. The Buffer of the Azion runtime can write base64url but not read it, so decode the
// same text as plain base64.
export const encodeCursor = (values: unknown[]) => Buffer.from(JSON.stringify(values)).toString("base64url");

/** Throws if the text is not JSON; the caller validates the values. */
export const decodeCursor = (cursor: string): unknown =>
  JSON.parse(Buffer.from(cursor.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString());
