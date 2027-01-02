// These functions are injected into web pages, so each must be self-contained.

async function readForm() {
  const f = window.cur_frm;
  if (!f || f.doctype !== 'Sales Quotation' || !location.pathname.includes('/sales-quotation/')) return { error: 'Open a Sales Quotation first.' };
  const values = {};
  for (const d of f.meta.fields) if (/^(ofs_|mis_)/.test(d.fieldname) && !/Break|HTML|Table/.test(d.fieldtype)) values[d.fieldname] = f.doc[d.fieldname] ?? '';
  // Fields the form calculates or this user may not edit. They are never filled.
  const locked = Object.keys(values).filter(k => { const c = f.fields_dict?.[k]; return c?.df?.read_only || c?.disp_status === 'Read'; });
  const rows = t => (f.doc[t] || []).map(r => ({ name: r.name, process: r.ofs_sf_process || '', sides: r.ofs_sides || '',
    cost: r.ofs_sf_process_cost || 0, total: (t === 'ofs_other_process' ? r.ofs_sf_process_cost : r.ofs_sf_total_cost) || 0 }));
  // Lowest and highest rate allowed per process. The form sets a rate below the minimum back to 0. This is a lookup only.
  const surface = rows('ofs_surface_finish_process'), names = [...new Set(surface.map(r => r.process).filter(Boolean))];
  try {
    const found = names.length ? await window.frappe.db.get_list('Process Master', { filters: { name: ['in', names] }, fields: ['name', 'min_rate', 'max_rate'], limit: 50 }) : [];
    for (const r of surface) { const p = found.find(x => x.name === r.process); if (p) Object.assign(r, { min: p.min_rate || 0, max: p.max_rate || 0 }); }
  } catch { /* no access to the list: rates are proposed without limits */ }
  // The product row is a separate record; pasting and the MIS unit price are kept there. Read only.
  // The table draws only the rows in view, and nothing for a moment after a save, so the list of products comes from the data; the drawn rows are the fallback.
  let ids = [...new Set([...f.$wrapper[0].querySelectorAll('.ag-center-cols-container .ag-cell')].map(c => c.textContent.trim()).filter(t => /^SID-/.test(t)))];
  try {
    const linked = (await window.frappe.db.get_list('Offset Sales Inquiry Details', { filters: { ofs_sales_quotation: f.doc.name }, fields: ['name'], order_by: 'name asc', limit: 50 })).map(x => x.name);
    if (linked.length && ids.every(x => linked.includes(x))) ids = linked;
  } catch { /* no access: the drawn rows are used */ }
  const product = { count: ids.length, name: ids[0] ?? '' };
  if (ids.length) try {
    product.rows = await window.frappe.db.get_list('Offset Sales Inquiry Details', { filters: { name: ['in', ids] }, order_by: 'name asc', limit: 50,
      fields: ['name', 'ofs_product_name', 'ofs_qty', 'ofs_mis_qty', 'ofs_pasting_price', 'ofs_total_pasting_cost', 'ofs_unit_price_mis', 'ofs_unit_price', 'ofs_no_of_ups', 'ofs_pasting_type', 'ofs_gsm_micron', 'ofs_process_csv'] });
    if (ids.length === 1) product.values = product.rows[0] ?? null;
    await new Promise(ok => { window.frappe.model.with_doctype('Offset Sales Inquiry Details', ok); setTimeout(ok, 5000); }); // only loads the field list
    product.types = String(window.frappe.get_meta('Offset Sales Inquiry Details')?.fields.find(x => x.fieldname === 'ofs_pasting_type')?.options ?? '').split('\n').map(x => x.trim()).filter(Boolean);
  } catch { /* no access: the popup can still be filled */ }
  // Litho: one record per layer, also shown in a table of its own.
  let layers;
  if (f.doc.ofs_segment === 'Litho Laminated Carton') layers = (await window.frappe.db.get_list('Offset Litho Laminated Carton Detail', { filters: { ofs_sales_quotation: f.doc.name }, order_by: 'name asc', limit: 60,
    fields: ['name', 'ofs_product_component', 'ofs_merged', 'ofs_merged_components', 'ofs_gsm', 'ofs_actual_sheet_qty', 'ofs_wastage_sheet_qty', 'ofs_sheet_length', 'ofs_sheet_breadth', 'ofs_standard_sheet_length', 'ofs_standard_sheet_breadth', 'ofs_paper_price_per_kg', 'ofs_total_kg', 'ofs_total_paper_cost'] }))
    .map(r => ({ name: r.name, component: r.ofs_product_component, merged: !!r.ofs_merged, lead: !!String(r.ofs_merged_components ?? '').trim(), process: '', gsm: r.ofs_gsm || 0, sheets: r.ofs_actual_sheet_qty || 0, wastage: r.ofs_wastage_sheet_qty || 0, length: r.ofs_sheet_length || 0, breadth: r.ofs_sheet_breadth || 0, stdLength: r.ofs_standard_sheet_length || 0, stdBreadth: r.ofs_standard_sheet_breadth || 0, price: r.ofs_paper_price_per_kg || 0, kg: r.ofs_total_kg || 0, total: r.ofs_total_paper_cost || 0 }));
  return { host: location.host, created: f.doc.creation, product, layers, locked, name: f.doc.name, status: f.doc.status, inquiry: f.doc.inquiry_type, dirty: f.is_dirty(), values,
    surface, other: rows('ofs_other_process'),
    products: [...f.$wrapper[0].querySelectorAll('.ag-center-cols-container .ag-cell')].map(c => c.textContent.trim()).filter(Boolean) };
}

// Sets values the way typing does, so the form's own calculations run. Never saves.
async function fillForm(name, fields, rows) {
  const f = window.cur_frm;
  if (!f || f.doctype !== 'Sales Quotation' || f.doc.name !== name) return { error: 'The page changed. Read the form again.' };
  if (!['Pending', 'Layout Set', 'Sent to MIS', 'Sent to MIS for Revision'].includes(f.doc.status)) return { error: `Status is "${f.doc.status}", so nothing was filled.` };
  if (rows.some(r => r.table !== 'ofs_surface_finish_process')) return { error: 'Only Surface Finish rows may be filled.' }; // other tables save immediately
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const settle = async () => { await wait(150); for (let i = 0; i < 50 && window.frappe.request?.ajax_count > 0; i++) await wait(100); };
  const eq = (a, b) => String(a ?? '') === String(b ?? '') || (a !== '' && b !== '' && Math.abs(Number(a) - Number(b)) < 0.001)
    || (!Number(a || 0) && !Number(b || 0) && !isNaN(Number(a || 0)) && !isNaN(Number(b || 0)));
  const child = r => (f.doc[r.table] || []).find(x => x.name === r.name);
  const failed = [], calculated = ['ofs_sheet_qty_with_wastage', 'ofs_total_kg', 'ofs_total_paper_cost', 'ofs_total_conversion_cost', 'ofs_front_printing_total_cost',
    'ofs_back_printing_total_cost', 'ofs_total_punching_cost', 'ofs_total_cost', 'ofs_total_cost_mis']; // the form does not always lock these itself
  const locked = k => calculated.includes(k) || f.fields_dict?.[k]?.df?.read_only || f.fields_dict?.[k]?.disp_status === 'Read';
  // Nothing may save while values are still going in. An attempt is stopped and reported.
  const own = Object.prototype.hasOwnProperty.call(f, 'save'), save = f.save, saves = [];
  f.save = () => { saves.push(String(new Error().stack).split('\n').slice(2, 6).map(x => x.trim()).join(' < ')); return Promise.reject(new Error('Saving is blocked while the costing is being filled.')); };
  // Entering the sheet quantity makes the form price Spot UV, foil... again by its own formula. Those amounts were agreed in the
  // step before, so they are put back afterwards, quietly: changing them the normal way would save and reload the form.
  const others = () => f.doc.ofs_other_process || [], agreed = others().map(r => [r.name, r.ofs_sf_process_cost]);
  const enter = (field, dt, dn) => f.script_manager?.trigger(field, dt, dn); // like opening a field and pressing Enter: the form recalculates
  try {
  // Choosing a type makes the form load its own default prices, so a second pass puts the reviewed values back.
  for (let pass = 0; pass < 2; pass++) {
    for (const x of fields) {
      if (locked(x.field)) continue;
      if (!eq(f.doc[x.field], x.value)) await f.set_value(x.field, x.value);
      else if (!pass) await enter(x.field);
      else continue;
      await settle();
    }
    for (const r of rows) {
      const c = child(r); if (!c) continue;
      if (!eq(c[r.field], r.value)) await window.frappe.model.set_value(c.doctype, c.name, r.field, r.value);
      else if (!pass) await enter(r.field, c.doctype, c.name);
      else continue;
      await settle();
    }
  }
  // The form calculates the printing total of a side only while its CMYK type is chosen. For a side with only pantone, staff choose
  // Normal CMYK, let the total calculate and clear it again. Choosing it loads default plates and pulling, so ours are entered after it.
  for (const p of ['ofs_front_', 'ofs_back_']) {
    const type = p + 'cmyk_printing_type', side = fields.filter(x => x.field.startsWith(p) && !/_type$/.test(x.field) && !locked(x.field));
    if (f.doc[type] || !fields.some(x => x.field === p + 'pantone_printing_type' && x.value)) continue;
    await f.set_value(type, 'Normal CMYK'); await settle();
    for (const x of side) { if (eq(f.doc[x.field], x.value)) await enter(x.field); else await f.set_value(x.field, x.value); await settle(); }
    await f.set_value(type, ''); await settle();
  }
  await wait(600); await settle(); // the form's own pricing looks things up first
  let back = 0;
  for (const [name, cost] of agreed) { const r = others().find(x => x.name === name); if (r && !eq(r.ofs_sf_process_cost, cost)) { r.ofs_sf_process_cost = cost; back++; } }
  if (back) f.refresh_field?.('ofs_other_process');
  } finally { if (own) f.save = save; else delete f.save; }
  for (const x of fields) if (!eq(f.doc[x.field], x.value)) failed.push(`${x.label}: wanted ${x.value}, form has ${f.doc[x.field] ?? 'nothing'}`);
  for (const r of rows) if (!eq(child(r)?.[r.field], r.value)) failed.push(`${r.label}: wanted ${r.value}, form has ${child(r)?.[r.field] ?? 'no row'}`);
  return { failed, saves };
}

// Spot UV, foil, folding... The form itself writes these cells to the database at once and may then reload.
async function fillOther(name, rows) {
  const f = window.cur_frm, wait = ms => new Promise(r => setTimeout(r, ms));
  if (!f || f.doctype !== 'Sales Quotation' || f.doc.name !== name) return { error: 'The page changed. Open the quotation again.' };
  if (!['Pending', 'Layout Set', 'Sent to MIS', 'Sent to MIS for Revision'].includes(f.doc.status)) return { error: `Status is "${f.doc.status}", so nothing was filled.` };
  for (const r of rows) {
    const c = (window.cur_frm.doc.ofs_other_process || []).find(x => x.name === r.name);
    if (!c) return { error: `The ${r.process} row was not found.` };
    await window.frappe.model.set_value(c.doctype, c.name, 'ofs_sf_process_cost', r.value);
    await wait(500); for (let i = 0; i < 50 && window.frappe.request?.ajax_count > 0; i++) await wait(100);
    await wait(1500);
  }
  return { done: true };
}

// Opens the product popup (double-click on the row), types the values and presses the popup's Save, but only when every value and the
// total pasting cost are right. The form then reloads.
// layer: the row is a layer of a Litho job (LL-...), which has its own popup.
async function fillProduct(name, sid, values, pastingCost, layer) {
  const KEY = layer ? 'll_name' : 'sid_name', NEEDS = layer ? ['ofs_standard_sheet_length', 'ofs_paper_price_per_kg'] : ['ofs_pasting_price', 'ofs_unit_price_mis'], what = layer ? 'layer' : 'product';
  const f = window.cur_frm, wait = ms => new Promise(r => setTimeout(r, ms));
  if (!f || f.doctype !== 'Sales Quotation' || f.doc.name !== name) return { error: 'The page changed. Open the quotation again.' };
  if (!['Pending', 'Layout Set', 'Sent to MIS', 'Sent to MIS for Revision'].includes(f.doc.status)) return { error: `Status is "${f.doc.status}", so nothing was filled.` };
  const find = () => [...f.$wrapper[0].querySelectorAll('.ag-center-cols-container .ag-row')].find(r => [...r.querySelectorAll('.ag-cell')].some(c => c.textContent.trim() === sid));
  let row = find();
  for (let i = 0; i < 40 && !row; i++) { // not drawn: bring the table into view, go to its left side (columns out of view are not drawn, and SID is the first), page through it and wait, up to 10 seconds
    for (const x of f.$wrapper[0].querySelectorAll('.ag-center-cols-viewport, .ag-body-horizontal-scroll-viewport')) x.scrollLeft = 0;
    const box = f.$wrapper[0].querySelector('.ag-root-wrapper'), view = f.$wrapper[0].querySelector('.ag-body-viewport');
    box?.scrollIntoView({ block: 'center' });
    if (view) view.scrollTop = view.scrollTop + view.clientHeight >= view.scrollHeight - 1 ? 0 : view.scrollTop + view.clientHeight;
    await wait(250); row = find();
  }
  if (!row) return { error: `The ${what} row ${sid} did not appear in the table. Scroll the table to the left until its SID shows, and press Continue.` };
  const ready = () => NEEDS.every(k => window.cur_dialog?.fields_dict?.[k]) && window.cur_dialog.$wrapper?.is(':visible');
  const other = ready() && window.cur_dialog.get_value(KEY);
  if (other && other !== sid) return { error: `The popup of another row (${other}) is open. Save or close it, then press Continue.` };
  if (!ready()) {
    row.scrollIntoView({ block: 'center' });
    // The row must be selected first, as with a real mouse. Without that the form opens a blank popup that belongs to no product.
    const cell = row.querySelectorAll('.ag-cell')[1];
    for (const type of ['mousedown', 'mouseup', 'click', 'mousedown', 'mouseup', 'click', 'dblclick']) {
      cell.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, detail: type === 'dblclick' ? 2 : 1 }));
      await wait(60);
    }
    for (let i = 0; i < 50 && !ready(); i++) await wait(200);
    if (!ready()) return { error: `The ${what} popup did not open. Double-click the row of ${sid}, then press the button again.` };
  }
  // The popup opens empty and loads its values a moment later. Typing before that would be overwritten, so wait until it is
  // loaded and nothing has changed for a second.
  const d = window.cur_dialog, state = () => JSON.stringify(Object.keys(d.fields_dict).map(k => d.fields_dict[k].get_value?.() ?? null));
  let last = '', calm = 0;
  for (let i = 0; i < 80 && calm < 5; i++) {
    await wait(200);
    const now = state(), loaded = d.get_value(KEY) === sid && (layer ? d.get_value('ofs_product_component') : d.get_value('ofs_product_name')) && !(window.frappe.request?.ajax_count > 0);
    calm = loaded && now === last ? calm + 1 : 0; last = now;
  }
  if (calm < 5) { d.hide(); return { error: `The ${what} popup did not load ${sid}, so nothing was typed. Double-click its row yourself, then press the button again.` }; }
  const editable = k => d.fields_dict[k] && !d.fields_dict[k].df.read_only && d.fields_dict[k].disp_status !== 'Read';
  const same = (a, b) => (typeof b === 'string' ? String(a ?? '') === b : Math.abs(Number(a || 0) - b) < 0.0005);
  const wrong = () => Object.entries(values).filter(([k, v]) => !same(d.get_value(k), v));
  const button = d.get_primary_btn?.(); button?.prop('disabled', true); // no Save while the values are still going in
  // Choosing a type asks the server for its standard price, which would replace ours if it came late: wait for the answer, then check again.
  const answered = async ms => { await wait(ms); for (let i = 0; i < 75 && window.frappe.request?.ajax_count > 0; i++) await wait(200); await wait(200); };
  for (let pass = 0; pass < 3 && wrong().length; pass++) {
    for (const [k, v] of Object.entries(values)) if (editable(k) && !same(d.get_value(k), v)) { await d.set_value(k, v); await answered(typeof v === 'string' ? 800 : 400); }
    await answered(800);
  }
  button?.prop('disabled', false);
  const pasting = Number(d.get_value('ofs_total_pasting_cost') || 0), failed = wrong().map(([k, v]) => `${d.fields_dict[k]?.df.label ?? k}: wanted ${v}, popup has ${d.get_value(k) || 'nothing'}`);
  if (pastingCost && Math.abs(pasting - pastingCost) > 2) failed.push(`Total Pasting Cost is ₹${pasting}, sheet says ₹${pastingCost}`);
  if (pastingCost && !d.get_value('ofs_pasting_type')) failed.push('Pasting Type is blank');
  if (failed.length || !button?.length) return { saved: false, failed: failed.length ? failed : ['the popup has no Save button'] };
  button.trigger('click');
  const visible = () => d.$wrapper?.is(':visible'), message = () => [...document.querySelectorAll('.modal.show')].filter(m => m !== d.$wrapper?.[0]).map(m => m.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ').slice(0, 300);
  for (let i = 0; i < 100 && visible() && !message(); i++) await wait(200);
  if (message() || visible()) return { saved: false, failed: [message() || 'the popup did not close after Save'] };
  await wait(1000); for (let i = 0; i < 75 && window.frappe.request?.ajax_count > 0; i++) await wait(200); // the form reloads
  return { saved: true, failed: [] };
}

// Presses the form's Save. The form swallows errors of its own save, so a new "modified" time is the proof.
async function saveForm(name) {
  const f = window.cur_frm, wait = ms => new Promise(r => setTimeout(r, ms));
  if (!f || f.doctype !== 'Sales Quotation' || f.doc.name !== name) return { error: 'The page changed. Open the quotation again.' };
  if (!['Pending', 'Layout Set', 'Sent to MIS', 'Sent to MIS for Revision'].includes(f.doc.status)) return { error: `Status is "${f.doc.status}", so nothing was saved.` };
  const before = f.doc.modified, message = () => [...document.querySelectorAll('.modal.show')].map(m => m.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ').slice(0, 300);
  let bad = '';
  Promise.resolve(f.save()).catch(e => { bad = String(e?.message ?? e ?? 'unknown error'); });
  for (let i = 0; i < 300 && window.cur_frm.doc.modified === before && !bad && !message(); i++) await wait(200); // up to a minute
  for (let i = 0; i < 75 && window.frappe.request?.ajax_count > 0; i++) await wait(200);
  if (window.cur_frm.doc.name !== name || window.cur_frm.doc.modified === before) return { error: `The form was not saved. ${message() || bad || 'It gave no answer.'}` };
  return { saved: true };
}

const formState = () => ({ name: window.cur_frm?.doc?.name, dirty: !!window.cur_frm?.is_dirty?.() });

// Runs in a small Google page (robots.txt), so the user's own Google login applies and the huge sheet need not be opened.
// Returns the sheet as an Excel file (data URL), which includes the formulas and links.
async function downloadSheet(path) {
  let res;
  try { res = await fetch(path + '/export?format=xlsx', { cache: 'no-store' }); }
  catch { return { error: 'Google did not give the sheet. Log in to Google in this Chrome and check your internet.' }; }
  if (res.status === 404) return { error: 'The sheet was not found. Check the sheet link in Settings.' };
  if (!res.ok || !/spreadsheetml/.test(res.headers.get('content-type') ?? '')) return { error: `Google did not give the sheet (${res.status}). Check that this Google account may open and download it.` };
  const blob = await res.blob();
  return { data: await new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); }) };
}

// The names and ids of everything in a Google Drive folder and its subfolders. Runs in a small Drive page, with the user's own login.
async function listFolder(id) {
  // Read as text: this page does not allow parsing HTML (Trusted Types).
  const plain = t => t.replace(/&(?:#x([\da-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (_, h, d, n) => (n ? { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[n.toLowerCase()] : String.fromCodePoint(h ? parseInt(h, 16) : +d)));
  const read = async x => {
    const res = await fetch('/embeddedfolderview?id=' + encodeURIComponent(x), { cache: 'no-store' }); if (!res.ok) throw new Error(res.status);
    return (await res.text()).split(/\bid="entry-/).slice(1).map(p => ({ id: /^[\w-]+/.exec(p)?.[0] ?? '', name: plain(/class="flip-entry-title"[^>]*>([^<]*)</.exec(p)?.[1] ?? ''), folder: /href="[^"]*\/folders\//.test(p), excel: /\/type\/application\/vnd\.[\w.-]*(?:spreadsheet|ms-excel)/i.test(p) })); // the icon tells the real type
  };
  const walk = async (x, deep) => { const list = await read(x), sub = deep ? await Promise.all(list.filter(e => e.folder).slice(0, 30).map(e => walk(e.id, deep - 1).catch(() => []))) : []; return [...list, ...sub.flat()]; };
  try {
    const files = (await walk(id, 2)).filter(e => !e.folder && (e.excel || /\.xls[xm]?\s*$/i.test(e.name)) && !/^~\$|\.tmp\s*$/i.test(e.name)).map(({ id, name }) => ({ id, name })); // some names have no ".xlsx" at the end
    return files.length ? { files } : { error: 'No Excel files were found in the Litho folder on Google Drive. Check the folder link in Settings.' };
  } catch { return { error: 'The Litho folder on Google Drive could not be read. Check the folder link in Settings, and that this Google account may open it.' }; }
}

if (typeof module !== 'undefined') module.exports = { listFolder, saveForm, readForm, fillForm, fillProduct, fillOther };
