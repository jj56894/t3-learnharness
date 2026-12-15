import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import {
  MAX_PDF_FILE_BYTES,
  MAX_TEXT_FILE_BYTES,
  classifyMaterial,
  indexCourseMaterials,
  searchMaterialsIndex,
} from "../src/material-indexer.js";
import type {
  IndexedMaterialEntry,
  MaterialsIndex,
} from "../src/schemas.js";
import {
  createMinimalPdf,
  createTempDir,
  writeFile,
} from "./test-helpers.js";

test("classifyMaterial detects exams, slides, notes, code, and PDFs", () => {
  assert.equal(classifyMaterial("course/final-exam.pdf"), "exam");
  assert.equal(classifyMaterial("midterm1.pdf"), "exam");
  assert.equal(classifyMaterial("materials/kolokvij-1.pdf"), "exam");
  assert.equal(classifyMaterial("ispiti/rok-2024.pdf"), "exam");
  assert.equal(classifyMaterial("quiz1.pdf"), "exam");
  assert.equal(classifyMaterial("slides/lecture1.pdf"), "slides");
  assert.equal(classifyMaterial("predavanja2.md"), "slides");
  assert.equal(classifyMaterial("deck.pptx"), "slides");
  assert.equal(classifyMaterial("notes/week1.md"), "notes");
  assert.equal(classifyMaterial("bilješke.md"), "notes");
  assert.equal(classifyMaterial("summary.txt"), "notes");
  assert.equal(classifyMaterial("README.md"), "notes");
  assert.equal(classifyMaterial("src/index.ts"), "code");
  assert.equal(classifyMaterial("scripts/train.py"), "code");
  assert.equal(classifyMaterial("papers/handout.pdf"), "pdf");
  assert.equal(classifyMaterial("images/diagram.png"), "other");
});

test("indexCourseMaterials indexes text, markdown, code, and PDFs while skipping secrets/ignored dirs", async (t) => {
  const dir = createTempDir(t, "t3lh-mi-index");
  const materialsRoot = path.join(dir, "materials");
  const notesRoot = path.join(materialsRoot, "notes");
  const missingRoot = path.join(dir, "missing-root");
  const fixedNow = new Date("2025-05-01T12:00:00.000Z");

  writeFile(
    path.join(notesRoot, "recursion.md"),
    [
      "# Recursion",
      "Recursion is when a function calls itself.",
      "",
      "## Base case",
      "Every recursive function needs a base case to stop.",
      "",
      "## Call stack",
      "Stack frames track recursive calls.",
    ].join("\n"),
  );
  writeFile(
    path.join(materialsRoot, "slides", "lecture1.md"),
    [
      "# Graph traversals",
      "Breadth first search visits nodes by level.",
    ].join("\n"),
  );
  writeFile(
    path.join(materialsRoot, "exams", "midterm-2025.pdf"),
    Buffer.from("this is definitively not a valid pdf file"),
  );
  writeFile(
    path.join(materialsRoot, "papers", "handout.pdf"),
    createMinimalPdf("Recursion and the call stack"),
  );
  writeFile(
    path.join(materialsRoot, "code", "app.ts"),
    [
      "export function factorial(n: number): number {",
      "  if (n <= 1) return 1;",
      "  return n * factorial(n - 1);",
      "}",
      "",
      "export class Counter {",
      "  count = 0;",
      "}",
    ].join("\n"),
  );
  writeFile(
    path.join(materialsRoot, "code", "script.py"),
    [
      "# helper",
      "def greet(name):",
      '    return f"hello {name}"',
      "",
      "class Greeter:",
      "    pass",
    ].join("\n"),
  );
  writeFile(
    path.join(materialsRoot, "plain", "study-notes.txt"),
    [
      "1. Introduction",
      "These are study notes about algorithms.",
      "2. Complexity",
      "Big-O describes growth rates.",
    ].join("\n"),
  );
  writeFile(
    path.join(materialsRoot, "plain", "paper.tex"),
    [
      "\\section{Graphs}",
      "A graph has vertices and edges.",
      "\\subsection{BFS}",
      "Breadth first search visits neighbors first.",
    ].join("\n"),
  );
  writeFile(
    path.join(materialsRoot, "slides", "deck.pptx"),
    Buffer.from("binary presentation placeholder"),
  );

  // Ignored/secret material.
  writeFile(path.join(materialsRoot, ".git", "config"), "[core]");
  writeFile(path.join(materialsRoot, "node_modules", "pkg", "README.md"), "# Dep");
  writeFile(path.join(materialsRoot, "dist", "output.md"), "# Output");
  writeFile(path.join(materialsRoot, "build", "output.md"), "# Output");
  writeFile(path.join(materialsRoot, ".next", "cache.md"), "# Cache");
  writeFile(path.join(materialsRoot, ".env"), "SECRET=1");
  writeFile(path.join(materialsRoot, "auth.json"), "{}");
  writeFile(path.join(materialsRoot, "secret.pem"), "key");
  writeFile(path.join(materialsRoot, "notes", "credential-notes.md"), "# Secret");
  writeFile(path.join(materialsRoot, "images", "diagram.png"), "png");
  writeFile(path.join(materialsRoot, ".hidden.md"), "# Hidden");

  const index = await indexCourseMaterials(
    [materialsRoot, notesRoot, missingRoot],
    { now: () => fixedNow },
  );

  assert.equal(index.version, 1);
  assert.equal(index.generatedAt, fixedNow.toISOString());
  assert.deepEqual(index.roots, [
    path.resolve(materialsRoot),
    path.resolve(notesRoot),
    path.resolve(missingRoot),
  ]);
  assert.ok(
    index.warnings.some((warning) => warning.includes("missing-root")),
  );

  const relativePaths = index.entries
    .map((entry) =>
      path.relative(materialsRoot, entry.path).replace(/\\/g, "/"),
    )
    .sort();
  assert.deepEqual(relativePaths, [
    "code/app.ts",
    "code/script.py",
    "exams/midterm-2025.pdf",
    "notes/recursion.md",
    "papers/handout.pdf",
    "plain/paper.tex",
    "plain/study-notes.txt",
    "slides/deck.pptx",
    "slides/lecture1.md",
  ]);

  const byName = new Map(
    index.entries.map((entry) => [path.basename(entry.path), entry]),
  );
  for (const entry of index.entries) {
    assert.equal(entry.lastIndexedAt, fixedNow.toISOString());
    assert.ok(entry.sizeBytes > 0);
    assert.ok(entry.mtimeMs > 0);
  }

  const recursion = byName.get("recursion.md");
  assert.ok(recursion);
  assert.equal(recursion.kind, "notes");
  assert.deepEqual(
    recursion.headings.map((heading) => heading.title),
    ["Recursion", "Base case", "Call stack"],
  );
  assert.deepEqual(
    recursion.headings.map((heading) => heading.line),
    [1, 4, 7],
  );
  assert.deepEqual(
    recursion.headings.map((heading) => heading.endLine),
    [3, 6, 8],
  );
  assert.equal(recursion.sections.length, 3);
  assert.ok(
    recursion.sections[0].snippet.includes(
      "Recursion is when a function calls itself.",
    ),
  );
  assert.equal(recursion.sections[0].line, 2);
  assert.ok(
    recursion.summarySnippets.some((snippet) =>
      snippet.includes("Recursion is when"),
    ),
  );

  const lecture = byName.get("lecture1.md");
  assert.ok(lecture);
  assert.equal(lecture.kind, "slides");
  assert.ok(
    lecture.sections.some((section) =>
      section.snippet.includes("Breadth first search"),
    ),
  );

  const corruptPdf = byName.get("midterm-2025.pdf");
  assert.ok(corruptPdf);
  assert.equal(corruptPdf.kind, "exam");
  assert.match(corruptPdf.parseWarning ?? "", /PDF parse failed/);
  assert.equal(corruptPdf.pageCount, undefined);
  assert.deepEqual(corruptPdf.sections, []);
  assert.deepEqual(corruptPdf.headings, []);

  const validPdf = byName.get("handout.pdf");
  assert.ok(validPdf);
  assert.equal(validPdf.kind, "pdf");
  assert.equal(validPdf.pageCount, 1);
  assert.equal(validPdf.sections.length, 1);
  assert.equal(validPdf.sections[0].page, 1);
  assert.ok(validPdf.sections[0].snippet.includes("Recursion"));
  assert.ok(
    validPdf.summarySnippets.some((snippet) => snippet.includes("Recursion")),
  );
  assert.equal(validPdf.parseWarning, undefined);

  const appTs = byName.get("app.ts");
  assert.ok(appTs);
  assert.equal(appTs.kind, "code");
  assert.ok(
    appTs.headings.some((heading) => heading.title.includes("function factorial")),
  );
  assert.ok(
    appTs.headings.some((heading) => heading.title.includes("class Counter")),
  );
  assert.deepEqual(
    appTs.headings.map((heading) => heading.line),
    [1, 6],
  );
  assert.equal(appTs.sections.length, 2);

  const python = byName.get("script.py");
  assert.ok(python);
  assert.equal(python.kind, "code");
  assert.ok(python.headings.some((heading) => heading.title.includes("def greet")));
  assert.ok(python.headings.some((heading) => heading.title.includes("class Greeter")));

  const txt = byName.get("study-notes.txt");
  assert.ok(txt);
  assert.equal(txt.kind, "notes");
  assert.ok(txt.headings.some((heading) => heading.title === "1. Introduction"));
  assert.ok(txt.sections.some((section) => section.snippet.includes("Big-O")));

  const tex = byName.get("paper.tex");
  assert.ok(tex);
  assert.equal(tex.kind, "other");
  assert.deepEqual(
    tex.headings.map((heading) => heading.title),
    ["Graphs", "BFS"],
  );
  assert.deepEqual(
    tex.headings.map((heading) => heading.level),
    [2, 3],
  );
  assert.ok(tex.sections.some((section) => section.snippet.includes("vertices")));

  const pptx = byName.get("deck.pptx");
  assert.ok(pptx);
  assert.equal(pptx.kind, "slides");
  assert.match(pptx.parseWarning ?? "", /Only metadata indexed/);
  assert.deepEqual(pptx.sections, []);
});

function makeEntry(
  partial: Partial<IndexedMaterialEntry> &
    Pick<IndexedMaterialEntry, "path" | "label" | "kind" | "sections">,
): IndexedMaterialEntry {
  return {
    path: partial.path,
    label: partial.label,
    kind: partial.kind,
    sizeBytes: partial.sizeBytes ?? 100,
    mtimeMs: partial.mtimeMs ?? 1_700_000_000_000,
    outline: partial.outline ?? [],
    headings: partial.headings ?? [],
    sections: partial.sections,
    summarySnippets: partial.summarySnippets ?? [],
    lastIndexedAt:
      partial.lastIndexedAt ?? "2025-01-01T00:00:00.000Z",
    ...(partial.pageCount !== undefined ? { pageCount: partial.pageCount } : {}),
    ...(partial.lineCount !== undefined ? { lineCount: partial.lineCount } : {}),
    ...(partial.parseWarning !== undefined
      ? { parseWarning: partial.parseWarning }
      : {}),
  };
}

test("searchMaterialsIndex scores case-insensitively with matches and filters", () => {
  const index: MaterialsIndex = {
    version: 1,
    generatedAt: "2025-01-01T00:00:00.000Z",
    roots: ["/course/materials"],
    warnings: [],
    entries: [
      makeEntry({
        path: "/course/materials/notes/recursion.md",
        label: "recursion",
        kind: "notes",
        lineCount: 8,
        headings: [
          { title: "Recursion", level: 1, line: 1, endLine: 3 },
          { title: "Base case", level: 2, line: 4, endLine: 6 },
        ],
        sections: [
          {
            title: "Recursion",
            level: 1,
            line: 2,
            endLine: 4,
            snippet:
              "Recursion is when a function calls itself. Every recursive function needs a base case.",
          },
          {
            title: "Base case",
            level: 2,
            line: 5,
            endLine: 6,
            snippet: "A base case stops the recursion.",
          },
        ],
        summarySnippets: ["Recursion is when a function calls itself."],
      }),
      makeEntry({
        path: "/course/materials/papers/handout.pdf",
        label: "handout",
        kind: "pdf",
        pageCount: 2,
        outline: [{ title: "Base case", level: 1, page: 2 }],
        headings: [{ title: "Base case", level: 1, page: 2 }],
        sections: [
          {
            title: "Recursion and the call stack",
            level: 1,
            page: 1,
            endPage: 1,
            snippet: "Recursion uses a call stack. A base case stops it.",
          },
        ],
        summarySnippets: ["Recursion uses a call stack."],
      }),
      makeEntry({
        path: "/course/materials/code/app.ts",
        label: "app",
        kind: "code",
        lineCount: 4,
        sections: [
          {
            title: "export function factorial(n)",
            level: 1,
            line: 1,
            endLine: 4,
            snippet: "return n * factorial(n - 1); recursion example",
          },
        ],
        summarySnippets: ["export function factorial(n)"],
      }),
      makeEntry({
        path: "/course/materials/slides/lecture1.md",
        label: "lecture1",
        kind: "slides",
        sections: [
          {
            title: "Graph traversal",
            level: 1,
            line: 1,
            endLine: 2,
            snippet: "Breadth first search visits nodes by level.",
          },
        ],
      }),
      makeEntry({
        path: "/course/materials/exams/midterm-2025.pdf",
        label: "midterm-2025",
        kind: "exam",
        sections: [],
        parseWarning: "PDF parse failed: corrupt",
      }),
    ],
  };

  const results = searchMaterialsIndex(index, "RECURSION");
  assert.ok(results.length >= 3);
  assert.ok(results[0].path.endsWith("recursion.md"));
  for (let index = 1; index < results.length; index += 1) {
    assert.ok(results[index - 1].score >= results[index].score);
  }

  const recursionResult = results.find((result) =>
    result.path.endsWith("recursion.md"),
  );
  assert.ok(recursionResult);
  assert.equal(recursionResult.kind, "notes");
  const recursionMatch = recursionResult.matches.find(
    (match) => match.section === "Recursion",
  );
  assert.ok(recursionMatch);
  assert.equal(recursionMatch.lines, "2-4");
  assert.equal(recursionMatch.pages, "");
  assert.ok(recursionMatch.snippet.includes("Recursion is when"));

  const pdfResult = results.find((result) => result.path.endsWith("handout.pdf"));
  assert.ok(pdfResult);
  assert.equal(pdfResult.kind, "pdf");
  const pdfMatch = pdfResult.matches.find((match) => match.pages === "1");
  assert.ok(pdfMatch);
  assert.equal(pdfMatch.lines, "");

  const phraseResults = searchMaterialsIndex(index, "base case recursion");
  assert.ok(phraseResults.length >= 2);
  assert.ok(phraseResults[0].path.endsWith("recursion.md"));
  assert.ok(phraseResults.some((result) => result.path.endsWith("handout.pdf")));

  const pdfOnly = searchMaterialsIndex(index, "recursion", { kind: "pdf" });
  assert.deepEqual(
    pdfOnly.map((result) => path.basename(result.path)),
    ["handout.pdf"],
  );

  const slideless = searchMaterialsIndex(index, "recursion", {
    kind: ["notes", "code"],
  });
  assert.deepEqual(
    slideless.map((result) => path.basename(result.path)).sort(),
    ["app.ts", "recursion.md"],
  );

  const limited = searchMaterialsIndex(index, "recursion", { limit: 1 });
  assert.equal(limited.length, 1);
  assert.ok(limited[0].path.endsWith("recursion.md"));

  assert.deepEqual(searchMaterialsIndex(index, "   "), []);
  assert.deepEqual(searchMaterialsIndex(index, "dijkstra"), []);
  assert.deepEqual(searchMaterialsIndex(index, "recursion", { limit: 0 }), []);
});

test("PDF indexing emits zero stdout/stderr contamination in a child process", (t) => {
  const dir = createTempDir(t, "t3lh-mi-stdout");
  const validPdf = path.join(dir, "valid.pdf");
  const corruptPdf = path.join(dir, "corrupt.pdf");
  writeFile(validPdf, createMinimalPdf("Quiet PDF parsing"));
  writeFile(corruptPdf, Buffer.from("not a pdf at all"));

  const moduleUrl = new URL("../src/material-indexer.js", import.meta.url).href;
  const script = `
    const { indexCourseMaterials } = await import(${JSON.stringify(moduleUrl)});
    const index = await indexCourseMaterials(
      [${JSON.stringify(validPdf)}, ${JSON.stringify(corruptPdf)}],
      { now: () => new Date("2025-01-01T00:00:00.000Z") }
    );
    if (index.entries.length !== 2) {
      throw new Error("unexpected entry count " + index.entries.length);
    }
  `;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("indexCourseMaterials rejects filesystem roots, symlink roots, secret symlinks, and oversized files", async (t) => {
  const dir = createTempDir(t, "t3lh-mi-hardening");
  const realRoot = path.join(dir, "real-materials");
  writeFile(path.join(realRoot, "secret-sharing.md"), "# Shamir Secret Sharing\nSafe CS topic.\n");

  // Oversized text file (> 5 MiB) and oversized PDF (> 50 MiB) using sparse truncation.
  const hugeMd = path.join(realRoot, "huge-notes.md");
  writeFile(hugeMd, "# Huge\n");
  fs.truncateSync(hugeMd, MAX_TEXT_FILE_BYTES + 1024);

  const hugePdf = path.join(realRoot, "huge-slides.pdf");
  writeFile(hugePdf, "%PDF-1.4\n");
  fs.truncateSync(hugePdf, MAX_PDF_FILE_BYTES + 1024);

  const fsRoot = path.parse(dir).root;
  const symlinkRoot = path.join(dir, "symlink-materials");
  let symlinkCreated = false;
  try {
    fs.symlinkSync(
      realRoot,
      symlinkRoot,
      process.platform === "win32" ? "junction" : "dir",
    );
    symlinkCreated = true;
  } catch {
    symlinkCreated = false;
  }

  const roots = symlinkCreated ? [fsRoot, symlinkRoot, realRoot] : [fsRoot, realRoot];
  const index = await indexCourseMaterials(roots, {
    now: () => new Date("2025-05-01T12:00:00.000Z"),
  });

  assert.ok(
    index.warnings.some((warning) => /filesystem root is not allowed/i.test(warning)),
    "expected warning for filesystem root",
  );
  if (symlinkCreated) {
    assert.ok(
      index.warnings.some((warning) =>
        /symbolic link roots are not allowed/i.test(warning),
      ),
      "expected warning for symlink root",
    );
  }

  const byName = new Map(
    index.entries.map((entry) => [path.basename(entry.path), entry]),
  );
  assert.ok(byName.has("secret-sharing.md"), "legitimate CS study notes must be indexed");

  const hugeMdEntry = byName.get("huge-notes.md");
  assert.ok(hugeMdEntry);
  assert.match(hugeMdEntry.parseWarning ?? "", /exceeds limit/i);
  assert.deepEqual(hugeMdEntry.sections, []);

  const hugePdfEntry = byName.get("huge-slides.pdf");
  assert.ok(hugePdfEntry);
  assert.match(hugePdfEntry.parseWarning ?? "", /exceeds limit/i);
  assert.deepEqual(hugePdfEntry.sections, []);
});
