# Third-party code

## Penny
Parts of `server/src/vendor/penny/` are copied from Penny, and the statement column words and
card-bill patterns in `server/src/parse/` are adapted from it. Each file says what it took.
The skills' statement reader (`skills/finance-import/scripts/read-statement.mjs`) is built from that
code too, so this notice covers it.

Source: https://github.com/Sergey-Bar/Penny (commit fde879cea1ab43a50c909f0de9571aebd8f84d19)

MIT License

Copyright (c) 2026 Sergey Bar

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Runtime dependencies
Installed from npm, each under its own licence (all permissive: MIT, ISC, BSD, Apache-2.0):
- Model Context Protocol TypeScript SDK (`@modelcontextprotocol/sdk`), MIT.
- Express, MIT. Zod, MIT.
- PDF.js (`pdfjs-dist`), Apache-2.0, reads statement PDFs.

## simple-liquid-glass
`server/assets/glass.js` is the web component of simple-liquid-glass 6.0.0 (dist/web-component.esm.js
as published on npm, without its source-map line), used for the glass menu of the home page. MIT
License, Copyright (c) 2025 lucaperullo. It bundles code adapted from other MIT projects; their notices
are in `server/assets/glass-THIRD_PARTY_NOTICES.txt`, and the server serves both at `/glass-licenses.txt`.

## Lucide
`server/assets/cat-icons.js` holds a subset of the Lucide icons (lucide-static 1.96.0), used for
the category icons on the dashboard.

Source: https://lucide.dev (https://github.com/lucide-icons/lucide)

ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## Actual Budget
`server/src/vendor/actual/title.ts` (how imported payee names are put in title case) is copied from
Actual Budget. The import
matching in `server/src/ledger/own.ts` follows Actual's documented behaviour (an imported id matches
a row in the same account; a matched row keeps its own payee, category and notes), written anew.
`server/src/vendor/actual/match.ts` (duplicate matching on import: the 7-day search for a row with
the same amount, same payee first, nearest date first) is adapted from
packages/loot-core/src/server/accounts/sync.ts (matchTransactions, compareFuzzyMatchCandidates).
`server/src/vendor/actual/learn.ts` (learning a payee's category from its latest rows) is adapted
from packages/loot-core/src/server/transactions/transaction-rules.ts (getProbableCategory,
updateCategoryRules). `server/test/unit/actual-logic.test.ts` follows Actual's tests for both.

Source: https://github.com/actualbudget/actual (packages/loot-core/src/server/accounts/title, via
@actual-app/api 26.12.0)

MIT License

Copyright James Long

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
