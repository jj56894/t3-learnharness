import * as fs from "node:fs";
import * as path from "node:path";
import {
  isFilesystemRoot,
  isSecretFile,
  normalizePathForCompare,
  resolveRealPath,
  shouldSkipIndexDir,
} from "./fs-utils.js";
import {
  IndexedMaterialEntrySchema,
  MaterialsIndexSchema,
  type IndexedMaterialEntry,
  type MaterialHeading,
  type MaterialKind,
  type MaterialSection,
  type MaterialsIndex,
} from "./schemas.js";

const MAX_HEADINGS = 60;
const MAX_CODE_SYMBOLS = 120;
const MAX_SECTIONS = 80;
const MAX_SUMMARY_SNIPPETS = 8;
const MAX_SNIPPET_CHARS = 240;
const MAX_TITLE_CHARS = 140;
const DEFAULT_MAX_FILES = 5000;
const DEFAULT_MAX_DEPTH = 12;
const DEFAULT_MAX_PDF_PAGES = 200;
const MAX_WARNINGS = 200;
const MAX_CODE_SYMBOL_LINE_CHARS = 2000;

export const MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_PDF_FILE_BYTES = 50 * 1024 * 1024;

const TEXT_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".tex"]);
const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".java",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".cxx",
  ".hpp",
  ".hh",
  ".cs",
  ".go",
  ".rs",
  ".rb",
  ".php",
  ".swift",
  ".kt",
  ".kts",
  ".scala",
  ".sh",
  ".bash",
  ".ps1",
  ".sql",
  ".lua",
  ".r",
  ".m",
]);
const METADATA_ONLY_EXTENSIONS = new Set([
  ".ppt",
  ".pptx",
  ".odp",
  ".doc",
  ".docx",
  ".odt",
  ".rtf",
]);

const EXAM_PATTERN =
  /(?:^|[^a-z])(?:exams?|kolokvij(?:i)?|midterms?|finals?|ispit(?:i)?|quiz(?:zes)?|rok(?:ovi)?)(?![a-z])/i;
const SLIDES_PATTERN =
  /(?:^|[^a-z])(?:slides?|predavanj[ae]?|lectures?|ppt|pptx)(?![a-z])/i;
const NOTES_PATTERN =
  /(?:^|[^a-z])(?:notes?|bilje[sš]k[ae]?|biljesk[ae]?|summar(?:y|ies))(?![a-z])/i;

export interface IndexCourseMaterialsOptions {
  now?: () => Date;
  maxFiles?: number;
  maxDepth?: number;
  maxPdfPages?: number;
  onWarning?: (message: string) => void;
}

export interface MaterialSearchOptions {
  limit?: number;
  kind?: MaterialKind | MaterialKind[];
}

export interface MaterialSearchMatch {
  section: string;
  pages: string;
  lines: string;
  snippet: string;
}

export interface MaterialSearchResult {
  path: string;
  label: string;
  kind: MaterialKind;
  score: number;
  matches: MaterialSearchMatch[];
}

/* -------------------------------------------------------------------------- */
/* Small text helpers                                                         */
/* -------------------------------------------------------------------------- */

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncateText(value: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (value.length <= maxChars) return value;
  if (maxChars === 1) return "…";
  return `${value.slice(0, maxChars - 1).trimEnd()}…`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}

function rangeText(start: number | undefined, end: number | undefined): string {
  if (start === undefined) return "";
  if (end === undefined || end === start) return String(start);
  return `${start}-${end}`;
}

/* -------------------------------------------------------------------------- */
/* Classification and scanning                                                */
/* -------------------------------------------------------------------------- */

export function classifyMaterial(filePath: string): MaterialKind {
  const normalized = filePath.replace(/\\/g, "/");
  const ext = path.extname(normalized).toLowerCase();

  if (EXAM_PATTERN.test(normalized)) return "exam";
  if (SLIDES_PATTERN.test(normalized)) return "slides";
  if (
    NOTES_PATTERN.test(normalized) ||
    ext === ".md" ||
    ext === ".markdown"
  ) {
    return "notes";
  }
  if (CODE_EXTENSIONS.has(ext)) return "code";
  if (ext === ".pdf") return "pdf";
  return "other";
}

function isSupportedMaterialPath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return (
    ext === ".pdf" ||
    TEXT_EXTENSIONS.has(ext) ||
    CODE_EXTENSIONS.has(ext) ||
    METADATA_ONLY_EXTENSIONS.has(ext)
  );
}

interface ScannedFile {
  path: string;
  sizeBytes: number;
  mtimeMs: number;
}

interface IndexContext {
  maxPdfPages: number;
  timestamp: string;
  addWarning: (message: string) => void;
}

function addScannedFile(
  filePath: string,
  sizeBytes: number,
  mtimeMs: number,
  seen: Set<string>,
  files: ScannedFile[],
): void {
  const key = normalizePathForCompare(filePath);
  if (seen.has(key)) return;
  seen.add(key);
  files.push({ path: path.resolve(filePath), sizeBytes, mtimeMs });
}

function scanMaterialRoots(
  roots: string[],
  options: IndexCourseMaterialsOptions,
  files: ScannedFile[],
  seen: Set<string>,
  addWarning: (message: string) => void,
): void {
  const maxFiles = Math.max(1, Math.floor(options.maxFiles ?? DEFAULT_MAX_FILES));
  const maxDepth = Math.max(
    0,
    Math.floor(options.maxDepth ?? DEFAULT_MAX_DEPTH),
  );
  let limitWarned = false;

  const checkLimit = (): boolean => {
    if (files.length < maxFiles) return false;
    if (!limitWarned) {
      limitWarned = true;
      addWarning(
        `File limit reached (${maxFiles}); remaining material files were skipped`,
      );
    }
    return true;
  };

  const addFile = (filePath: string): void => {
    if (checkLimit()) return;
    if (isSecretFile(filePath) || isSecretFile(resolveRealPath(filePath))) return;
    if (!isSupportedMaterialPath(filePath)) return;
    try {
      const stat = fs.lstatSync(filePath);
      if (stat.isSymbolicLink() || !stat.isFile()) return;
      addScannedFile(filePath, stat.size, stat.mtimeMs, seen, files);
    } catch (error) {
      addWarning(`Skipping ${filePath}: ${errorMessage(error)}`);
    }
  };

  const scanDirectory = (dirPath: string, depth: number): void => {
    if (checkLimit()) return;
    if (depth > maxDepth) {
      addWarning(`Max scan depth (${maxDepth}) reached at ${dirPath}`);
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch (error) {
      addWarning(`Skipping directory ${dirPath}: ${errorMessage(error)}`);
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (checkLimit()) return;
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dirPath, entry.name);

      if (entry.isDirectory()) {
        if (
          entry.name.startsWith(".") ||
          shouldSkipIndexDir(entry.name) ||
          isSecretFile(fullPath)
        ) {
          continue;
        }
        scanDirectory(fullPath, depth + 1);
      } else if (entry.isFile()) {
        if (entry.name.startsWith(".")) continue;
        addFile(fullPath);
      }
    }
  };

  for (const root of roots) {
    if (checkLimit()) break;
    if (isFilesystemRoot(root)) {
      addWarning(
        `Skipping material root ${root}: filesystem root is not allowed`,
      );
      continue;
    }
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(root);
    } catch (error) {
      addWarning(`Skipping material root ${root}: ${errorMessage(error)}`);
      continue;
    }
    if (stat.isSymbolicLink()) {
      addWarning(
        `Skipping material root ${root}: symbolic link roots are not allowed`,
      );
      continue;
    }
    if (stat.isDirectory()) {
      scanDirectory(root, 0);
    } else if (stat.isFile()) {
      addFile(root);
    } else {
      addWarning(`Skipping material root ${root}: not a file or directory`);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Text / Markdown / TeX / code parsing                                       */
/* -------------------------------------------------------------------------- */

interface DetectedHeading {
  title: string;
  level: number;
  line: number;
}

function normaliseLines(content: string): string[] {
  const normalized = content.replace(/\r\n?/g, "\n");
  if (normalized.length === 0) return [];
  return normalized.split("\n");
}

function attachHeadingEndLines(
  headings: DetectedHeading[],
  lineCount: number,
): MaterialHeading[] {
  return headings.slice(0, MAX_HEADINGS).map((heading, index, arr) => {
    const next = arr[index + 1];
    const endLine = Math.max(
      heading.line,
      next ? next.line - 1 : lineCount,
    );
    return {
      title: truncateText(collapseWhitespace(heading.title), MAX_TITLE_CHARS),
      level: heading.level,
      line: heading.line,
      endLine,
    };
  });
}

function detectMarkdownHeadings(lines: string[]): DetectedHeading[] {
  const headings: DetectedHeading[] = [];
  let fenceMarker: string | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    const fence = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence) {
      const marker = fence[1][0];
      if (fenceMarker === null) {
        fenceMarker = marker;
      } else if (fenceMarker === marker) {
        fenceMarker = null;
      }
      continue;
    }
    if (fenceMarker !== null) continue;

    const match = /^(#{1,6})\s+(.+)$/.exec(line);
    if (match) {
      const stripped = match[2].replace(/\s+#+\s*$/, "");
      const title = collapseWhitespace(stripped);
      if (title.length > 0) {
        headings.push({
          title,
          level: match[1].length,
          line: index + 1,
        });
      }
    }
  }
  return headings;
}

const TEX_LEVELS: Record<string, number> = {
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
};

function detectTexHeadings(lines: string[]): DetectedHeading[] {
  const headings: DetectedHeading[] = [];
  const pattern =
    /\\(chapter|section|subsection|subsubsection|paragraph)\*?\s*\{([^}]*)\}/g;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trimStart().startsWith("%")) continue;
    let match: RegExpExecArray | null;
    pattern.lastIndex = 0;
    while ((match = pattern.exec(line)) !== null) {
      const title = collapseWhitespace(match[2]);
      if (title.length > 0) {
        headings.push({
          title,
          level: TEX_LEVELS[match[1]] ?? 2,
          line: index + 1,
        });
      }
    }
  }
  return headings;
}

function detectPlainTextHeadings(lines: string[]): DetectedHeading[] {
  const headings: DetectedHeading[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (trimmed.length < 2 || trimmed.length > 100) continue;
    if (/[.;,:]$/.test(trimmed)) continue;

    const numbered = /^(\d+(?:\.\d+)*)[.)]?\s+\S/.exec(trimmed);
    if (numbered) {
      headings.push({
        title: trimmed,
        level: Math.min(4, numbered[1].split(".").length),
        line: index + 1,
      });
      continue;
    }
    if (
      /^(?:chapter|unit|topic|section|lesson|poglavlje|lekcija)\b/i.test(
        trimmed,
      )
    ) {
      headings.push({ title: trimmed, level: 1, line: index + 1 });
      continue;
    }
    if (
      /^[A-Z][A-Z0-9\s\-–—:&/()]{2,80}$/.test(trimmed) &&
      (trimmed.match(/[A-Z]/g)?.length ?? 0) >= 2
    ) {
      headings.push({ title: trimmed, level: 1, line: index + 1 });
    }
  }
  return headings;
}

function pushSection(
  sections: MaterialSection[],
  section: MaterialSection,
): boolean {
  if (sections.length >= MAX_SECTIONS) return false;
  sections.push(section);
  return true;
}

function chunkRegionIntoSections(params: {
  lines: string[];
  contentStartLine: number;
  endLine: number;
  title: string;
  level: number;
  sections: MaterialSection[];
}): void {
  const { lines, contentStartLine, endLine, title, level, sections } = params;
  const maxChunkChars = 650;
  const maxChunkLines = 32;
  let startIndex = -1;
  let lastNonBlankIndex = -1;
  let buffer: string[] = [];
  let bufferChars = 0;
  let full = false;

  const flush = (): boolean => {
    if (startIndex < 0 || lastNonBlankIndex < startIndex) {
      startIndex = -1;
      lastNonBlankIndex = -1;
      buffer = [];
      bufferChars = 0;
      return true;
    }
    const snippet = truncateText(
      collapseWhitespace(buffer.join(" ")),
      MAX_SNIPPET_CHARS,
    );
    const ok = pushSection(sections, {
      title: truncateText(collapseWhitespace(title), MAX_TITLE_CHARS),
      level,
      line: contentStartLine + startIndex,
      endLine: contentStartLine + lastNonBlankIndex,
      snippet,
    });
    startIndex = -1;
    lastNonBlankIndex = -1;
    buffer = [];
    bufferChars = 0;
    return ok;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    const lineNumber = contentStartLine + index;
    if (lineNumber > endLine) break;
    const line = rawLine.trim();
    if (line.length === 0) {
      if (startIndex >= 0) buffer.push("");
      continue;
    }
    if (
      startIndex >= 0 &&
      (bufferChars + line.length > maxChunkChars ||
        buffer.length >= maxChunkLines)
    ) {
      if (!flush()) {
        full = true;
        break;
      }
    }
    if (startIndex < 0) startIndex = index;
    lastNonBlankIndex = index;
    buffer.push(line);
    bufferChars += line.length + 1;
    if (bufferChars >= maxChunkChars || buffer.length >= maxChunkLines) {
      if (!flush()) {
        full = true;
        break;
      }
    }
  }
  if (!full) flush();
}

function buildSummarySnippets(
  sections: MaterialSection[],
  fallbackLines: string[],
): string[] {
  const snippets: string[] = [];
  const seen = new Set<string>();
  const pushSnippet = (value: string): void => {
    const cleaned = truncateText(collapseWhitespace(value), 200);
    if (cleaned.length === 0 || seen.has(cleaned)) return;
    seen.add(cleaned);
    snippets.push(cleaned);
  };

  for (const section of sections) {
    if (snippets.length >= MAX_SUMMARY_SNIPPETS) break;
    pushSnippet(section.snippet);
  }
  if (snippets.length === 0) {
    for (const line of fallbackLines) {
      if (snippets.length >= MAX_SUMMARY_SNIPPETS) break;
      if (line.trim().length === 0) continue;
      pushSnippet(line);
    }
  }
  return snippets;
}

function parseTextDocument(
  content: string,
  filePath: string,
  label: string,
): {
  lineCount: number;
  headings: MaterialHeading[];
  sections: MaterialSection[];
  summarySnippets: string[];
} {
  const lines = normaliseLines(content);
  const lineCount = lines.length;
  const ext = path.extname(filePath).toLowerCase();

  let detected: DetectedHeading[];
  if (ext === ".tex") {
    detected = detectTexHeadings(lines);
  } else if (ext === ".md" || ext === ".markdown") {
    detected = detectMarkdownHeadings(lines);
  } else {
    detected = detectPlainTextHeadings(lines);
  }
  detected.sort((a, b) => a.line - b.line);
  const headings = attachHeadingEndLines(detected, lineCount);

  const sections: MaterialSection[] = [];
  if (headings.length > 0) {
    for (let index = 0; index < headings.length; index += 1) {
      if (sections.length >= MAX_SECTIONS) break;
      const heading = headings[index];
      const contentStartLine = (heading.line ?? 1) + 1;
      const endLine = heading.endLine ?? lineCount;
      if (contentStartLine <= endLine) {
        chunkRegionIntoSections({
          lines: lines.slice(contentStartLine - 1, endLine),
          contentStartLine,
          endLine,
          title: heading.title,
          level: heading.level,
          sections,
        });
      }
      if (sections.length > 0 && sections.length >= MAX_SECTIONS) break;
      if (contentStartLine > endLine && sections.length < MAX_SECTIONS) {
        pushSection(sections, {
          title: heading.title,
          level: heading.level,
          line: heading.line ?? 1,
          endLine: heading.endLine ?? heading.line ?? 1,
          snippet: "",
        });
      }
    }
  } else if (lineCount > 0) {
    chunkRegionIntoSections({
      lines,
      contentStartLine: 1,
      endLine: lineCount,
      title: label,
      level: 1,
      sections,
    });
  }

  return {
    lineCount,
    headings,
    sections,
    summarySnippets: buildSummarySnippets(sections, lines),
  };
}

function detectCodeSymbols(lines: string[]): DetectedHeading[] {
  const symbols: DetectedHeading[] = [];
  const jsDeclaration =
    /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/;
  const jsVariable =
    /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>|class\b)/;
  const pythonDeclaration = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(|^class\s+([A-Za-z_]\w*)/;
  const goDeclaration =
    /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(|^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/;
  const rustDeclaration =
    /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|impl)\b/;
  const genericDeclaration =
    /^(?:(?:export|public|private|protected|internal|static|final|abstract|synchronized|native|virtual|override|async|inline|extern|unsafe|partial)\s+)*(?:class|interface|enum|struct|record|trait|protocol|namespace|module|object)\s+([A-Za-z_]\w*)/;
  const cLikeFunction =
    /^(?:(?:public|private|protected|internal|static|final|abstract|synchronized|native|async|inline|extern)\s+)*[\w:<>\[\],.*&?]+\s+([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?(?:\{|=>)/;
  const shellFunction = /^([A-Za-z_]\w*)\s*\(\)\s*\{/;

  for (let index = 0; index < lines.length; index += 1) {
    if (symbols.length >= MAX_CODE_SYMBOLS) break;
    const line = lines[index];
    if (
      line.length === 0 ||
      line.length > MAX_CODE_SYMBOL_LINE_CHARS ||
      /^\s/.test(line)
    ) {
      continue;
    }
    const trimmed = line.trim();

    let matched = false;
    for (const pattern of [
      jsDeclaration,
      jsVariable,
      pythonDeclaration,
      goDeclaration,
      rustDeclaration,
      genericDeclaration,
      shellFunction,
    ]) {
      if (pattern.test(trimmed)) {
        matched = true;
        break;
      }
    }
    if (!matched && cLikeFunction.test(trimmed)) {
      const keyword = /^(?:if|for|while|switch|catch|return|else|do|try|throw|new|sizeof)\b/.exec(
        trimmed,
      );
      if (!keyword) matched = true;
    }
    if (matched) {
      symbols.push({
        title: truncateText(collapseWhitespace(trimmed), MAX_TITLE_CHARS),
        level: 1,
        line: index + 1,
      });
    }
  }
  return symbols;
}

function parseCodeDocument(
  content: string,
  label: string,
): {
  lineCount: number;
  headings: MaterialHeading[];
  sections: MaterialSection[];
  summarySnippets: string[];
} {
  const lines = normaliseLines(content);
  const lineCount = lines.length;
  const symbols = detectCodeSymbols(lines);
  const headings = symbols.map((symbol, index, arr) => ({
    title: symbol.title,
    level: symbol.level,
    line: symbol.line,
    endLine: Math.max(
      symbol.line,
      arr[index + 1] ? arr[index + 1].line - 1 : lineCount,
    ),
  }));

  const sections: MaterialSection[] = [];
  if (headings.length > 0) {
    for (let index = 0; index < headings.length; index += 1) {
      if (sections.length >= MAX_SECTIONS) break;
      const heading = headings[index];
      const startLine = heading.line ?? 1;
      const endLine = heading.endLine ?? lineCount;
      const bodyLines = lines
        .slice(startLine, endLine)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const snippet = truncateText(
        collapseWhitespace(bodyLines.join(" ")),
        MAX_SNIPPET_CHARS,
      );
      pushSection(sections, {
        title: heading.title,
        level: heading.level,
        line: startLine,
        endLine,
        snippet: snippet || heading.title,
      });
    }
  } else if (lineCount > 0) {
    chunkRegionIntoSections({
      lines,
      contentStartLine: 1,
      endLine: lineCount,
      title: label,
      level: 1,
      sections,
    });
  }

  const summaryLines = lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const summarySnippets: string[] = [];
  for (const line of summaryLines) {
    if (summarySnippets.length >= 6) break;
    const snippet = truncateText(collapseWhitespace(line), 200);
    if (!summarySnippets.includes(snippet)) summarySnippets.push(snippet);
  }

  return { lineCount, headings, sections, summarySnippets };
}

/* -------------------------------------------------------------------------- */
/* PDF parsing                                                                */
/* -------------------------------------------------------------------------- */

type PdfJsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type PdfDocumentProxy =
  import("pdfjs-dist/legacy/build/pdf.mjs").PDFDocumentProxy;

let pdfJsPromise: Promise<PdfJsModule> | null = null;

async function loadPdfJs(): Promise<PdfJsModule> {
  pdfJsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfJsPromise;
}

interface PdfOutlineNode {
  title?: unknown;
  dest?: unknown;
  items?: PdfOutlineNode[];
}

async function resolveOutlinePage(
  doc: PdfDocumentProxy,
  dest: unknown,
): Promise<number | undefined> {
  try {
    let explicitDest: unknown = dest;
    if (typeof dest === "string") {
      explicitDest = await doc.getDestination(dest);
    }
    if (!Array.isArray(explicitDest) || explicitDest.length === 0) {
      return undefined;
    }
    const target = explicitDest[0];
    if (typeof target === "number") {
      return target + 1;
    }
    if (target !== null && typeof target === "object") {
      const getPageIndex = doc.getPageIndex.bind(doc) as unknown as (
        ref: unknown,
      ) => Promise<number>;
      const pageIndex = await getPageIndex(target);
      if (Number.isInteger(pageIndex) && pageIndex >= 0) {
        return pageIndex + 1;
      }
    }
  } catch {
    // Destinations can be malformed or point outside the document; ignore.
  }
  return undefined;
}

async function collectPdfOutline(
  doc: PdfDocumentProxy,
  nodes: PdfOutlineNode[],
  depth: number,
  output: MaterialHeading[],
): Promise<void> {
  if (!Array.isArray(nodes) || depth > 6 || output.length >= MAX_HEADINGS) {
    return;
  }
  for (const node of nodes) {
    if (output.length >= MAX_HEADINGS) break;
    if (!node || typeof node.title !== "string") continue;
    const title = truncateText(
      collapseWhitespace(node.title),
      MAX_TITLE_CHARS,
    );
    if (title.length === 0) continue;
    const page = await resolveOutlinePage(doc, node.dest);
    output.push({
      title,
      level: Math.min(6, depth),
      ...(page !== undefined ? { page } : {}),
    });
    if (Array.isArray(node.items) && node.items.length > 0) {
      await collectPdfOutline(doc, node.items, depth + 1, output);
    }
  }
}

async function extractPdfPageLines(
  doc: PdfDocumentProxy,
  pageNumber: number,
): Promise<string[]> {
  const page = await doc.getPage(pageNumber);
  const textContent = await page.getTextContent();
  const lines: string[] = [];
  let current = "";

  for (const item of textContent.items) {
    if (
      item &&
      typeof item === "object" &&
      "str" in item &&
      typeof item.str === "string"
    ) {
      current += item.str;
      const hasEol = "hasEOL" in item && item.hasEOL === true;
      if (hasEol) {
        lines.push(current);
        current = "";
      } else {
        current += " ";
      }
    }
  }
  if (current.trim().length > 0) lines.push(current);
  return lines
    .map((line) => collapseWhitespace(line))
    .filter((line) => line.length > 0);
}

async function buildPdfEntry(
  file: ScannedFile,
  base: Pick<
    IndexedMaterialEntry,
    "path" | "label" | "kind" | "sizeBytes" | "mtimeMs" | "lastIndexedAt"
  >,
  context: IndexContext,
): Promise<IndexedMaterialEntry> {
  let loadingTask:
    | import("pdfjs-dist/legacy/build/pdf.mjs").PDFDocumentLoadingTask
    | undefined;

  try {
    const buffer = fs.readFileSync(file.path);
    const pdfjs = await loadPdfJs();
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      verbosity: 0,
      disableFontFace: true,
      useWorkerFetch: false,
    });
    const doc = await loadingTask.promise;
    const pageCount = doc.numPages;

    const outline: MaterialHeading[] = [];
    try {
      const rawOutline = (await doc.getOutline()) as PdfOutlineNode[] | null;
      if (Array.isArray(rawOutline)) {
        await collectPdfOutline(doc, rawOutline, 1, outline);
      }
    } catch {
      // A broken outline should not fail indexing the rest of the PDF.
    }

    const pagesToRead = Math.min(pageCount, context.maxPdfPages);
    if (pageCount > pagesToRead) {
      context.addWarning(
        `${file.path}: indexed first ${pagesToRead} of ${pageCount} PDF pages`,
      );
    }

    const sections: MaterialSection[] = [];
    const pageSnippets: string[] = [];
    for (let pageNumber = 1; pageNumber <= pagesToRead; pageNumber += 1) {
      if (sections.length >= MAX_SECTIONS) {
        context.addWarning(
          `${file.path}: section cap (${MAX_SECTIONS}) reached; later pages were not excerpted`,
        );
        break;
      }
      try {
        const lines = await extractPdfPageLines(doc, pageNumber);
        const text = collapseWhitespace(lines.join(" "));
        const pageTitle =
          lines.length > 0
            ? truncateText(lines[0], 90)
            : `Page ${pageNumber}`;
        const snippet = truncateText(text, MAX_SNIPPET_CHARS);
        sections.push({
          title: pageTitle,
          level: 1,
          page: pageNumber,
          endPage: pageNumber,
          snippet,
        });
        if (snippet.length > 0) pageSnippets.push(snippet);
      } catch (error) {
        context.addWarning(
          `${file.path} (page ${pageNumber}): ${errorMessage(error)}`,
        );
      }
    }

    const summarySnippets: string[] = [];
    for (const snippet of [
      ...outline.map((heading) => heading.title),
      ...pageSnippets,
    ]) {
      if (summarySnippets.length >= MAX_SUMMARY_SNIPPETS) break;
      const clipped = truncateText(collapseWhitespace(snippet), 200);
      if (clipped.length > 0 && !summarySnippets.includes(clipped)) {
        summarySnippets.push(clipped);
      }
    }

    return IndexedMaterialEntrySchema.parse({
      ...base,
      pageCount,
      outline,
      headings: outline,
      sections,
      summarySnippets,
    });
  } catch (error) {
    const warning = truncateText(
      `PDF parse failed: ${errorMessage(error)}`,
      300,
    );
    return IndexedMaterialEntrySchema.parse({
      ...base,
      outline: [],
      headings: [],
      sections: [],
      summarySnippets: [],
      parseWarning: warning,
    });
  } finally {
    if (loadingTask) {
      try {
        await loadingTask.destroy();
      } catch {
        // Nothing else to clean up.
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

async function indexSingleFile(
  file: ScannedFile,
  context: IndexContext,
): Promise<IndexedMaterialEntry | null> {
  const ext = path.extname(file.path).toLowerCase();
  const parsedPath = path.parse(file.path);
  const label = parsedPath.name || parsedPath.base;
  const kind = classifyMaterial(file.path);
  const base = {
    path: file.path,
    label,
    kind,
    sizeBytes: file.sizeBytes,
    mtimeMs: file.mtimeMs,
    lastIndexedAt: context.timestamp,
  };

  const liveSizeBytes = (() => {
    try {
      return fs.statSync(file.path).size;
    } catch {
      return file.sizeBytes;
    }
  })();
  const effectiveBase = {
    ...base,
    sizeBytes: liveSizeBytes,
  };

  if (ext === ".pdf") {
    if (liveSizeBytes > MAX_PDF_FILE_BYTES) {
      const warning = `Skipped PDF content parsing: file size (${liveSizeBytes} bytes) exceeds limit (${MAX_PDF_FILE_BYTES} bytes)`;
      context.addWarning(`${file.path}: ${warning}`);
      return IndexedMaterialEntrySchema.parse({
        ...effectiveBase,
        outline: [],
        headings: [],
        sections: [],
        summarySnippets: [],
        parseWarning: warning,
      });
    }
    return buildPdfEntry(file, effectiveBase, context);
  }

  if (TEXT_EXTENSIONS.has(ext)) {
    if (liveSizeBytes > MAX_TEXT_FILE_BYTES) {
      const warning = `Skipped text content parsing: file size (${liveSizeBytes} bytes) exceeds limit (${MAX_TEXT_FILE_BYTES} bytes)`;
      context.addWarning(`${file.path}: ${warning}`);
      return IndexedMaterialEntrySchema.parse({
        ...effectiveBase,
        outline: [],
        headings: [],
        sections: [],
        summarySnippets: [],
        parseWarning: warning,
      });
    }
    const content = fs.readFileSync(file.path, "utf8");
    const parsed = parseTextDocument(content, file.path, label);
    return IndexedMaterialEntrySchema.parse({
      ...effectiveBase,
      ...parsed,
      outline: [],
    });
  }

  if (CODE_EXTENSIONS.has(ext)) {
    if (liveSizeBytes > MAX_TEXT_FILE_BYTES) {
      const warning = `Skipped code content parsing: file size (${liveSizeBytes} bytes) exceeds limit (${MAX_TEXT_FILE_BYTES} bytes)`;
      context.addWarning(`${file.path}: ${warning}`);
      return IndexedMaterialEntrySchema.parse({
        ...effectiveBase,
        outline: [],
        headings: [],
        sections: [],
        summarySnippets: [],
        parseWarning: warning,
      });
    }
    const content = fs.readFileSync(file.path, "utf8");
    const parsed = parseCodeDocument(content, label);
    return IndexedMaterialEntrySchema.parse({
      ...effectiveBase,
      ...parsed,
      outline: [],
    });
  }

  if (METADATA_ONLY_EXTENSIONS.has(ext)) {
    return IndexedMaterialEntrySchema.parse({
      ...base,
      outline: [],
      headings: [],
      sections: [],
      summarySnippets: [],
      parseWarning: `Only metadata indexed for ${ext} files`,
    });
  }

  return null;
}

/**
 * Recursively scan material roots and build a compact, searchable index.
 * Individual PDF/read failures are recorded as warnings/`parseWarning` and
 * never abort the whole run.
 */
export async function indexCourseMaterials(
  materialRoots: string[],
  options: IndexCourseMaterialsOptions = {},
): Promise<MaterialsIndex> {
  const now = options.now ?? (() => new Date());
  const timestamp = now().toISOString();
  const warnings: string[] = [];
  const addWarning = (message: string): void => {
    if (warnings.length < MAX_WARNINGS) {
      warnings.push(message);
    }
    options.onWarning?.(message);
  };

  const roots = materialRoots.map((root) => path.resolve(root));
  const files: ScannedFile[] = [];
  const seen = new Set<string>();
  scanMaterialRoots(roots, options, files, seen, addWarning);
  files.sort((a, b) => a.path.localeCompare(b.path));

  const context: IndexContext = {
    maxPdfPages: Math.max(
      1,
      Math.floor(options.maxPdfPages ?? DEFAULT_MAX_PDF_PAGES),
    ),
    timestamp,
    addWarning,
  };

  const entries: IndexedMaterialEntry[] = [];
  for (const file of files) {
    try {
      const entry = await indexSingleFile(file, context);
      if (entry) entries.push(entry);
    } catch (error) {
      const warning = truncateText(
        `Indexing failed: ${errorMessage(error)}`,
        300,
      );
      const parsedPath = path.parse(file.path);
      addWarning(`${file.path}: ${warning}`);
      entries.push(
        IndexedMaterialEntrySchema.parse({
          path: file.path,
          label: parsedPath.name || parsedPath.base,
          kind: classifyMaterial(file.path),
          sizeBytes: file.sizeBytes,
          mtimeMs: file.mtimeMs,
          outline: [],
          headings: [],
          sections: [],
          summarySnippets: [],
          lastIndexedAt: timestamp,
          parseWarning: warning,
        }),
      );
    }
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));

  return MaterialsIndexSchema.parse({
    generatedAt: timestamp,
    roots,
    entries,
    warnings,
  });
}

/* -------------------------------------------------------------------------- */
/* Search                                                                     */
/* -------------------------------------------------------------------------- */

interface SectionCandidate {
  title: string;
  snippet: string;
  pages: string;
  lines: string;
}

function scoreTextFields(
  titleLower: string,
  snippetLower: string,
  phrase: string,
  tokens: string[],
): number {
  let score = 0;
  if (phrase.length > 0) {
    if (titleLower.includes(phrase)) score += 8;
    if (snippetLower.includes(phrase)) score += 4;
  }
  for (const token of tokens) {
    if (titleLower.includes(token)) score += 4;
    if (snippetLower.includes(token)) score += 1;
  }
  return score;
}

export function searchMaterialsIndex(
  index: MaterialsIndex,
  query: string,
  opts: MaterialSearchOptions = {},
): MaterialSearchResult[] {
  const normalizedQuery = collapseWhitespace(query).toLowerCase();
  if (normalizedQuery.length === 0) return [];

  const tokens = Array.from(
    new Set(normalizedQuery.match(/[\p{L}\p{N}_]+/gu) ?? []),
  );
  if (tokens.length === 0) return [];

  const limit =
    opts.limit === undefined
      ? 10
      : Math.min(100, Math.floor(opts.limit));
  if (limit <= 0) return [];

  const allowedKinds =
    opts.kind === undefined
      ? undefined
      : new Set(Array.isArray(opts.kind) ? opts.kind : [opts.kind]);

  const results: MaterialSearchResult[] = [];

  for (const entry of index.entries) {
    if (allowedKinds && !allowedKinds.has(entry.kind)) continue;

    const labelLower = entry.label.toLowerCase();
    const pathLower = entry.path.toLowerCase();
    const summaryJoined = entry.summarySnippets.join(" ").toLowerCase();
    const headingTitles = [
      ...entry.headings.map((heading) => heading.title),
      ...entry.outline.map((heading) => heading.title),
    ];
    const headingJoined = headingTitles.join(" ").toLowerCase();
    const sectionsJoined = entry.sections
      .map((section) => `${section.title} ${section.snippet}`)
      .join(" ")
      .toLowerCase();

    const fullText = collapseWhitespace(
      [
        entry.label,
        entry.path,
        ...entry.summarySnippets,
        ...headingTitles,
        ...entry.sections.map(
          (section) => `${section.title} ${section.snippet}`,
        ),
      ].join(" "),
    ).toLowerCase();

    if (!tokens.every((token) => fullText.includes(token))) continue;

    let entryScore = 0;
    if (labelLower.includes(normalizedQuery)) entryScore += 12;
    if (pathLower.includes(normalizedQuery)) entryScore += 4;
    if (summaryJoined.includes(normalizedQuery)) entryScore += 3;
    if (headingJoined.includes(normalizedQuery)) entryScore += 4;
    for (const token of tokens) {
      if (labelLower.includes(token)) entryScore += 6;
      if (pathLower.includes(token)) entryScore += 1;
      if (summaryJoined.includes(token)) entryScore += 1;
      if (headingJoined.includes(token)) entryScore += 2;
      if (sectionsJoined.includes(token)) entryScore += 1;
    }

    const candidates: SectionCandidate[] = entry.sections.map((section) => ({
      title: section.title,
      snippet: section.snippet,
      pages: rangeText(section.page, section.endPage),
      lines: rangeText(section.line, section.endLine),
    }));
    for (const heading of entry.outline) {
      candidates.push({
        title: heading.title,
        snippet: heading.snippet ?? "",
        pages: rangeText(heading.page, heading.endPage),
        lines: rangeText(heading.line, heading.endLine),
      });
    }

    const scoredMatches: Array<{
      match: MaterialSearchMatch;
      score: number;
      order: number;
    }> = [];
    candidates.forEach((candidate, order) => {
      const titleLower = collapseWhitespace(candidate.title).toLowerCase();
      const snippetLower = collapseWhitespace(candidate.snippet).toLowerCase();
      const matchScore = scoreTextFields(
        titleLower,
        snippetLower,
        normalizedQuery,
        tokens,
      );
      if (matchScore <= 0) return;
      scoredMatches.push({
        match: {
          section: candidate.title || entry.label,
          pages: candidate.pages,
          lines: candidate.lines,
          snippet: candidate.snippet,
        },
        score: matchScore,
        order,
      });
    });

    scoredMatches.sort((a, b) => b.score - a.score || a.order - b.order);

    const dedupedMatches: MaterialSearchMatch[] = [];
    const seenMatches = new Set<string>();
    for (const scored of scoredMatches) {
      if (dedupedMatches.length >= 6) break;
      const key = `${scored.match.section}|${scored.match.pages}|${scored.match.lines}|${scored.match.snippet}`;
      if (seenMatches.has(key)) continue;
      seenMatches.add(key);
      dedupedMatches.push(scored.match);
    }

    if (dedupedMatches.length === 0 && entryScore > 0) {
      const firstSection = entry.sections[0];
      dedupedMatches.push({
        section: firstSection?.title || entry.label,
        pages: firstSection
          ? rangeText(firstSection.page, firstSection.endPage)
          : "",
        lines: firstSection
          ? rangeText(firstSection.line, firstSection.endLine)
          : "",
        snippet:
          firstSection?.snippet || entry.summarySnippets[0] || entry.label,
      });
    }

    const sectionScore = scoredMatches
      .slice(0, 6)
      .reduce((sum, item) => sum + item.score, 0);
    const score = entryScore + sectionScore;
    if (score <= 0) continue;

    results.push({
      path: entry.path,
      label: entry.label,
      kind: entry.kind,
      score,
      matches: dedupedMatches,
    });
  }

  results.sort(
    (a, b) => b.score - a.score || a.path.localeCompare(b.path),
  );
  return results.slice(0, limit);
}
