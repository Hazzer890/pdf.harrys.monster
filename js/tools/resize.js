import { registerTool } from '../app.js';
import { state, downloadZip, downloadBlob, showError, clearError, busy, baseName } from '../ui.js';

const ID = 'resize';

// Keyed by the suffix the output file gets. The double sizes are named for the
// half-sheet each page ends up on, the way a print shop would ask for them.
const LAYOUTS = {
  a4: { label: 'A4', size: 'a4', perSheet: 1 },
  a3: { label: 'A3', size: 'a3', perSheet: 1 },
  a5: { label: 'A5', size: 'a5', perSheet: 1 },
  letter: { label: 'Letter', size: 'letter', perSheet: 1 },
  legal: { label: 'Legal', size: 'legal', perSheet: 1 },
  '2xa5': { label: 'Double A5 (two pages per A4 sheet)', size: 'a4', perSheet: 2 },
  '2xa4': { label: 'Double A4 (two pages per A3 sheet)', size: 'a3', perSheet: 2 },
};

export function init() {
  const panel = document.getElementById(`panel-${ID}`);
  const body = panel.querySelector('.panel-body');
  body.innerHTML = `
    <div class="panel-toolbar">
      <label>Page size <select id="resize-size">
        ${Object.entries(LAYOUTS).map(([key, l]) => `<option value="${key}">${l.label}</option>`).join('')}
      </select></label>
      <button type="button" class="btn btn-primary" id="resize-go">Resize and download</button>
    </div>
    <p class="panel-sub" id="resize-status">No PDFs loaded.</p>`;
  const status = body.querySelector('#resize-status');
  const sizeEl = body.querySelector('#resize-size');

  body.querySelector('#resize-go').addEventListener('click', async () => {
    clearError(ID);
    const files = state.pdfs();
    if (!files.length) return showError(ID, 'Add at least one PDF first.');
    // Read once, before any await: changing the dropdown mid-run must not
    // split a batch across two layouts or mislabel the files.
    const key = sizeEl.value;
    const { size, perSheet } = LAYOUTS[key];
    try {
      // Everything inside busy(), including the import and the file reads: any
      // work left outside it leaves the button live for a second click.
      const { done, failed } = await busy(panel, (async () => {
        const { resizePdf } = await import('../pdf-ops.js');
        const done = [];
        const failed = [];
        for (const f of files) {
          // Per file, so one unreadable PDF still lets the rest convert.
          try {
            const bytes = await resizePdf(new Uint8Array(await f.arrayBuffer()), { size, perSheet });
            done.push({ name: `${baseName(f)}_${key}.pdf`, bytes });
          } catch (err) {
            failed.push(`${f.name}: ${err.message}`);
          }
        }
        if (done.length === 1) {
          downloadBlob(new Blob([done[0].bytes], { type: 'application/pdf' }), done[0].name);
        } else if (done.length > 1) {
          await downloadZip(done, `${baseName(files[0])}_${key}.zip`);
        }
        return { done, failed };
      })());
      // Past tense: this reports the run that just finished, so it cannot go
      // stale the way a description of the current queue would. Any later file
      // change fires onFiles and replaces it with the count.
      status.textContent = `Converted ${done.length} of ${files.length} file${files.length === 1 ? '' : 's'}.`;
      if (failed.length) showError(ID, failed.join('\n'));
    } catch (err) {
      showError(ID, err.message);
    }
  });

  registerTool(ID, {
    // Batch panel: nothing here parses a document or describes one, so there is
    // no freshness problem for loadInto() to solve. Just the count.
    onFiles() {
      const n = state.pdfs().length;
      status.textContent = n ? `Loaded: ${n} PDF${n === 1 ? '' : 's'}` : 'No PDFs loaded.';
    },
  });
}
