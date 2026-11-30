# Resize pages: standard sizes and two per sheet

Date: 2026-11-30
Status: approved

## Goal

The "Resize to A4" tool converts to A4 only. It should convert a PDF to any common paper size, and lay two pages on one sheet ("double A5").

## What changes

The tab becomes "Resize pages" (`#resize`, was `#a4`). It keeps the batch behaviour: every loaded PDF is converted, one file downloads directly, several download as a zip.

A dropdown sits beside the button, defaulting to A4:

| Option | Sheet | Pages per sheet | File suffix |
|---|---|---|---|
| A4 | 595.28 × 841.89 pt | 1 | `_a4` |
| A3 | 841.89 × 1190.55 pt | 1 | `_a3` |
| A5 | 419.53 × 595.28 pt | 1 | `_a5` |
| Letter | 612 × 792 pt | 1 | `_letter` |
| Legal | 612 × 1008 pt | 1 | `_legal` |
| Double A5 (two pages per A4 sheet) | A4 | 2 | `_2xa5` |
| Double A4 (two pages per A3 sheet) | A3 | 2 | `_2xa4` |

In `js/pdf-ops.js`, `resizeToA4(buf)` becomes `resizePdf(buf, { size, perSheet })`. `js/tools/a4.js` becomes `js/tools/resize.js`.

## Layout rules

"As viewed" means the page as a PDF viewer shows it: the crop box, turned by the page's rotate flag.

- **One per sheet.** The output page is the chosen size in the same orientation as the source page as viewed. A landscape slide lands on a landscape sheet. The page is scaled to fit and centred, as it is today.
- **Two per sheet.** Pages are taken in pairs. If the first page of a pair is portrait, the sheet is landscape and the two pages sit side by side. If it is landscape, the sheet is portrait and the two pages are stacked, first on top. Each page is scaled to fit its half and centred in it. An odd last page leaves the second half blank.
- **Blank pages** stay blank and still take a slot.
- **Output pages carry no rotate flag.** The content is drawn already turned.

## Fixes that come with it

Both are bugs in the current tool, and both sit in the code this change rewrites.

- A page with a rotate flag comes out sideways, because the flag is dropped.
- A cropped page comes back un-cropped, because the media box is read and the crop box is ignored.

## Approaches considered

1. **One function, one tab, a flat size dropdown.** Picked. One control, and "double A5" is an entry in it.
2. **Size dropdown plus a "pages per sheet" control.** Covers two per sheet on Letter and Legal as well, but double A5 then needs two controls set correctly. A later change can move to this without touching `resizePdf`.
3. **A separate "2 per sheet" tab.** A tenth tab and a second copy of the placement code for one layout.

## Not doing

- Booklet ordering for fold-and-staple printing.
- Four or more pages per sheet, margins, or gutters.
- A custom size.
- Redirecting old `#a4` links. They fall back to Merge like any unknown hash.

## Checks

- `npm test`: each size gives the right page dimensions, landscape in gives landscape out, a rotated page comes out upright with no rotate flag, a cropped page fills the sheet with the cropped area, two per sheet gives `ceil(n / 2)` sheets in the right orientation, blank pages stay blank, and an unknown size is rejected.
- A rendered before and after (pdftoppm) of a fixture with pages at 0, 90, 180 and 270 degrees, one per sheet and two per sheet.
- One run in the browser for each dropdown option.
