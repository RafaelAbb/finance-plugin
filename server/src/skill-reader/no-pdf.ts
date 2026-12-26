// Stands in for the PDF library in the skills' statement reader, which runs with no install.
export function getDocument(): never {
  throw new Error("This reader can't open PDF files. Use the bank's xlsx, CSV or .xls export, or send the PDF to the finance server.");
}
