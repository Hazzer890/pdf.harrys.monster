# Resize Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn "Resize to A4" into "Resize pages": seven paper layouts from one dropdown, two of them two pages per sheet.

**Architecture:** `resizeToA4(buf)` in `js/pdf-ops.js` becomes `resizePdf(buf, { size, perSheet })`. One private helper fits a source page into a rectangle as viewed, and both layouts call it. The panel file gains a `<select>` and maps each option to `{ size, perSheet }`.

**Tech Stack:** Plain ES modules, vendored pdf-lib, `node --test`. No build step, no new dependency.

**Spec:** `docs/superpowers/specs/2026-11-30-page-sizes-design.md`

## Global Constraints

- Sizes in points, short side first: A4 `595.276 × 841.890`, A3 `841.890 × 1190.551`, A5 `419.528 × 595.276`, Letter `612 × 792`, Legal `612 × 1008`.
- "As viewed" is the crop box turned by the page's rotate flag. A square page counts as portrait.
- Output pages carry no rotate flag.
- The pdf-lib import stays lazy in the panel (`await import('../pdf-ops.js')` inside `busy()`), as in every other tool.
- No em dashes in UI copy or docs.
- No commits until Harry asks.

## Review Focus

1. **Size and perSheet arrive from the DOM.** `perSheet: '2'` must behave as `2`. An unknown size or a perSheet other than 1 or 2 must be rejected with a readable message. Test in Task 1.
2. **Odd page count, two per sheet.** Three pages give two sheets and the last sheet holds one page. Test in Task 1.
3. **Negative rotate flag.** A page with rotate `-90` is treated as `270`. Test in Task 1.
4. **Zero-area crop box.** The page takes a blank slot. The output must contain no `NaN`. Test in Task 1.
5. **Mixed pair.** A portrait page followed by a landscape page: the landscape page is fitted inside its half and does not overlap the first. Not observable from pdf-lib, so Task 3 checks it in the rendered image.

---

### Task 1: `resizePdf` in `js/pdf-ops.js`

**Files:**
- Modify: `js/pdf-ops.js` (replace `A4` at line 3 and `resizeToA4` at lines 146 to 162)
- Test: `test/pdf-ops.test.mjs` (replace the two `resizeToA4` tests at lines 156 to 185, update the import)

**Interfaces:**
- Produces: `export const PAGE_SIZES = { a4, a3, a5, letter, legal }`, each `[short, long]` in points.
- Produces: `export async function resizePdf(buf: Uint8Array, { size: keyof PAGE_SIZES, perSheet?: 1 | 2 }): Promise<Uint8Array>`. Throws `Error('Unknown page size.')` or `Error('Pages per sheet must be 1 or 2.')`.
- Removes: `A4`, `resizeToA4`. Nothing outside the test file and `js/tools/a4.js` uses them.

- [ ] **Step 1: Write the failing tests**

Add a fixture helper beside the existing ones, then the tests. `dims` returns rounded `[width, height]` per output page.

```js
/** Pages with content, so they are embeddable. spec: [w, h, rotate?, cropBox?] */
async function makeDrawn(specs) {
  const doc = await PDFDocument.create();
  for (const [w, h, rot = 0, crop] of specs) {
    const p = doc.addPage([w, h]);
    p.drawRectangle({ x: 10, y: 10, width: 50, height: 50 });
    p.setRotation(degrees(rot));
    if (crop) p.setCropBox(...crop);
  }
  return doc.save();
}
const dims = async bytes => (await PDFDocument.load(bytes)).getPages()
  .map(p => [Math.round(p.getWidth()), Math.round(p.getHeight())]);
```

| Test name | Input | Assert |
|---|---|---|
| `resizePdf gives each standard size` | `[[200, 300]]`, each key of `PAGE_SIZES` | `dims` equals `[[595,842]]`, `[[842,1191]]`, `[[420,595]]`, `[[612,792]]`, `[[612,1008]]`; page has `/Contents` with `size() > 0` |
| `resizePdf follows the page's orientation` | `[[1200, 400], [200, 200]]`, a4 | `[[842,595],[595,842]]` |
| `resizePdf turns a rotated page upright` | `[[400, 700, 90], [400, 700, -90], [400, 700, 180]]`, a4 | `[[842,595],[842,595],[595,842]]`; every output `getRotation().angle === 0` |
| `resizePdf sizes by the crop box` | `[[600, 600, 0, [0, 0, 400, 200]]]`, a4 | `[[842,595]]` |
| `resizePdf keeps a contentless page as a blank page` | the existing test, with `resizePdf(…, { size: 'a4' })` | unchanged assertions |
| `resizePdf puts two pages on each sheet` | 3 × `[400, 700]`, a4, `perSheet: '2'` | `[[842,595],[842,595]]` |
| `resizePdf stacks landscape pages two per sheet` | 2 × `[700, 400]`, a3, `perSheet: 2` | `[[842,1191]]` |
| `resizePdf gives a zero-area page a blank slot` | `[[400, 700, 0, [0, 0, 0, 0]]]`, a4 | 1 page; `!page.node.Contents()` |
| `resizePdf rejects a bad size or layout` | `{ size: 'a9' }`, `{ size: 'a4', perSheet: 3 }` | rejects `/Unknown page size/`, `/Pages per sheet must be 1 or 2/` |

- [ ] **Step 2: Run to verify they fail**

Run: `npm test`
Expected: FAIL, `resizePdf` is not exported.

- [ ] **Step 3: Implement**

The tests do not determine the placement, so it is given here. It was checked by rendering pages at 0, 90, 180 and 270 degrees.

```js
/** Crop box size as a viewer shows it: [width, height, rotation in 0..270]. */
function viewed(page) {
  const { width, height } = page.getCropBox();
  const r = ((page.getRotation().angle % 360) + 360) % 360;
  return r % 180 ? [height, width, r] : [width, height, r];
}

/** Draw `src` scaled to fit and centred in the cell, turned the way it is viewed. */
async function placePage(out, sheet, src, cx, cy, cw, ch) {
  const c = src.getCropBox();
  const [vw, vh, r] = viewed(src);
  // embedPages defers the real work to save(), so a page with no content
  // stream must be detected here rather than caught.
  if (!src.node.Contents() || !(vw > 0 && vh > 0)) return;
  const [emb] = await out.embedPages([src],
    [{ left: c.x, bottom: c.y, right: c.x + c.width, top: c.y + c.height }]);
  const s = Math.min(cw / vw, ch / vh);
  const W = vw * s, H = vh * s;
  // drawPage rotates about its own origin, so the origin moves to whichever
  // corner of the fitted box the stored bottom-left ends up in.
  sheet.drawPage(emb, {
    x: cx + (cw - W) / 2 + (r === 180 || r === 270 ? W : 0),
    y: cy + (ch - H) / 2 + (r === 90 || r === 180 ? H : 0),
    width: c.width * s, height: c.height * s, rotate: degrees(-r),
  });
}
```

`resizePdf` walks the source pages `perSheet` at a time. The first page of each group decides the sheet: landscape as viewed gives a landscape sheet for one per sheet and a portrait sheet for two per sheet, and the reverse for portrait. One per sheet uses the whole sheet as the cell. Two per sheet uses left then right halves on a landscape sheet, and top then bottom halves on a portrait sheet.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test`
Expected: all pass, 0 fail.

### Task 2: Panel, tab and docs

**Files:**
- Rename: `js/tools/a4.js` to `js/tools/resize.js` (`git mv`)
- Modify: `js/app.js:6` and `js/app.js:58`, `index.html:72` and `index.html:125-130`, `README.md:3`

**Interfaces:**
- Consumes: `resizePdf(buf, { size, perSheet })` from Task 1.

- [ ] **Step 1: Rename the tool id from `a4` to `resize`** in the tab button, the panel section, `app.js` and the panel file's `ID`.

- [ ] **Step 2: Add the dropdown.** Options in this order, keyed by file suffix:

| Key | Label | size | perSheet |
|---|---|---|---|
| `a4` | A4 | a4 | 1 |
| `a3` | A3 | a3 | 1 |
| `a5` | A5 | a5 | 1 |
| `letter` | Letter | letter | 1 |
| `legal` | Legal | legal | 1 |
| `2xa5` | Double A5 (two pages per A4 sheet) | a4 | 2 |
| `2xa4` | Double A4 (two pages per A3 sheet) | a3 | 2 |

Markup follows `js/tools/rotate.js`: `<label>Page size <select id="resize-size">`. Output names are `${baseName(f)}_${key}.pdf`, and the zip is `${baseName(files[0])}_${key}.zip`.

- [ ] **Step 3: Copy.**
  - Tab and heading: `Resize pages`
  - Sub: `Convert every page to a standard paper size, scaled to fit while keeping its shape. The double sizes put two pages on each sheet.`
  - Button: `Resize and download`
  - README line 3: replace `resize to A4` with `resize to standard page sizes`.

- [ ] **Step 4: Run** `npm test`. Expected: all pass.

### Task 3: Check the output by eye

- [ ] **Step 1: Render.** Build a fixture with pages at 0, 90, 180 and 270 degrees, a landscape pair, a cropped page, a blank page and a portrait page followed by a landscape page. Run it through `resizePdf` for `a4` and `a4` two per sheet, render with `pdftoppm`, and compare against the source render. Every page reads the same way up as the source, and no page crosses the middle of a two-per-sheet page.
- [ ] **Step 2: Browser.** Serve with `python3 -m http.server`, open `#resize`, load a PDF, and download once per dropdown option. Check the file names and that the console is clean. `#a4` falls back to Merge.
