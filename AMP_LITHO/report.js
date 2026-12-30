// Reports for the MIS team: what the tool read, proposed and said, so that an error can be found later. They hold customer prices, so they
// go only to the MIS team's own Google script. Its link stands in the costing sheet (any cell of any tab) and never in this code.
const REPORT_LINK = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/, KEEP = 30;
const reportLink = sheets => sheets.flatMap(s => s.values.flat()).map(c => String(c ?? '').trim()).find(c => REPORT_LINK.test(c)) ?? '';

// Compressed (gzip), as base64 text.
async function packReport(report) {
  const bytes = new Uint8Array(await new Response(new Blob([JSON.stringify(report)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  let text = ''; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

// Reports wait in the extension's own storage until the script has answered "ok"; the newest 30 are kept. One at a time: a second call waits for the first.
let reporting = Promise.resolve();
function sendReports(store, report, post = fetch) {
  const run = async () => {
    let { reports = [], reportTo = '' } = await store.get(['reports', 'reportTo']);
    if (report) {
      const name = `${report.quotation || 'none'}_${report.sq || 'none'}_${report.time}${report.problem ? '_PROBLEM' : ''}`.replace(/[^\w.]+/g, '-');
      reports = [...reports, { name, data: await packReport(report) }].slice(-KEEP); await store.set({ reports });
    }
    while (REPORT_LINK.test(reportTo) && reports.length) {
      const res = await post(reportTo, { method: 'POST', body: JSON.stringify(reports[0]), credentials: 'omit', signal: AbortSignal.timeout(30000) }).catch(() => null); // text/plain, so the browser asks no extra permission
      if (!res?.ok || (await res.text()).trim() !== 'ok') break;
      reports = reports.slice(1); await store.set({ reports });
    }
    return { waiting: reports.length, linked: REPORT_LINK.test(reportTo) };
  };
  return (reporting = reporting.then(run, run));
}

if (typeof module !== 'undefined') module.exports = { reportLink, packReport, sendReports };
