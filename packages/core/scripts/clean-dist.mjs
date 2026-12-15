import fs from "node:fs";
import path from "node:path";

const packageDir = path.resolve(import.meta.dirname, "..");
const distDir = path.join(packageDir, "dist");

fs.rmSync(distDir, { recursive: true, force: true });
