import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { zipSync } from "fflate";

import { extractZip, ZipTooLargeError } from "../src/vendor/tarhely-cli/extract.ts";

describe("zip kibontás", () => {
  it("kis zipet kibont", () => {
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    const zip = Buffer.from(zipSync({ "a.txt": new TextEncoder().encode("szia") }));
    assert.deepEqual(extractZip(zip, dir), ["a.txt"]);
  });

  it("200 MB fölött ZipTooLargeError, és semmit nem ír ki", () => {
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    // erősen tömöríthető, 201 MB-os tartalom
    const zip = Buffer.from(zipSync({ "nagy.bin": new Uint8Array(201 * 1024 * 1024) }, { level: 9 }));
    assert.throws(() => extractZip(zip, dir), (error: unknown) => error instanceof ZipTooLargeError);
    assert.equal(existsSync(join(dir, "nagy.bin")), false);
  });
});
