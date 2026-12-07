/**
 * @typedef {import("../../types/swole.d.ts").BundleFile} BundleFile
 * @typedef {import("../../types/swole.d.ts").Bundle} Bundle
 */

export const BUNDLE_VERSION = 1;
export const MAX_BUNDLE_BYTES = 10 * 1024 * 1024;
export const MAX_BUNDLE_FILES = 10000;

const encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

/**
 * Returns the UTF-8 byte length of a string.
 *
 * @param {string} s Input string.
 * @returns {number} UTF-8 byte length.
 */
function utf8Bytes(s) {
  if (encoder) return encoder.encode(s).byteLength;
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
        continue;
      }
      bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Validates a bundle-relative data/ path.
 *
 * @param {unknown} p Candidate path.
 * @returns {string | null} Error message or null when valid.
 */
export function validateBundlePath(p) {
  if (typeof p !== "string" || !p) return "path must be a non-empty string";
  if (p.startsWith("/") || p.endsWith("/"))
    return "path must be relative without leading or trailing slash";
  if (p.includes("\\") || /^[A-Za-z]:/.test(p))
    return "path must use forward slashes only";
  for (let i = 0; i < p.length; i++) {
    const c = p.charCodeAt(i);
    if (c < 32 || c === 127) return "path contains control characters";
  }
  const segs = p.split("/");
  for (const seg of segs) {
    if (!seg || seg === "." || seg === ".." || seg.startsWith("."))
      return `invalid path segment: ${seg || "(empty)"}`;
  }
  if (!p.endsWith(".txt")) return "bundle file path must end with .txt";
  return null;
}

/**
 * Validates an array of bundle file entries and preserves verbatim text.
 *
 * @param {unknown} files Candidate file list.
 * @returns {BundleFile[]} Validated file list.
 */
export function assertBundleFiles(files) {
  if (!Array.isArray(files)) throw new Error("bundle files must be an array");
  if (files.length > MAX_BUNDLE_FILES)
    throw new Error(`bundle exceeds maximum file count (${MAX_BUNDLE_FILES})`);

  const seen = new Set();
  const dirs = new Set();
  let totalBytes = 0;
  /** @type {BundleFile[]} */
  const out = [];

  for (const entry of files) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new Error("bundle file entry must be an object");
    const filePath = /** @type {any} */ (entry).path;
    const text = /** @type {any} */ (entry).text;
    const err = validateBundlePath(filePath);
    if (err)
      throw new Error(`invalid bundle path (${String(filePath)}): ${err}`);
    if (typeof text !== "string")
      throw new Error(`bundle file text must be a string for ${filePath}`);
    if (seen.has(filePath))
      throw new Error(`duplicate bundle path: ${filePath}`);
    seen.add(filePath);

    const parts = filePath.split("/");
    for (let i = 1; i < parts.length; i++)
      dirs.add(parts.slice(0, i).join("/"));

    totalBytes += utf8Bytes(text);
    if (totalBytes > MAX_BUNDLE_BYTES)
      throw new Error(
        `bundle exceeds maximum size (${MAX_BUNDLE_BYTES} bytes)`,
      );
    out.push({ path: filePath, text });
  }

  for (const p of seen) {
    if (dirs.has(p)) throw new Error(`bundle path collision: ${p}`);
  }
  return out;
}

/**
 * Builds a deterministic, sorted version 1 backup bundle.
 *
 * @param {BundleFile[]} files Files relative to data/.
 * @param {Date} [now] Export timestamp reference.
 * @returns {Bundle} Validated bundle object.
 */
export function formatBundle(files, now = new Date()) {
  const clean = assertBundleFiles(files);
  clean.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    version: BUNDLE_VERSION,
    exportedAt: new Date(now).toISOString(),
    files: clean,
  };
}

/**
 * Strictly parses and validates a JSON string or bundle object.
 *
 * @param {unknown} input Raw JSON string or parsed bundle candidate.
 * @returns {Bundle} Validated bundle.
 */
export function parseBundle(input) {
  let obj = input;
  if (typeof input === "string") {
    if (utf8Bytes(input) > MAX_BUNDLE_BYTES)
      throw new Error(
        `bundle exceeds maximum size (${MAX_BUNDLE_BYTES} bytes)`,
      );
    try {
      obj = JSON.parse(input);
    } catch (e) {
      throw new Error(
        `invalid bundle JSON: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj))
    throw new Error("bundle must be an object");

  const candidate = /** @type {any} */ (obj);
  if (candidate.version !== BUNDLE_VERSION)
    throw new Error(`unsupported bundle version: ${String(candidate.version)}`);
  if (
    typeof candidate.exportedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T/.test(candidate.exportedAt) ||
    Number.isNaN(Date.parse(candidate.exportedAt))
  ) {
    throw new Error("invalid bundle exportedAt timestamp");
  }
  return {
    version: BUNDLE_VERSION,
    exportedAt: candidate.exportedAt,
    files: assertBundleFiles(candidate.files),
  };
}
