export const mcpScope = "mcp:tools";
export type McpOAuth = { resource: string; accountIds: readonly string[] };

export function validMcpResource(value: string) {
  try {
    const url = new URL(value);
    return url.href === value && !url.username && !url.password && !url.search && !url.hash
      && !value.includes("?") && !value.includes("#")
      && (url.protocol === "https:" || (process.env.NODE_ENV !== "production"
        && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)));
  } catch {
    return false;
  }
}
