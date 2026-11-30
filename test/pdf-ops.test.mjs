import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFArray, PDFDocument, PDFName, StandardFonts, decodePDFRawStream, degrees } from '../vendor/pdf-lib.esm.min.js';
import {
  loadPdf, splitRanges, mergePdfs, splitPdf, rotatePdf, reorderPdf,
  resizePdf, signaturePlacement, stampSignature, looksTruncated, PAGE_SIZES,
} from '../js/pdf-ops.js';

async function makePdf(pageCount, size = [400, 600]) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) doc.addPage(size);
  return doc.save();
}

/** Distinct page widths make "which page went where" observable. */
async function makePdfWithWidths(widths) {
  const doc = await PDFDocument.create();
  for (const w of widths) doc.addPage([w, 500]);
  return doc.save();
}

async function widthsOf(bytes) {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map(p => Math.round(p.getWidth()));
}

test('splitRanges cuts after the given 0-indexed pages', () => {
  assert.deepEqual(splitRanges(5, [0, 2]), [[0, 1], [1, 3], [3, 5]]);
});

test('splitRanges with no cuts returns one whole range', () => {
  assert.deepEqual(splitRanges(4, []), [[0, 4]]);
});

test('splitRanges ignores duplicates and out-of-bounds cuts', () => {
  assert.deepEqual(splitRanges(3, [1, 1, 2, 99, -1]), [[0, 2], [2, 3]]);
});

test('splitRanges honours cut points arriving as strings from a DOM input', () => {
  assert.deepEqual(splitRanges(5, ['0', '2']), [[0, 1], [1, 3], [3, 5]]);
  assert.deepEqual(splitRanges(3, ['1', 1]), [[0, 2], [2, 3]]);   // '1' and 1 are one cut
});

test('splitRanges ignores a blank cut point rather than reading it as 0', () => {
  // Number('') is 0, which is a legal cut point — a cleared DOM input must not
  // silently insert a cut after page 1.
  assert.deepEqual(splitRanges(5, ['', 2]), splitRanges(5, [2]));
  assert.deepEqual(splitRanges(5, ['', 2]), [[0, 3], [3, 5]]);
  assert.deepEqual(splitRanges(5, ['  ', null, undefined, NaN, 'abc']), [[0, 5]]);
});

test('splitPdf produces parts of the right sizes and names', async () => {
  const src = await makePdfWithWidths([100, 200, 300, 400, 500]);
  const parts = await splitPdf(src, [0, 2], 'doc');
  assert.equal(parts.length, 3);
  // Widths, not just counts: a part copying the wrong page window has the
  // right size but the wrong pages in it.
  const widths = [];
  for (const p of parts) widths.push(await widthsOf(p.bytes));
  assert.deepEqual(widths, [[100], [200, 300], [400, 500]]);
  assert.equal(parts[0].name, 'doc_part_1_pages_1-1.pdf');
  assert.equal(parts[1].name, 'doc_part_2_pages_2-3.pdf');
  assert.equal(parts[2].name, 'doc_part_3_pages_4-5.pdf');
});

test('mergePdfs concatenates the inputs in order', async () => {
  const out = await mergePdfs([
    await makePdfWithWidths([100, 200]),
    await makePdfWithWidths([300, 400, 500]),
  ]);
  assert.equal((await PDFDocument.load(out)).getPageCount(), 5);
  assert.deepEqual(await widthsOf(out), [100, 200, 300, 400, 500]);
});

test('reorderPdf permutes rather than copying in order', async () => {
  // Pages get distinct widths so the permutation is observable.
  const doc = await PDFDocument.create();
  [100, 200, 300].forEach(w => doc.addPage([w, 500]));
  const out = await reorderPdf(await doc.save(), [2, 0, 1]);
  const widths = (await PDFDocument.load(out)).getPages().map(p => Math.round(p.getWidth()));
  assert.deepEqual(widths, [300, 100, 200]);
});

test('reorderPdf rejects an incomplete permutation', async () => {
  const bytes = await makePdf(3);
  await assert.rejects(() => reorderPdf(bytes, [0, 1]));
});

test('rotatePdf composes with existing rotation and respects the range', async () => {
  const doc = await PDFDocument.create();
  [0, 1, 2].forEach(() => doc.addPage([400, 600]));
  doc.getPage(1).setRotation(degrees(90));
  const out = await rotatePdf(await doc.save(), { angle: 90, startPage: 2, endPage: 3 });
  const angles = (await PDFDocument.load(out)).getPages().map(p => p.getRotation().angle);
  assert.deepEqual(angles, [0, 180, 90]);
});

test('rotatePdf wraps past 360', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([400, 600]);
  doc.getPage(0).setRotation(degrees(270));
  const out = await rotatePdf(await doc.save(), { angle: 180, startPage: 1, endPage: 1 });
  assert.equal((await PDFDocument.load(out)).getPage(0).getRotation().angle, 90);
});

test('rotatePdf normalises a negative existing rotation to zero', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([400, 600]);
  doc.getPage(0).setRotation(degrees(-90));
  const out = await rotatePdf(await doc.save(), { angle: 90, startPage: 1, endPage: 1 });
  assert.equal((await PDFDocument.load(out)).getPage(0).getRotation().angle, 0);
});

test('rotatePdf never emits a negative rotation', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([400, 600]);
  doc.getPage(0).setRotation(degrees(-270));
  const out = await rotatePdf(await doc.save(), { angle: 90, startPage: 1, endPage: 1 });
  const { angle } = (await PDFDocument.load(out)).getPage(0).getRotation();
  assert.equal(angle, 180);            // -270 + 90 = -180 -> 180
  assert.ok(angle >= 0 && angle < 360, `rotation ${angle} outside [0, 360)`);
});

test('rotatePdf rejects an invalid range', async () => {
  const bytes = await makePdf(3);
  await assert.rejects(() => rotatePdf(bytes, { angle: 90, startPage: 3, endPage: 1 }));
  await assert.rejects(() => rotatePdf(bytes, { angle: 90, startPage: 1, endPage: 9 }));
});

test('rotatePdf adds a string angle instead of concatenating it', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([400, 600]);
  doc.getPage(0).setRotation(degrees(90));
  // Uncoerced, 90 + '90' is '9090', and '9090' % 360 is 90 — silently wrong.
  const out = await rotatePdf(await doc.save(), { angle: '90', startPage: '1', endPage: '1' });
  assert.equal((await PDFDocument.load(out)).getPage(0).getRotation().angle, 180);
});

test('rotatePdf rejects an angle that is not a whole multiple of 90', async () => {
  const bytes = await makePdf(3);
  for (const angle of [45, 90.5, 'abc', undefined]) {
    await assert.rejects(() => rotatePdf(bytes, { angle, startPage: 1, endPage: 1 }),
      /multiples of 90/, `angle ${String(angle)} should be rejected`);
  }
});

test('rotatePdf rejects a fractional page number with the range message', async () => {
  const bytes = await makePdf(3);
  // 1.5 slips past a bare `>= 1` guard and dies inside pdf-lib on getPage(0.5).
  await assert.rejects(() => rotatePdf(bytes, { angle: 90, startPage: 1.5, endPage: 2 }),
    /Page range must be between 1 and 3/);
  await assert.rejects(() => rotatePdf(bytes, { angle: 90, startPage: 1, endPage: 2.5 }),
    /Page range must be between 1 and 3/);
});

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

test('resizePdf gives each standard size', async () => {
  const src = await makeDrawn([[200, 300]]);
  const expected = { a4: [595, 842], a3: [842, 1191], a5: [420, 595], letter: [612, 792], legal: [612, 1008] };
  assert.deepEqual(Object.keys(PAGE_SIZES), Object.keys(expected));
  for (const [size, wh] of Object.entries(expected)) {
    const out = await resizePdf(src, { size });
    assert.deepEqual(await dims(out), [wh], size);
    // Right page size but no content is exactly how a resize tool fails.
    const contents = (await PDFDocument.load(out)).getPage(0).node.Contents();
    assert.ok(contents && contents.size() > 0,
      'resized page has no /Contents — the source page was never embedded');
  }
});

test('resizePdf follows the page\'s orientation', async () => {
  const out = await resizePdf(await makeDrawn([[1200, 400], [200, 200]]), { size: 'a4' });
  assert.deepEqual(await dims(out), [[842, 595], [595, 842]]);
});

test('resizePdf turns a rotated page upright', async () => {
  // Stored portrait, viewed landscape: the sheet must follow the view, and
  // the flag must not survive, or a viewer would turn the page a second time.
  const out = await resizePdf(
    await makeDrawn([[400, 700, 90], [400, 700, -90], [400, 700, 180]]), { size: 'a4' });
  assert.deepEqual(await dims(out), [[842, 595], [842, 595], [595, 842]]);
  for (const page of (await PDFDocument.load(out)).getPages()) {
    assert.equal(page.getRotation().angle, 0);
  }
});

test('resizePdf sizes by the crop box', async () => {
  // A square media box cropped to a landscape strip is a landscape page.
  const out = await resizePdf(await makeDrawn([[600, 600, 0, [0, 0, 400, 200]]]), { size: 'a4' });
  assert.deepEqual(await dims(out), [[842, 595]]);
});

test('resizePdf keeps a contentless page as a blank page', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);                                    // no content stream
  doc.addPage([300, 300]).drawRectangle({ x: 5, y: 5, width: 20, height: 20 });
  const out = await resizePdf(await doc.save(), { size: 'a4' });
  const pages = (await PDFDocument.load(out)).getPages();
  assert.equal(pages.length, 2);
  assert.equal(Math.round(pages[0].getWidth()), 595);
  // The blank page stays blank, and the drawn one is still distinguishable
  // from it — otherwise "keeps it blank" would also pass for "drops everything".
  assert.ok(!pages[0].node.Contents(), 'the contentless page gained content');
  assert.ok(pages[1].node.Contents()?.size() > 0, 'the drawn page lost its content');
});

test('resizePdf puts two pages on each sheet', async () => {
  // perSheet as a string, the way a DOM value arrives. Three pages: the odd
  // one out still gets a sheet.
  const out = await resizePdf(
    await makeDrawn([[400, 700], [400, 700], [400, 700]]), { size: 'a4', perSheet: '2' });
  assert.deepEqual(await dims(out), [[842, 595], [842, 595]]);
});

test('resizePdf stacks landscape pages two per sheet', async () => {
  const out = await resizePdf(
    await makeDrawn([[700, 400], [700, 400]]), { size: 'a3', perSheet: 2 });
  assert.deepEqual(await dims(out), [[842, 1191]]);
});

test('resizePdf gives a zero-area page a blank slot', async () => {
  const out = await resizePdf(await makeDrawn([[400, 700, 0, [0, 0, 0, 0]]]), { size: 'a4' });
  const pages = (await PDFDocument.load(out)).getPages();
  assert.equal(pages.length, 1);
  assert.ok(!pages[0].node.Contents(), 'a page with nothing visible was drawn at a NaN scale');
});

test('resizePdf rejects a bad size or layout', async () => {
  const src = await makeDrawn([[200, 300]]);
  await assert.rejects(() => resizePdf(src, { size: 'a9' }), /Unknown page size/);
  // 'toString' is on every object's prototype: a plain lookup would find it.
  await assert.rejects(() => resizePdf(src, { size: 'toString' }), /Unknown page size/);
  await assert.rejects(() => resizePdf(src, { size: 'a4', perSheet: 3 }), /Pages per sheet must be 1 or 2/);
});

/**
 * Where each source page landed on each output sheet, read back from the
 * sheet's own drawing operators. Per sheet: its size and one entry per drawn
 * page, with the part of the source that was embedded (`box`), where that
 * part's stored bottom-left and bottom-right corners ended up (`bl`, `br`),
 * and its bounds on the sheet.
 */
async function drawn(bytes) {
  const doc = await PDFDocument.load(bytes);
  const nums = arr => arr.asArray().map(n => n.asNumber());
  const apply = ([a, b, c, d, e, f], [x, y]) => [a * x + c * y + e, b * x + d * y + f];
  return doc.getPages().map(page => {
    // Not normalizedEntries(): that wraps the page in q/Q streams of its own.
    const contents = page.node.Contents();
    const streams = !contents ? []
      : contents instanceof PDFArray ? contents.asArray().map(ref => doc.context.lookup(ref))
      : [contents];
    const tokens = streams
      .map(stream => new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode()))
      .join('\n').split(/\s+/);
    const draws = [];
    let cms = [];
    tokens.forEach((tok, i) => {
      if (tok === 'q') cms = [];
      if (tok === 'cm') cms.push(tokens.slice(i - 6, i).map(Number));
      if (tok !== 'Do') return;
      const form = page.node.Resources().lookup(PDFName.of('XObject')).lookup(PDFName.of(tokens[i - 1].slice(1))).dict;
      const box = nums(form.lookup(PDFName.of('BBox')));
      // A later cm applies first, and the form's own /Matrix before any of them.
      const at = p => cms.reduceRight((q, m) => apply(m, q), apply(nums(form.lookup(PDFName.of('Matrix'))), p));
      const [l, b, r, t] = box;
      const corners = [[l, b], [r, b], [l, t], [r, t]].map(at);
      const xs = corners.map(c => c[0]);
      const ys = corners.map(c => c[1]);
      draws.push({
        box, bl: corners[0], br: corners[1],
        x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys),
      });
    });
    return { w: page.getWidth(), h: page.getHeight(), draws };
  });
}

const near = (a, b) => Math.abs(a - b) < 0.01;

test('resizePdf draws a rotated page the way it is viewed', async () => {
  // Where a clockwise /Rotate leaves the stored bottom-left corner.
  const corner = { 0: ['x0', 'y0'], 90: ['x0', 'y1'], 180: ['x1', 'y1'], 270: ['x1', 'y0'] };
  for (const [rot, [cx, cy]] of Object.entries(corner)) {
    // Crop origin off (0, 0): every offset has to be measured from the crop box.
    const src = await makeDrawn([[400, 700, Number(rot), [50, 100, 300, 500]]]);
    const [{ w, h, draws: [d] }] = await drawn(await resizePdf(src, { size: 'a4' }));
    assert.deepEqual(d.box, [50, 100, 350, 600], `rotate ${rot}: embedded the wrong part of the page`);
    assert.ok(near(d.bl[0], d[cx]) && near(d.bl[1], d[cy]), `rotate ${rot}: page is turned the wrong way`);
    assert.ok(near(d.x0 + d.x1, w) && near(d.y0 + d.y1, h), `rotate ${rot}: not centred`);
    assert.ok(d.x0 > -0.01 && d.y0 > -0.01, `rotate ${rot}: falls off the sheet`);
    assert.ok(near(d.x0, 0) || near(d.y0, 0), `rotate ${rot}: not scaled to fit`);
    const [vw, vh] = rot % 180 ? [500, 300] : [300, 500];
    assert.ok(near((d.x1 - d.x0) / (d.y1 - d.y0), vw / vh), `rotate ${rot}: stretched`);
  }
});

test('resizePdf keeps each page in its own half of the sheet', async () => {
  const side = await drawn(await resizePdf(
    await makeDrawn([[400, 700], [400, 700], [400, 700]]), { size: 'a4', perSheet: 2 }));
  assert.deepEqual(side.map(s => s.draws.length), [2, 1]);
  const mid = side[0].w / 2;
  const [left, right] = side[0].draws;
  assert.ok(near(left.x0 + left.x1, mid), 'first page is not centred in the left half');
  assert.ok(near(right.x0 + right.x1, 3 * mid), 'second page is not centred in the right half');
  assert.ok(left.x0 > -0.01 && left.x1 < mid + 0.01 && right.x0 > mid - 0.01, 'pages overlap or cross the fold');
  assert.ok(side[1].draws[0].x1 < mid + 0.01, 'the odd last page is not on the left');

  const [stack] = await drawn(await resizePdf(
    await makeDrawn([[700, 400], [700, 400]]), { size: 'a3', perSheet: 2 }));
  const [top, bottom] = stack.draws;
  assert.ok(top.y0 > stack.h / 2 - 0.01, 'first page is not in the top half');
  assert.ok(bottom.y0 > -0.01 && bottom.y1 < stack.h / 2 + 0.01, 'second page is not in the bottom half');
});

test('resizePdf clips a crop box to the media box', async () => {
  // A viewer shows the overlap of the two. This crop box alone is landscape
  // and reaches past every edge; the page a person sees is the portrait media box.
  const src = await makeDrawn([[400, 566, 0, [-300, -100, 1000, 700]]]);
  const [{ w, h, draws: [d] }] = await drawn(await resizePdf(src, { size: 'a4' }));
  assert.deepEqual([Math.round(w), Math.round(h)], [595, 842]);
  assert.deepEqual(d.box, [0, 0, 400, 566]);
});

test('resizePdf leaves a page with a malformed rotate flag unturned', async () => {
  // Not a quarter turn. Viewers ignore it, and pdf-lib's own setter refuses it.
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 700]);
  page.drawRectangle({ x: 10, y: 10, width: 50, height: 50 });
  page.node.set(PDFName.of('Rotate'), doc.context.obj(45));
  const [{ w, h, draws: [d] }] = await drawn(await resizePdf(await doc.save(), { size: 'a4' }));
  assert.deepEqual([Math.round(w), Math.round(h)], [595, 842]);
  assert.ok(near(d.bl[0], d.x0) && near(d.bl[1], d.y0) && near(d.br[0], d.x1) && near(d.br[1], d.y0),
    'the page was drawn at an angle');
});

test('resizePdf does not copy a shared image once per page', async () => {
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  for (let i = 0; i < 5; i++) doc.addPage([400, 700]).drawImage(img, { x: 10, y: 10, width: 50, height: 50 });
  const src = await doc.save();
  const images = async bytes => (await PDFDocument.load(bytes)).context.enumerateIndirectObjects()
    .filter(([, o]) => o.dict?.get(PDFName.of('Subtype')) === PDFName.of('Image')).length;
  assert.ok(await images(src) > 0, 'the fixture has no image to share');
  // A logo on every page of a long document: copied per page, the download
  // comes out many times the size of the file that went in.
  assert.equal(await images(await resizePdf(src, { size: 'a4' })), await images(src));
});

test('signaturePlacement passes an unrotated page straight through', () => {
  const r = signaturePlacement({ rect: { x: 10, y: 20, w: 100, h: 50 }, pageRotation: 0 });
  assert.deepEqual(r, { x: 10, y: 20, width: 100, height: 50, rotate: 0 });
});

test('signaturePlacement offsets the origin for each page rotation', () => {
  const rect = { x: 10, y: 20, w: 100, h: 50 };
  assert.deepEqual(signaturePlacement({ rect, pageRotation: 90 }),
    { x: 110, y: 20, width: 50, height: 100, rotate: 90 });
  assert.deepEqual(signaturePlacement({ rect, pageRotation: 180 }),
    { x: 110, y: 70, width: 100, height: 50, rotate: 180 });
  assert.deepEqual(signaturePlacement({ rect, pageRotation: 270 }),
    { x: 10, y: 70, width: 50, height: 100, rotate: 270 });
});

test('signaturePlacement normalises negative and oversized rotations', () => {
  const rect = { x: 0, y: 0, w: 10, h: 10 };
  assert.equal(signaturePlacement({ rect, pageRotation: -90 }).rotate, 270);
  assert.equal(signaturePlacement({ rect, pageRotation: 450 }).rotate, 90);
});

test('stampSignature rejects an out-of-range page in plain language', async () => {
  // Unguarded, getPage() throws a raw pdf-lib message naming an internal type.
  // The guard runs before embedPng, so the PNG bytes are never reached.
  const buf = await makePdf(2);
  await assert.rejects(() => stampSignature(buf, { pageIndex: 2, pngBytes: new Uint8Array(), rect: {} }),
    /Page must be between 1 and 2\./);
  await assert.rejects(() => stampSignature(buf, { pageIndex: -1, pngBytes: new Uint8Array(), rect: {} }),
    /Page must be between 1 and 2\./);
  await assert.rejects(() => stampSignature(buf, { pageIndex: 0.5, pngBytes: new Uint8Array(), rect: {} }),
    /Page must be between 1 and 2\./);
});

test('loadPdf reports unreadable input in plain language', async () => {
  await assert.rejects(() => loadPdf(new Uint8Array([1, 2, 3])), /corrupt|read/i);
});

test('loadPdf reports a file that parses but has no page tree', async () => {
  // A distinct branch from the test above: PDFDocument.load ACCEPTS this file
  // and the failure only surfaces when the page tree is touched. Without the
  // getPageCount() check in loadPdf this rejects with a raw
  // "this.catalog.Pages is not a function" instead of the friendly message.
  const body = [
    '%PDF-1.4',
    '1 0 obj<</Type/NotACatalog>>endobj',
    'trailer<</Root 1 0 R/Size 2>>',
    '%%EOF',
  ].join('\n');
  await assert.rejects(
    () => loadPdf(new TextEncoder().encode(body)),
    /corrupt|read/i,
  );
});

test('loadPdf refuses a truncated file rather than silently losing its pages', async () => {
  // pdf-lib's recovery parser is the whole point of this test: cut to 30% this
  // fixture LOADS, with no error and 2 of its 5 pages. Measured before the
  // guard existed. Drop the looksTruncated call in loadPdf and this test fails
  // by resolving.
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 5; i++) {
    doc.addPage([300, 400]).drawText(`Page ${i + 1}`, { x: 20, y: 200, font, size: 24 });
  }
  const full = await doc.save();
  const cut = full.subarray(0, Math.floor(full.length * 0.3));

  // The premise: without the guard this file parses, short and silent.
  assert.equal((await PDFDocument.load(cut)).getPageCount(), 2);
  assert.equal((await PDFDocument.load(full)).getPageCount(), 5);

  await assert.rejects(() => loadPdf(cut), /incomplete/i);
  // The intact file is untouched by the check.
  assert.equal((await loadPdf(full)).getPageCount(), 5);
});

test('looksTruncated leaves non-PDF bytes to the generic error path', () => {
  assert.equal(looksTruncated(new Uint8Array([1, 2, 3, 4, 5, 6])), false);
  assert.equal(looksTruncated(new TextEncoder().encode('%PDF-1.4\nnothing else')), true);
  assert.equal(looksTruncated(new TextEncoder().encode('%PDF-1.4\nstuff\n%%EOF')), false);
});
