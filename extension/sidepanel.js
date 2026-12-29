const $ = id => document.getElementById(id);
const HOSTS = ['testpressofs.dbf.ooo', 'bss.ambamultiprint.com']; // a link to any other site is never opened
const ORIGINS = ['https://docs.google.com/*', 'https://bss.ambamultiprint.com/*'];
const FILLABLE = ['Pending', 'Layout Set', 'Sent to MIS', 'Sent to MIS for Revision'];
let jobs = [], job, form, plan, tabId, picked = false; // picked: the user chose the column for the next form
let confirmed = false, skipped = []; // confirmed: the warning about unsaved values was shown
const log = []; // messages shown, for the debug report

// Page and sheet text is only ever added as text, never as HTML.
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const box = (text, cls) => el('div', { className: `box ${cls}`, textContent: text });
const say = (text, cls = '') => { if (text) log.push(`${new Date().toISOString()} ${text}`); $('msg').replaceChildren(...(text ? [box(text, cls)] : [])); };

async function inPage(func, args = []) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (func === fillForm && tab.id !== tabId) throw new Error('You switched tabs. Go back to the quotation, or open it again.');
  tabId = tab.id;
  let out;
  try { [out] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args }); }
  catch { throw new Error('This tab is not the quotation site. Open the Sales Quotation and try again.'); }
  if (!out?.result) throw new Error('The page did not answer. Reload it and try again.');
  if (out.result.error) throw new Error(out.result.error);
  return out.result;
}
const guard = fn => async () => { try { await fn(); } catch (e) { say(e.message, 'bad'); } };
const reset = () => { $('review').hidden = $('result').hidden = true; $('choices').replaceChildren(); };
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
  'Pasted without formulas: the front/back split of two-sided jobs must be typed. Use the quotation number or an Excel file to get it automatically.'));

// ---- Quotation number -> column -> its form ----
const sheetPath = link => /^https:\/\/docs\.google\.com(\/spreadsheets\/(?:u\/\d+\/)?d\/[\w-]+)/.exec(link.trim())?.[1];
chrome.storage?.local.get('sheet').then(({ sheet }) => { $('link').value = sheet ?? ''; $('settings').open = !sheet; });
$('save').addEventListener('click', guard(async () => {
  if (!sheetPath($('link').value)) throw new Error('This is not a Google Sheet link. Copy it from the address bar of the sheet.');
  await chrome.storage.local.set({ sheet: $('link').value.trim() });
  $('settings').open = false; say('Sheet link saved.');
}));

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
    return await readXlsx(await (await fetch(out.result.data)).arrayBuffer());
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
  } catch (err) { say(err.message, 'bad'); }
  finally { busy = $('open').disabled = false; }
});

async function openJob(j, others = []) {
  reset(); form = null;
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
  review(j);
  if (others.length) $('notes').prepend(box(`Using column ${j.quotation}. The sheet also has ${others.join(', ')}.`, 'warn'));
}

$('file').addEventListener('change', () => { const f = $('file').files[0]; if (f) load(async () => readXlsx(await f.arrayBuffer())); });
$('job').addEventListener('change', () => { reset(); picked = $('job').value !== ''; if (form && $('job').value !== '') review(jobs[$('job').value]); });
function review(j, keepSkipped = false) { job = j; confirmed = false; if (!keepSkipped) { skipped = []; started = false; } lastSaves = null; filled = checked = false; plan = buildPlan(job, form); show(); }

$('read').addEventListener('click', guard(async () => {
  reset(); say('Reading…');
  const chosen = picked && !form; picked = false;
  form = await inPage(readForm);
  if (form.inquiry !== 'Offset') throw new Error(`This is a "${form.inquiry}" quotation. Only Offset is supported.`);
  const mine = jobsFor(jobs, form), final = mine.length ? finalJob(mine, form.values.mis_remarks) : null;
  if (mine.length) {
    list(mine, final ? '' : `${mine.length} columns belong to this quotation: choose one`);
    if (final) $('job').value = jobs.indexOf(final);
  } else if (!chosen) list(jobs, 'Search above, then choose');
  if ($('job').value === '') return say(mine.length ? `${form.name}: ${mine.length} columns in the sheet belong to it, so the final one is not certain. Choose the right one above.` : `${form.name} is not linked in the sheet. Search for its column above.`, 'warn');
  review(jobs[$('job').value]);
}));

function show() {
  const open = FILLABLE.includes(form.status), mine = jobsFor(jobs, form), right = mine.includes(job);
  say(`${form.name} · ${form.status}${open ? '' : ' · compare only, filling is off for this status'}`, open ? '' : 'warn');
  $('notes').replaceChildren(...plan.warnings.map(w => box(w, 'warn')));
  $('rows').replaceChildren(...[...plan.fields, ...plan.rows].map(r => {
    r.now = r.table ? r.now : form.values[r.field];
    const same = sameValue(r.now, r.value), locked = !r.table && form.locked?.includes(r.field);
    if (locked) r.note = 'not editable on the form, so it is not filled';
    r.tick = el('input', { type: 'checkbox', disabled: locked, checked: !locked && !same && r.value !== '' && !(r.keep && (r.field === 'ofs_gsm_micron' || (String(r.now ?? '') && r.now !== 0))), ariaLabel: `Fill ${r.label}` });
    r.input = el('input', { type: 'text', disabled: locked, value: r.value, ariaLabel: r.label });
    r.input.addEventListener('input', () => { r.tick.checked = !sameValue(r.now, r.input.value); check(); });
    r.tick.addEventListener('change', () => { r.touched = true; check(); });
    return r.row = el('tr', {}, el('td', {}, r.tick), el('td', {}, r.label, el('small', { textContent: r.note })),
      el('td', { textContent: r.now ?? '' }), el('td', {}, same && r.value !== '' ? el('span', { className: 'good', textContent: '✓ ' }) : '', r.input));
  }));
  if (form.dirty) $('notes').prepend(box('This form already has unsaved changes.', 'warn'));
  if (mine.length > 1) $('notes').prepend(box(`Using column ${job.quotation}. ${mine.length} columns are linked to this form: ${mine.map(j => j.quotation).join(', ')}.`, 'warn'));
  $('mismatch').hidden = right; $('sure').checked = false;
  if (!right) $('notes').prepend(box(`Column ${job.quotation} (${job.product}) is not linked to ${form.name}. Is this the right quotation?`, 'bad'));
  $('review').hidden = false;
  check(); totals();
}

// ---- One button does every step; after a problem it goes on from there ----
const PRODUCT = { ofs_mis_qty: 'MIS Qty', ofs_pasting_type: 'Pasting Type', ofs_pasting_price: 'Pasting Price', ofs_unit_price_mis: 'Unit Price (MIS)', ofs_no_of_ups: 'No of UPs' };
let filled = false, checked = false, lastSaves = null, working = false, started = false;
function steps() {
  const list = [];
  const short = p => Object.entries(p.values).filter(([k]) => !plan.many || k !== 'ofs_unit_price_mis').map(([k, v]) => `${PRODUCT[k]} ${v}`).join(', ');
  if (plan.products.length) list.push({ id: 'product', done: plan.products.every(p => p.done), text: plan.products.length === 1 ? `Product popup: ${short(plan.products[0])}.`
    : `${plan.products.length} product popups: ${plan.products.map(p => `${p.done ? '✓ ' : ''}${p.label.slice(0, 40)} (${short(p)})`).join('; ')}.` });
  if (plan.other.length) list.push({ id: 'other', done: false, text: `${plan.other.map(o => `${o.process} ₹${o.value} (now ₹${o.now})`).join(', ')}.` });
  list.push({ id: 'costing', done: filled, text: 'Costing values below.' });
  list.push({ id: 'check', done: checked, text: 'You check and save the form. Its Total Cost must then match the sheet.' });
  return list;
}
const nextStep = () => steps().find(s => !s.done && !skipped.includes(s.id));
function showSteps() {
  const next = nextStep();
  $('steps').replaceChildren(...steps().map(s => el('li', { className: s === next || s.id === next?.id ? 'now' : '', textContent: `${s.done ? '✓ ' : skipped.includes(s.id) ? 'Skipped: ' : ''}${s.text}` })));
  $('fill').textContent = !next ? '✓ All steps are done' : next.id === 'check' ? 'Compare the saved total' : started ? 'Continue' : 'Fill everything';
  $('skip').hidden = !next || !['product', 'other'].includes(next.id);
}
$('skip').addEventListener('click', () => { const next = nextStep(); if (next && !working) { skipped.push(next.id); say(''); check(); } });

async function reread(mine, wait) {
  await pause(wait);
  const [again] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: readForm }).catch(() => []);
  if (again?.result?.name !== form.name || job !== mine) return false;
  // What the user typed or ticked in the list is kept.
  const key = r => (r.table ? `${r.table}/${r.name}` : r.field), edits = new Map([...plan.fields, ...plan.rows].filter(r => r.input.value !== String(r.value) || r.touched).map(r => [key(r), [r.input.value, r.tick.checked]]));
  form = again.result; review(mine, true);
  for (const r of [...plan.fields, ...plan.rows]) if (edits.has(key(r)) && !r.tick.disabled) { [r.input.value, r.tick.checked] = edits.get(key(r)); r.touched = true; }
  check(); return true;
}

// Each step returns true when the next one may start.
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
  const errors = validate(job, plan, reviewed, reviewedRow);
  // A blank split value is only a problem while the split does not add up.
  for (const r of plan.fields) r.row.className = r.ask && r.input.value === '' && (r.ask !== 'split' || errors.length) ? 'ask' : '';
  for (const r of plan.rows) r.row.className = r.ask && r.input.value === '' ? 'ask' : '';
  $('errors').replaceChildren(...errors.map(e => box(e, 'bad')));
  showSteps();
  const next = nextStep();
  $('fill').disabled = $('skip').disabled = working || !next || !FILLABLE.includes(form.status) || !($('mismatch').hidden || $('sure').checked);
  if (next && next.id !== 'check' && errors.length) $('fill').disabled = true; // the yellow rows come first
}
$('sure').addEventListener('change', check);

function totals() {
  const c = checkTotal(job, form), rs = n => `₹${n.toLocaleString('en-IN')}`, where = c.saved ? 'form' : 'form (parts added up, not saved yet)';
  const show = filled || !FILLABLE.includes(form.status); // before filling, a difference is expected
  $('checkpoint').replaceChildren(!show ? '' : c.ok ? box(`✓ Total matches. Sheet ${rs(c.sheet)}, ${where} ${rs(c.form)}`, 'match')
    : c.stale ? box(`✗ Total Cost is right now (${rs(c.form)}), but the costs on the form add up to ${rs(c.sum)}, so the next save would change it. Different: ${c.wrong.map(w => `${w.label} (${w.diff > 0 ? '+' : ''}${w.diff})`).join(', ')}.`, 'bad')
    : box(`✗ Total does not match. Sheet ${rs(c.sheet)}, ${where} ${rs(c.form)}: ${c.diff > 0 ? 'more' : 'less'} by ${rs(Math.abs(c.diff))}.${c.wrong.length ? ` Different: ${c.wrong.map(w => `${w.label} (${w.diff > 0 ? '+' : ''}${w.diff})`).join(', ')}.` : ''}`, 'bad'));
  $('totals').replaceChildren(...compareTotals(job, form).map(t => el('tr', { className: t.ok ? '' : t.note ? 'known' : 'diff' },
    el('td', {}, t.label, el('small', { textContent: t.note })), el('td', { className: 'n', textContent: t.sheet.toLocaleString('en-IN') }), el('td', { className: 'n', textContent: t.form.toLocaleString('en-IN') }))));
  $('manual').replaceChildren(...(plan.manual.length ? [el('h2', { textContent: 'By hand' }), ...plan.manual.map(m => box(m, 'warn'))] : []));
  $('result').hidden = false;
}

$('fill').addEventListener('click', guard(async () => {
  const next = nextStep();
  if (working || !next) return;
  if (['product', 'other'].includes(next.id) && form.dirty && !confirmed) { confirmed = true; return say('The form has unsaved values, and filling reloads the form and loses them. Press the button again to go on.', 'bad'); }
  confirmed = false; working = started = true; check();
  try {
    if (next.id === 'check') return await doCheck();
    for (let s = next; s && s.id !== 'check'; s = nextStep()) if (!await ({ product: doProduct, other: doOther, costing: doCosting })[s.id]()) break;
  } finally { working = false; check(); }
}));

async function doCosting() {
  const value = r => (r.input.value.trim() !== '' && !isNaN(r.input.value) ? Number(r.input.value) : r.input.value.trim());
  // Matching values are sent too: they are "entered" again so that the form recalculates.
  const keep = r => !r.tick.disabled && (r.tick.checked || (r.input.value !== '' && sameValue(r.now, r.input.value)));
  const pick = list => list.filter(keep).map(({ field, label, table, name, ...r }) => ({ field, label, table, name, value: value(r) }));
  say('Filling… please do not touch the form.');
  const { failed, saves } = await inPage(fillForm, [form.name, pick(plan.fields), pick(plan.rows)]);
  form = await inPage(readForm); lastSaves = saves; filled = !failed.length;
  totals();
  const c = checkTotal(job, form), blocked = saves?.length ? ' A save was attempted during filling and was stopped.' : '';
  if (failed.length) say(`Not saved. The form did not accept: ${failed.join('; ')}${blocked}`, 'bad');
  else if (!c.ok) say(`Filled, not saved. The total does not match the sheet: see the checkpoint before you save.${blocked}`, 'bad');
  else say(`Filled, not saved. The total matches the sheet. Check the form, then save it yourself.${blocked}`, 'warn');
  if (filled) watchSave(job);
  return filled;
}

// After the user saves, the form's own Total Cost is compared with the sheet.
async function watchSave(mine) {
  const name = form.name;
  for (let i = 0; i < 600; i++) { // up to 20 minutes
    await pause(2000);
    if (job !== mine || form?.name !== name || checked) return;
    const [out] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: formState }).catch(() => []);
    if (!out?.result || out.result.name !== name) return;
    if (!out.result.dirty && !working) { working = true; try { await pause(1500); await doCheck(); } catch (e) { say(e.message, 'bad'); } finally { working = false; check(); } return; }
  }
}

async function doCheck() {
  form = await inPage(readForm);
  totals();
  if (form.dirty) return say('Save the form first. Its Total Cost is calculated when it is saved.', 'bad');
  const c = checkTotal(job, form);
  checked = c.ok;
  if (c.ok && plan.many) { plan = Object.assign(plan, { manual: buildPlan(job, form).manual }); totals(); say('Saved, and Total Cost matches the sheet. Now enter Unit Price (MIS) for each product: the calculated prices are listed above.', 'warn'); }
  else if (c.ok && c.misOk) say('Saved, and the total matches the sheet.');
  else if (c.ok) say(`Saved, and Total Cost matches. But Total Cost (MIS) is ₹${c.misForm.toLocaleString('en-IN')}, sheet says ₹${c.mis.toLocaleString('en-IN')}: check Unit Price (MIS).`, 'bad');
  else say('Saved, but the total does not match the sheet. See the checkpoint.', 'bad');
}

// Saved to the Downloads folder only; nothing is sent anywhere.
$('report').addEventListener('click', () => {
  const report = { version: chrome.runtime?.getManifest?.().version, time: new Date().toISOString(), log, job, form, skipped, filled, saveAttempts: lastSaves, products: plan?.products, other: plan?.other,
    review: plan && [...plan.fields, ...plan.rows].map(r => ({ field: r.table ? `${r.table}/${r.label}` : r.field, now: r.now, proposed: r.value, reviewed: r.input?.value, fill: r.tick?.checked, note: r.note })),
    warnings: plan?.warnings, manual: plan?.manual, errors: plan && validate(job, plan, reviewed, reviewedRow), totals: plan && compareTotals(job, form), checkpoint: plan && checkTotal(job, form) };
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 1)], { type: 'application/json' }));
  el('a', { href: url, download: `amp-costing-${form?.name ?? 'report'}-${Date.now()}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});
