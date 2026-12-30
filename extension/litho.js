// Litho Laminated Carton: one Excel file per job, one sheet per quantity or option. A sheet has a block per layer (Top, Flute, Liner;
// with 5 layers Flute 1, Flute 2, Liner 1, Liner 2), the conversion of all layers, and below it the costing of a Mono Carton.
if (typeof module !== 'undefined') Object.assign(globalThis, require('./mapping.js'));

const cellText = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const lithoNumber = v => (cellText(v) === '' || isNaN(v) ? null : Number(v));
const DAY = 86400000, FIRST_YEAR = Date.UTC(2024, 0, 1); // older sheets are not used: quotation numbers start again every year
const pieceCount = n => { const c = countRate(n); return c && c[1] >= 1000 && c[0] <= 12 ? c[0] : n.v >= 1000 && n.v <= 3500 ? 1 : 0; }; // "2*2500" or "2500": pantone plates
// "14-08-2026", "14-08-26", "11 MAY'26"; always day first. Without a year it is no date.
function lithoDate(text) {
  const m = /(?<!\d)(\d{1,2})\s*[-./]\s*(\d{1,2})\s*[-./]\s*'?(\d{4}|\d{2})(?!\d)/.exec(text), w = /(?<!\d)(\d{1,2})\s*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\s*'?\s*(\d{4}|\d{2})(?!\d)/i.exec(text);
  const [d, mo, y] = m ? [m[1], m[2], m[3]].map(Number) : w ? [Number(w[1]), 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC'.indexOf(w[2].toUpperCase()) / 3 + 1, Number(w[3])] : [];
  return d >= 1 && d <= 31 && mo >= 1 && mo <= 12 ? Date.UTC(y < 100 ? 2000 + y : y, mo - 1, d) : null;
}
const QN = /Q\s*N\s*[-:_ ]*(\d+(?:\s*-\s*(?:R\s*\d*|\d{1,2}|[A-Z])(?![A-Z0-9]))*)/gi;

// One sheet of a workbook, or null when it has no layers.
function readLitho({ name = '', values, formulas = [] }, file = '') {
  const cells = values.flatMap((r, y) => r.map((v, x) => [y, x, cellText(v)]).filter(c => c[2] !== '')), at = (y, x) => values[y]?.[x], sheet = { file, name, qns: [], dates: [], layers: [], ups: '' };
  const right = (y, x) => { for (let k = 1; k < 4; k++) { const n = lithoNumber(at(y, x + k)); if (n !== null) return n; } return null; };
  for (const [y, x, t] of cells) {
    if (y < 12 && !/OLD/i.test(t)) for (const m of t.matchAll(QN)) sheet.qns.push(quoteKey(m[1]));
    if (y < 6 && /^4\d{4}$/.test(t)) sheet.dates.push(Date.UTC(1899, 11, 30) + Number(t) * DAY); // a date cell
    if (y < 6 && !sheet.ups && /UPS/i.test(t) && /\d\s*[x*]\s*\d/i.test(t)) sheet.ups = t;
    const layer = /^(top|flute|liner)\s*-?\s*(\d*)$/i.exec(t);
    if (layer) {
      const head = [1, 2, 3, 4].map(k => y + k).find(r => /^paper type$/i.test(cellText(at(r, x)))); if (!head) continue;
      const cols = {}; for (let k = 0; k < 12; k++) { const l = cellText(at(head, x + k)).toLowerCase(); if (l) cols[l in cols ? `${l} 2` : l] = x + k; }
      const get = l => lithoNumber(at(head + 1, cols[l]));
      sheet.layers.push({ component: layer[1][0].toUpperCase() + layer[1].slice(1).toLowerCase(), label: t, paper: cellText(at(head + 1, x)), price: get('paper price'), gsm: get('gsm'), flute: get('take up factor'),
        length: get('sheet l'), breadth: get('sheet w'), sheets: get('sheets'), wastage: get('wastage'), cost: get('paper price 2'), kg: get('kg') });
    }
    if (/^total kg/i.test(t)) sheet.kg = right(y, x);
    else if (/^conversion cost/i.test(t)) sheet.rate = right(y, x);
    else if (/^adi\.? profit/i.test(t)) sheet.profit = right(y, x) ?? 0;
    else if (/^total job cost/i.test(t)) sheet.jobCost = right(y, x);
    else if (/^no\.? of sheet/i.test(t)) sheet.costAt ??= [y, x];
  }
  const named = lithoDate(name); if (named) sheet.dates.push(named);
  if (!sheet.layers.length || !sheet.costAt) return null;
  // The lower part as rows of [label, value], with the labels of the costing sheet.
  const [top, col] = sheet.costAt; sheet.costing = {};
  for (let y = top; y < Math.min(values.length, top + 45); y++) {
    const label = cellText(at(y, col)).toLowerCase(), value = cellText(at(y, col + 1));
    if (label) (sheet.costing[label] ??= []).push({ value, formula: formulas[y]?.[col + 1] ?? '', note: [2, 3, 4].map(k => cellText(at(y, col + k))).filter(t => /[a-z]/i.test(t)).join(' ') });
  }
  delete sheet.costAt;
  const n = l => num(sheet.costing[l]?.[0].value); sheet.qty = n('product quantity'); sheet.quoted = n('quoted'); sheet.total = n('total prices');
  return sheet;
}

// Which sheets hold this quotation, the likeliest first. want = { qn, from, to (dates of the form), qty: [..], price }.
function pickLitho(all, want) {
  const sheets = all.filter(s => !s.dates.length || Math.max(...s.dates) >= FIRST_YEAR);
  const key = quoteKey(want.qn), base = /^\d+/.exec(key)?.[0], exact = sheets.filter(s => s.qns.includes(key)), list = exact.length ? exact : sheets.filter(s => s.qns.some(q => /^\d+/.exec(q)?.[0] === base));
  const days = s => Math.min(9999, ...s.dates.map(d => (d >= want.from - 3 * DAY && d <= want.to + 3 * DAY ? 0 : Math.round(Math.min(Math.abs(d - want.from), Math.abs(d - want.to)) / DAY))));
  const same = (a, b) => a > 0 && b > 0 && Math.abs(a - b) <= a * 0.02, sum = want.qty.reduce((t, q) => t + q, 0);
  const rated = list.map(s => ({ sheet: s, days: days(s), qty: [sum, ...want.qty].some(q => same(s.qty, q)), price: want.price > 0 && near(s.quoted, want.price, 0.011) }));
  const points = r => (r.days > 120 ? 0 : 10) + (r.price ? 2 : 0) + (r.qty ? 1 : 0);
  rated.sort((a, b) => points(b) - points(a) || a.days - b.days);
  return { list: rated, sure: rated.length > 0 && exact.length > 0 && rated[0].days <= 120 && (rated.length === 1 || (points(rated[0]) >= 12 && points(rated[1]) < points(rated[0]))) };
}

// Foil, UV, window, blanket cut, screen printing and block stand in rows whose label says little ("Foil Stamping/ Spot UV"): the note beside the
// amount tells what it is ("WINDOW PATCHING"). Without a note the label counts, then the rows the form has. Returns the amounts for the
// form's Other Process rows, what is emboss / foil block, and what has no place.
const KINDS = [[/WINDOW/i, /window/i], [/BLANKET/i, /blanket/i], [/SCREEN/i, /screen/i], [/FOILER|SCODIX/i, /foiler|scodix/i], [/SPOT|NORMAL|\bUV\b/i, /spot|cold seal/i], [/FOIL/i, /foil(?!er)/i]];
function placeAmounts(costing, form, sid) {
  const rows = [...form.other], other = [], open = [], lost = []; let block = null;
  const take = (row, a) => { rows.splice(rows.indexOf(row), 1); other.push({ name: row.name, process: row.process, value: round(num(a.value)) }); };
  const amounts = Object.entries(costing).flatMap(([label, l]) => (/foil|spot|scodix|window|emboss|block|screen|blanket/.test(label) ? l.filter(x => num(x.value) > 0).map(x => ({ ...x, label })) : []));
  for (const a of amounts) {
    const said = [a.note, /[/]/.test(a.label) ? '' : a.label].find(t => KINDS.some(([re]) => re.test(t))) ?? '', kind = KINDS.findIndex(([re]) => re.test(said));
    const row = kind >= 0 ? rows.find(r => KINDS[kind][1].test(r.process)) ?? (kind === 3 ? rows.find(r => KINDS[4][1].test(r.process)) : undefined) : undefined;
    if (row && !(/BLOCK|EMBOSS/i.test(a.note) && kind === 5)) take(row, a); else open.push(a);
  }
  for (const a of open) {
    const isBlock = /emboss|block/.test(a.label), wanted = sid.some(x => /emboss|foil stamping/i.test(x));
    if (isBlock && !block && wanted) block = a;
    else if (rows.length === 1 || (rows.length && !isBlock)) take(rows.find(r => /foiler|scodix/i.test(r.process)) ?? rows.find(r => /foil|spot/i.test(r.process)) ?? rows[0], a);
    else { // no row of its own: with a UV row and no emboss or foil in the list, it is part of that amount
      const uv = !wanted && other.find(o => /spot|foiler|scodix|screen/i.test(o.process));
      if (uv) uv.value = round(uv.value + num(a.value)); else if (!block) block = a; else lost.push(a);
    }
  }
  return { other, block, lost };
}

// The sheet as a job for buildPlan. It has no Processes text: the SID process list says what is printed.
const SID_TEXT = [[/^printing cmyk$/i, () => 'CMYK'], [/^printing pantone$/i, n => `${n} P`], [/^uv cmykw$/i, () => 'UV CMYK W'], [/^uv pantone$/i, n => `${n} UV P`], [/^printing single color/i, () => 'BLACK']];
function lithoJob(sheet, column, form) {
  const sid = sidProcesses(form), c = l => sheet.costing[l] ?? [], cell = (...labels) => labels.map(l => c(l)[0]).find(x => num(x?.value)) ?? { value: '0', formula: '' };
  // The process list names a pantone once for each plate; when only pantone is printed, the plate formula ("2500+2500") counts them too.
  const lists = (form.product?.rows ?? [form.product?.values]).map(r => String(r?.ofs_process_csv ?? '').split(',').map(x => x.trim())), times = x => Math.max(...lists.map(l => l.filter(y => y === x).length));
  const plates = addends(open(parseFormula(cell('plate charge').formula))).map(n => (n ? pieceCount(n) : 0)), plain = !sid.some(x => /cmyk|single color|^uv pantone/i.test(x)) && plates.every(Boolean) ? plates.reduce((a, b) => a + b, 0) : 0;
  const text = [...new Set(sid)].map(x => SID_TEXT.find(([re]) => re.test(x))?.[1](/^printing pantone$/i.test(x) ? Math.max(times(x), plain) : times(x)) ?? x).join(' + ');
  const placed = placeAmounts(sheet.costing, form, sid);
  const rows = [['Quotation Number', column.quotation], ['Imp no.', column.imp], ['Product Name', column.product], ['Sheet & UPS', sheet.ups.replace(/_+/g, ' - ')], ['No. Of Sheet', cell('no. of sheet')], ['GSM', cell('gsm')], ['Paper Width', cell('paper width')], ['Paper Length', cell('paper length')],
    ['Prices of Lami.Per Sq. Inch', cell('prices of lami.per square inch')], ['No of Side', cell('no of side')], ['Total Prices Of Lami.', cell('total prices of lami.')], ['Plate Charge', cell('plate charge')], ['Printing Pulling', cell('printing pulling')], ['Emboss / Block', placed.block ?? '0'],
    ['Punching\\Folding', cell('punching\\folding')], ['Die', cell('die')], ['Pasting', cell('pasting')], ['P&F', cell('p&f')], ['Total Prices', cell('total prices')], ['Product Quantity', cell('product quantity')], ['Quoted Rate', cell('quoted', 'quoted rate')], ['Processes', text]];
  const [job] = readJobs({ values: rows.map(([l, v]) => [l, v?.value ?? v]), formulas: rows.map(([, v]) => ['', v?.formula ?? '']) });
  const up = 1 + sheet.profit / 100, other = num(cell('other charges').value), pf = addends(open(parseFormula(cell('p&f').formula)));
  // "Other Charges" is the total of the layers and the conversion; what is more than that is other work.
  if (other - sheet.jobCost > 2) { job.other2 = round(other - sheet.jobCost); job.f.other2 = ''; }
  if (pf.length === 2 && pf.every(Boolean)) { job.other1 = pf[1].v; job.f.other1 = ''; job.pf = pf[0].v; } // "5000+5000" is packing + forwarding
  // BSS keeps prices with 2 decimals; the difference this makes is allowed in the total.
  const layers = sheet.layers.map(l => ({ ...l, price: round((l.price ?? 0) * up) })), rate = round((sheet.rate ?? 0) * up), exact = sheet.jobCost ?? 0;
  const conversion = round((sheet.kg ?? 0) * rate), rounded = round(Math.abs(layers.reduce((t, l) => t + l.price * (l.kg ?? 0), 0) + conversion - exact));
  return { ...job, link: column.link, code: column.code, litho: { file: sheet.file, name: sheet.name, layers, kg: sheet.kg ?? 0, rate, conversion, cost: exact, rounded, profit: sheet.profit, other: placed.other, lost: placed.lost.map(a => ({ value: num(a.value), note: a.note || a.label })) } };
}

// The layer rows of the form with the values of the sheet. rows = form.layers from readForm. With several products each layer has a row per
// product, but only one can be edited: the one with the numbers of the others (LL-...) in Merged Components.
function planLayers(job, rows) {
  const open = rows.filter(r => !r.merged && (r.lead || !rows.some(x => x.lead && x.component === r.component))), left = [...job.litho.layers], problems = [], layers = [];
  if (open.length > left.length && open.length % left.length === 0) return { layers, blocked: `The form has ${open.length} layer rows for ${left.length} layers. None of them has a value in Merged Components, so it is not clear which one to fill. Merge the same layers in BSS first, then open the quotation again.`, problems };
  for (const r of [...open].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const same = left.filter(l => l.component === r.component), l = same.find(x => x.gsm === r.gsm && near(x.sheets, r.sheets, 1)) ?? same.find(x => x.gsm === r.gsm) ?? same[0];
    if (!l) { problems.push(`The form has a layer ${r.component} (${r.name}) that is not in the Excel sheet.`); continue; }
    left.splice(left.indexOf(l), 1);
    const turned = Math.abs(l.length - r.length) + Math.abs(l.breadth - r.breadth) > Math.abs(l.length - r.breadth) + Math.abs(l.breadth - r.length) + 0.01, [length, breadth] = turned ? [l.breadth, l.length] : [l.length, l.breadth];
    if (r.gsm && l.gsm !== r.gsm) problems.push(`${l.label}: ${l.gsm} GSM in the Excel sheet, ${r.gsm} GSM on the form.`);
    if (r.sheets && !near(l.sheets, r.sheets, 1)) problems.push(`${l.label}: ${l.sheets} sheets in the Excel sheet, ${r.sheets} on the form.`);
    const values = { ofs_wastage_sheet_qty: l.wastage ?? 0, ofs_standard_sheet_length: length, ofs_standard_sheet_breadth: breadth, ofs_paper_price_per_kg: l.price };
    layers.push({ name: r.name, label: l.label, values, kg: l.kg, done: near(r.wastage, values.ofs_wastage_sheet_qty, 0.5) && near(r.stdLength, length, 0.005) && near(r.stdBreadth, breadth, 0.005) && near(r.price, l.price, 0.005) });
  }
  if (left.length) problems.push(`In the Excel sheet but not on the form: ${left.map(l => l.label).join(', ')}.`);
  return { layers, problems };
}

// Files whose name holds this quotation number: first among the numbers the name starts with ("QN - 12 + 34 - Customer..."), else anywhere.
function lithoFiles(files, qn) {
  const n = /\d+/.exec(quoteKey(qn))?.[0]; if (!n) return [];
  const re = new RegExp(`(?<![\\d.A-Z])0*${n}(?![\\d.])`, 'i'), plain = f => f.name.replace(/Q\s*N/gi, ' ').replace(/\d+\s*(?:ML|GM?|KG|MM|PCS|X)\b/gi, ' '), start = f => /^(?:[\s\d+\-_()&,.]|\bTO\b|\bR\d?\b)*/i.exec(plain(f))[0];
  const first = files.filter(f => re.test(start(f))); return first.length ? first : files.filter(f => re.test(plain(f)));
}

// What BSS calculated from the layers: told to the user, asked for by the MIS team.
function lithoChecks(job, form) {
  const kg = num(form.values.ofs_total_kg), conversion = num(form.values.ofs_total_conversion_cost), out = [];
  if (!kg) return out;
  if (!near(kg, job.litho.kg, Math.max(0.5, job.litho.kg * 0.001))) out.push(`Total weight differs: BSS ${round(kg)} kg, Excel sheet ${round(job.litho.kg)} kg. Check the layers.`);
  if (conversion && conversion <= 5000) out.push(`The conversion cost is only ₹${round(conversion)} (${round(kg)} kg × ${job.litho.rate}). It should be more than ₹5,000: please check.`);
  return out;
}

if (typeof module !== 'undefined') module.exports = { lithoFiles, lithoChecks, readLitho, pickLitho, lithoJob, planLayers, lithoDate };
