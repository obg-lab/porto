import type { Client } from "@libsql/client";

// The end of the last queued write for each local database file. Kept on the global object because Next can
// load this module more than once in a process, once for route handlers and once for Server Actions.
const shared = globalThis as { portoLocalWrites?: Map<string, Promise<void>> };
const queues = shared.portoLocalWrites ??= new Map<string, Promise<void>>();
const maxWait = 5000;

/** Waits for earlier writes to this file. Call the result when the write ends. */
async function turn(url: string) {
  const previous = queues.get(url);
  let release = () => {};
  const current = new Promise<void>((done) => { release = done; });
  queues.set(url, Promise.all([previous, current]).then(() => {}));
  let timer: NodeJS.Timeout | undefined;
  // A write that waits for its own open transaction must fail, as it does in SQLite, not hang.
  await Promise.race([previous, new Promise((done) => { timer = setTimeout(done, maxWait); })]);
  clearTimeout(timer);
  return release;
}

/**
 * SQLite allows one writer at a time and refuses a second one at once with SQLITE_BUSY. The driver then
 * leaves the refused statement open, which breaks the connection's next commit, so retrying does not help,
 * and its synchronous timeout blocks the thread that must finish the first write. Queue the writes of this
 * process instead. Reads do not wait. Only for local files: a remote server queues writes itself.
 */
export function queueLocalWrites(client: Client, url: string) {
  const { execute, batch, transaction } = client;

  client.execute = (async (...args: Parameters<Client["execute"]>) => {
    const [statement] = args as unknown as [string | { sql: string }];
    const sql = typeof statement === "string" ? statement : statement.sql;
    if (/^\s*(select|explain|pragma)\b/i.test(sql)) return execute.apply(client, args);
    const release = await turn(url);
    try {
      return await execute.apply(client, args);
    } finally {
      release();
    }
  }) as Client["execute"];

  client.batch = async (...args) => {
    const release = await turn(url);
    try {
      return await batch.apply(client, args);
    } finally {
      release();
    }
  };

  client.transaction = (async (...args: Parameters<Client["transaction"]>) => {
    const release = await turn(url);
    try {
      const held = await transaction.apply(client, args);
      for (const end of ["commit", "rollback"] as const) {
        const run = held[end].bind(held);
        held[end] = async () => {
          try {
            await run();
          } finally {
            release();
          }
        };
      }
      const close = held.close.bind(held);
      held.close = () => {
        close();
        release();
      };
      return held;
    } catch (error) {
      release();
      throw error;
    }
  }) as Client["transaction"];
}
