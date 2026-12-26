// Builds the skills' statement reader: one file that runs on Node 22 with no install.
//   node scripts/build-skill-reader.mjs [outfile]
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
export async function buildReader(outfile = here("../../skills/finance-import/scripts/read-statement.mjs")) {
  await build({
    entryPoints: [here("../src/skill-reader/main.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile,
    // The PDF library is large and not needed: the reader says it can't open PDF files.
    alias: { "pdfjs-dist/legacy/build/pdf.mjs": here("../src/skill-reader/no-pdf.ts") },
    legalComments: "inline",
    banner: {
      js: "// Built from server/src/skill-reader (npm run build:skill-reader). Do not edit. Licence: PolyForm Noncommercial 1.0.0 (LICENSE). Includes code from Penny, MIT, (c) 2026 Sergey Bar (NOTICE.md).",
    },
    logLevel: "warning",
  });
  return outfile;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await buildReader(process.argv[2]);
