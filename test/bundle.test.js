import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUNDLE_VERSION,
  MAX_BUNDLE_BYTES,
  MAX_BUNDLE_FILES,
  validateBundlePath,
  assertBundleFiles,
  formatBundle,
  parseBundle,
} from "../src/core/bundle.js";

const validTime = "2026-11-26T12:00:00.000Z";

test("validateBundlePath accepts relative .txt paths under data/", () => {
  for (const p of [
    "routine.txt",
    "session.txt",
    "log/26/48/1234567890.txt",
    "log/26/48/1234567891.txt",
  ]) {
    assert.equal(validateBundlePath(p), null, p);
  }
});

test("validateBundlePath rejects traversal, absolute, dotfiles, non-.txt and control chars", () => {
  for (const bad of [
    "",
    "/etc/passwd",
    "/routine.txt",
    "routine.txt/",
    "../secret.txt",
    "log/../../secret.txt",
    "..",
    ".",
    "./routine.txt",
    ".gitignore",
    ".git/config",
    "log/.hidden.txt",
    "log//a.txt",
    "log\\..\\x.txt",
    "C:routine.txt",
    "C:/routine.txt",
    "a\x00b.txt",
    "a\nb.txt",
    "telemetry.jsonl",
    "log/telemetry.jsonl",
    "notes.md",
  ]) {
    assert.notEqual(
      validateBundlePath(bad),
      null,
      `expected rejection: ${bad}`,
    );
  }
  assert.notEqual(validateBundlePath(/** @type {any} */ (123)), null);
});

test("formatBundle sorts files lexicographically and preserves verbatim text", () => {
  const b = formatBundle(
    [
      { path: "session.txt", text: "DAY: MONDAY\r\n# keep comment\r\n" },
      { path: "log/26/48/2.txt", text: "b" },
      { path: "routine.txt", text: "MONDAY\nDeadlift / 2x4+\n" },
      { path: "log/26/48/1.txt", text: "a" },
    ],
    new Date(validTime),
  );
  assert.equal(b.version, BUNDLE_VERSION);
  assert.equal(b.exportedAt, validTime);
  assert.deepEqual(
    b.files.map((f) => f.path),
    ["log/26/48/1.txt", "log/26/48/2.txt", "routine.txt", "session.txt"],
  );
  assert.equal(b.files[3].text, "DAY: MONDAY\r\n# keep comment\r\n");
});

test("parseBundle validates JSON, version, timestamp, shape and bounds", () => {
  const ok = parseBundle(
    JSON.stringify({
      version: 1,
      exportedAt: validTime,
      files: [{ path: "routine.txt", text: "MONDAY\nSquat / 3x5\n" }],
    }),
  );
  assert.equal(ok.version, 1);
  assert.equal(ok.files.length, 1);

  assert.throws(() => parseBundle("{not-json"), /invalid bundle JSON/);
  assert.throws(() => parseBundle("[]"), /bundle must be an object/);
  assert.throws(() => parseBundle(null), /bundle must be an object/);
  assert.throws(
    () => parseBundle({ version: 2, exportedAt: validTime, files: [] }),
    /unsupported bundle version/,
  );
  assert.throws(
    () => parseBundle({ exportedAt: validTime, files: [] }),
    /unsupported bundle version/,
  );
  assert.throws(
    () => parseBundle({ version: 1, exportedAt: "yesterday", files: [] }),
    /exportedAt/,
  );
  assert.throws(
    () => parseBundle({ version: 1, exportedAt: validTime, files: {} }),
    /must be an array/,
  );
  assert.throws(
    () =>
      parseBundle({
        version: 1,
        exportedAt: validTime,
        files: [{ path: "routine.txt", text: 42 }],
      }),
    /must be a string/,
  );
  assert.throws(
    () =>
      parseBundle({
        version: 1,
        exportedAt: validTime,
        files: [null],
      }),
    /must be an object/,
  );
});

test("assertBundleFiles rejects duplicates, path collisions, file count and byte limits", () => {
  assert.throws(
    () =>
      assertBundleFiles([
        { path: "routine.txt", text: "a" },
        { path: "routine.txt", text: "b" },
      ]),
    /duplicate bundle path/,
  );
  assert.throws(
    () =>
      assertBundleFiles([
        { path: "log/a.txt", text: "a" },
        { path: "log/a.txt/b.txt", text: "b" },
      ]),
    /path collision/,
  );
  assert.throws(
    () =>
      assertBundleFiles([
        { path: "routine.txt", text: "x".repeat(MAX_BUNDLE_BYTES + 1) },
      ]),
    /maximum size/,
  );
  assert.throws(
    () => parseBundle("x".repeat(MAX_BUNDLE_BYTES + 1)),
    /maximum size/,
  );
  // Multi-byte UTF-8 text exceeding MAX_BUNDLE_BYTES even though UTF-16 length is below limit.
  assert.throws(
    () =>
      assertBundleFiles([
        {
          path: "routine.txt",
          text: "€".repeat(Math.floor(MAX_BUNDLE_BYTES / 3) + 1),
        },
      ]),
    /maximum size/,
  );
  const tooMany = Array.from({ length: MAX_BUNDLE_FILES + 1 }, (_, i) => ({
    path: `log/${i}.txt`,
    text: "",
  }));
  assert.throws(() => assertBundleFiles(tooMany), /maximum file count/);
});
