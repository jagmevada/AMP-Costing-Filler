const $ = id => document.getElementById(id);
const HOSTS = ['testpressofs.dbf.ooo', 'bss.ambamultiprint.com']; // a link to any other site is never opened
// Two extensions from one source: AMP_MC for Mono Carton and Insert, AMP_LITHO for Litho Laminated Carton. The manifest says which one this is.
const MANIFEST = chrome.runtime?.getManifest?.() ?? {}, TOOL = MANIFEST.name ?? '', ORIGINS = MANIFEST.optional_host_permissions ?? [];
$('tool').textContent = document.title = TOOL || 'AMP costing'; $('folderBox').hidden = TOOL === 'AMP_MC';
function rightTool() {
  const litho = form.values.ofs_segment === LITHO, name = form.name;
  if ((TOOL === 'AMP_MC' && litho) || (TOOL === 'AMP_LITHO' && !litho)) { form = null; throw new Error(`${name} is a ${litho ? 'Litho' : 'Mono Carton or Insert'} job. Please use the ${litho ? 'AMP_LITHO' : 'AMP_MC'} extension for it.`); }
}
const FILLABLE = ['Pending', 'Layout Set', 'Sent to MIS', 'Sent to MIS for Revision'];
let jobs = [], job, form, plan, tabId, picked = false; // picked: the user chose the column for the next form
let sheets = [], sheet = null; // Litho: the sheets that hold this quotation, and the one in use
let chosen = {}, answers = {}; // pasting prices typed in the panel, by SID; buttons pressed for plan.questions
let confirmed = false, skipped = []; // confirmed: the warning about unsaved values was shown
const log = []; // messages shown, for the debug report

// Page and sheet text is only ever added as text, never as HTML.
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const box = (text, cls) => el('div', { className: `box ${cls}`, textContent: text });
const say = (text, cls = '') => { if (text) log.push(`${new Date().toISOString()} ${text}`); $('msg').replaceChildren(...(text ? [box(text, cls)] : [])); };

async function inPage(func, args = []) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tabId && tab.id !== tabId) throw new Error('You switched tabs. Go back to the quotation, or open it again.');
  tabId = tab.id;
  let out;
  try { [out] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args }); }
  catch { throw new Error('This tab is not the quotation site. Open the Sales Quotation and try again.'); }
  if (!out?.result) throw new Error('The page did not answer. Reload it and try again.');
  if (out.result.error) throw new Error(out.result.error);
  return out.result;
}
const sameJob = other => (job?.column ?? job) === (other?.column ?? other); // a Litho job is built again after every read; its column stays
const guard = fn => async () => { try { await fn(); } catch (e) { say(e.message, 'bad'); } };
const reset = () => { $('review').hidden = $('result').hidden = true; $('choices').replaceChildren(); $('sent').replaceChildren(); };
const pause = ms => new Promise(r => setTimeout(r, ms));

async function load(getSheets, done = '', strict = false) {
  reset(); jobs = [];
  try {
    const sheets = await getSheets();
    jobs = readJobs(sheets.find(s => s.values.flat().some(c => norm(c) === 'quotation number')) ?? sheets[0]);
    say(typeof done === 'function' ? done() : done, done ? 'warn' : '');
  } catch (e) { if (strict) throw e; say(e.message, 'bad'); }
  form = null; picked = false; $('find').value = '';
  list(jobs);
  $('find').disabled = $('job').disabled = $('read').disabled = !jobs.length;
}
const title = j => `${j.quotation} · ${j.imp} · ${j.product}`;
// The yearly file has thousands of quotations, so only the first 200 are listed.
function list(some, prompt) {
  $('job').replaceChildren(...(prompt ? [new Option(prompt, '')] : []), ...some.slice(0, 200).map(j => new Option(title(j), jobs.indexOf(j))));
}
$('find').addEventListener('input', () => {
  const words = $('find').value.toLowerCase().split(/\s+/).filter(Boolean);
  const found = jobs.filter(j => { const t = `${title(j)} ${j.link?.name ?? ''}`.toLowerCase(); return words.every(w => t.includes(w)); });
  reset(); list(found, `${found.length} found: choose one`);
});
$('paste').addEventListener('input', () => sheetPath($('paste').value) ? ($('link').value = $('paste').value.trim(), $('paste').value = '', $('save').click()) : load(() => [{ values: parseTSV($('paste').value) }],
  'Pasted without formulas: the front/back split of two-sided jobs and the pasting prices of several products must be typed. Use the quotation number or an Excel file to get it automatically.'));

// ---- Quotation number -> column -> its form ----
const sheetPath = link => /^https:\/\/docs\.google\.com(\/spreadsheets\/(?:u\/\d+\/)?d\/[\w-]+)/.exec(link.trim())?.[1];
chrome.storage?.local.get('sheet').then(({ sheet }) => { $('link').value = sheet ?? ''; $('settings').open = !sheet; });
$('save').addEventListener('click', guard(async () => {
  if (!sheetPath($('link').value)) throw new Error('This is not a Google Sheet link. Copy it from the address bar of the sheet.');
  await chrome.storage.local.set({ sheet: $('link').value.trim() });
  $('settings').open = false; say('Sheet link saved.');
}));

// ---- Litho: the quotation's own Excel file, in a Drive folder ----
const folderId = link => /drive\.google\.com\/(?:drive\/(?:u\/\d+\/)?folders\/|open\?id=)([\w-]{10,})/.exec(link.trim())?.[1];
chrome.storage?.local.get('folder').then(({ folder }) => { $('folder').value = folder ?? ''; });
$('saveFolder').addEventListener('click', guard(async () => {
  if (!folderId($('folder').value)) throw new Error('This is not a Google Drive folder link. Open the folder in Drive and copy the address.');
  await chrome.storage.local.set({ folder: $('folder').value.trim() }); say('Litho folder saved.');
}));
async function inTab(url, tasks) {
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    for (let i = 0; i < 40 && (await chrome.tabs.get(tab.id)).status !== 'complete'; i++) await pause(250);
    return await Promise.all(tasks.map(async ([func, arg]) => (await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func, args: [arg] }))[0]?.result));
  } finally { chrome.tabs.remove(tab.id).catch(() => {}); }
}
const readBook = async (buffer, name) => (await readXlsx(buffer)).map(x => readLitho(x, name)).filter(Boolean);
async function findLitho(j) {
  const id = folderId($('folder').value); sheets = []; sheet = null;
  if (!id) { $('settings').open = true; return say('This is a Litho job. Enter the link of the Litho folder in Settings and press Open form again, or choose the Excel file below.', 'warn'); }
  say('Litho job: looking for its Excel file…');
  const [list] = await inTab('https://drive.google.com/robots.txt', [[listFolder, id]]);
  if (!list || list.error) throw new Error(list?.error ?? 'Google Drive did not answer. Try again.');
  const files = lithoFiles(list.files, j.quotation).slice(0, 12);
  if (!files.length) return say(`No Excel file in the Litho folder has ${j.quotation} in its name. Choose the file below.`, 'warn');
  const books = await inTab('https://docs.google.com/robots.txt', files.map(f => [downloadSheet, `/spreadsheets/d/${f.id}`]));
  for (const [i, b] of books.entries()) if (b?.data) sheets.push(...await readBook(await (await fetch(b.data)).arrayBuffer(), files[i].name));
  chooseLitho(j);
}
function chooseLitho(j) {
  const day = t => Date.parse(String(t ?? '').slice(0, 10)) || Date.now(), found = pickLitho(sheets, { qn: j.quotation, from: day(form.created), to: Date.now(), qty: (form.product?.rows ?? []).map(r => num(r.ofs_qty)), price: j.total ? 0 : j.gsm }); // the costing sheet has only the quoted price of a Litho job, in the GSM row
  sheets = found.list.map(r => r.sheet); sheet = sheets[0] ?? null; sheets.sure = found.sure;
}
$('lithoFile').addEventListener('change', guard(async () => {
  const f = $('lithoFile').files[0]; if (!f || !form) return;
  sheets = await readBook(await f.arrayBuffer(), f.name); const all = sheets, j = job.column ?? job; chooseLitho(j);
  if (!sheets.length) { sheets = all; sheet = all[0] ?? null; } // the user chose the file: every sheet can be chosen
  if (!sheet) throw new Error('This file has no sheet with litho layers.');
  review(j);
}));
$('lithoSheet').addEventListener('change', () => { sheet = sheets[$('lithoSheet').value]; review(job.column ?? job); });
function showLitho() {
  const on = form.values.ofs_segment === LITHO; $('litho').hidden = !on; if (!on) return;
  const label = s => `${s.name.trim()} · ${s.qty} pcs · ₹${s.quoted} · ${s.dates.length ? new Date(Math.max(...s.dates)).toLocaleDateString('en-GB') : 'no date'} · ${s.file.slice(0, 60)}`;
  $('lithoSheet').replaceChildren(...sheets.map((s, i) => Object.assign(new Option(label(s), i), { selected: s === sheet })));
  $('lithoNote').textContent = !sheet ? 'No Excel sheet yet: choose the file.' : sheets.sure || sheets.length === 1 ? `Excel sheet in use (${sheets.length} with this QN).` : `${sheets.length} sheets have this QN and it is not certain which one is right. Check quantity, price and date, and choose.`;
  $('litho').className = `box ${sheet && (sheets.sure || sheets.length === 1) ? 'match' : 'warn'}`;
  $('lithoLayers').replaceChildren(...(job.litho?.layers ?? []).map(l => el('li', { textContent: `${l.label}: ${l.length} × ${l.breadth}, ₹${l.price}/kg, wastage ${l.wastage}, ${round(l.kg ?? 0)} kg` })), ...(job.litho ? [el('li', { textContent: `Conversion ₹${job.litho.rate}/kg × ${round(job.litho.kg)} kg = ₹${job.litho.conversion}` })] : []));
}

// Always read fresh, so prices typed a moment ago are included.
async function readSheet() {
  const path = sheetPath($('link').value);
  if (!path) { $('settings').open = true; throw new Error('Enter the costing sheet link in Settings first.'); }
  const tab = await chrome.tabs.create({ url: 'https://docs.google.com/robots.txt', active: false });
  try {
    for (let i = 0; i < 40 && (await chrome.tabs.get(tab.id)).status !== 'complete'; i++) await pause(250);
    const [out] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: downloadSheet, args: [path] });
    if (!out?.result) throw new Error('Google did not answer. Try again.');
    if (out.result.error) throw new Error(out.result.error);
    const sheets = await readXlsx(await (await fetch(out.result.data)).arrayBuffer());
    await chrome.storage.local.set({ reportTo: reportLink(sheets) });
    return sheets;
  } finally { chrome.tabs.remove(tab.id).catch(() => {}); }
}

let busy = false;
$('go').addEventListener('submit', async e => {
  e.preventDefault();
  if (busy) return;
  busy = $('open').disabled = true;
  try {
    // Chrome asks the user the first time; this must run directly from the click.
    if (!await chrome.permissions.request({ origins: ORIGINS })) throw new Error('Chrome needs your permission to read the sheet and open the quotation site.');
    say('Reading the costing sheet (about 10 seconds)…');
    await load(readSheet, '', true);
    const { found, others } = findQuotation(jobs, $('qn').value);
    if (!found.length) throw new Error(`Quotation ${$('qn').value} is not in the sheet.${others?.length ? ` Similar: ${others.join(', ')}.` : ''}`);
    if (found.length === 1) await openJob(found[0], others);
    else {
      say(`${found.length} columns have this number. Choose one:`, 'warn');
      $('choices').replaceChildren(...found.map(j => { const b = el('button', { textContent: `${title(j)} · ${j.link?.name ?? 'no link'}` }); b.addEventListener('click', guard(() => openJob(j, others))); return b; }));
    }
  } catch (err) { say(err.message, 'bad'); report(); }
  finally { busy = $('open').disabled = false; }
});

async function openJob(j, others = []) {
  reset(); form = null; sheets = []; sheet = null;
  if (!j.link) throw new Error(`Column ${j.quotation} has no link to a form. Add the link in the sheet, or open the form yourself and use "Other ways to load".`);
  if (!HOSTS.includes(j.link.host)) throw new Error(`The link in column ${j.quotation} goes to ${j.link.host}, which is not the quotation site.`);
  const url = `https://${j.link.host}/app/sales-quotation/${encodeURIComponent(j.link.name)}`;
  say(`Opening ${j.link.name}…`);
  const [old] = await chrome.tabs.query({ url: `${url}*`, currentWindow: true });
  const tab = old?.url.split(/[?#]/)[0] === url ? await chrome.tabs.update(old.id, { active: true }) : await chrome.tabs.create({ url, active: true });
  let last = '';
  for (let i = 0; i < 40; i++) {
    await pause(i ? 1000 : 300);
    const now = await chrome.tabs.get(tab.id).catch(() => { throw new Error('The quotation tab was closed.'); });
    if (/\/login/.test(now.url ?? '')) throw new Error('Log in to the quotation site in the new tab, then click Open form again.');
    const [out] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: readForm }).catch(() => []);
    last = out?.result?.error ?? '';
    if (out?.result?.name === j.link.name) { form = out.result; tabId = tab.id; break; }
  }
  if (!form) throw new Error(`${j.link.name} did not open. It may not exist, or this login may not see it. ${last}`);
  if (form.inquiry !== 'Offset') throw new Error(`This is a "${form.inquiry}" quotation. Only Offset is supported.`);
  rightTool();
  if (form.values.ofs_segment === LITHO) await findLitho(j);
  review(j);
  if (others.length) $('notes').prepend(box(`Using column ${j.quotation}. The sheet also has ${others.join(', ')}.`, 'warn'));
}

$('file').addEventListener('change', () => { const f = $('file').files[0]; if (f) load(async () => readXlsx(await f.arrayBuffer())); });
$('job').addEventListener('change', () => { reset(); picked = $('job').value !== ''; if (form && $('job').value !== '') review(jobs[$('job').value]); });
function review(j, keepSkipped = false) { job = j; confirmed = false; if (!keepSkipped) { skipped = []; started = false; chosen = {}; answers = {}; } lastSaves = null; filled = checked = false; 
  if (form.values.ofs_segment === LITHO) job = sheet ? lithoJob(sheet, j.column ?? j, form) : j;
  if (job.litho) job.column = j.column ?? j; // the column of the Google sheet, to start again from
  plan = buildPlan(job, form, chosen, answers); plan.layers = []; if (job.litho) Object.assign(plan, planLayers(job, form.layers ?? [])); show(); }

$('read').addEventListener('click', guard(async () => {
  reset(); say('Reading…');
  const chosen = picked && !form; picked = false; tabId = 0;
  form = await inPage(readForm);
  if (form.inquiry !== 'Offset') throw new Error(`This is a "${form.inquiry}" quotation. Only Offset is supported.`);
  rightTool();
  const mine = jobsFor(jobs, form), final = mine.length ? finalJob(mine, form.values.mis_remarks) : null;
  if (mine.length) {
    list(mine, final ? '' : `${mine.length} columns belong to this quotation: choose one`);
    if (final) $('job').value = jobs.indexOf(final);
  } else if (!chosen) list(jobs, 'Search above, then choose');
  if ($('job').value === '') return say(mine.length ? `${form.name}: ${mine.length} columns in the sheet belong to it, so the final one is not certain. Choose the right one above.` : `${form.name} is not linked in the sheet. Search for its column above.`, 'warn');
  if (form.values.ofs_segment === LITHO && !sheet) await findLitho(jobs[$('job').value]);
  review(jobs[$('job').value]);
}));

function show() {
  const open = FILLABLE.includes(form.status), mine = jobsFor(jobs, form), right = mine.includes(job.column ?? job);
  say(`${form.name} · ${form.status}${open ? '' : ' · compare only, filling is off for this status'}`, open ? '' : 'warn');
  $('notes').replaceChildren(...[...(plan.problems ?? []), ...plan.warnings].map(w => box(w, 'warn')));
  showLitho();
  $('rows').replaceChildren(...[...plan.fields, ...plan.rows].map(r => {
    r.now = r.table ? r.now : form.values[r.field];
    const same = sameValue(r.now, r.value), locked = !r.table && form.locked?.includes(r.field);
    if (locked) r.note = 'not editable on the form, so it is not filled';
    r.tick = el('input', { type: 'checkbox', disabled: locked, checked: !locked && !same && r.value !== '' && !(r.keep && (r.field === 'ofs_gsm_micron' || (String(r.now ?? '') && r.now !== 0))), ariaLabel: `Fill ${r.label}` });
    r.input = el('input', { type: 'text', disabled: locked, value: r.value, ariaLabel: r.label });
    r.input.addEventListener('input', () => {
      r.tick.checked = !sameValue(r.now, r.input.value);
      if (plan.blockAsk && /^ofs_(emboss|foil_block)_cost$/.test(r.field)) { // Block Required follows the amounts
        const at = f => plan.fields.find(x => x.field === f), need = at('ofs_block_required');
        need.input.value = blockRequired(reviewed('ofs_emboss_cost'), reviewed('ofs_foil_block_cost')); need.tick.checked = !sameValue(need.now, need.input.value);
      }
      check();
    });
    r.tick.addEventListener('change', () => { r.touched = true; check(); });
    return r.row = el('tr', {}, el('td', {}, r.tick), el('td', {}, r.label, el('small', { textContent: r.note })),
      el('td', { textContent: r.now ?? '' }), el('td', {}, same && r.value !== '' ? el('span', { className: 'good', textContent: '✓ ' }) : '', r.input));
  }));
  if (mine.length > 1) $('notes').prepend(box(`Using column ${job.quotation}. ${mine.length} columns are linked to this form: ${mine.map(j => j.quotation).join(', ')}.`, 'warn'));
  $('mismatch').hidden = right; $('sure').checked = false;
  if (!right) $('notes').prepend(box(`Column ${job.quotation} (${job.product}) is not linked to ${form.name}. Is this the right quotation?`, 'bad'));
  $('review').hidden = false;
  showPasting(); showQuestions(); check(); totals();
}

// The sheet contradicts itself: the tool says what it suggests, the user presses one button. Nothing has to be typed.
function showQuestions() {
  const list = plan.questions ?? []; $('questions').hidden = !list.length; $('questions').className = `box ${list.every(q => q.answer) ? 'match' : 'warn'}`;
  $('questions').replaceChildren(...list.map(q => el('div', {}, el('strong', { textContent: q.text }), ...q.options.flatMap((o, i) => {
    const on = q.answer === o.value || (q.answer === true && o.suggested), b = el('button', { type: 'button', disabled: working, textContent: `${on ? '✓ ' : ''}${o.label}${o.suggested && q.options.length > 1 ? ' (suggested)' : ''}` });
    b.addEventListener('click', () => { if (working) return; answers[q.id] = o.value; log.push(`${new Date().toISOString()} ${q.id}: ${o.value}`); const went = started; keepEdits(() => review(job, true), true); started = went; check(); });
    return o.detail === q.options[i + 1]?.detail ? [b] : [b, el('small', { textContent: o.detail })]; // one line for buttons that fill the same amounts
  }), ...(q.answer ? [] : [el('small', { textContent: 'If this is not right, correct the sheet and press Open form again.' })]))));
}

// One line per product when the sheet does not say which price belongs to which: the user types here, not in the popups.
function showPasting() {
  const ask = plan.askPasting; $('pasting').hidden = !ask; $('pasting').replaceChildren();
  if (!ask) return;
  const note = el('div', { role: 'status' }), prices = [];
  const right = el('button', { type: 'button', textContent: 'Prices are right' });
  const paint = () => { note.textContent = plan.askPasting.note; right.hidden = !plan.askPasting.guessed; $('pasting').className = `box ${plan.askPasting.ok ? 'match' : 'warn'}`; };
  const change = (sid, key, value) => { chosen[sid] = { ...chosen[sid], [key]: value }; again(); };
  const again = () => {
    const next = buildPlan(job, form, chosen, answers); plan.products = next.products; plan.askPasting = next.askPasting;
    next.askPasting.lines.forEach((x, i) => { if (prices[i] !== document.activeElement) prices[i].value = x.price ?? ''; });
    paint(); check();
  };
  right.addEventListener('click', () => { for (const x of plan.askPasting.lines) chosen[x.sid] = { ...chosen[x.sid], price: x.price }; again(); }); // from now on they count as typed
  const number = t => (t.trim() === '' || !(Number(t) >= 0) ? null : Number(t));
  $('pasting').append(el('strong', { textContent: `${ask.lines.length} products, pasting ${ask.formula}` }), el('div', { textContent: 'The sheet does not say which price is for which product. Check or enter it here; the tool fills the popups.' }),
    ...ask.lines.map((x, i) => {
      const qty = el('input', { type: 'text', inputMode: 'decimal', value: x.qty || '', ariaLabel: `MIS Qty of ${x.label}` }), type = el('select', { ariaLabel: `Pasting Type of ${x.label}` }), price = prices[i] = el('input', { type: 'text', inputMode: 'decimal', value: x.price ?? '', placeholder: ask.prices.length ? ask.prices.join(' or ') : 'Price', ariaLabel: `Pasting Price of ${x.label}` });
      type.append(...['', ...new Set([...(form.product.types ?? []), x.type].filter(Boolean))].map(t => new Option(t || '(no pasting type)', t))); type.value = x.type;
      qty.addEventListener('input', () => change(x.sid, 'qty', number(qty.value) ?? 0)); type.addEventListener('change', () => change(x.sid, 'type', type.value)); price.addEventListener('input', () => change(x.sid, 'price', number(price.value)));
      return el('div', { className: 'paste' }, el('small', { textContent: `${x.sid} ${x.label}` }), el('label', {}, 'Qty', qty), el('label', {}, 'Type', type), el('label', {}, 'Price', price));
    }), note, right);
  paint();
}

// ---- One button does every step; after a problem it goes on from there ----
const PRODUCT = { ofs_mis_qty: 'MIS Qty', ofs_pasting_type: 'Pasting Type', ofs_pasting_price: 'Pasting Price', ofs_unit_price_mis: 'Unit Price (MIS)', ofs_no_of_ups: 'No of UPs' };
let filled = false, checked = false, lastSaves = null, working = false, started = false;
function steps() {
  const list = [];
  if (plan.layers.length) list.push({ id: 'layers', done: plan.layers.every(l => l.done), text: `${plan.layers.length} layer popups: ${plan.layers.map(l => `${l.done ? '✓ ' : ''}${l.label}`).join(', ')} (standard size, price per kg, wastage).` });
  const row = p => form.product?.rows?.find(r => r.name === p.sid) ?? form.product?.values, was = (p, k, v) => { const x = row(p)?.[k]; return !p.done && x && x !== '0' && !sameValue(x, v) ? ` (now ${x})` : ''; };
  const short = p => Object.entries(p.values).filter(([k]) => k !== 'ofs_unit_price_mis').map(([k, v]) => `${PRODUCT[k]} ${v}${was(p, k, v)}`).join(', ');
  if (plan.products.length) list.push({ id: 'product', done: plan.products.every(p => p.done), text: plan.products.length === 1 ? `Product popup: ${short(plan.products[0])}.`
    : `${plan.products.length} product popups: ${plan.products.map(p => `${p.done ? '✓ ' : ''}${p.label.slice(0, 40)} (${short(p)})`).join('; ')}.` });
  if (plan.other.length) list.push({ id: 'other', done: false, text: `${plan.other.map(o => `${o.process} ₹${o.value} (now ₹${o.now})`).join(', ')}.` });
  list.push({ id: 'costing', done: filled, text: 'Costing values below.' });
  list.push({ id: 'check', done: checked, text: 'Save the form, if its total matches the sheet.' });
  const prices = unitPrices(form), after = checked || skipped.includes('check');
  list.push({ id: 'price', done: after && prices.length > 0 && prices.every(p => p.done), text: `Unit Price (MIS): copy the calculated Unit Price${after && prices.length ? ` (${prices.map(p => p.price).join(', ')})` : ''} in each product popup.` });
  return list;
}
const nextStep = () => steps().find(s => !s.done && !skipped.includes(s.id));
function showSteps() {
  const next = nextStep();
  $('steps').replaceChildren(...steps().map(s => el('li', { className: s === next || s.id === next?.id ? 'now' : '', textContent: `${s.done ? '✓ ' : skipped.includes(s.id) ? 'Skipped: ' : ''}${s.text}` })));
  // The first press is answered on the button itself: other colour and other words.
  $('fill').textContent = !next ? '✓ All steps are done' : confirmed ? 'Press again: unsaved changes will be lost' : started ? 'Continue' : 'Fill everything';
  $('fill').className = confirmed ? 'again' : '';
  $('unsaved').replaceChildren(...(form.dirty && !filled ? [box(confirmed ? 'The form has unsaved changes. Filling reloads the form and loses them. Press the orange button to go on, or save the form first.' : 'This form already has unsaved changes.', 'warn')] : []));
  $('skip').hidden = !next || !(['layers', 'product', 'other'].includes(next.id) || (next.id === 'check' && !form.dirty && started)); // a saved total that differs can be accepted
}
$('skip').addEventListener('click', () => { const next = nextStep(); if (next && !working) { skipped.push(next.id); say(''); check(); } });

async function reread(mine, wait) {
  await pause(wait);
  const [again] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: readForm }).catch(() => []);
  if (!sameJob(mine)) return false;
  if (again?.result?.name !== form.name) { say('The quotation page did not answer. Wait until it is loaded, then press Continue.', 'bad'); return false; }
  form = again.result; keepEdits(() => review(mine, true)); return true;
}
// Builds the list again and puts back what the user typed or ticked in it. A field whose proposal changed gets the new one.
function keepEdits(build, changed = false) {
  const was = new Map([...plan.fields, ...plan.rows].map(r => [r.table ? `${r.table}/${r.name}` : r.field, String(r.value)]));
  const key = r => (r.table ? `${r.table}/${r.name}` : r.field), edits = new Map([...plan.fields, ...plan.rows].filter(r => r.input.value !== String(r.value) || r.touched).map(r => [key(r), [r.input.value, r.tick.checked]]));
  build();
  for (const r of [...plan.fields, ...plan.rows]) if (edits.has(key(r)) && !r.tick.disabled && !(changed && was.get(key(r)) !== String(r.value))) { [r.input.value, r.tick.checked] = edits.get(key(r)); r.touched = true; }
  check();
}

// While the second press is awaited: if the user saves the form meanwhile, the warning goes away.
async function watchUnsaved(mine) {
  while (confirmed && job === mine) {
    await pause(1500);
    const [out] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: formState }).catch(() => []);
    if (!confirmed || working || !sameJob(mine) || out?.result?.name !== form.name) return;
    if (!out.result.dirty) { await reread(mine, 500); return; }
  }
}

// Each step returns true when the next one may start.
async function doLayers() {
  const mine = job, tries = {};
  for (let l; (l = plan.layers.find(x => !x.done));) {
    if ((tries[l.name] = (tries[l.name] ?? 0) + 1) > 2) { say(`${l.name} ${l.label} did not keep all the new values. Double-click its row to check it, then press Continue.`, 'bad'); return false; }
    say(`Filling and saving the layer popup ${plan.layers.indexOf(l) + 1} of ${plan.layers.length}: ${l.label}…`);
    const { saved, failed } = await inPage(fillProduct, [form.name, l.name, l.values, 0, true]);
    if (!saved) { if (await reread(mine, 500)) say(`The popup of ${l.name} ${l.label} was not saved: ${failed.join('; ')}. Correct it and press the popup's Save yourself, then press Continue.`, 'bad'); return false; }
    if (!await reread(mine, 2000)) return false;
  }
  return true;
}

async function doProduct() {
  const mine = job, tries = {};
  for (let p; (p = plan.products.find(x => !x.done));) {
    const n = plan.products.indexOf(p) + 1, all = plan.products.length;
    if ((tries[p.sid] = (tries[p.sid] ?? 0) + 1) > 2) { say(`${p.sid} ${p.label} did not keep all the new values. Double-click its row to check it, then press Continue.`, 'bad'); return false; }
    say(`Filling and saving the product popup${all > 1 ? ` ${n} of ${all}: ${p.label}` : ''}…`);
    const { saved, failed } = await inPage(fillProduct, [form.name, p.sid, p.values, p.cost]);
    if (!saved) {
      if (await reread(mine, 500)) say(`The popup of ${p.sid} ${p.label} was not saved: ${failed.join('; ')}. Correct it and press the popup's Save yourself, then press Continue.`, 'bad');
      return false;
    }
    if (!await reread(mine, 2000)) return false;
  }
  return true;
}

async function doOther() {
  say('Writing the Other Process amounts…');
  const mine = job;
  await inPage(fillOther, [form.name, plan.other.map(({ name, process, value }) => ({ name, process, value }))]);
  if (!await reread(mine, 2500)) return false;
  if (plan.other.length) say(`The form did not keep: ${plan.other.map(o => `${o.process} ₹${o.value} (has ₹${o.now})`).join(', ')}. Type it yourself, or skip this step.`, 'bad');
  return !plan.other.length;
}

// The value the form will hold after filling.
const reviewed = f => { const r = plan.fields.find(x => x.field === f); return r ? (r.tick.checked ? r.input.value : r.now) : form.values[f]; };

const reviewedRow = r => (r.tick.checked ? r.input.value : r.now);

function check() {
  const errors = validate(job, plan, reviewed, reviewedRow); if (plan.blocked) errors.unshift(plan.blocked);
  // A blank split value is only a problem while the split does not add up.
  for (const r of plan.fields) r.row.className = r.ask && r.input.value === '' && (r.ask !== 'split' || errors.length) ? 'ask' : '';
  for (const r of plan.rows) r.row.className = r.ask && r.input.value === '' ? 'ask' : '';
  $('errors').replaceChildren(...errors.map(e => box(e, 'bad')));
  showSteps();
  $('pasting').disabled = working;
  const next = nextStep();
  $('fill').disabled = $('skip').disabled = working || !next || !FILLABLE.includes(form.status) || !($('mismatch').hidden || $('sure').checked);
  if (next && !['check', 'price'].includes(next.id) && errors.length) $('fill').disabled = true; // the yellow rows come first
}
$('sure').addEventListener('change', check);

const rounded = c => (c.why ? `. ${c.why}` : Math.abs(c.diff) >= 1 ? `. The form is ₹${Math.abs(c.diff)} ${c.diff > 0 ? 'more' : 'less'} than the sheet: rounding.` : '');
function totals() {
  const c = checkTotal(job, form), rs = n => `₹${n.toLocaleString('en-IN')}`, where = c.saved ? 'form' : 'form (parts added up, not saved yet)';
  const show = filled || !FILLABLE.includes(form.status); // before filling, a difference is expected
  $('checkpoint').replaceChildren(!show ? '' : c.ok ? box(`✓ Total matches. Sheet ${rs(c.sheet)}, ${where} ${rs(c.form)}${rounded(c)}`, 'match')
    : c.stale ? box(`✗ Total Cost is right now (${rs(c.form)}), but the costs on the form add up to ${rs(c.sum)}, so the next save would change it. Different: ${c.wrong.map(w => `${w.label} (${w.diff > 0 ? '+' : ''}${w.diff})`).join(', ')}.`, 'bad')
    : box(`✗ Total does not match. Sheet ${rs(c.sheet)}, ${where} ${rs(c.form)}: ${c.diff > 0 ? 'more' : 'less'} by ${rs(Math.abs(c.diff))}.${c.wrong.length ? ` Different: ${c.wrong.map(w => `${w.label} (${w.diff > 0 ? '+' : ''}${w.diff})`).join(', ')}.` : ''}`, 'bad'));
  $('totals').replaceChildren(...compareTotals(job, form).map(t => el('tr', { className: t.ok ? '' : t.note ? 'known' : 'diff' },
    el('td', {}, t.label, el('small', { textContent: t.note })), el('td', { className: 'n', textContent: t.sheet.toLocaleString('en-IN') }), el('td', { className: 'n', textContent: t.form.toLocaleString('en-IN') }))));
  $('weight').replaceChildren(...(job.litho && show ? lithoChecks(job, form).map(t => box(t, 'bad')) : []));
  $('manual').replaceChildren(...(plan.manual.length ? [el('h2', { textContent: 'By hand' }), ...plan.manual.map(m => box(m, 'warn'))] : []));
  $('result').hidden = false;
}

$('fill').addEventListener('click', guard(async () => {
  if (working) return;
  if (!started && !confirmed && !await reread(job, 0)) return; // what the user changed on the form since it was opened
  const next = nextStep();
  if (!next) return;
  if (['layers', 'product', 'other'].includes(next.id) && form.dirty && !confirmed) { confirmed = true; log.push(`${new Date().toISOString()} Unsaved changes: asked to press again`); check(); watchUnsaved(job); return; }
  confirmed = false; working = started = true; check();
  try {
    for (let s = next; s; s = nextStep()) if (!await ({ layers: doLayers, product: doProduct, other: doOther, costing: doCosting, check: doCheck, price: doPrice })[s.id]()) break;
  } catch (e) { say(e.message, 'bad'); } finally { working = false; check(); report(); }
}));

async function doCosting() {
  const value = r => (r.input.value.trim() !== '' && !isNaN(r.input.value) ? Number(r.input.value) : r.input.value.trim());
  // Matching values are sent too: they are "entered" again so that the form recalculates.
  const keep = r => !r.tick.disabled && (r.tick.checked || (r.input.value !== '' && sameValue(r.now, r.input.value)));
  const pick = list => list.filter(keep).map(({ field, label, table, name, ...r }) => ({ field, label, table, name, value: value(r) }));
  say('Filling… please do not touch the form.');
  const { failed, saves } = await inPage(fillForm, [form.name, pick(plan.fields), pick(plan.rows)]);
  await refresh(); lastSaves = saves; filled = !failed.length;
  totals();
  if (failed.length) say(`Not saved. The form did not accept: ${failed.join('; ')}${saves?.length ? ' A save was attempted during filling and was stopped.' : ''}`, 'bad');
  return filled;
}

async function refresh() {
  const now = await inPage(readForm);
  if (now.name !== form.name) throw new Error('You switched to another quotation. Go back, or open it again.');
  form = now;
}

// Saves the form, but only when the total matches the sheet. A form the user saved is only compared.
async function doCheck() {
  await refresh();
  // Saving a popup or an Other Process row reloads the form and drops costing that was not saved: fill it again.
  const set = plan.fields.filter(r => r.tick.checked && !sameValue(r.now, r.input.value));
  if (filled && !form.dirty && set.length && set.every(r => sameValue(form.values[r.field], r.now))) return reread(job, 0);
  if (form.dirty) {
    if (!checkTotal(job, form).ok) {
      totals(); say('Filled, NOT saved. The total does not match the sheet: see the checkpoint. Correct the form and press Continue, or save it yourself.', 'bad');
      watchSave(job); return false;
    }
    say('The total matches the sheet. Saving the form…');
    await inPage(saveForm, [form.name]); await pause(1500); await refresh();
  }
  totals();
  checked = !form.dirty && checkTotal(job, form).ok;
  if (!checked) say(form.dirty ? 'The form still has unsaved values after saving. Check it, save it yourself and press Continue.'
    : 'The form is saved, but its total does not match the sheet: see the checkpoint. If the difference is right, press Skip this step and then Continue.', 'bad');
  return checked;
}

// Copies each product's calculated Unit Price to Unit Price (MIS), so that Total Cost (MIS) equals Total Cost.
const NO_PUNCHING = ['Pulling', 'Cost'].map(x => ({ field: `ofs_punching_${x.toLowerCase()}`, label: `Punching ${x}`, value: 0 }));
const ownPunching = () => plan.noPunching && NO_PUNCHING.some(x => num(form.values[x.field]));
async function doPrice() {
  const tries = {}, rs = n => `₹${n.toLocaleString('en-IN')}`;
  await refresh();
  if (form.dirty) { say('The form has unsaved values. Save it, then press Continue.', 'bad'); return false; }
  if (!unitPrices(form).length) { say('BSS did not give the product rows, so Unit Price (MIS) was not filled. Press Continue to try again.', 'bad'); return false; }
  for (let p, round = 0; (p = unitPrices(form).find(x => !x.done && x.price)) || ownPunching();) {
    if (!p) { // saving the SIDs made BSS fill in its punching again
      if (++round > 3) { say('BSS keeps filling in punching, although no SID has punching. Set Punching Pulling and Punching Cost to 0 yourself, save the form and press Continue.', 'bad'); return false; }
      say('BSS filled in punching by itself. Setting it back to 0 and saving…');
      const { failed } = await inPage(fillForm, [form.name, NO_PUNCHING, []]); await refresh();
      if (failed.length || !checkTotal(job, form).ok) { totals(); say(`Not saved after setting punching to 0${failed.length ? `: ${failed.join('; ')}` : ', the total does not match the sheet'}. Check the form, save it yourself and press Continue.`, 'bad'); return false; }
      if (form.dirty) { await inPage(saveForm, [form.name]); await pause(1500); await refresh(); }
      continue;
    }
    if ((tries[p.sid] = (tries[p.sid] ?? 0) + 1) > 2) { say(`${p.sid} ${p.label} did not keep Unit Price (MIS) ${p.price}. Double-click its row to check it, then press Continue.`, 'bad'); return false; }
    say(`Copying Unit Price ${p.price} to Unit Price (MIS): ${p.label}…`);
    const { saved, failed } = await inPage(fillProduct, [form.name, p.sid, { ofs_unit_price_mis: p.price }, 0]);
    if (!saved) { say(`The popup of ${p.sid} ${p.label} was not saved: ${failed.join('; ')}. Correct it and press the popup's Save yourself, then press Continue.`, 'bad'); return false; }
    await pause(2000); await refresh();
  }
  totals();
  const none = unitPrices(form).filter(x => !x.price);
  if (none.length) { say(`${none.map(p => `${p.sid} ${p.label}`).join('; ')}: no calculated Unit Price, so Unit Price (MIS) was not filled there. Check it.`, 'bad'); return false; }
  const c = checkTotal(job, form), quoted = Math.abs(c.mis - c.misForm) > 10 ? ` The sheet quoted ${job.quoted} × ${job.qty} = ${rs(c.mis)}.` : '';
  say(c.misOk ? `All saved. Total Cost ${rs(c.form)} and Total Cost (MIS) ${rs(c.misForm)} match.${rounded(c)}${quoted}` : `Saved, but Total Cost (MIS) is ${rs(c.misForm)} and Total Cost is ${rs(c.form)}. Check Unit Price (MIS) of each product.`, c.misOk ? 'match' : 'bad');
  return c.misOk;
}

// When the total did not match and the user saves the form, the remaining steps go on by themselves.
let watching = 0;
async function watchSave(mine) {
  const name = form.name, id = ++watching;
  for (let i = 0; i < 600; i++) { // up to 20 minutes
    await pause(2000);
    if (id !== watching || !sameJob(mine) || form?.name !== name || checked) return;
    const [out] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: formState }).catch(() => []);
    if (!out?.result || out.result.name !== name) return;
    if (!out.result.dirty && !working) { working = true; try { await pause(1500); if (await doCheck() && checked) await doPrice(); } catch (e) { say(e.message, 'bad'); } finally { working = false; check(); report(); } return; }
  }
}

// Sent by itself after every run, see report.js. It never stops or slows the filling.
const reportNow = (extra = {}) => ({ quotation: job?.quotation ?? $('qn').value, sq: form?.name, ...extra, tool: TOOL, sheets: sheets.map(s => ({ file: s.file, name: s.name, qty: s.qty, quoted: s.quoted, dates: s.dates, used: s === sheet })), version: chrome.runtime?.getManifest?.().version, time: new Date().toISOString(), log, job, form, chosen, skipped, filled, saveAttempts: lastSaves, products: plan?.products, other: plan?.other,
    review: plan && [...plan.fields, ...plan.rows].map(r => ({ field: r.table ? `${r.table}/${r.label}` : r.field, now: r.now, proposed: r.value, reviewed: r.input?.value, fill: r.tick?.checked, note: r.note })),
    warnings: plan?.warnings, manual: plan?.manual, errors: plan && validate(job, plan, reviewed, reviewedRow), totals: plan && compareTotals(job, form), checkpoint: plan && checkTotal(job, form) });
async function report(extra) {
  try { return await sendReports(chrome.storage.local, reportNow(extra)); } catch { return null; } // a report must never break the work
}
$('problem').addEventListener('click', async () => {
  $('problem').disabled = true; $('sent').replaceChildren();
  const r = await report({ problem: true, wrong: $('wrong').value.trim() });
  $('problem').disabled = false;
  if (r && !r.waiting) $('wrong').value = '';
  $('sent').replaceChildren(r && !r.waiting ? box('Report sent. Thank you.', 'match') : box(r ? `Report kept on this PC. ${r.linked ? 'No connection now; it is sent with the next job.' : 'It is sent when the costing sheet has the report link.'}` : 'The report could not be made. Press "Save debug report" instead.', 'warn'));
});
chrome.storage && sendReports(chrome.storage.local).catch(() => {}); // what could not be sent last time

// The same report as a file in Downloads.
$('report').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(reportNow(), null, 1)], { type: 'application/json' }));
  el('a', { href: url, download: `amp-costing-${form?.name ?? 'report'}-${Date.now()}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});
