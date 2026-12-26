import { decodeStatementText, parseCsv, sniffFileKind } from "../vendor/penny/csv.js";
import { parseHtmlTable } from "../vendor/penny/html.js";
import { readXlsx } from "../vendor/penny/xlsx.js";
import { readPdfTable } from "./pdf.js";

export class UnsupportedFileError extends Error {
  constructor(
    public readonly code: "pdf" | "xls-binary" | "empty",
    message: string,
  ) {
    super(message);
  }
}

/**
 * Raw rows of a statement file. File names lie (an ".xls" from a bank is often HTML or xlsx),
 * so the bytes decide how the file is read.
 */
export async function readTable(bytes: Uint8Array): Promise<string[][]> {
  if (bytes.length === 0) throw new UnsupportedFileError("empty", "The file is empty.");
  const kind = sniffFileKind(bytes);
  if (kind === "xlsx") return readXlsx(bytes);
  if (kind === "pdf") {
    const rows = await readPdfTable(bytes);
    if (rows.length === 0) {
      throw new UnsupportedFileError(
        "pdf",
        "This PDF has no readable text (it may be a scan). Export the transactions as Excel or CSV instead.",
      );
    }
    return rows;
  }
  const text = decodeStatementText(bytes);
  if (/<table/i.test(text)) return parseHtmlTable(text);
  if (kind === "xls") {
    throw new UnsupportedFileError(
      "xls-binary",
      "This is an old binary Excel (.xls) file, which the importer cannot read yet. Open it in Excel or LibreOffice and save it as .xlsx or CSV, then upload again.",
    );
  }
  return parseCsv(text);
}
