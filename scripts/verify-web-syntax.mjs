import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import ts from "typescript";

const roots = ["apps/web/src", "apps/web/next.config.ts"];
const files = [];
function walk(entry) {
  if (!fs.existsSync(entry)) return;
  const stat = fs.statSync(entry);
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(entry)) walk(path.join(entry, name));
    return;
  }
  if (/\.(ts|tsx)$/.test(entry) && !/\.d\.ts$/.test(entry)) files.push(entry);
}
for (const root of roots) walk(root);
let failed = false;
for (const file of files) {
  const result = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  });
  const errors = (result.diagnostics ?? []).filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
  if (errors.length) {
    failed = true;
    console.error(`FAIL ${file}`);
    for (const error of errors) console.error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
  } else {
    console.log(`PASS syntax ${file}`);
  }
}
if (failed) process.exit(1);
console.log(`PASS syntax check for ${files.length} TypeScript/TSX source files (syntax only; not a type-check).`);
