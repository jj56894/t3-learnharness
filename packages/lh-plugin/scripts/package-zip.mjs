import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as zlib from "node:zlib";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultPackageRoot = path.resolve(scriptDir, "..");

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;

const UTF8_FILENAME_FLAG = 0x0800;
const VERSION_NEEDED = 20;
const VERSION_MADE_BY = (3 << 8) | 20;
const EXTERNAL_ATTRS = (0o100644 << 16) >>> 0;
const DOS_MOD_TIME = 0;
const DOS_MOD_DATE = 0x0021; // 1980-01-01

const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_ENTRIES = 768;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 0x1000000;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 0x3000000;
const MAX_MANIFEST_BYTES = 32768;
const MAX_ENTRY_NAME_LENGTH = 240;
const MAX_ENTRY_SEGMENTS = 16;
const MANIFEST_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SAFE_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;
const ROOT_FILENAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const WINDOWS_RESERVED_NAME_PATTERN =
  /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

let crcTable = null;

function getCrcTable() {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  crcTable = table;
  return table;
}

function fallbackCrc32(buffer) {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = (crc >>> 8) ^ table[(crc ^ buffer[index]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function crc32(buffer) {
  if (typeof zlib.crc32 === "function") {
    return zlib.crc32(buffer) >>> 0;
  }
  return fallbackCrc32(buffer);
}

function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === "string") return Buffer.from(data, "utf8");
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  throw new TypeError("ZIP entry data must be a string, Buffer, or Uint8Array");
}

function validateEntryName(name) {
  if (typeof name !== "string" || name.length === 0) {
    throw new Error("ZIP entry name must be a non-empty string");
  }
  if (name.includes("\\")) {
    throw new Error(`ZIP entry name must use POSIX "/" separators: ${name}`);
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new Error(`ZIP entry name contains control characters: ${JSON.stringify(name)}`);
  }
  if (name.length > MAX_ENTRY_NAME_LENGTH) {
    throw new Error(`ZIP entry name is too long (${name.length} chars): ${name}`);
  }
  const byteLength = Buffer.byteLength(name, "utf8");
  if (byteLength > MAX_ENTRY_NAME_LENGTH) {
    throw new Error(`ZIP entry name is too long (${byteLength} bytes): ${name}`);
  }
  if (name.startsWith("/") || name.endsWith("/")) {
    throw new Error(`ZIP entry name must not start or end with "/": ${name}`);
  }
  const segments = name.split("/");
  if (segments.length > MAX_ENTRY_SEGMENTS) {
    throw new Error(
      `ZIP entry name has too many path segments (${segments.length} > ${MAX_ENTRY_SEGMENTS}): ${name}`,
    );
  }
  for (const segment of segments) {
    if (segment.length === 0) {
      throw new Error(`ZIP entry name contains an empty path segment: ${name}`);
    }
    if (segment === "." || segment === "..") {
      throw new Error(`ZIP entry name contains a traversal segment: ${name}`);
    }
    if (!SAFE_SEGMENT_PATTERN.test(segment)) {
      throw new Error(
        `ZIP entry name contains unsafe segment characters (${JSON.stringify(segment)}): ${name}`,
      );
    }
    if (segment.endsWith(".")) {
      throw new Error(`ZIP entry path segment must not end with ".": ${name}`);
    }
    if (WINDOWS_RESERVED_NAME_PATTERN.test(segment)) {
      throw new Error(
        `ZIP entry path uses a Windows-reserved filename segment (${JSON.stringify(segment)}): ${name}`,
      );
    }
    if (segment.toLowerCase() === "data") {
      throw new Error(`ZIP entry names must not include a "data" segment: ${name}`);
    }
    if (segment === ".DS_Store") {
      throw new Error(`ZIP archives must not include .DS_Store: ${name}`);
    }
  }
  return name;
}

function parseManifestBuffer(manifestBuffer, expectedId) {
  const buffer = toBuffer(manifestBuffer);
  if (buffer.length === 0) {
    throw new Error("manifest.json is empty");
  }
  if (buffer.length > MAX_MANIFEST_BYTES) {
    throw new Error(
      `manifest.json is too large (${buffer.length} bytes > ${MAX_MANIFEST_BYTES})`,
    );
  }
  let manifest;
  try {
    manifest = JSON.parse(buffer.toString("utf8"));
  } catch (error) {
    throw new Error(
      `manifest.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("manifest.json must contain a JSON object");
  }
  if (manifest.apiVersion !== 1) {
    throw new Error(
      `manifest.apiVersion must be 1 (received ${JSON.stringify(manifest.apiVersion)})`,
    );
  }
  if (typeof manifest.id !== "string" || !MANIFEST_ID_PATTERN.test(manifest.id)) {
    throw new Error(
      `manifest.id must be a lowercase hyphenated slug (received ${JSON.stringify(manifest.id)})`,
    );
  }
  if (expectedId !== undefined && manifest.id !== expectedId) {
    throw new Error(
      `manifest.id ${JSON.stringify(manifest.id)} does not match expected id ${JSON.stringify(expectedId)}`,
    );
  }
  for (const field of ["version", "minAppVersion"]) {
    const value = manifest[field];
    if (typeof value !== "string" || !SEMVER_PATTERN.test(value)) {
      throw new Error(
        `manifest.${field} must be strict x.y.z semver (received ${JSON.stringify(value)})`,
      );
    }
  }
  for (const field of ["name", "description", "author"]) {
    if (field in manifest && typeof manifest[field] !== "string") {
      throw new Error(`manifest.${field} must be a string when present`);
    }
  }
  if ("icon" in manifest && manifest.icon !== undefined) {
    if (
      typeof manifest.icon !== "string" ||
      manifest.icon.length > 64 ||
      !MANIFEST_ID_PATTERN.test(manifest.icon)
    ) {
      throw new Error(
        `manifest.icon must be a lowercase kebab-case Lucide icon name <= 64 chars (received ${JSON.stringify(manifest.icon)})`,
      );
    }
  }
  for (const field of ["main", "backend", "styles"]) {
    const value = manifest[field];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`manifest.${field} must be a non-empty filename`);
    }
    if (
      value.includes("/") ||
      value.includes("\\") ||
      !ROOT_FILENAME_PATTERN.test(value)
    ) {
      throw new Error(
        `manifest.${field} must be a root filename (received ${JSON.stringify(value)})`,
      );
    }
  }
  return manifest;
}

/**
 * Build a deterministic ZIP archive from `{ name, data }` entries (or a
 * filename-to-data record). Entries are sorted lexicographically and use a
 * fixed DOS timestamp, UTF-8 names, no extra fields, no comments, and
 * DEFLATE only when it is strictly smaller than STORE.
 */
export function createZipArchive(entries) {
  let normalizedEntries;
  if (Array.isArray(entries)) {
    normalizedEntries = entries.map((entry) => ({
      name: entry?.name,
      data: entry?.data,
    }));
  } else if (entries && typeof entries === "object") {
    normalizedEntries = Object.entries(entries).map(([name, data]) => ({
      name,
      data,
    }));
  } else {
    throw new TypeError("ZIP entries must be an array or a record");
  }

  const seenNames = new Set();
  const prepared = normalizedEntries.map((entry) => {
    const name = validateEntryName(entry.name);
    if (seenNames.has(name)) {
      throw new Error(`Duplicate ZIP entry name: ${name}`);
    }
    seenNames.add(name);
    return { name, data: toBuffer(entry.data) };
  });

  prepared.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (prepared.length > 0xffff) {
    throw new Error("ZIP archive contains too many entries");
  }

  const localParts = [];
  const centralRecords = [];
  let cursor = 0;

  for (const entry of prepared) {
    const nameBuffer = Buffer.from(entry.name, "utf8");
    const raw = entry.data;
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : raw;
    const checksum = crc32(raw);
    if (
      payload.length > 0xffffffff ||
      raw.length > 0xffffffff ||
      cursor > 0xffffffff
    ) {
      throw new Error("ZIP entry exceeds 32-bit ZIP64-free size limits");
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_FILE_HEADER_SIGNATURE, 0);
    localHeader.writeUInt16LE(VERSION_NEEDED, 4);
    localHeader.writeUInt16LE(UTF8_FILENAME_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(DOS_MOD_TIME, 10);
    localHeader.writeUInt16LE(DOS_MOD_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const localOffset = cursor;
    localParts.push(localHeader, nameBuffer, payload);
    cursor += localHeader.length + nameBuffer.length + payload.length;

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_DIRECTORY_SIGNATURE, 0);
    centralHeader.writeUInt16LE(VERSION_MADE_BY, 4);
    centralHeader.writeUInt16LE(VERSION_NEEDED, 6);
    centralHeader.writeUInt16LE(UTF8_FILENAME_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DOS_MOD_TIME, 12);
    centralHeader.writeUInt16LE(DOS_MOD_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(EXTERNAL_ATTRS, 38);
    centralHeader.writeUInt32LE(localOffset, 42);

    centralRecords.push(centralHeader, nameBuffer);
  }

  const centralDirectoryOffset = cursor;
  const centralDirectory = Buffer.concat(centralRecords);
  if (
    centralDirectoryOffset > 0xffffffff ||
    centralDirectory.length > 0xffffffff
  ) {
    throw new Error("ZIP archive exceeds 32-bit ZIP64-free size limits");
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIGNATURE, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(prepared.length, 8);
  eocd.writeUInt16LE(prepared.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(centralDirectoryOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, eocd]);
}

/**
 * Verify a plugin ZIP against strict LearnHarness v0.8.0 archive rules.
 * Throws an Error with a descriptive message on any violation and returns
 * `{ manifest, entries, prefix }` on success.
 */
export function verifyLearnHarnessPluginZip(zipBuffer, expectedId) {
  if (typeof expectedId !== "string" || expectedId.length === 0) {
    throw new Error("verifyLearnHarnessPluginZip requires a non-empty expectedId");
  }
  if (!MANIFEST_ID_PATTERN.test(expectedId)) {
    throw new Error(`Invalid expected plugin id: ${JSON.stringify(expectedId)}`);
  }
  const buffer = toBuffer(zipBuffer);
  if (buffer.length < 22) {
    throw new Error("ZIP archive is too small to contain an EOCD record");
  }
  if (buffer.length > MAX_ARCHIVE_BYTES) {
    throw new Error(
      `ZIP archive exceeds maximum size (${buffer.length} > ${MAX_ARCHIVE_BYTES} bytes)`,
    );
  }

  let eocdOffset = -1;
  const earliestEocd = Math.max(0, buffer.length - 22 - 0xffff);
  for (let index = buffer.length - 22; index >= earliestEocd; index -= 1) {
    if (buffer.readUInt32LE(index) !== EOCD_SIGNATURE) continue;
    const commentLength = buffer.readUInt16LE(index + 20);
    if (index + 22 + commentLength === buffer.length) {
      eocdOffset = index;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error(
      "ZIP end of central directory record not found (or trailing bytes present)",
    );
  }

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const centralDirectoryStartDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesThisDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirectorySize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirectoryOffset = buffer.readUInt32LE(eocdOffset + 16);
  const archiveCommentLength = buffer.readUInt16LE(eocdOffset + 20);

  if (archiveCommentLength !== 0) {
    throw new Error(
      `ZIP archive comments are not allowed (comment length ${archiveCommentLength})`,
    );
  }
  if (diskNumber !== 0 || centralDirectoryStartDisk !== 0) {
    throw new Error("Multi-disk ZIP archives are not supported");
  }
  if (entriesThisDisk !== totalEntries) {
    throw new Error("ZIP EOCD entry counts do not match");
  }
  if (totalEntries === 0) {
    throw new Error("ZIP archive contains no entries");
  }
  if (totalEntries > MAX_TOTAL_ENTRIES) {
    throw new Error(
      `ZIP archive has too many entries (${totalEntries} > ${MAX_TOTAL_ENTRIES})`,
    );
  }
  if (centralDirectoryOffset + centralDirectorySize !== eocdOffset) {
    throw new Error(
      "ZIP central directory is not contiguous with the EOCD record",
    );
  }
  if (centralDirectoryOffset > eocdOffset) {
    throw new Error("ZIP central directory offset is out of bounds");
  }

  const centralEntries = [];
  let offset = centralDirectoryOffset;
  const centralDirectoryEnd = centralDirectoryOffset + centralDirectorySize;
  let totalUncompressedBytes = 0;

  for (let index = 0; index < totalEntries; index += 1) {
    if (offset + 46 > centralDirectoryEnd) {
      throw new Error("ZIP central directory entry is truncated");
    }
    if (buffer.readUInt32LE(offset) !== CENTRAL_DIRECTORY_SIGNATURE) {
      throw new Error("ZIP central directory signature is invalid");
    }
    const versionNeeded = buffer.readUInt16LE(offset + 6);
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const modTime = buffer.readUInt16LE(offset + 12);
    const modDate = buffer.readUInt16LE(offset + 14);
    const checksum = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const diskStart = buffer.readUInt16LE(offset + 34);
    const internalAttrs = buffer.readUInt16LE(offset + 36);
    const externalAttrs = buffer.readUInt32LE(offset + 38);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const recordEnd = offset + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > centralDirectoryEnd) {
      throw new Error("ZIP central directory entry exceeds directory bounds");
    }
    const nameBuffer = buffer.subarray(offset + 46, offset + 46 + nameLength);
    let name;
    try {
      name = new TextDecoder("utf-8", { fatal: true }).decode(nameBuffer);
    } catch {
      throw new Error("ZIP entry filename is not valid UTF-8");
    }
    validateEntryName(name);
    if (versionNeeded > VERSION_NEEDED) {
      throw new Error(
        `ZIP entry ${name} requires unsupported version ${versionNeeded}`,
      );
    }
    if ((flags & 0x0001) !== 0) {
      throw new Error(`Encrypted ZIP entry is not allowed: ${name}`);
    }
    if ((flags & 0x0008) !== 0) {
      throw new Error(`ZIP data descriptors (flag bit 3) are not allowed: ${name}`);
    }
    if ((flags & UTF8_FILENAME_FLAG) === 0) {
      throw new Error(`ZIP entry ${name} is missing the UTF-8 filename flag`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`Unsupported ZIP compression method ${method}: ${name}`);
    }
    if (diskStart !== 0) {
      throw new Error(`Multi-disk ZIP entry is not supported: ${name}`);
    }
    if (extraLength !== 0) {
      throw new Error(`ZIP extra fields are not allowed: ${name}`);
    }
    if (commentLength !== 0) {
      throw new Error(`ZIP file comments are not allowed: ${name}`);
    }
    const unixMode = (externalAttrs >>> 16) & 0xffff;
    if ((unixMode & 0o170000) === 0o120000) {
      throw new Error(`Symlink ZIP entries are not allowed: ${name}`);
    }
    if (method === 0 && compressedSize !== uncompressedSize) {
      throw new Error(`Stored ZIP entry size mismatch: ${name}`);
    }
    if (uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      throw new Error(
        `ZIP entry ${name} exceeds max uncompressed size (${uncompressedSize} > ${MAX_ENTRY_UNCOMPRESSED_BYTES})`,
      );
    }
    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error(
        `ZIP archive exceeds max total uncompressed size (${totalUncompressedBytes} > ${MAX_TOTAL_UNCOMPRESSED_BYTES})`,
      );
    }
    centralEntries.push({
      name,
      flags,
      method,
      modTime,
      modDate,
      checksum,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      internalAttrs,
      externalAttrs,
      versionNeeded,
    });
    offset = recordEnd;
  }

  if (offset !== centralDirectoryEnd) {
    throw new Error("ZIP central directory size does not match its entries");
  }

  centralEntries.sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  const seenNames = new Set();
  const fileMap = new Map();
  const entryNames = [];
  let expectedLocalOffset = 0;

  for (const entry of centralEntries) {
    if (seenNames.has(entry.name)) {
      throw new Error(`Duplicate ZIP entry name: ${entry.name}`);
    }
    seenNames.add(entry.name);
    if (entry.localHeaderOffset !== expectedLocalOffset) {
      throw new Error(
        `ZIP local file headers are not contiguous at ${entry.name} (expected offset ${expectedLocalOffset}, found ${entry.localHeaderOffset})`,
      );
    }
    if (entry.localHeaderOffset + 30 > centralDirectoryOffset) {
      throw new Error(`ZIP local file header is truncated: ${entry.name}`);
    }
    if (
      buffer.readUInt32LE(entry.localHeaderOffset) !==
      LOCAL_FILE_HEADER_SIGNATURE
    ) {
      throw new Error(`ZIP local file header signature is invalid: ${entry.name}`);
    }
    const localVersionNeeded = buffer.readUInt16LE(entry.localHeaderOffset + 4);
    const localFlags = buffer.readUInt16LE(entry.localHeaderOffset + 6);
    const localMethod = buffer.readUInt16LE(entry.localHeaderOffset + 8);
    const localModTime = buffer.readUInt16LE(entry.localHeaderOffset + 10);
    const localModDate = buffer.readUInt16LE(entry.localHeaderOffset + 12);
    const localChecksum = buffer.readUInt32LE(entry.localHeaderOffset + 14);
    const localCompressedSize = buffer.readUInt32LE(entry.localHeaderOffset + 18);
    const localUncompressedSize = buffer.readUInt32LE(entry.localHeaderOffset + 22);
    const localNameLength = buffer.readUInt16LE(entry.localHeaderOffset + 26);
    const localExtraLength = buffer.readUInt16LE(entry.localHeaderOffset + 28);

    if (
      localVersionNeeded !== entry.versionNeeded ||
      localFlags !== entry.flags ||
      localMethod !== entry.method ||
      localModTime !== entry.modTime ||
      localModDate !== entry.modDate ||
      localChecksum !== entry.checksum ||
      localCompressedSize !== entry.compressedSize ||
      localUncompressedSize !== entry.uncompressedSize
    ) {
      throw new Error(
        `ZIP local header does not match central directory for ${entry.name}`,
      );
    }
    if (localExtraLength !== 0) {
      throw new Error(`ZIP local extra fields are not allowed: ${entry.name}`);
    }
    const dataStart =
      entry.localHeaderOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > centralDirectoryOffset) {
      throw new Error(
        `ZIP entry data overlaps the central directory: ${entry.name}`,
      );
    }
    const localNameBuffer = buffer.subarray(
      entry.localHeaderOffset + 30,
      entry.localHeaderOffset + 30 + localNameLength,
    );
    let localName;
    try {
      localName = new TextDecoder("utf-8", { fatal: true }).decode(
        localNameBuffer,
      );
    } catch {
      throw new Error("ZIP local filename is not valid UTF-8");
    }
    if (localName !== entry.name) {
      throw new Error(
        `ZIP local filename ${JSON.stringify(localName)} does not match central directory name ${JSON.stringify(entry.name)}`,
      );
    }

    const compressedData = buffer.subarray(dataStart, dataEnd);
    let data;
    if (entry.method === 0) {
      data = Buffer.from(compressedData);
    } else {
      try {
        data = zlib.inflateRawSync(compressedData);
      } catch (error) {
        throw new Error(
          `ZIP entry ${entry.name} failed to inflate: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (data.length !== entry.uncompressedSize) {
      throw new Error(
        `ZIP entry ${entry.name} inflated to ${data.length} bytes, expected ${entry.uncompressedSize}`,
      );
    }
    const actualCrc = crc32(data);
    if (actualCrc !== entry.checksum) {
      throw new Error(
        `ZIP entry ${entry.name} CRC-32 mismatch (expected ${entry.checksum.toString(16)}, got ${actualCrc.toString(16)})`,
      );
    }
    fileMap.set(entry.name, data);
    entryNames.push(entry.name);
    expectedLocalOffset = dataEnd;
  }

  if (expectedLocalOffset !== centralDirectoryOffset) {
    throw new Error(
      "ZIP local file data does not end at the central directory offset",
    );
  }

  const rootManifestName = "manifest.json";
  const pluginManifestName = `${expectedId}/dist/manifest.json`;
  const hasRootManifest = fileMap.has(rootManifestName);
  const hasPluginManifest = fileMap.has(pluginManifestName);
  if (hasRootManifest && hasPluginManifest) {
    throw new Error("ZIP archive contains more than one manifest.json");
  }
  if (!hasRootManifest && !hasPluginManifest) {
    throw new Error(
      `ZIP archive must contain exactly one manifest.json at manifest.json or ${pluginManifestName}`,
    );
  }
  const manifestName = hasPluginManifest ? pluginManifestName : rootManifestName;
  const prefix = hasPluginManifest ? `${expectedId}/dist/` : "";
  const manifestData = fileMap.get(manifestName);
  const manifest = parseManifestBuffer(manifestData, expectedId);

  for (const field of ["main", "backend", "styles"]) {
    const artifactName = `${prefix}${manifest[field]}`;
    const artifact = fileMap.get(artifactName);
    if (!artifact) {
      throw new Error(
        `ZIP archive is missing manifest.${field} artifact: ${artifactName}`,
      );
    }
    if (artifact.length === 0) {
      throw new Error(
        `ZIP archive manifest.${field} artifact is empty: ${artifactName}`,
      );
    }
  }

  const backendArtifact = fileMap.get(`${prefix}${manifest.backend}`);
  if (backendArtifact) {
    const backendSource = backendArtifact.toString("utf8");
    if (backendSource.includes("pdfjs-dist")) {
      throw new Error(
        "ZIP backend bundle must not reference pdfjs-dist",
      );
    }
  }

  entryNames.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { manifest, entries: entryNames, prefix };
}

function lstatSafe(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch {
    return null;
  }
}

function isRegularFileNoSymlink(targetPath) {
  const stat = lstatSafe(targetPath);
  return Boolean(stat && stat.isFile() && !stat.isSymbolicLink());
}

function addDistFile(files, distDir, relativePath) {
  const absolutePath = path.join(distDir, ...relativePath.split("/"));
  if (!isRegularFileNoSymlink(absolutePath)) return false;
  const data = fs.readFileSync(absolutePath);
  files.set(relativePath, data);
  return true;
}

function collectAssets(files, distDir, assetsDir, relativePrefix) {
  const entries = fs.readdirSync(assetsDir, { withFileTypes: true });
  entries.sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const dirent of entries) {
    if (dirent.name === ".DS_Store") continue;
    const absolutePath = path.join(assetsDir, dirent.name);
    const relativePath = `${relativePrefix}/${dirent.name}`;
    const stat = lstatSafe(absolutePath);
    if (!stat) continue;
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      collectAssets(files, distDir, absolutePath, relativePath);
      continue;
    }
    if (!stat.isFile()) continue;
    validateEntryName(relativePath);
    files.set(relativePath, fs.readFileSync(absolutePath));
  }
}

function collectPluginFiles(distDir) {
  if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) {
    throw new Error(
      `Plugin dist directory not found: ${distDir}. Run the plugin build first.`,
    );
  }
  const files = new Map();
  const coreFiles = ["manifest.json", "backend.cjs", "main.js", "styles.css"];
  for (const name of coreFiles) {
    if (!addDistFile(files, distDir, name)) {
      throw new Error(`Missing built file dist/${name}`);
    }
  }
  if (lstatSafe(path.join(distDir, "THIRD-PARTY-LICENSES.txt"))) {
    if (!addDistFile(files, distDir, "THIRD-PARTY-LICENSES.txt")) {
      throw new Error(
        "dist/THIRD-PARTY-LICENSES.txt exists but is not a regular file",
      );
    }
  }
  const assetsPath = path.join(distDir, "assets");
  const assetsStat = lstatSafe(assetsPath);
  if (assetsStat && assetsStat.isDirectory() && !assetsStat.isSymbolicLink()) {
    collectAssets(files, distDir, assetsPath, "assets");
  }
  return files;
}

/**
 * Build, write, checksum, and verify deterministic LearnHarness plugin ZIP
 * release artifacts. `layout` is either `"plugin-dir"` (default, entries under
 * `<id>/dist/`) or `"root"` (entries at archive root).
 */
export function packagePluginZip(options = {}) {
  const layout = options.layout ?? "plugin-dir";
  if (layout !== "plugin-dir" && layout !== "root") {
    throw new Error(
      `Unsupported layout ${JSON.stringify(layout)}; expected "plugin-dir" or "root"`,
    );
  }
  const packageRoot = options.packageRoot ?? defaultPackageRoot;
  const repoRoot = options.repoRoot ?? path.resolve(packageRoot, "..", "..");
  const distDir = options.distDir ?? path.join(packageRoot, "dist");

  const files = collectPluginFiles(distDir);
  const manifestData = files.get("manifest.json");
  const manifest = parseManifestBuffer(manifestData);

  for (const field of ["main", "backend", "styles"]) {
    const artifact = files.get(manifest[field]);
    if (!artifact) {
      throw new Error(
        `manifest.${field} points to missing artifact dist/${manifest[field]}`,
      );
    }
    if (artifact.length === 0) {
      throw new Error(`manifest.${field} artifact is empty: dist/${manifest[field]}`);
    }
  }

  const backendSource = files.get(manifest.backend)?.toString("utf8") ?? "";
  if (backendSource.includes("pdfjs-dist")) {
    throw new Error(
      "dist/backend.cjs must not reference pdfjs-dist; PDF indexing code was bundled unexpectedly",
    );
  }

  const prefix = layout === "root" ? "" : `${manifest.id}/dist/`;
  const zipEntries = [...files.entries()].map(([relativePath, data]) => ({
    name: `${prefix}${relativePath}`,
    data,
  }));
  const zipBuffer = createZipArchive(zipEntries);
  const sha256 = createHash("sha256").update(zipBuffer).digest("hex");
  const zipPath = options.outPath
    ? path.resolve(options.outPath)
    : path.join(
        repoRoot,
        "release",
        `${manifest.id}-${manifest.version}.zip`,
      );
  const sha256Path = `${zipPath}.sha256`;
  const zipBasename = path.basename(zipPath);

  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  fs.writeFileSync(zipPath, zipBuffer);
  fs.writeFileSync(sha256Path, `${sha256}  ${zipBasename}\n`, "utf8");

  const writtenBuffer = fs.readFileSync(zipPath);
  const verified = verifyLearnHarnessPluginZip(writtenBuffer, manifest.id);
  const writtenSha = createHash("sha256").update(writtenBuffer).digest("hex");
  if (writtenSha !== sha256) {
    throw new Error("Written ZIP checksum does not match generated buffer");
  }

  return {
    zipPath,
    sha256Path,
    sha256,
    sizeBytes: writtenBuffer.length,
    entries: verified.entries,
    manifest: verified.manifest,
    layout,
  };
}

function parseCliArgs(argv) {
  const options = { layout: "plugin-dir" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--layout") {
      const value = argv[index + 1];
      if (!value) throw new Error("--layout requires a value");
      options.layout = value;
      index += 1;
    } else if (arg.startsWith("--layout=")) {
      options.layout = arg.slice("--layout=".length);
    } else if (arg === "--out") {
      const value = argv[index + 1];
      if (!value) throw new Error("--out requires a path");
      options.outPath = value;
      index += 1;
    } else if (arg.startsWith("--out=")) {
      options.outPath = arg.slice("--out=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (options.layout !== "plugin-dir" && options.layout !== "root") {
    throw new Error(
      `Invalid --layout value ${JSON.stringify(options.layout)}; expected "plugin-dir" or "root"`,
    );
  }
  return options;
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  const result = packagePluginZip(options);
  console.log(`Packaged ${result.manifest.name} ${result.manifest.version}`);
  console.log(`Output: ${result.zipPath}`);
  console.log(`Size: ${result.sizeBytes} bytes`);
  console.log(`SHA-256: ${result.sha256}`);
  console.log(`Checksum file: ${result.sha256Path}`);
  console.log("Entries:");
  for (const entry of result.entries) {
    console.log(`  ${entry}`);
  }
  console.log("Verified LearnHarness plugin ZIP successfully.");
}

const invokedPath = process.argv[1]
  ? path.resolve(process.argv[1])
  : "";
const modulePath = path.resolve(fileURLToPath(import.meta.url));
const isMain =
  invokedPath.length > 0 &&
  (process.platform === "win32"
    ? invokedPath.toLowerCase() === modulePath.toLowerCase()
    : invokedPath === modulePath);

if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
