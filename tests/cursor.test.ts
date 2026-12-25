import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { decodeCursor, encodeCursor } from "../src/cursor";

test("cursors survive a round trip, including the characters base64url replaces", () => {
  for (const values of [["ana@example.test", "id"], ["ção ~~~???>>>", "ÿþ"], [1_766_500_000_000, "a_b-c"]]) {
    const cursor = encodeCursor(values);
    assert.match(cursor, /^[\w-]+$/);
    assert.deepEqual(decodeCursor(cursor), values);
  }
  assert.throws(() => decodeCursor("not a cursor"));
});

// Seen on `azion dev`: Buffer.from(text, "base64url") throws "Unknown encoding".
test("no source file reads base64url with Buffer", async () => {
  for (const file of await readdir("src", { recursive: true })) {
    if (!/\.tsx?$/.test(file)) continue;
    assert.doesNotMatch(await readFile(`src/${file}`, "utf8"), /,\s*["']base64url["']\s*\)/, file);
  }
});
