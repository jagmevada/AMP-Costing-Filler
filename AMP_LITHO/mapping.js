// Sheet -> form rules. Pure functions, no browser APIs, so test/mapping.test.js can run them in Node.
// The rules were checked against the 5 sample quotations in test/samples.js and 18 completed live ones.

const PANTONE_PLATE = 2000;                                        // usual Rs per pantone plate
const PAPER = [[/FBB\s*-?\s*(?:NR?|NATURAL)\b/i, 'FBB - Natural (FN)'], [/FBB\s*-?\s*(?:W|WHITE)\b/i, 'FBB - White (FW)'],
  [/ART\s*(?:PAPER|PAER|CARD)/i, 'Art Card / Art paper'], [/MAPLIT/i, 'Maplitho - Uncoated'],
  [/\bGB\b|GREY\s*BACK/i, 'Grey Back Duplex (GB)'], [/\bWB\b|WHITE\s*BACK/i, 'White back duplex (WB)']];
const LITHO = 'Litho Laminated Carton'; // costed from its own Excel file, see litho.js
const INSERT = 'Insert / Flyer / Leaflet';
const SEGMENTS = ['Mono Carton', INSERT]; // the others (litho, rigid, books, stickers) are costed on other parts of the form
// The product code of the SIDs says which rules a job gets: 26MC... Mono Carton, 26IFL... Insert / Flyer / Leaflet. Mono
// Carton must stay as it is, so every Insert rule asks kindOf first. A form with any MC product is Mono Carton; without codes the segment decides.
const CODE_KIND = { MC: 'Mono Carton', IFL: INSERT };
function kindOf(form) {
  const codes = (form.product?.rows ?? [form.product?.values]).map(r => /(?:^|[^0-9A-Z])\d\d\s*-?\s*(MC|IFL)\s*-?\s*\d/i.exec(` ${r?.ofs_product_name ?? ''}`)?.[1].toUpperCase()).filter(Boolean);
  return CODE_KIND[codes.includes('MC') ? 'MC' : codes[0]] ?? form.values.ofs_segment;
}

const num = s => { const n = parseFloat(String(s ?? '').replace(/[₹,\s]/g, '')); return Number.isFinite(n) ? n : 0; };
const round = (n, d = 2) => Number(n.toFixed(d));
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
const GSM_TOL = 6; // percent the paper used may differ from the GSM sales asked for, such as 400 for 380; above it the user confirms
const TOTAL_TOL = 2; // rupees the form's total may differ from the sheet: piece prices and weights are rounded there
const LITHO_SIZE = 0.001; // see compareTotals
// Pasting may differ 0.05% more: 10002 printed pieces are charged where the sheet has 10000. The user is told.
const pastingRounding = (sheet, onForm) => (near(sheet, onForm, Math.max(TOTAL_TOL, sheet * 0.0005)) ? Math.abs(sheet - onForm) : 0);

// Processes is typed by hand. A word that is one letter off (wrong, missing, extra or swapped) from exactly one of these is read as that
// word. The real words that come close are listed too, so that they stay as they are.
const TERMS = ['EMBOSS', 'EMBOSSED', 'EMBOSSING', 'FOIL', 'STAMPING', 'ALLOY', 'COPPER', 'BRASS', 'RUBBER', 'MAGNESIUM', 'PUNCHING', 'PANTONE', 'CMYK', 'BLACK', 'SINGLE', 'COLOUR', 'FRONT',
  'PASTING', 'MANUAL', 'UNIVERSAL', 'BOTTOM', 'CRASH', 'TWICE', 'THRICE', 'WINDOW', 'LAMINATION', 'COATING', 'DRIPOFF', 'GLOSS', 'SILVER', 'FOLDING', 'CUTTING', 'VARIANT'];
const REAL = ['BLOCK', 'BLOCKS', 'CMYKW', 'COLOR', 'COLOURS', 'FOILS', 'FOILER', 'VARIANTS', 'BACK', 'LOCK', 'PACKING', 'TAPING', 'TAPPING', 'PATCHING', 'CORNER', 'HOLDING', 'PUTTING', 'PRICE', 'PRINT', 'CLASS', 'GRASS', 'GLASS'];
const SHORT = { SUDE: 'SIDE', SIED: 'SIDE', SOPT: 'SPOT', SPOY: 'SPOT', NATT: 'MATT', MAAT: 'MATT', LAIMI: 'LAMI', KAMI: 'LAMI', CYMK: 'CMYK' }; // too short to guess: only mistakes seen in the sheet
function oneOff(a, b) {
  if (a.length > b.length) [a, b] = [b, a];
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  if (a.length < b.length) return b.length === a.length + 1 && a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}
function fixSpelling(raw) {
  const fixed = [], text = raw.replace(/CM\/YK/gi, 'CMYK').replace(/[A-Z]{4,}/gi, word => {
    const w = word.toUpperCase();
    if (TERMS.includes(w) || REAL.includes(w)) return word;
    const close = /^EM[BO]{2,4}[SA]{1,3}$/.test(w) ? ['EMBOSS'] : SHORT[w] ? [SHORT[w]] : TERMS.filter(t => oneOff(w, t)); // EMOBOSS, EMBOSAS
    if (close.length !== 1) return word;
    fixed.push(`${word} as ${close[0]}`); return close[0];
  });
  return { text, fixed };
}

// Text copied from Excel or Google Sheets: tab separated, cells with line breaks are "quoted".
function parseTSV(text) {
  const rows = [[]]; let cell = '', quoted = false;
  const s = text.replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === '\t') { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else cell += c;
  }
  rows.at(-1).push(cell);
  return rows;
}

// Costing formulas made only of numbers, such as =(5000 + (1*2000)) + (0 + (2*2000)). Brackets are kept because they
// separate front from back. Returns null for anything else, e.g. formulas that point at other cells.
function parseFormula(text) {
  const src = String(text ?? '').replace(/^=/, '').replace(/\s+/g, '');
  if (!src || /[^\d.+\-*/()]/.test(src)) return null;
  const tokens = src.match(/\d*\.?\d+|\d+\.|[-+*/()]/g); let i = 0;
  const binary = (next, ops) => () => {
    let a = next();
    while (ops[tokens[i]]) { const op = tokens[i++], b = next(); a = { op, a, b, v: ops[op](a.v, b.v) }; }
    return a;
  };
  const atom = () => {
    const t = tokens[i++];
    if (t === '(') { const a = sum(); if (tokens[i++] !== ')') throw 0; return { op: '(', a, v: a.v }; }
    if (t === undefined || isNaN(t)) throw 0;
    return { v: Number(t) };
  };
  const product = binary(atom, { '*': (a, b) => a * b, '/': (a, b) => a / b });
  const sum = binary(product, { '+': (a, b) => a + b, '-': (a, b) => a - b });
  try { const tree = sum(); return i === tokens.length ? tree : null; } catch { return null; }
}
const open = n => (n?.op === '(' ? open(n.a) : n);                       // drop outer brackets
const addends = n => (n?.op === '+' ? [...addends(n.a), n.b] : [n]);     // 1+(2+3) -> [1, (2+3)]
const countRate = n => { n = open(n); return n?.op === '*' ? [Math.min(n.a.v, n.b.v), Math.max(n.a.v, n.b.v)] : null; };

// (A+(b*C)) -> { plate: A, pantone: b, pantoneCost: b*C }. b is a number of plates, so it is always the smaller factor.
// Staff also write A+C (b = 1) or C+A. That is only clear when one number can be nothing but a CMYK set; otherwise null, and the user is asked.
const PLATE_LIFE = 50000; // sheets; a thumb rule (50000 to 70000 or more, by paper) for when plates wear out. It only decides what is suggested
const PLATE_SET = 4000, PANTONE_MIN = 1000, PANTONE_MAX = 3500; // a CMYK set costs 5000 or more, a pantone plate usually 1500 to 2500
function plateSide(node, hasPantone, alone) {
  if (!hasPantone) return { plate: node.v, pantone: 0, pantoneCost: 0, ...(addends(open(node)).length > 1 && { guess: true }) };
  const side = { plate: 0, pantone: 0, pantoneCost: 0 }, plain = [];
  for (const n of addends(open(node))) {
    const cr = countRate(n);
    if (!cr) { if (n.v) plain.push(n.v); continue; }
    if (cr[1] >= PLATE_SET || !Number.isInteger(cr[0])) return null;
    side.pantone += cr[0]; side.pantoneCost += n.v;
  }
  const sets = plain.filter(v => v >= PLATE_SET), small = plain.filter(v => v < PLATE_SET);
  if (plain.length === 1 && (side.pantone || alone || sets.length)) side.plate = plain[0];
  else if (plain.length > 1 && sets.length === 1 && small.every(v => v >= PANTONE_MIN && v <= PANTONE_MAX)) { side.plate = sets[0]; side.pantone += small.length; side.pantoneCost += small.reduce((t, v) => t + v, 0); }
  else if (plain.length === 1) side.lone = plain[0]; // a black plate or one pantone plate: the number of pantone plates decides
  else if (plain.length > 1 && plain.every(v => v >= PANTONE_MIN && v <= PANTONE_MAX)) side.small = plain.sort((a, b) => a - b);
  else if (plain.length) return null;
  return side;
}

// [front, back] or [front]; null when the formula does not clearly show the split.
function splitPlates(formula, twoSided, hasPantone = true, pantoneTotal = 0) {
  const tree = open(parseFormula(formula));
  if (!tree) return null;
  // "1200*2" on a front + back job is one set for each side
  const cr = twoSided && !hasPantone && tree.op === '*' ? countRate(tree) : null;
  if (cr?.[0] === 2) return [0, 1].map(() => ({ plate: cr[1], pantone: 0, pantoneCost: 0 }));
  const sides = twoSided ? addends(tree) : [tree];
  if (twoSided) {
    if (sides.length !== 2) return null;
    const bracketed = sides.some(s => s.op === '(' && open(s).op === '+');
    if (!bracketed && (hasPantone || sides[0].v !== sides[1].v)) return null; // which number is front, back or pantone is not clear
  }
  const out = sides.map(s => plateSide(s, hasPantone, !twoSided));
  if (!out.every(Boolean)) return null;
  // "(2000+1500)" with "1 P + BLACK": the cheaper plate is the black one
  const mixed = out.filter(s => s.small);
  if (mixed.length) {
    const need = pantoneTotal - out.reduce((t, s) => t + s.pantone, 0), one = mixed[0];
    if (!twoSided || mixed.length > 1 || out.some(s => s.lone) || (need !== one.small.length - 1 && need !== one.small.length)) return null;
    if (need < one.small.length) one.plate = one.small.shift();
    one.pantone += one.small.length; one.pantoneCost += one.small.reduce((t, v) => t + v, 0); delete one.small;
  }
  const lone = out.filter(s => s.lone), missing = pantoneTotal - out.reduce((t, s) => t + s.pantone, 0);
  if (lone.length) {
    if (missing !== 0 && missing !== lone.length) return null;
    for (const s of lone) { if (missing) { s.pantone = 1; s.pantoneCost = s.lone; } else s.plate = s.lone; delete s.lone; }
  }
  return out;
}
// Older entries have no brackets and the parts in any order ("5000+5000+1500*2+1500*2"). "Processes" says which colours are on
// which side, so the prices can be matched to them: a CMYK set is by far the dearest, and a pantone plate costs more than a black one.
// One colour can be any of C, M, Y or K: "CMYK FS + M BS". "(B+F)" is both sides; "CMYK FS & BLACK BS" is two parts.
const tidyColours = text => text.replace(/(\d)\s*PRINTING\s*PANTONE/gi, '$1 PANTONE').replace(/\(\s*(?:B\s*\+\s*F|F\s*\+\s*B)\s*\)/gi, ' FB').replace(/\b(FS|F\/S|FRONT(?:\s*SIDE)?)\s*[&,]/gi, '$1 +').replace(/\b(CMYK|BLACK|[CMYK]|\d\s*P)\s+([FB])\s*(?=\+|$)/gi, '$1 $2S ')
  .replace(/(^|\+)\s*\(?\s*(?:C|M|Y|CYAN|MAGENTA|YELLOW)\s*\)?\s*(?=(?:FRONT|BACK|F\/?S|B\/?S|FB|F\/B|SS|SD|GP|BOTH)\b)/gi, '$1 SINGLE COLOR ');
function readSides(text, insert = false) {
  if (insert) text = tidyColours(text);
  const spread = (inner, side) => inner.split('+').map(x => `${x} ${side}`).join('+');
  const t = text.replace(/\(([^()]*)\)\s*(BACK|FRONT|FB\b|BOTH)/gi, (_, a, b) => spread(a, b)).replace(/\b(BACK|FRONT)\s*(?:SIDE)?\s*-?\s*\(([^()]*)\)/gi, (_, a, b) => spread(b, a));
  const sides = [{ cmyk: 0, black: 0, pantone: 0 }, { cmyk: 0, black: 0, pantone: 0 }];
  let named = false; // after "BACK SIDE CMYK" or "2 P FRONT", a colour without a side may belong to either
  for (const part of t.split('+')) {
    if (/GSM|LAMI|COAT|PAST|SPOT|FOIL|EMBOSS|\bDIE\b|PUNCH|FOLD|CUTTING|TRANSPORT|DRIP|KRAFT|PRIMER|VARIANT/i.test(part)) continue;
    const n = Number(/(\d+)\s*(?:(?:FRONT|BACK)\s*PRINTING\s*)?(?:P|PANTONE|COLOU?RS?)\b/i.exec(part)?.[1] ?? 0);
    const cmyk = /CMYK/i.test(part) ? Number(/CMYK\s*(\d+)\s*FB/i.exec(part)?.[1] ?? 1) : 0; // "CMYK 3 FB": three sets on each side
    const pantone = n || (/PANTONE|MET+AL+IC|^\s*(?:GOLD|SILVER)\s*(?:INK\s*)?(?:FRONT|BACK|$)/i.test(part) ? 1 : 0);
    const black = cmyk || pantone ? 0 : /\bCK\b/i.test(part) ? 2 : /BLACK|CYAN|\bK\b|SINGLE\s*COLOU?R/i.test(part) ? 1 : 0; // CK is cyan + black
    if (!cmyk && !black && !pantone) continue;
    const both = /\bFB\b|\bF\/B\b|BOTH/i.test(part), back = /\bBACK|\bB\/?S\b/i.test(part);
    const front = /FRONT|\bF\/?S\b/i.test(part);
    if (named && !both && !back && !front) sides.vague = true;
    named ||= front || /^\s*BACK/i.test(part);
    for (const i of both ? [0, 1] : back ? [1] : [0]) { sides[i].cmyk += cmyk; sides[i].black += black; sides[i].pantone += pantone; }
  }
  if (!colours(sides[0]) && colours(sides[1])) sides.reverse(); // printed on the back of the board only: still one side
  return sides;
}
const colours = side => side.cmyk + side.black + side.pantone;

// Matches every term of the formula ("1250*2" stays together) to a colour on a side. Returns { sides } when only one answer is
// possible, { sides, unsure: true } with the formula's own order when several are, and null when the prices do not fit the colours.
function solvePlates(formula, total, printed) {
  const tree = open(parseFormula(formula)), terms = [], slots = [];
  const flat = n => (open(n).op === '+' ? [...flat(open(n).a), ...flat(open(n).b)] : [open(n)]);
  for (const n of tree ? flat(tree) : [{ v: total }]) {
    const [count, price] = n.op ? countRate(n) ?? [] : [1, n.v];
    if (n.v === 0) continue;
    if (!Number.isInteger(count) || count > 12) return null;
    terms.push({ count, price });
  }
  printed.forEach((x, side) => { for (const kind of ['cmyk', 'black', 'pantone']) if (x[kind]) slots.push({ side, kind, room: x[kind] }); });
  const plates = terms.reduce((t, x) => t + x.count, 0), room = slots.reduce((t, x) => t + x.room, 0);
  // "5000+5000" for CMYK + 2 P BACK SIDE: one price for both pantone plates
  if (plates !== room && slots.length === terms.length && terms.every(t => t.count === 1)) {
    const fit = slots.map(x => terms.filter(t => (x.kind === 'cmyk' ? t.price / x.room >= PLATE_SET : t.price / x.room >= PANTONE_MIN && t.price / x.room <= PANTONE_MAX)));
    const same = new Set(terms.map(t => t.price)).size === 1;
    if (same && fit.every(f => f.length)) return { sides: printed.map((x, side) => ({ plate: x.cmyk || x.black ? terms[0].price : 0, pantone: x.pantone, pantoneCost: x.pantone ? terms[0].price : 0, count: x.cmyk * 4 + x.black })), unsure: !!printed.vague };
  }
  if (!terms.length || plates !== room) return null;
  const fits = (kind, price) => (kind === 'cmyk' ? price >= PLATE_SET : price >= PANTONE_MIN && price <= PANTONE_MAX);

  const search = list => {
    const found = new Map(), used = slots.map(() => []);
    const next = k => {
      if (found.size > 50) return;
      if (k === list.length) {
        const sides = printed.map(x => ({ plate: 0, pantone: 0, pantoneCost: 0, count: x.cmyk * 4 + x.black })), prices = { black: [], pantone: [] };
        slots.forEach((slot, i) => { for (const t of used[i]) {
          if (slot.kind === 'pantone') { sides[slot.side].pantone += t.count; sides[slot.side].pantoneCost += t.count * t.price; } else sides[slot.side].plate += t.count * t.price;
          prices[slot.kind]?.push(t.price);
        } });
        // Black is not dearer than pantone unless nothing else fits.
        const odd = prices.pantone.length && prices.black.some(b => b > Math.min(...prices.pantone)) ? 1 : 0;
        const key = JSON.stringify(sides); if (!found.has(key) || found.get(key).odd > odd) found.set(key, { sides, odd });
        return;
      }
      slots.forEach((slot, i) => {
        const t = list[k], taken = used[i].reduce((n, x) => n + x.count, 0);
        if (taken + t.count <= slot.room && fits(slot.kind, t.price)) { used[i].push(t); next(k + 1); used[i].pop(); }
      });
    };
    next(0);
    return [...found.values()];
  };
  // Black front + single colour back, "2500+1500": staff write the front first
  if (slots.length === 2 && slots.every(x => x.kind === 'black' && x.room === 1) && slots[0].side !== slots[1].side && terms.length === 2 && terms.every(t => fits('black', t.price)))
    return { sides: terms.map(t => ({ plate: t.price, pantone: 0, pantoneCost: 0, count: 1 })), unsure: !!printed.vague };
  let answers = search(terms);
  if (!answers.length) answers = search(terms.flatMap(t => Array(t.count).fill({ count: 1, price: t.price }))); // "1500*4" for 3 P + black
  if (!answers.length) return null;
  const least = Math.min(...answers.map(a => a.odd)), best = answers.filter(a => a.odd === least);
  return { sides: best[0].sides, unsure: best.length > 1 || (least > 0 && answers.length > 1) || !!printed.vague, plain: terms.length === 1 };
}

// (750+1500)*2 with one colour set on each side: same pulls, one rate per side. Pantone pulling is the dearer one.
function pullPerSide(formula, printed) {
  const tree = open(parseFormula(formula)); if (tree?.op !== '*') return null;
  const [x, y] = [open(tree.a), open(tree.b)], [sum, n] = x.op === '+' ? [addends(x), y.v] : [addends(y), x.v], r = sum.map(z => z.v), kind = p => (p.cmyk ? 'cmyk' : p.black ? 'black' : 'pantone');
  if (r.length !== 2 || r.some(v => v <= n) || printed.some(p => [p.cmyk, p.black, p.pantone].filter(Boolean).length !== 1)) return null;
  if (r[0] === r[1]) return [[n, r[0]], [n, r[1]]];
  const k = printed.map(kind), i = k.indexOf('pantone'), high = Math.max(...r), low = Math.min(...r);
  return i < 0 || k[0] === k[1] ? null : i === 0 ? [[n, high], [n, low]] : [[n, low], [n, high]];
}

// One side where the text and the plate formula count differently. "5000+2000" while the text has no pantone: the small price is one.
// "1500*6" with "5 P + BLACK" or "10 BADLA" (black plate changes): the cheapest price holds the black plates, the rest are pantone.
function plateCounts(job, is, twoSided) {
  if (twoSided || is.uv || !parseFormula(job.f.plate)) return null;
  const terms = addends(open(parseFormula(job.f.plate))).flatMap(n => (open(n).op === '+' ? addends(open(n)) : [n])).map(n => { const c = countRate(n); return c && c[1] < PLATE_SET && Number.isInteger(c[0]) && c[0] <= 25 ? { n: c[0], price: c[1] } : { n: 1, price: n.v }; }).filter(t => t.price);
  const sets = terms.filter(t => t.price >= PLATE_SET), small = terms.filter(t => t.price < PLATE_SET), n = small.reduce((t, x) => t + x.n, 0), cost = small.reduce((t, x) => t + x.n * x.price, 0);
  if (!is.pantone && sets.length === 1 && n && small.every(x => x.price >= PANTONE_MIN && x.price <= PANTONE_MAX)) return { plate: sets[0].price, pantone: n, pantoneCost: cost, count: 4, solved: true };
  if (sets.length || !is.black || is.cmyk || !is.pantone || n < 2 || n - 1 < is.pantone || /SINGLE\s*COLOU?R/i.test(job.processes)) return null;
  const low = small.reduce((a, b) => (b.price <= a.price ? b : a)), black = /\d\s*BADLA/i.test(job.processes) ? low.n : 1;
  return { plate: black * low.price, pantone: n - black, pantoneCost: cost - black * low.price, count: black, solved: true };
}

// Pulling on a front + back job written as one figure (300*130) is the total of both sides: twice the thousands after the first.
// Up to 1000 sheets there is a minimum number of pulls, shared equally (1000*4 is 2 front + 2 back).
function halvePulling(formula, actual) {
  const cr = countRate(parseFormula(formula)), n = Math.ceil(actual / 1000);
  return cr && (cr[0] === 2 * (n - 1) || cr[0] === 2 * n || (n <= 1 && cr[0] % 2 === 0)) ? [[cr[0] / 2, cr[1]], [cr[0] / 2, cr[1]]] : null;
}

function splitPulling(formula, twoSided, hasPantone = true) {
  const tree = open(parseFormula(formula));
  if (!tree) return null;
  // 300*(24+30) on a front + back job: 24 pulls for the front and 30 for the back
  if (twoSided && tree.op === '*') {
    const [x, y] = [open(tree.a), open(tree.b)], [counts, rate] = x.op === '+' ? [addends(x), y.v] : [addends(y), x.v];
    if (counts.length === 2 && counts.every(c => Number.isInteger(c.v) && c.v < rate)) return counts.map(c => [c.v, rate]);
    if (!hasPantone && counts.length === 2 && counts.every(c => c.v > rate)) return counts.map(c => [rate, c.v]); // (300+300)*9
    const each = tree.b.v === 2 && countRate(tree.a);
    if (!hasPantone && each) return [each, each]; // 850*4*2
  }
  const out = (twoSided ? addends(tree) : [tree]).map(countRate);
  return out.length === (twoSided ? 2 : 1) && out.every(Boolean) ? out : null;
}

const SIZE = /(\d+(?:\.\d+)?)\.?\s*[x×*]\s*(\d+(?:\.\d+)?)/i;
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// One job per quotation column. sheet = { values, formulas } from readXlsx, or { values } from pasted text.
function readJobs({ values: rows, formulas = [], links = [] }) {
  const head = rows.find(r => r.some(c => norm(c) === 'quotation number'));
  if (!head) throw new Error('No "Quotation Number" row found. Copy the whole sheet, including the left-hand labels.');
  const labelCol = head.findIndex(c => norm(c) === 'quotation number');
  // Labels repeat ("No of Side"); the first one is the lamination one we need.
  const rowOf = {}; rows.forEach((r, i) => { const l = norm(r[labelCol]); if (l && !(l in rowOf)) rowOf[l] = i; });
  const row = label => rowOf[norm(label)] ?? -1, spec = row('Processes') + 1; // the row under Processes holds the reel or sheet size
  const jobs = [];
  for (let col = labelCol + 1; col < head.length; col++) {
    if (!String(head[col] ?? '').trim()) continue;
    const get = label => String(rows[row(label)]?.[col] ?? '').trim();
    const spelling = fixSpelling(get('Processes'));
    const formula = label => formulas[row(label)]?.[col] ?? '';
    // "22. X 32 - 9 + 3 UPS ___ 7500 + 500 SHEETS", also with * for X, or without wastage
    const ups = get('Sheet & UPS'), cut = SIZE.exec(ups), qty = /(\d+)\s*(?:\+\s*(\d+)\s*)?\.?\s*sheets?\b/i.exec(ups);
    const paper = String(rows[spec]?.[col] ?? ''), reel = /([\d.]+)\s*(?:ni\s*)?reel/i.exec(paper), stock = reel ? null : SIZE.exec(paper);
    const url = [links[row('Quotation Number')]?.[col], ...links.map(r => r?.[col])].find(u => /\/sales-quotation\/[^/?#]+/.test(u ?? ''));
    const product = get('Product Name');
    jobs.push({
      quotation: get('Quotation Number'), imp: get('Imp no.'), product,
      code: /\b\d{2}[A-Z]{2}\d{4}\b/.exec(product)?.[0] ?? '',
      link: url ? { host: url.split('/')[2], name: decodeURIComponent(/\/sales-quotation\/([^/?#]+)/.exec(url)[1]) } : null,
      ups: num(/-\s*(\d+)\s*UPS?\b/i.exec(ups)?.[1]), // only when all are of one product
      cut: cut ? [num(cut[1]), num(cut[2])] : null, actual: qty ? num(qty[1]) : 0, wastage: qty ? num(qty[2]) : 0,
      stock: stock ? [num(stock[1]), num(stock[2])] : null,
      size: [num(get('Paper Width')), num(get('Paper Length'))],
      reel: reel ? num(reel[1]) : num(get('Paper Width')),
      sheets: num(get('No. Of Sheet')), gsm: num(get('GSM')), paperRate: num(get('Paper Prices Per Kg')),
      paperTotal: num(get('Total Paper Prices')), paperOther: num(get('Other Paper Charges')),
      lamiRate: num(get('Prices of Lami.Per Sq. Inch')), lamiSides: num(get('No of Side')), lamiTotal: num(get('Total Prices Of Lami.')),
      coating: num(get('Total Prices Of Coating/Drip-off')),
      plate: num(get('Plate Charge')), pulling: num(get('Printing Pulling')), foil: num(get('Foil Stamping')),
      spot: num(get('Spot UV / Scodix')), block: num(get('Emboss / Block')), punching: num(get('Punching\\Folding')),
      die: num(get('Die')), pasting: num(get('Pasting')), pf: num(get('P&F')), other1: num(get('Other Charges ( 1 )')),
      other2: num(get('Other Charges ( 2 )')), total: num(get('Total Prices')), qty: num(get('Product Quantity')),
      quoted: num(get('Quoted Rate')), pastedText: !formulas.length, processes: spelling.text, spelled: spelling.fixed,
     
      f: { plate: formula('Plate Charge'), pulling: formula('Printing Pulling'), lami: formula('Prices of Lami.Per Sq. Inch'),
        punching: formula('Punching\\Folding'), die: formula('Die'), block: formula('Emboss / Block'), other1: formula('Other Charges ( 1 )'), other2: formula('Other Charges ( 2 )'), spot: formula('Spot UV / Scodix'), pasting: formula('Pasting') },
    });
  }
  return jobs;
}

// "QN 2863", "2863-r" and "02863 - R" are the same number.
const quoteKey = text => String(text).toUpperCase().replace(/^\s*QN\s*-?/, '').replace(/\s+/g, '').replace(/^0+(?=\d)/, '');

// The column for a typed quotation number: the final revision (-R, -R1, 1R...) of exactly that number.
function findQuotation(jobs, text) {
  const key = quoteKey(text), all = jobs.map(j => [j, quoteKey(j.quotation)]);
  if (!key) return { found: [] };
  const rank = k => { const r = k.startsWith(key) ? /^-?R(\d*)$/.exec(k.slice(key.length)) : null; return r ? 1 + num(r[1]) : k === key ? 0 : -1; };
  const top = Math.max(-1, ...all.map(([, k]) => rank(k)));
  const found = top < 0 ? [] : all.filter(([, k]) => rank(k) === top).map(([j]) => j);
  const base = /^\d+/.exec(key)?.[0], others = all.filter(([j, k]) => base && /^\d+/.exec(k)?.[0] === base && !found.includes(j)).map(([j]) => j.quotation);
  return { found, others };
}

// Columns that belong to the open form: by link, else by product code. "-R" is the final revision, R2 beats R1.
function jobsFor(jobs, form) {
  const linked = jobs.filter(j => j.link?.name === form.name && j.link.host === form.host);
  return linked.length ? linked : jobs.filter(j => !j.link && j.code && form.products.some(p => p.includes(j.code)));
}
// Different quotation numbers on one form are separate quotes, unless the form's remark already names one ("QN - 0007 - R").
function finalJob(jobs, remark = '') {
  const named = jobs.filter(j => remarkQuote(remark) && remarkQuote(quoteRemark(j.quotation)) === remarkQuote(remark));
  if (named.length === 1) return named[0];
  if (new Set(jobs.map(j => parseInt(j.quotation, 10))).size > 1) return null;
  const rank = j => { const r = /R\s*(\d*)$/i.exec(j.quotation.replace(/^\d+/, '')); return r ? 1 + num(r[1]) : 0; };
  const top = Math.max(...jobs.map(rank)), best = jobs.filter(j => rank(j) === top);
  return best.length === 1 ? best[0] : null; // several options of the same rank: a person must choose
}

// The sheet's paper cost tells which stock was charged: total + other charges = weight of the standard size x rate.
function chooseStandard(job, cut) {
  const cost = s => s[0] * s[1] * job.gsm * job.sheets / 1550000 * job.paperRate, want = job.paperTotal + job.paperOther;
  const orient = s => ((cut[0] <= cut[1]) === (s[0] <= s[1]) ? s : [s[1], s[0]]), options = [];
  if (job.stock) for (const [x, y] of [[1, 1], [2, 1], [1, 2], [3, 1], [1, 3], [2, 2]]) options.push(orient([job.stock[0] / x, job.stock[1] / y]));
  if (job.reel) { const s = standardSize(cut, job.reel); if (s) options.push(s); options.push([job.reel, cut[1]], [cut[0], job.reel]); }
  if (job.size[0] && job.size[1]) options.push(orient(job.size));
  // Nothing written explains the paper cost: try the reels and sheets that are usually bought.
  const usual = []; for (const r of [15.75, 18, 19, 20, 20.75, 22, 23, 25, 28, 29, 31.5, 33, 34, 36, 37, 38, 40, 41.5]) usual.push([r, cut[1]], [cut[0], r]);
  for (const x of [[18, 23], [15.75, 20.75], [18, 25], [20, 28], [20.75, 31.5], [20, 30], [19, 25], [23, 36], [25, 36], [15.75, 23], [15.75, 25], [15.75, 28], [20.75, 23], [20.75, 25], [25, 31.5]]) usual.push(orient(x), orient([x[0] / 2, x[1]]), orient([x[0], x[1] / 2]));
  const covers = s => s[0] >= cut[0] - 0.3 && s[1] >= cut[1] - 0.3;
  const right = s => covers(s) && near(cost(s), want, Math.max(2, want * 0.002));
  const nearest = usual.filter(right).sort((a, b) => Math.abs(cost(a) - want) - Math.abs(cost(b) - want))[0];
  return { size: want ? options.find(right) ?? nearest ?? null : null, guess: options.find(covers) ?? null };
}

// Reel width replaces the cutting dimension it covers with least waste.
function standardSize([l, b], reel) {
  const gap = d => (d <= reel ? reel - d : Infinity);
  if (gap(l) === Infinity && gap(b) === Infinity) return null;
  return gap(l) <= gap(b) ? [reel, b] : [l, reel];
}

// 15500/25.4*7.5+1500, alone or shared as (...)/2 -> rule length and die type. The cost itself is always the sheet's value.
function dieFromFormula(text) {
  const m = /(\d[\d.]*)\)?\/25\.4\)?\*([\d.]+)/.exec(String(text ?? '').replace(/\s+/g, ''));
  return m ? { type: Number(m[2]) > 6 ? 'With Rubbering' : 'Without Rubbering', mm: Number(m[1]) } : null; // Rs per inch of rule: 4.5 to 5.5 without, 6.5 to 8.5 with
}

// Pulls are charged per 1000 sheets, but the last part-thousand is sometimes let off: pick the count giving a round rate.
function punchingSplit(total, sheets) {
  const n = Math.max(1, Math.ceil(sheets / 1000));
  for (const c of [n, n - 1]) if (c > 0 && (total / c) % 50 === 0) return [c, total / c];
  return [n, round(total / n)];
}

// First quotation number in a remark such as "QN - 3138 - R1 11 K QTY OLD QN - 2863 - R" -> "3138R1"
const remarkQuote = text => { const m = /QN\s*-?\s*0*(\d+)(?:\s*-\s*(R\s*\d*|\d+)\b)?/i.exec(text ?? ''); return m ? (m[1] + (m[2] ? '-' + m[2] : '')).replace(/\s+/g, '').toUpperCase() : ''; };
const quoteRemark = q => 'QN - ' + q.replace(/^\d+/, d => d.padStart(4, '0'));

// UV jobs: "0.5+(0.8+0.3)+0.3+0.35" is film lamination, UV printing, then the coatings. A UV pantone is written after the UV
// rate and belongs to it. Dripoff and UV Gloss done in the same UV pass have no number of their own: their row stays 0.
// A coating on both sides has its number twice in the sheet ("...+0.25+0.25") and one row on the form, which charges it twice.
const faces = r => (/both/i.test(r.sides) ? 2 : 1);
function splitUV(formula, surface, uvPantone = 0) {
  // "(0.6+1.15+0.5)+0.55": brackets around film and everything after it only group the front side
  const nodes = addends(open(parseFormula(formula))).flatMap((n, i) => (i === 0 && open(n)?.op === '+' ? addends(open(n)) : [n])), t = nodes.map(n => n?.v), film = surface.findIndex(r => /film lamination/i.test(r.process));
  if (film < 0 || t.length < 2 || faces(surface[film]) > 1) return null;
  const rates = surface.map(() => 0), rest = t.slice(1), left = nodes.slice(1); rates[film] = t[0];
  // A primer is written before the UV rate and is far cheaper.
  const primer = surface.findIndex(r => /primer/i.test(r.process));
  if (primer >= 0 && rest.length > 1 && rest[0] < 0.5) { rates[primer] = rest.shift(); left.shift(); }
  // It is a number of its own only when enough numbers are left for the coatings that need one; otherwise the UV rate includes it.
  const own = surface.reduce((n, r, i) => n + (i === film || (i === primer && rates[i]) || /^(dripoff|uv gloss|.*primer|special coating)$/i.test(r.process) ? 0 : faces(r)), 0);
  const separate = uvPantone > 0 && left[0].op !== '(' && rest.length > 1 && rest.length - 2 >= own, uv = rest[0] + (separate ? rest[1] : 0), coats = rest.slice(separate ? 2 : 1);
  const others = surface.map((_, i) => i).filter(i => i !== film && !(i === primer && rates[i])), inUV = i => /^(dripoff|uv gloss)$/i.test(surface[i].process);
  // An old separate drip-off field was merged into Dripoff: "...+0.45+0.15" is 0.6.
  if (others.length === 1 && coats.length === 2 && /^dripoff$/i.test(surface[others[0]].process)) coats.push(round(coats.pop() + coats.pop(), 3));
  const need = list => list.reduce((n, i) => n + faces(surface[i]), 0), missing = need(others) - coats.length, free = missing > 0 ? others.filter(inUV) : [];
  const paid = others.filter(i => !free.includes(i)), off = (v, r) => Math.max(0, (r.min || 0) - v) + Math.max(0, v - (r.max || Infinity));
  // The coatings are not always written in the form's order: take the order that fits the allowed rates best.
  let best = null;
  const place = (k, left, got, cost) => {
    if (best && cost >= best.cost - 1e-9) return;
    if (k === paid.length) { if (!left.length) best = { got: [...got], cost }; return; }
    const row = surface[paid[k]];
    left.forEach((v, x) => {
      const rest = left.filter((_, y) => y !== x), twin = faces(row) > 1 ? rest.indexOf(v) : -1;
      if (faces(row) > 1 && twin < 0) return;
      if (twin >= 0) rest.splice(twin, 1);
      place(k + 1, rest, [...got, v], cost + off(v, row));
    });
  };
  if (missing >= 0 && need(free) === missing && coats.length <= 7) place(0, coats, [], 0);
  if (!best) {
    // Film and UV are certain from their position; which coating has which number is not, so those are asked.
    if (uv < 0.7) return null;
    for (const i of others) rates[i] = null;
    return { uv: round(uv, 3), rates, partial: true };
  }
  paid.forEach((i, k) => { rates[i] = best.got[k]; });
  return { uv: round(uv, 3), rates };
}

// Raises rates to the form's minimum and takes the difference from the rows furthest above theirs, then from the UV rate,
// so the total stays the same. A rate of 0 is allowed by the form and is left alone.
function fitMinimums(rates, surface, uv = 0) {
  const least = i => (rates[i] > 0 ? surface[i].min || 0 : 0), out = rates.map((v, i) => Math.max(v, least(i))), sum = list => list.reduce((t, v, i) => t + v * faces(surface[i]), 0);
  let extra = sum(out) - sum(rates);
  while (extra > 1e-9) {
    const room = out.map((v, i) => v - least(i)), i = room.indexOf(Math.max(...room));
    if (room[i] <= 1e-9) break;
    const cut = Math.min(extra / faces(surface[i]), room[i]); out[i] -= cut; extra -= cut * faces(surface[i]);
  }
  if (extra > 1e-9 && extra >= uv) return null; // nothing left to reduce: a person must decide
  return { rates: out.map(v => round(v, 3)), uv: round(uv - (extra > 1e-9 ? extra : 0), 3) };
}

// What the "Processes" text says about printing.
function readProcesses(text, insert = false) {
  if (insert) text = tidyColours(text);
  const plain = text.replace(/SPOT\s*UV\s*-?\s*EMBOSS/gi, 'SPOT UV');
  const pantone = [...text.matchAll(/(\d+)\s*(?:UV\s*)?(?:(?:FRONT|BACK)\s*PRINTING\s*)?(?:P|PANTONE)\b/gi)].reduce((t, m) => t + Number(m[1]), 0) || (/PANTONE/i.test(text) ? 1 : 0);
  const count = re => [...text.matchAll(re)].reduce((t, m) => t + Number(m[1]), 0);
  return { pantone, uvPantone: count(/(\d+)\s*UV\s*(?:P|PANTONE)\b/gi) || count(/\bUV\s*(\d+)\s*(?:P|PANTONE)\b/gi), uvSingle: count(/(\d+)\s*UV\s*SINGLE/gi), uv: /\bUV\s*(?:CMYK|KW\b|\(|\d*\s*PANTONE)/i.test(text.replace(/SPOT\s*UV/gi, '')), cmyk: /CMYK/i.test(text), black: /\bK\b|BLACK(?!\s*KRAFT)|SINGLE\s*COLOU?R/i.test(text),
    foil: /FOIL(?!ER)/i.test(plain), emboss: /EMBOSS/i.test(plain), punch: /PUNCH/i.test(text), die: /\bDIE\b|PUNCH/i.test(text) };
}

// A sheet without plates and pulling whose SID list has UV printing: staff did not type "UV" in Processes.
function readPrinting(job, sid, kind) {
  const is = readProcesses(job.processes, kind === INSERT), cmykw = sid.some(x => /^uv cmykw$/i.test(x));
  if (!is.uv && !job.plate && !job.pulling && job.lamiRate && (cmykw || sid.some(x => /^uv pantone$/i.test(x)))) { is.uv = true; is.cmyk ||= cmykw && !/\bK\s*W/i.test(job.processes); }
  return is;
}

// The dropdown's own spelling of a pasting process: "Side Pasting - Twice" is "Twice - Side Pasting" there. Empty when it is no option.
const words = s => String(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).sort().join(' ');
const validType = (name, options) => (!options?.length ? name : options.find(o => o === name) ?? options.find(o => words(o) === words(name)) ?? '');

// The sales person puts the pasting in the product's process list ("..., Universal Tuck - Side Pasting"). It counts when it is an option
// of the Pasting Type dropdown. Two-way tape comes on top of the real pasting, plain "Side Pasting" is less exact than its variants,
// and manual pasting is the one priced when it stands beside another.
function pastingFromProduct(csv, options) {
  let found = [...new Set(String(csv ?? '').split(',').map(x => x.trim()).filter(x => (options?.length ? validType(x, options) : /past|crash\s*lock|pinning/i.test(x))).map(x => validType(x, options)))];
  for (const weak of [/two-?\s*way\s*tape|window/i, /^side pasting$/i]) if (found.some(x => !weak.test(x))) found = found.filter(x => !weak.test(x));
  return found.length === 1 ? found[0] : found.find(x => /^manual pasting$/i.test(x)) ?? '';
}

// "4000*0.5*2" is 2 x 4000 pieces at 0.5; "3000*(2+10)" is 3000 pieces at 12.
function pieceTerm(n) {
  const f = [], walk = x => { x = open(x); if (x?.op === '*') { walk(x.a); walk(x.b); } else f.push(x?.v); }; walk(n); // a sum in brackets counts as one factor
  if (f.length < 2 || f.some(v => !(v > 0))) return null;
  const small = f.filter(v => v % 1 && v < 50), rate = small.length === 1 ? small[0] : f.length === 2 ? Math.min(...f) : null;
  if (rate === null) return null;
  const rest = [...f]; rest.splice(rest.indexOf(rate), 1); return { qty: rest.reduce((a, b) => a * b, 1), rate };
}
// "(10000*0.5)+(750*2)" in Punching/Folding: pieces x folding price plus pulls x punching price. Null when it has only one kind.
function punchAndFold(job) {
  const terms = addends(open(parseFormula(job.f.punching))), isFold = n => { const c = n && pieceTerm(n); return !!c && c.rate < 5 && (c.rate % 1 > 0 || near(c.qty, job.qty, job.qty * 0.02)); };
  const folds = terms.filter(isFold), rest = terms.filter(n => !isFold(n)), add = l => l.reduce((t, n) => t + n.v, 0);
  if (!folds.length || !rest.length || !rest.every(Boolean)) return null;
  const [n, rate] = rest.length === 1 ? countRate(rest[0]) ?? [1, add(rest)] : [1, add(rest)]; return { fold: add(folds), punch: add(rest), n, rate };
}
// Several ways to divide the prices: the dearer price for the dearer kind of pasting, else the sheet's first price for the first row
// (the ways are found in that order). A guess: the user has to confirm it.
const DEAR = [[/manual/i, 6], [/4 corner|6 corner/i, 5], [/twice|thrice/i, 4], [/bottom/i, 3], [/autolock|crash/i, 2], [/fitment|sleeve/i, 1.5], [/./, 1]];
const dear = x => (DEAR.find(([re]) => re.test(x.type))?.[1] ?? 0) + (/two-way/i.test(x.csv) && !/two-way/i.test(x.type) ? 3 : 0) + (/window/i.test(x.csv) ? 0.2 : 0);
const likeliest = (ways, list) => { const odd = w => list.reduce((t, a, i) => t + list.filter((b, k) => dear(a) > dear(b) && w[i] < w[k]).length, 0); return ways.reduce((a, w) => (odd(w) < odd(a) ? w : a)); };
// Variants printed on the same positions: every product has all the UPS of the sheet, so each gets an equal part of the pieces.
const sharedQty = (job, rows) => (rows.length > 1 && job.ups && job.qty && rows.every(r => num(r.ofs_no_of_ups) === job.ups && num(r.ofs_qty) < job.qty * 0.9) && near(job.ups * job.actual, job.qty, job.qty * 0.01) ? Math.ceil(job.qty / rows.length) : 0);
// A sheet with several products: pieces are UPS x sheets (the quantity sales asked for when it is practically the same), and "8000*0.25+2000*1"
// gives the price for the products whose pieces add up to 8000 and to 2000. price is null when that is not clear, 0 when nothing is pasted.
function splitProducts(job, rows, options, extra = 0) {
  if (extra) { // extra work is shared by all pasted pieces
    const list = splitProducts(job, rows, options), pasted = list.filter(x => x.price !== 0), each = extra / pasted.reduce((t, x) => t + x.qty, 0);
    for (const x of pasted) if (x.price !== null || !job.pasting) x.price = round((x.price ?? 0) + each, 4);
    return list;
  }
  const terms = addends(open(parseFormula(job.f.pasting))).map(pieceTerm), shared = sharedQty(job, rows);
  const list = rows.map(r => { const made = shared || num(r.ofs_no_of_ups) * job.actual, asked = num(r.ofs_qty), qty = made && asked && Math.abs(made - asked) <= made * 0.002 ? asked : made || num(r.ofs_mis_qty); return { name: r.name, product: r.ofs_product_name, csv: String(r.ofs_process_csv ?? ''), qty, type: r.ofs_pasting_type || pastingFromProduct(r.ofs_process_csv, options), price: null }; });
  // The formula often has the round number: 25000*0.25 for 25002 pieces, or 50000*0.25 for two products.
  for (const x of list) for (const t of terms) for (const k of [1, 2, 3, 4, 5, 6]) if (t && Number.isInteger(t.qty / k) && Math.abs(t.qty / k - x.qty) <= x.qty * 0.002) { x.qty = t.qty / k; break; }
  const sum = l => l.reduce((t, x) => t + x.qty, 0), all = sum(list), close = (a, b) => Math.abs(a - b) <= Math.max(1, b * 0.004);
  const pasted = list.filter(x => x.type), base = pasted.length ? pasted : list; for (const x of list) if (!base.includes(x)) x.price = 0; // nothing to paste
  if (!terms.every(Boolean) || !job.f.pasting) { if (all && job.pasting && !(base.length > 1 && (terms.length > 1 || job.pastedText))) base.forEach(x => { x.price = round(job.pasting / sum(base), 4); }); return list; }
  if (new Set(terms.map(t => t.rate)).size === 1 && close(sum(terms), sum(base))) { base.forEach(x => { x.price = terms[0].rate; }); return list; }
  const found = new Map(), left = terms.map(t => t.qty), pick = []; let tries = 0;
  const next = i => { if (found.size > 400 || ++tries > 100000) return; if (i === base.length) { if (left.every((x, k) => Math.abs(x) <= Math.max(1, terms[k].qty * 0.004))) found.set(JSON.stringify(pick)); return; } terms.forEach((t, k) => { if (left[k] >= base[i].qty - Math.max(1, t.qty * 0.004)) { left[k] -= base[i].qty; pick[i] = t.rate; next(i + 1); left[k] += base[i].qty; } }); };
  next(0);
  if (found.size === 1 && tries <= 100000) JSON.parse([...found.keys()][0]).forEach((rate, i) => { base[i].price = rate; }); // several ways to divide: the user is asked
  // No way fits the quantities. One price is for every pasted row; as many prices as rows go by quantity, equal ones in their order.
  const bySize = l => l.map((x, i) => i).sort((a, b) => l[b].qty - l[a].qty || a - b), rates = new Set(terms.map(t => t.rate)), rough = new Map();
  if (!found.size && rates.size === 1) base.forEach(x => rough.set(x, terms[0].rate));
  else if (!found.size && terms.length === base.length) { const t = bySize(terms); bySize(base).forEach((b, k) => rough.set(base[b], terms[t[k]].rate)); }
  if (rough.size) list.rough = list.map(x => rough.get(x) ?? 0);
  list.ways = [...found.keys()].map(k => { const w = JSON.parse(k); return list.map(x => (base.includes(x) ? w[base.indexOf(x)] : 0)); });
  return list;
}

// The form's Pasting Type for the sheet's wording; empty when it is missing or more than one fits.
// The sales person picks the processes of each product (SID row) from a list; the sheet's Processes is a shortened copy typed by hand.
const sidProcesses = form => (form.product?.rows ?? [form.product?.values]).flatMap(r => String(r?.ofs_process_csv ?? '').split(',')).map(x => x.trim()).filter(Boolean);

// [name, in the SID list, in a part of the typed text, but not when the part also has this]. Tuned on 620 finished jobs.
const SAME = [
  ['Printing CMYK', /^printing cmyk$/i, /CMYK/, /\bUV\s*\(?\s*CMYK|CMYK\s*W/], ['UV CMYKW', /^uv cmykw$/i, /\bUV\s*\(?\s*CMYK|CMYK\s*W/],
  ['Pantone', /^(printing|uv) pantone$/i, /\d\s*(?:UV\s*)?P\b|PANTONE|\d\s*COLOU?R|\b(?:RED|BLUE|GREEN|NEON|MET+AL+IC)\b/, /LAMI|FOIL|SINGLE\s*COLOU?R|BLACK/],
  ['Single Color', /^printing single color/i, /BLACK|\bK\b|SINGLE\s*COLOU?R|\b(?:RED|BLUE|CYAN|GREEN)\b|UV\s*K/, /KRAFT|LAMI|FOIL/],
  ['Matt Lamination', /^(normal|thermal) matt lamination$/i, /MATT\s*LAMI/], ['Gloss Lamination', /^(normal|thermal) gloss lamination$/i, /GLOSS\s*LAMI/], ['Velvet Lamination', /^velvet/i, /VELVET/],
  ['Silver Film Lamination', /^silver film/i, /SILVER\s*FILM|SILVER\s*(?:MET\w*\s*)?LAMI|\bMET\w*\s*(?:PET\s*)?LAMI|MET\s*PET/], ['Dripoff', /^dripoff$/i, /DRIP/], ['UV Gloss', /^uv gloss$/i, /UV\s*GLOSS/],
  ['Only Matt', /^only matt$/i, /(?:ONLY|UV)\s*MATT|MATT\s*COAT/, /GLOSS|AQ/], ['Matt Gloss', /^matt gloss$/i, /MATT\s*-?\s*GLOSS/], ['Aqueous Coating', /^aqueous/i, /\bAQ[A-Z]*|VARNISH/],
  ['Spot UV - Normal', /^spot uv - normal$/i, /SPOT\s*UV/, /EMBOSS/], ['Spot UV - Emboss', /^spot uv - emboss$/i, /SPOT\s*UV.*EMBOSS/], ['Cold Seal', /^cold seal$/i, /COLD\s*SEAL/],
  ['Foil Stamping', /^foil stamping/i, /FOIL/, /FOILER|FOIL\s*BLOCK/], ['UV Foiler', /^uv foiler$/i, /FOILER|SCODIX/], ['Emboss', /^(emboss|deboss\w*|.* with emboss)$/i, /EMBOSS|DEB+OS/, /SPOT/],
  ['Punching', /punching/i, /PUNCH/], ['Folding', /^folding$/i, /\bFOLD/], ['Window Pasting', /^window/i, /WINDOW/], ['Two-Way Tape', /two-way/i, /TAPE|2\s*WAY|TWO\s*-?\s*WAY/],
  ['Bottom Lock', /bottom lock/i, /\bBLP?\b|BOTTOM/], ['Autolock / Crash Lock', /autolock|crash/i, /\bALP?\b|AUTO\s*LOCK|CRASH/],
];
function compareProcesses(text, sid) {
  const parts = text.toUpperCase().replace(/\((?=[^)]*\+)|\)/g, ' ').split('+'), onlySid = [], onlySheet = [];
  const uv = parts.some(p => /\bUV\s*(?:\(?\s*(?:CMYK|K)|\d|PANTONE)|\d\s*UV\s*(?:P|SINGLE)/.test(p)); // printed with UV on silver film: staff do not type the film
  if (sid.length && text.trim()) for (const [name, inSid, inText, not] of SAME) {
    const a = sid.some(x => inSid.test(x)), b = parts.some(p => inText.test(p) && !not?.test(p));
    if (a && !b && !(uv && name === 'Silver Film Lamination')) onlySid.push(name); else if (b && !a) onlySheet.push(name);
  }
  return { onlySid, onlySheet };
}

const blockRequired = (emboss, foil) => (num(emboss) && num(foil) ? 'Foil & Emboss' : num(foil) ? 'Foil' : num(emboss) ? 'Emboss' : '');
// Emboss / Block has one or two prices. The SID list decides which cost they are; checked on 3559 quotations.
function splitBlock(job, sid) {
  const whole = open(parseFormula(job.f.block)), div = whole?.op === '/' && open(whole.a)?.op === '+' ? whole.b.v : 1; // "(6500+1500)/2": two prices, shared by two quotations
  const parts = addends(open(div === 1 ? whole : whole.a)).map(n => n && { ...n, v: n.v / div }), two = parts.length === 2, all = job.block, rs = n => `₹${round(n)}`, has = re => sid.some(x => re.test(x));
  const [a, b] = two ? [parts[0].v, parts[1].v] : [], inFoil = extra => ({ emboss: 0, foil: all, ...extra }), pair = extra => ({ emboss: b, foil: a, note: `${job.f.block} is foil block + emboss`, ...extra });
  if (sid.length) {
    const foil = has(/^foil stamping$/i), foilEmboss = has(/^foil stamping with emboss$/i), emboss = has(/^(emboss|deboss\w*|auto punching with emboss)$/i);
    if (!foil && !foilEmboss && !emboss && has(/^spot uv|^uv foiler|^cold seal/i)) return { spot: true, warn: `Emboss/Block ${rs(all)}: the SID process list has no emboss and no foil, so it is added to the Spot UV amount. Please check.` };
    if (!foil && !foilEmboss && !emboss) return { ask: true, note: 'your choice: no emboss or foil in the SID list', warn: `Emboss/Block ${rs(all)}: the SID process list has no emboss and no foil. Type the amount in Emboss Cost or Foil Block Cost below, then Fill everything can go on.` };
    if (foilEmboss && !emboss) return inFoil({ note: 'Foil Stamping with Emboss: all in foil block' });
    const mixed = foilEmboss ? 'The SID list has Foil Stamping with Emboss and another emboss process. ' : '';
    if (two && !foil && !foilEmboss && !job.foil) return has(/^spot uv/i)
      ? { emboss: b, foil: 0, toSpot: a, note: 'please check', warn: `Emboss/Block has two prices, ${job.f.block}, but the SID list has no foil. ${rs(a)} is added to the Spot UV amount and ${rs(b)} is the emboss. Please check.` }
      : { emboss: all, foil: 0, note: 'no foil in the SID list: please check' };
    if (two) return pair({ warn: mixed ? `${mixed}Emboss/Block ${job.f.block} is filled as foil block ${rs(a)} + emboss ${rs(b)}. Please check.` : !emboss ? `Emboss/Block has two prices, ${job.f.block}, but the SID list has no emboss. Filled as foil block ${rs(a)} + emboss ${rs(b)}. Please check.` : '' });
    if (!foil && !foilEmboss) return { emboss: all, foil: 0, note: 'from the SID list' };
    if (!emboss) return inFoil({ note: 'from the SID list' });
    return inFoil({ note: 'please check', warn: `${mixed || 'The SID list has both foil stamping and emboss. '}Emboss/Block has only one price, ${rs(all)}: it is put in Foil Block Cost. Please check.` });
  }
  // No process list to read: the typed text decides. "SPOT UV - EMBOSS" is a coating, so beside foil it does not count.
  const is = readProcesses(job.processes), foil = is.foil || job.foil > 0;
  if (foil && two) return pair();
  if (is.emboss || (!foil && /EMBOSS/i.test(job.processes))) return { emboss: all, foil: 0, note: foil ? 'Processes mentions Emboss and foil, with one price: please check' : '' };
  return inFoil({ note: 'Processes does not mention Emboss: please check', warn: `Emboss/Block has one price, ${rs(all)}, and Processes does not mention Emboss, so it is put in Foil Block Cost. Please check.` });
}

function pastingType(text) {
  const parts = text.toUpperCase().split('+').filter(p => !/FOIL|BLOCK - |LAMI|KRAFT/.test(p)), has = re => parts.some(p => re.test(p));
  if (has(/FLUT|HOT\s*MELT|HOT\s*GLU/)) return '';
  const special = [[/\bTWICE\b.*PAST|PAST.*\bTWICE\b/, 'Side Pasting - Twice'], [/\bTHRICE\b.*PAST|PAST.*\bTHRICE\b/, 'Side Pasting - Thrice'], [/\b4\s*CORNER/, '4 corner Pasting'], [/\b6\s*CORNER/, '6 corner Pasting'],
    [/\bRT\b|REVERSE\s*TUCK|^\s*R\s*-\s*(?:SIDE\s*)?PAST/, 'Reverse tuck - Side Pasting'], [/\bBLP\b|BOTTOM\s*LOCK/, 'Bottom Lock with Pasting'], [/^\s*AL\b|AUTO\s*LOCK|CRASH\s*LOCK/, 'Autolock/ Crash Lock'], [/MANUAL\s*PAST/, 'Manual Pasting']]
    .filter(([re]) => has(re)).map(([, name]) => name);
  if (special.length) return special.length === 1 ? special[0] : '';
  return parts.some(p => /^\s*SIDE\s*PASTING\s*(?:-\s*\d+\s*VARIANTS?\s*)?$/.test(p)) ? 'Side Pasting' : '';
}

const COATS = [[/matt lamination/i, /MATT\s*LAMI/], [/gloss lamination/i, /GLOSS\s*LAMI/], [/velvet/i, /VELVET/], [/silver film/i, /SILVER|MET\s*PET/], [/dripoff/i, /DRIP/], [/uv gloss/i, /UV\s*GLOSS/], [/matt gloss/i, /MATT\s*-?\s*GLOSS/], [/aqueous/i, /\bAQ/], [/only matt/i, /MATT\s*COAT|ONLY\s*MATT|UV\s*MATT|^\s*MATT\s*(?:-\s*)?BACK/]];
// For each row, its place among the coatings in the text; null when one is not named or two are the same part.
function coatingOrder(text, surface) {
  const parts = text.toUpperCase().split('+'), BACK = /BACK|\bBS\b/;
  const at = surface.map(r => { const re = COATS.find(([p]) => p.test(r.process))?.[1], l = parts.map((p, i) => i).filter(i => re?.test(parts[i])); return l.find(i => BACK.test(parts[i]) === /back/i.test(r.process)) ?? l[0] ?? -1; });
  return at.includes(-1) || new Set(at).size < at.length ? null : at.map(x => at.filter(y => y < x).length);
}

// form = what readForm() returned. Result: rows to review, in the order they must be set.
// ask: a person must enter it. keep: comes from the sales inquiry, so a different value on the form is not replaced unless ticked.
// chosen: what the user typed in the panel for the products of a sheet whose pasting prices are not clear, { SID: { qty, type, price } }.
// answers: the buttons the user pressed for plan.questions, { id: value }.
function buildPlan(job, form, chosen = {}, answers = {}) {
  const v = form.values, fields = [], warnings = [], manual = [], questions = [], sid = sidProcesses(form), kind = kindOf(form), insert = kind === INSERT, is = readPrinting(job, sid, kind);
  // The text often does not count the UV pantones; the SID list has one entry for each.
  if (is.uv && !is.uvPantone && !job.plate) is.uvPantone = Math.max(...(form.product?.rows ?? [form.product?.values]).map(r => (String(r?.ofs_process_csv ?? '').match(/UV Pantone/gi) ?? []).length));
  const { onlySid, onlySheet } = compareProcesses(job.processes, sid);
  if (onlySid.length || onlySheet.length) warnings.push(`The typed Processes and the SID process list differ.${onlySid.length ? ` Only in the SID list: ${onlySid.join(', ')}.` : ''}${onlySheet.length ? ` Only in the Excel text: ${onlySheet.join(', ')}.` : ''} The SID list is what sales asked for. Please check.`);
  const add = (field, label, value, note = '', ask = false, keep = false) => fields.push({ field, label, value, note, ask, keep });
  const fromInquiry = (field, label, value) => add(field, label, value, 'from the inquiry', false, true);

  if (!String(v.mis_remarks ?? '').trim()) add('mis_remarks', 'MIS Team Remarks', quoteRemark(job.quotation));
  else if (remarkQuote(v.mis_remarks) !== remarkQuote(quoteRemark(job.quotation))) warnings.push(`MIS Team Remarks starts with another quotation. Add "${quoteRemark(job.quotation)}" there yourself.`);
  fromInquiry('ofs_layout_number', 'Layout Number', job.imp);

  // Paper
  // The size on the form stays when it is the one in the text or the Paper Width x Length the sheet calculates with.
  const isForm = c => !!c?.[0] && near(Math.min(...c), Math.min(num(v.ofs_sheet_length), num(v.ofs_sheet_breadth)), 0.01) && near(Math.max(...c), Math.max(num(v.ofs_sheet_length), num(v.ofs_sheet_breadth)), 0.01);
  const same = isForm(job.cut) || isForm(job.size);
  const litho = job.litho, cut = litho ? job.size : same ? [num(v.ofs_sheet_length), num(v.ofs_sheet_breadth)] : job.cut; // Litho: the paper is in the layers, see planLayers
  if (!cut) warnings.push('Could not read "Sheet & UPS" (expected like "22 X 32 - 6 UPS ___ 7500 + 500 SHEETS").');
  // The product row holds the GSM the sales person asked for; this one is the paper actually printed, as in the sheet, and the paper
  // cost follows it. It must be within GSM_TOL of what sales asked for, otherwise the user has to confirm it.
  const inquiry = (form.product?.rows ?? [form.product?.values]).map(r => num(r?.ofs_gsm_micron)).filter(Boolean); // with several products, the one furthest off counts
  const asked = inquiry.sort((a, b) => Math.abs(job.gsm - b) - Math.abs(job.gsm - a))[0] || num(v.ofs_gsm_micron), gsmFar = !litho && asked > 0 && Math.abs(job.gsm - asked) > asked * GSM_TOL / 100 + 1e-9;
  if (litho) add('ofs_conversion_cost_kg', 'Conversion Cost / Kg', litho.rate, `with ${litho.profit}% profit`);
  else add('ofs_gsm_micron', 'GSM / Micron', job.gsm, !asked ? '' : gsmFar ? `sales asked for ${asked}: more than ${GSM_TOL}% apart, tick to confirm` : `actual paper; sales asked for ${asked}, within ${GSM_TOL}%`, false, gsmFar);
  if (gsmFar) warnings.push(`GSM ${job.gsm} in the sheet is more than ${GSM_TOL}% from the ${asked} the sales person asked for (allowed ${round(asked * (1 - GSM_TOL / 100), 1)} to ${round(asked * (1 + GSM_TOL / 100), 1)}). Check with sales, and tick GSM below only if it is right.`);
  const paper = PAPER.find(([re]) => re.test(job.processes))?.[1];
  if (litho) { /* on the layers */ }
  else if (paper) fromInquiry('ofs_paper_material', 'Paper Material', paper);
  else if (!v.ofs_paper_material) warnings.push('Paper material not recognised in "Processes". Choose it on the form.');
  if (cut && !litho) {
    fromInquiry('ofs_sheet_length', 'Sheet Size Length', cut[0]);
    fromInquiry('ofs_sheet_breadth', 'Sheet Size Breadth', cut[1]);
    add('ofs_actual_sheet_qty', 'Actual Sheet Qty', job.actual);
    const off = job.sheets - job.actual - job.wastage, wastage = job.sheets && Math.abs(off) <= 300 && job.wastage + off >= 0 ? job.wastage + off : job.wastage; // the sheet's costs are for No. Of Sheet
    add('ofs_wastage_sheet_qty', 'Wastage Sheet Qty', wastage, wastage !== job.wastage ? `so that the total is No. Of Sheet, ${job.sheets}: please check` : '');
    const { size, guess } = chooseStandard(job, cut), std = size ?? guess, from = size ? 'matches the paper cost' : 'please check';
    if (std) {
      add('ofs_standard_sheet_length', 'Standard Size Length', round(std[0], 3), from);
      add('ofs_standard_sheet_breadth', 'Standard Size Breadth', round(std[1], 3), from);
    }
    if (!size && job.paperTotal) warnings.push(`No standard size gives the sheet's paper cost ₹${round(job.paperTotal + job.paperOther)}. Check the standard size.`);
    if (job.actual + job.wastage !== job.sheets) warnings.push(`"Sheet & UPS" gives ${job.actual + job.wastage} sheets but "No. Of Sheet" is ${job.sheets}.`);
  }
  if (!litho) add('ofs_paper_price_per_kg', 'Paper Price / Kg', job.paperRate);
  if (job.spelled?.length) warnings.push(`Spelling in Processes: read ${job.spelled.join(', ')}.`);
  const textGsm = num(/(\d+)\s*GSM/i.exec(job.processes)?.[1]);
  if (textGsm && textGsm !== job.gsm) warnings.push(`GSM row says ${job.gsm} but "Processes" says ${textGsm}. Using ${job.gsm}.`);

  // Printing. Only "Front Back" has a separate set of plates for the back; "Single Double" and "Gripper Palti" reuse the front set.
  const printed = readSides(job.processes, insert);
  // "Single Side" is what the form starts with, so it does not count against a sheet that prints the back.
  const reuse = /\bGP\b|GRIPPER/i.test(job.processes) ? 'Gripper Palti' : /\bSD\b|SINGLE\s*DOUBLE/i.test(job.processes) ? 'Single Double' : '';
  // Inserts: SS, FB, SD or GP in the text decides, also against what the form has. [Told 2 Jan 2027]
  // The sheet can contradict itself. The tool then suggests one of two ways to fill it, and the user answers with one click. [Told 2 Jan 2027]
  // - GP or SD with two equal sets of plates: on a long run the plates wear out, so the price is doubled but the number of plates stays; or the text is a typing mistake for Front Back.
  // - Both sides with one set of plates: mostly the one set prints both sides (Single Double); it can also be a typing mistake for Single Side.
  // All four styles are offered, because both the text and the plates can be wrong.
  const halves = addends(open(parseFormula(job.f.plate))), pullEach = addends(open(parseFormula(job.f.pulling))).map(countRate), oneColour = insert && !is.uv && !is.pantone && job.plate > 0 && (colours(printed[0]) === 1 || (!colours(printed[0]) && sid.some(x => /^printing single color/i.test(x))));
  const double = oneColour && !!reuse && !colours(printed[1]) && ((halves.length === 2 && near(halves[0]?.v, halves[1]?.v)) || /^\(?[\d.]+\)?\*\(?2\)?$/.test(job.f.plate.replace(/\s/g, '')));
  const oneSet = oneColour && !reuse && colours(printed[1]) > 0 && JSON.stringify(printed[0]) === JSON.stringify(printed[1]) && /^\(?[\d.]*\)?$/.test(job.f.plate) && job.plate < (printed[0].cmyk ? 2 * PLATE_SET : 2 * PANTONE_MIN);
  let picked = null; // the plates and pulling of the way that was chosen
  if (double || oneSet) {
    const n = printed[0].cmyk ? 4 : 1, plate = x => ({ plate: x, pantone: 0, pantoneCost: 0, count: n }), known = pullEach.every(Boolean), same = pullEach.length === 2 && known && pullEach[0][0] === pullEach[1][0] && pullEach[0][1] === pullEach[1][1], one = known && pullEach.length === 1 ? pullEach[0] : null;
    const code = reuse === 'Gripper Palti' ? 'GP' : 'SD', all = same ? [2 * pullEach[0][0], pullEach[0][1]] : one ?? [job.pulling ? 1 : 0, job.pulling], once = reuse || 'Single Double', long = job.actual >= PLATE_LIFE, rs = x => `₹${round(x).toLocaleString('en-IN')}`;
    const front = { plates: [plate(job.plate)], pulls: [all] }, ways = { 'Single Double': front, 'Single Side': front, 'Gripper Palti': front, 'Front Back': double ? { plates: [plate(job.plate / 2), plate(job.plate / 2)], pulls: same ? pullEach : [[Math.floor(all[0] / 2), all[1]], [Math.ceil(all[0] / 2), all[1]]] } : front };
    const suggest = oneSet || (long && !same) ? once : 'Front Back', filled = v.ofs_printing_style !== 'Single Side' && num(v.ofs_front_plate_charges) && /* Single Side is what every form starts with, so it proves nothing */ ways[v.ofs_printing_style]?.plates[0].plate === num(v.ofs_front_plate_charges) ? v.ofs_printing_style : '', answer = answers.style || filled, now = answer || suggest;
    const tell = k => ways[k].plates.map((x, i) => `${ways[k].plates.length > 1 ? (i ? 'back ' : 'front ') : ''}${n} plate${n > 1 ? 's' : ''} ${rs(x.plate)}, pulling ${ways[k].pulls[i][0]} × ${ways[k].pulls[i][1]}`).join('; ');
    questions.push({ id: 'style', answer, text: double ? `The sheet says ${code}, but it has two equal sets of plates: ${job.f.plate}. ${suggest === once ? `${job.actual.toLocaleString('en-IN')} sheets is a long run, so the price is probably double because the plates wear out.` : `${long ? 'Pulling is also written twice' : `${job.actual.toLocaleString('en-IN')} sheets is a short run`}, so ${code} is probably a typing mistake for FB.`} The total is the same.`
      : `The sheet says both sides, but ${rs(job.plate)} is only one set of plates. One set that prints both sides is Single Double. The total is the same.`, options: [suggest, ...Object.keys(ways).filter(k => k !== suggest)].map((k, i) => ({ value: k, label: `${{ 'Single Double': 'SD', 'Single Side': 'SS', 'Gripper Palti': 'GP', 'Front Back': 'FB' }[k]} ${k}`, detail: tell(k), suggested: !i })) });
    picked = { style: now, ...ways[now] }; printed[1] = now === 'Front Back' && double ? { ...printed[0] } : { cmyk: 0, black: 0, pantone: 0 };
  }
  const backInSheet = (v.ofs_printing_style === 'Single Side' || (insert && v.ofs_printing_style !== 'Front Back')) && colours(printed[1]) > 0 && !reuse && !oneSet;
  const word = reuse || (insert && /\bSS\b/i.test(job.processes) && !colours(printed[1]) ? 'Single Side' : ''), named = word && (insert ? v.ofs_printing_style !== word : v.ofs_printing_style === 'Single Side');
  // "5000+5000" with "4*600+4*600": two sets and the same pulls twice are the front and the back, also when the text does not say so.
  const plateSums = addends(open(parseFormula(job.f.plate))), pullSums = addends(open(parseFormula(job.f.pulling))).map(countRate);
  const twoSets = (!word || word === 'Single Side') && !is.uv && !is.pantone && !colours(printed[1]) && /^(Single Side|Front Back)$/.test(v.ofs_printing_style ?? '') && plateSums.length === 2 && pullSums.length === 2 && pullSums.every(Boolean) && pullSums[0][0] === pullSums[1][0]
    && plateSums.every(x => x?.v >= PANTONE_MIN) && plateSums.some(x => x.v >= PLATE_SET);
  if (twoSets) { printed[1][plateSums[1].v >= PLATE_SET ? 'cmyk' : 'black'] = 1; if (printed[0].cmyk) printed[0].black = 0; }
  // "(7000+2000*2)+2000" with the same pulls twice: the bracket is the front, the last price the back.
  const twoGroups = !twoSets && (!word || word === 'Single Side') && !is.uv && !colours(printed[1]) && /^(Single Side|Front Back)$/.test(v.ofs_printing_style ?? '') && plateSums.length === 2 && plateSums[0]?.op === '(' && open(plateSums[0]).op === '+' && pullSums.length === 2 && pullSums.every(Boolean) && pullSums[0][0] === pullSums[1][0];
  if (twoGroups) printed[1][is.black ? 'black' : 'pantone'] = 1;
  const style = picked ? picked.style : backInSheet || twoSets || twoGroups ? 'Front Back' : named ? word : v.ofs_printing_style || (/\bGP\b/.test(job.processes) ? 'Gripper Palti' : /\bSD\b/.test(job.processes) ? 'Single Double'
    : colours(printed[1]) ? 'Front Back' : 'Single Side');
  const twoSided = style === 'Front Back', F = 'ofs_front_', B = 'ofs_back_';
  if (picked) add('ofs_printing_style', 'Printing Style', style, questions.at(-1).answer ? 'as you confirmed' : 'suggested: answer the question above');
  else if (twoSets || twoGroups) add('ofs_printing_style', 'Printing Style', style, 'two plate and two pulling amounts: please check');
  else if (named && !backInSheet) add('ofs_printing_style', 'Printing Style', style, 'from Processes: please check');
  else if (backInSheet) add('ofs_printing_style', 'Printing Style', style, 'the sheet prints the back too: please check');
  else fromInquiry('ofs_printing_style', 'Printing Style', style);
  const onlyPantone = is.pantone > 0 && !is.cmyk && !is.black && !twoSided;
  const clear = splitPlates(job.f.plate, twoSided, is.pantone > 0, is.pantone);
  const solved = !job.plate || (!twoSided && colours(printed[1])) ? null : solvePlates(job.f.plate, job.plate, twoSided ? printed : [printed[0]]);
  // Brackets decide what belongs to each side; Processes then says better which plates are black and which are pantone.
  const cost = x => x.plate + x.pantoneCost, agree = clear && solved && !solved.unsure && clear.every((x, i) => near(cost(x), cost(solved.sides[i])));
  const unclear = !twoSided && is.pantone > 0 && !onlyPantone && addends(open(parseFormula(job.f.plate))).length > 1 && !clear;
  const flat = plateCounts(job, is, twoSided);
  const plates = picked ? picked.plates : twoSets ? printed.map((x, i) => ({ plate: plateSums[i].v, pantone: 0, pantoneCost: 0, count: x.cmyk * 4 + x.black })) : flat ? [flat] : clear && !agree ? clear : solved && !solved.unsure ? solved.sides.map(x => ({ ...x, solved: !clear && (!solved.plain || twoSided) })) : solved || unclear ? null : ( onlyPantone && job.plate ? [{ plate: 0, pantone: is.pantone, pantoneCost: job.plate }] : clear
    ?? (!twoSided && !job.plate && job.pulling ? [{ plate: 0, pantone: 0, pantoneCost: 0, old: true }] : null)
    ?? (!twoSided && job.plate >= is.pantone * PANTONE_PLATE && job.plate ? [{ plate: job.plate - is.pantone * PANTONE_PLATE, pantone: is.pantone, pantoneCost: is.pantone * PANTONE_PLATE, guess: is.pantone > 0 }] : null));
  // "1 P + BLACK BACK SIDE" with both plates read as pantone: one of them is the black one.
  const rear = twoSided && plates?.[1], on = printed[1];
  if (rear && on.black === 1 && on.pantone && !on.cmyk && !rear.plate && rear.pantone === on.pantone + 1) { const one = rear.pantoneCost / rear.pantone; Object.assign(rear, { plate: one, count: 1, pantone: on.pantone, pantoneCost: rear.pantoneCost - one }); }
  const pulls = picked?.pulls ?? splitPulling(job.f.pulling, twoSided, is.pantone > 0) ?? (twoSided ? halvePulling(job.f.pulling, job.actual) ?? pullPerSide(job.f.pulling, printed) : null) ?? (!twoSided ? [[...(job.pulling ? pullGuess(job) : [0, 0]), 'guess']] : null);
  // UV printing is charged per square inch. When there is no plate charge its rate is part of the lamination row.
  const uvByArea = is.uv && job.plate > 0 && !job.pulling && !twoSided, uvInLami = is.uv && !uvByArea;
  const uvSplit = uvInLami ? splitUV(job.f.lami, form.surface, is.uvPantone) : null, uvFit = uvSplit && (uvSplit.partial ? uvSplit : fitMinimums(uvSplit.rates, form.surface, uvSplit.uv));
  if (uvInLami || uvByArea) {
    const n = is.uvSingle || (is.cmyk ? 5 : /\bUV\s*\(?\s*K\s*\+?\s*W\b/i.test(job.processes) ? 2 : ''); // UV KW: black + white
    add(F + 'cmyk_printing_type', 'Printing CMYK Type', 'UV CMYKW');
    add(F + 'no_of_plates', 'No of Plates', n, '', !n);
    if (is.uvPantone) { add(F + 'pantone_printing_type', 'Printing Pantone Type', 'UV PANTONE'); add(F + 'no_of_pantone_plates', 'No of Pantone Plates', is.uvPantone, 'from the sheet'); }
    if (uvInLami) add('ofs_sq_inch_price_factor', 'Front Sq Inch Price Factor', uvFit?.uv ?? '', `UV part of lamination ${job.f.lami || job.lamiRate}${uvFit ? ': please check' : ''}`, !uvFit);
    else { const area = cut && job.sheets ? cut[0] * cut[1] * job.sheets / 100 : 0; add('ofs_sq_inch_price_factor', 'Front Sq Inch Price Factor', area ? round(job.plate / area, 3) : '', 'plate charge ÷ printed area', !area); }
    const back = splitPulling(job.f.pulling, false)?.[0];
    if (uvInLami && twoSided && job.plate && back && is.pantone > is.uvPantone) {
      add(B + 'cmyk_printing_type', 'Back Printing CMYK Type', '');
      add(B + 'no_of_plates', 'Back No of Plates', 0);
      add(B + 'pantone_printing_type', 'Back Printing Pantone Type', 'Normal Pantone');
      add(B + 'no_of_pantone_plates', 'Back No of Pantone Plates', is.pantone - is.uvPantone, 'from the sheet');
      add(B + 'pantone_plate_charges', 'Back Pantone Plate Charges', job.plate, 'from the sheet');
      add(B + 'printing_pulling', 'Back Printing Pulling', back[0], 'from the sheet');
      add(B + 'printing_pulling_charges', 'Back Printing Pulling Charges', back[1], 'from the sheet');
    } else if (uvInLami && job.plate && back && plateSums.length === 1 && (twoSided || job.plate >= PLATE_SET) && /^(Single Side|Front Back)?$/.test(v.ofs_printing_style ?? '')) {
      const set = job.plate >= PLATE_SET, printing = fields.find(x => x.field === 'ofs_printing_style'); // the UV rate covers the front, so plates and pulling are the back
      if (!twoSided) Object.assign(printing, { value: 'Front Back', keep: false, note: 'UV front, plates for the back: please check' });
      for (const [f, label, value] of [['cmyk_printing_type', 'CMYK Type', 'Normal CMYK'], ['no_of_plates', 'No of Plates', set ? 4 : 1], ['plate_charges', 'Plate Charges', job.plate], ['printing_pulling', 'Printing Pulling', back[0]], ['printing_pulling_charges', 'Printing Pulling Charges', back[1]]]) add(B + f, `Back ${label}`, value, 'from the sheet: please check');
    } else if (uvInLami && (job.plate || job.pulling)) warnings.push(`UV job that also has ₹${job.plate} plates and ₹${job.pulling} pulling: enter that side yourself.`);
  } else if (plates && (pulls || !job.pulling)) {
    // (A + (b*C)) + (D + (e*F)): front plate, pantone count * price, then the same for the back
    const n = plates.reduce((t, s) => t + s.pantone, 0);
    if (n !== is.pantone && !plates[0].old) warnings.push(`Plate Charge formula has ${n} pantone plate(s) but "Processes" says ${is.pantone}. Using the formula.`);
    const single = insert && !is.cmyk && !is.pantone && !is.uv && is.black && sid.some(x => /^printing single color/i.test(x)) && !sid.some(x => /cmyk|pantone/i.test(x));
    plates.forEach((s, i) => {
      const p = i ? B : F, side = i ? 'Back ' : twoSided ? 'Front ' : '', [count, rate, guess] = pulls?.[i] ?? [0, 0];
      const sets = !is.pantone && !twoSided && !(insert && reuse) ? countRate(parseFormula(job.f.plate))?.[0] ?? 1 : 1; // 5000*2 = two sets
      const cheap = s.plate > 0 && s.plate <= 2000 && !is.uv, blackBack = i && printed[1].black && !printed[1].cmyk ? printed[1].black : 0; // a price of 2000 or less is one plate, not a set
      const colours = cheap && (s.count || 4) === 4 ? 1 : s.count || blackBack || (is.cmyk || s.plate >= 5000 ? 4 : 1), how = s.solved ? `worked out from ${job.f.plate || job.plate} and Processes: please check` : s.guess ? 'please check' : 'from the sheet';
      if (s.old) warnings.push('No plate charge in the sheet (old plates?). Check the number of plates.');
      if (single && s.plate && !s.pantone) { // one colour only: BSS has its own type for it, under Pantone
        add(p + 'cmyk_printing_type', side + 'Printing CMYK Type', ''); add(p + 'no_of_plates', side + 'No of Plates', 0); add(p + 'plate_charges', side + 'Plate Charges', 0); add(p + 'pantone_printing_type', side + 'Printing Pantone Type', 'Printing Single Color', 'one colour only: please check'); add(p + 'no_of_pantone_plates', side + 'No of Pantone Plates', sets, how); add(p + 'pantone_plate_charges', side + 'Pantone Plate Charges', s.plate, how);
        add(p + 'printing_pulling', side + 'Printing Pulling', count, guess ? 'first 1000 sheets not charged' : 'from the sheet'); add(p + 'printing_pulling_charges', side + 'Printing Pulling Charges', rate, guess ? '' : 'from the sheet'); return;
      }
      add(p + 'cmyk_printing_type', side + 'Printing CMYK Type', s.plate || s.old ? (is.uv ? 'UV CMYKW' : 'Normal CMYK') : '');
      add(p + 'no_of_plates', side + 'No of Plates', s.plate || s.old ? colours * sets : 0, s.old ? 'old plates: please check' : '');
      add(p + 'plate_charges', side + 'Plate Charges', s.plate, how);
      add(p + 'pantone_printing_type', side + 'Printing Pantone Type', s.pantone ? 'Normal Pantone' : '');
      add(p + 'no_of_pantone_plates', side + 'No of Pantone Plates', s.pantone, how);
      add(p + 'pantone_plate_charges', side + 'Pantone Plate Charges', s.pantoneCost, s.pantone ? `${s.pantone} × ₹${round(s.pantoneCost / s.pantone)}` : '');
      add(p + 'printing_pulling', side + 'Printing Pulling', count, guess ? 'first 1000 sheets not charged' : 'from the sheet');
      add(p + 'printing_pulling_charges', side + 'Printing Pulling Charges', rate, guess ? '' : 'from the sheet');
    });
  } else if (job.plate || job.pulling) {
    // The parts cannot be told apart, so a person has to enter them. Values already on the form are offered.
    const keep = f => (num(v[f]) || (v[f] && isNaN(v[f])) ? v[f] : ''), hint = solved?.unsure ? `. Perhaps ${solved.sides.map((x, i) => `${twoSided ? (i ? 'back ' : 'front ') : ''}plate ${x.plate} + pantone ${x.pantoneCost}`).join(', ')}` : '';
    const split = `not clear in the sheet: ₹${job.plate} = ${job.f.plate || 'only a total'}${hint}`;
    const known = x => ({ cmyk_printing_type: x.plate ? 'Normal CMYK' : '', no_of_plates: x.plate ? x.count || (is.cmyk || x.plate >= 5000 ? 4 : 1) : 0, plate_charges: x.plate,
      pantone_printing_type: x.pantone ? 'Normal Pantone' : '', no_of_pantone_plates: x.pantone, pantone_plate_charges: x.pantoneCost });
    [[F, twoSided ? 'Front ' : ''], [B, 'Back ']].slice(0, twoSided ? 2 : 1).forEach(([p, side], i) => {
      for (const [f, label] of [['cmyk_printing_type', 'CMYK Type'], ['no_of_plates', 'No of Plates'], ['plate_charges', 'Plate Charges'],
        ['pantone_printing_type', 'Pantone Type'], ['no_of_pantone_plates', 'No of Pantone Plates'], ['pantone_plate_charges', 'Pantone Plate Charges']])
        plates ? add(p + f, side + label, known(plates[i])[f], 'from the sheet') : add(p + f, side + label, keep(p + f), split, 'split');
      const pull = `not clear in the sheet: ₹${job.pulling} = ${job.f.pulling || 'only a total'}`;
      add(p + 'printing_pulling', side + 'Printing Pulling', pulls ? pulls[i][0] : keep(p + 'printing_pulling'), pulls ? 'from the sheet' : pull, !pulls && 'split');
      add(p + 'printing_pulling_charges', side + 'Pulling Charges', pulls ? pulls[i][1] : keep(p + 'printing_pulling_charges'), pulls ? 'from the sheet' : pull, !pulls && 'split');
    });
  }

  // Punching, die, block
  const punching = is.punch || sid.some(x => /punching/i.test(x)) || job.die > 0; // a job with a die is punched, even when Processes does not say so
  const mixed = insert ? punchAndFold(job) : null;
  if (mixed) {
    add('ofs_punching_pulling', 'Punching Pulling', mixed.n, 'the punching part of Punching/Folding');
    add('ofs_punching_cost', 'Punching Cost', mixed.rate, `₹${round(mixed.punch)} of ${job.f.punching}; folding is ₹${round(mixed.fold)}`);
    const filled = near(num(v.ofs_punching_cost), mixed.rate, 0.01) && num(v.ofs_punching_pulling) === mixed.n;
    questions.push({ id: 'mixed', answer: answers.mixed || filled, text: `Punching/Folding has both prices added together: ${job.f.punching}.`, options: [{ value: 'yes', label: 'Yes, fill it like this', detail: `Folding ₹${round(mixed.fold).toLocaleString('en-IN')} in the Folding row; Punching ${mixed.n} × ₹${mixed.rate} = ₹${round(mixed.punch).toLocaleString('en-IN')}`, suggested: true }] });
  } else if (job.punching && punching) {
    const [n, rate] = countRate(parseFormula(job.f.punching)) ?? punchingSplit(job.punching, job.sheets);
    add('ofs_punching_pulling', 'Punching Pulling', n);
    add('ofs_punching_cost', 'Punching Cost', rate);
  }
  if (job.die || is.die) add('ofs_die_required', 'Die Required', 'Yes');
  if (job.die) {
    const die = dieFromFormula(job.f.die);
    add('ofs_die_type', 'Die Type', die?.type ?? (job.actual ? (job.actual >= 4500 ? 'With Rubbering' : 'Without Rubbering') : ''), die ? 'from the sheet' : 'from the number of sheets: please check', !die && !job.actual);
    if (die) add('ofs_die_rule_length_mm', 'Total Rule Length (mm)', die.mm, 'from the sheet');
    add('ofs_die_cost', 'Die Cost', round(job.die)); // the form does not calculate it while filling
  }
  // Cold Seal is a kind of Spot UV. A job with both has two prices: the sheet keeps the Spot UV one in Emboss / Block, only to tell them apart.
  const onForm = re => form.other.some(r => re.test(r.process));
  let split = job.block ? splitBlock(job, sid) : null; const coldSpot = !!split && job.spot > 0 && onForm(/cold seal/i) && onForm(/spot/i) && (split.spot || !onForm(/foil(?!er)/i)), inSpot = split?.spot || coldSpot ? job.block : split?.toSpot ?? 0;
  if (split?.spot || coldSpot) { warnings.push(coldSpot ? `The form has Cold Seal and Spot UV: Spot UV / Scodix ₹${round(job.spot)} goes in Cold Seal and Emboss/Block ₹${round(job.block)} in Spot UV. Please check.` : split.warn); split = null; }
  if (split) {
    const material = /ALLOY/i.test(job.processes) ? 'Alloy' : /COPPER/i.test(job.processes) ? 'Copper' : /BRASS/i.test(job.processes) ? 'Brass' : /3D/i.test(job.processes) ? '3D Block' : '';
    const stated = /RUBBER/i.test(job.processes) ? 'Rubber' : /MEG|MAGN/i.test(job.processes) ? 'Magnesium' : '';
    if (split.warn) warnings.push(split.warn);
    add('ofs_block_required', 'Block Required ?', split.ask ? '' : blockRequired(split.emboss, split.foil), split.note, !!split.ask);
    if (split.ask || split.emboss) add('ofs_type_of_emboss_material', 'Type of Emboss Material', stated || (split.ask ? '' : 'Magnesium'), stated === 'Rubber' && /MEG|MAGN/i.test(job.processes) ? 'the sheet names Rubber and Magnesium: please check' : stated ? 'from the sheet' : 'not in the sheet: please check');
    add('ofs_emboss_cost', 'Emboss Cost', split.ask ? '' : split.emboss, split.note, !!split.ask);
    if (split.ask || split.foil) add('ofs_type_of_foil_material', 'Type of Foil Block Material', material || v.ofs_type_of_foil_material || '', material ? 'from the sheet' : 'Copper, Alloy, Brass, 3D Block or Magnesium', split.foil > 0);
    if (split.ask || split.foil || v.ofs_foil_block_cost) add('ofs_foil_block_cost', 'Foil Block Cost', split.ask ? '' : split.foil, split.note, !!split.ask);
  }
  add('ofs_packing_and_forwarding', 'Packing (D)', job.pf, 'P&F');
  const enveloped = envelopeRow(job, form), screened = screenRow(job, form); // these rows take Pasting and Spot UV, not Other Charges
  const kg = job.sheets * job.size[0] * job.size[1] * job.gsm / 1550000;
  const factors = f => { const o = [], walk = x => { x = open(x); if (x?.op === '*' || x?.op === '+') { walk(x.a); walk(x.b); } else if (x) o.push(x.v); }; walk(parseFormula(f)); return o; };
  // Transport is weight x rate; other work is pieces x rate or a fixed amount.
  const load = k => { const v = job[k], f = factors(job.f[k]); if (!v) return -9; if (/[A-Z]+12\b/.test(job.f[k] ?? '') || f.some(x => Math.abs(x - kg) <= kg * 0.12)) return 3; if (f.some(x => job.qty && Math.abs(x - job.qty) <= job.qty * 0.02)) return -3;
    const all = insert ? addends(open(parseFormula(job.f[k]))).map(n => n && pieceTerm(n)) : []; return all.length && all.every(Boolean) && near(all.reduce((t, x) => t + x.qty, 0), job.qty, job.qty * 0.02) ? -3 : 0; }; // "1200*4*0.65"
  const works = form.other.filter(r => r !== enveloped && r !== screened && (/window|blanket|paper bag|envelope|back to back|screen/i.test(r.process) || (insert && !mixed && job.punching > 0 && sid.some(x => /punching/i.test(x)) && (load('other1') === -3 || load('other2') === -3) && /^folding$/i.test(r.process))));
  // "35000*7": pieces of the products x a small rate is tape, making or another work, not transport.
  // Inserts: foam pieces, danglers and the like are made by hand. "2.9*26000" beside or without transport is that work, and staff enter it as Manual Pasting.
  const transportText = /TRANS(?!.*EXTRA)/i.test(job.processes), handmade = insert && !works.length && !job.pasting && (load('other2') === -3 || (load('other1') === -3 && !transportText));
  const pastes = job.pasting > 0 || handmade || sid.some(x => /past|crash\s*lock|pinning/i.test(x));
  const made = (form.product?.rows ?? [form.product?.values]).map(r => num(r?.ofs_no_of_ups) * job.actual).filter(Boolean), sums = made.length <= 12 ? made.reduce((l, q) => [...l, ...l.map(x => x + q)], [0]).slice(1) : [];
  const byPiece = k => pastes && addends(open(parseFormula(job.f[k]))).every(n => { const c = n && pieceTerm(n); return c && c.rate <= 10 && c.qty >= 1000 && Math.abs(c.qty - kg) > kg * 0.12 && sums.some(q => near(q, c.qty, c.qty * 0.02)); });
  let transport = '', work = ''; // Litho: lithoJob has put them in this order
 const l1 = load('other1'), l2 = load('other2');
  if (litho) { transport = job.other1 ? 'other1' : ''; work = job.other2 ? 'other2' : ''; }
  else if (job.other1 && job.other2) { transport = l1 === l2 ? (works.length ? 'other1' : 'other2') : l1 > l2 ? 'other1' : 'other2'; work = transport === 'other1' ? 'other2' : 'other1'; }
  else if (job.other1 || job.other2) { const only = job.other1 ? 'other1' : 'other2', score = job.other1 ? l1 : l2, named = /WINDOW|BLANKET|BAG|ENVELOPE|BACK TO BACK|SCREEN/i.test(job.processes) || !/TRANS/i.test(job.processes); if (works.length ? score <= 0 && (named || score < 0) : pastes && score < 0 || byPiece(only)) work = only; else transport = only; }
  add('ofs_forwarding', 'Forwarding (D)', transport ? job[transport] : 0, transport === 'other2' ? 'Other Charges (2): please check' : 'Other Charges (1)');
  // Tape is pieces x rate and part of the pasting price; Blanket Cut gets only the fixed amount beside it.
  const tape = work && pastes && works.length === 1 && /blanket/i.test(works[0].process) && /TAPE|(?:2|TWO)\s*-?\s*WAY/i.test(`${job.processes} ${sid.join(' ')}`) ? addends(open(parseFormula(job.f[work]))).reduce((t, n) => round(t + (open(n)?.op === '*' ? n.v : 0)), 0) : 0;
  const workAmount = work ? round(job[work] - tape) : 0; if (work && works.length > 1) manual.push(`${work === 'other1' ? 'Other Charges (1)' : 'Other Charges (2)'} ₹${job[work]}: enter it in the row it belongs to.`);

  // Process rows come from the sales inquiry; only their price is filled. A "Both Side" row is charged twice by the form.
  const weight = r => (/both/i.test(r.sides) ? 2 : 1), weights = form.surface.reduce((t, r) => t + weight(r), 0);
  const rates = addends(open(parseFormula(job.f.lami))).map(n => n?.v), each = rates.length > 1 && job.lamiSides === 1 && rates.length === weights && weights === form.surface.length;
  const fits = l => l.reduce((t, v, i) => { const r = form.surface[i]; return t + Math.max(0, (r.min || 0) - v) + (r.max ? Math.max(0, v - r.max) : 0); }, 0);
  if (each && rates.length <= 5 && new Set(rates).size > 1) {
    // The order in which the text names the coatings, unless that puts a rate below its minimum; then the order that fits the allowed rates best.
    const order = coatingOrder(job.processes, form.surface), inText = order?.map(k => rates[k]); let best = [...rates];
    const go = (a, b) => { if (!b.length) { if (fits(a) < fits(best) - 1e-9) best = a; return; } b.forEach((x, i) => go([...a, x], b.filter((_, k) => k !== i))); };
    if (fits(rates) > 1e-9) go([], rates);
    rates.splice(0, rates.length, ...(inText?.every((x, i) => x >= (form.surface[i].min || 0) - 1e-9) ? inText : best));
  }
  // One number, Dripoff and a second coating that the text does not name: it is done in the same pass, so the number is Dripoff's.
  const dripOnly = rates.length === 1 && form.surface.length === 2 && form.surface.some(r => /^dripoff$/i.test(r.process)) && form.surface.some(r => /^(uv gloss|aqueous)/i.test(r.process)) && !/GLOSS|\bAQ/i.test(job.processes);
  const wanted = uvFit ? uvSplit.rates : (uvInLami ? null : form.surface.map((r, i) => (each ? rates[i] : dripOnly ? (/^dripoff$/i.test(r.process) ? round(job.lamiRate * job.lamiSides, 3) : 0) : round(job.lamiRate * job.lamiSides / weights, 3))));
  const low = !uvSplit?.partial && wanted?.some((v, i) => v > 0 && v < (form.surface[i].min || 0)), fitted = low ? (uvFit ?? fitMinimums(wanted, form.surface))?.rates : null;
  if (low && !fitted) warnings.push('A lamination rate is below the form\'s minimum and no other rate can be reduced to balance it. The form will set it to 0: decide the rates yourself.');
  const how = uvFit ? `from ${job.f.lami}: please check` : each ? (new Set(rates).size > 1 ? 'from the sheet, in this order: please check' : 'from the sheet') : form.surface.length > 1 ? 'rate shared equally: please check' : '';
  const rows = form.surface.map((r, i) => ({ table: 'ofs_surface_finish_process', name: r.name, field: 'ofs_sf_process_cost', label: `${r.process} (${r.sides || 'no side'})`,
    now: r.cost, weight: weight(r), ask: wanted?.[i] == null && 'lami', value: wanted?.[i] == null ? '' : fitted ? fitted[i] : wanted[i],
    note: wanted?.[i] == null ? `part of ${job.f.lami || job.lamiRate}${r.min ? `, minimum ${r.min}` : ''}` : fitted && fitted[i] !== round(wanted[i], 3) ? `sheet ${wanted[i]}, changed to respect the form's minimum rates: please check` : how }));
  if (job.lamiTotal && !form.surface.length && !uvInLami) warnings.push(`Sheet has ₹${job.lamiTotal} lamination but the form has no Surface Finish rows.`);
  // Other Process rows also come from the inquiry. They are filled in a step of their own, because the form saves them at once.
  const spotAll = job.spot + inSpot;
  const other = [], rowsOf = re => form.other.filter(r => re.test(r.process)), sumOf = rows => rows.reduce((t, x) => t + num(x.cost), 0);
  const place = (rows, amount, label) => {
    if (!amount) return;
    if (!rows.length) warnings.push(`Sheet has ₹${amount} ${label} but the form has no matching Other Process row.`);
    else if (near(sumOf(rows), amount)) return;
    else if (rows.length === 1) other.push({ name: rows[0].name, process: rows[0].process, now: num(rows[0].cost), value: amount });
    else warnings.push(`${label} ₹${amount}: the form has ${rows.length} rows for it (${rows.map(x => x.process).join(', ')}). Type it in the right one yourself before filling.`);
  };
  // UV Foiler is the Scodix machine: it belongs to the sheet's "Spot UV / Scodix" row and is not foil stamping. Checked on 45 finished jobs:
  // without a Foil Stamping row, staff put the sheet's foil amount in UV Foiler too.
  const foilRows = rowsOf(/foil(?!er)/i), scodix = rowsOf(/foiler|scodix/i), spots = rowsOf(/spot/i), cold = rowsOf(/cold seal/i), uvLabel = 'Spot UV / Scodix';
  const settled = near(sumOf([...foilRows, ...scodix, ...spots, ...cold]), job.foil + spotAll); // also when the user divided the amounts
  const foilInScodix = job.foil > 0 && !foilRows.length && scodix.length > 0;
  if (cold.length) {
    // Without a foil row, an amount in the sheet's Foil Stamping row is the Cold Seal price.
    const foilInCold = job.foil > 0 && !foilRows.length && !scodix.length;
    if (foilInCold) warnings.push(`The form has no Foil Stamping row, so foil ₹${round(job.foil)} goes in Cold Seal. Please check.`);
    if (!settled) {
      place(foilInCold ? cold : foilRows.length ? foilRows : scodix, job.foil, 'Foil Stamping');
      if (coldSpot) { place(cold, job.spot, uvLabel); place(spots, job.block, 'Emboss / Block'); }
      else if (foilInCold && spots.length) place(spots, spotAll, uvLabel);
      else if (!foilInCold && !spots.length && (foilInScodix || !scodix.length)) place(cold, spotAll, uvLabel);
      else if (spotAll) warnings.push(`The form has several rows for ${uvLabel} ₹${round(spotAll)}${job.f.spot ? ` = ${job.f.spot}` : ''} (${[...cold, ...spots, ...scodix].map(r => r.process).join(', ')}). Type each part in its own row before filling.`);
    }
  } else if (scodix.length && spots.length && foilInScodix) warnings.push(`The form has both Spot UV and UV Foiler (Scodix), and no Foil Stamping. As staff usually do, foil ₹${round(job.foil)} goes in UV Foiler and ${uvLabel} ₹${round(spotAll)} in Spot UV. Please check.`);
  else if (scodix.length && spots.length && spotAll) warnings.push(`The form has both Spot UV and UV Foiler (Scodix), but the sheet has one amount for them: ₹${round(spotAll)}${job.f.spot ? ` = ${job.f.spot}` : ''}. ${settled ? 'The amounts on the form add up; please check them.' : 'Type each part in its own row before filling.'}`);
  else if (foilInScodix) warnings.push(`The form has no Foil Stamping row, so foil ₹${round(job.foil)}${spotAll ? ` and ${uvLabel} ₹${round(spotAll)} go together` : ' goes'} in UV Foiler (Scodix). Please check.`);
  const foilInSpot = !cold.length && job.foil > 0 && !foilRows.length && !scodix.length && spots.length === 1;
  if (foilInSpot) warnings.push(`The form has no Foil Stamping row, so foil ₹${round(job.foil)} is added to Spot UV. Please check.`);
  if (!settled && foilInSpot) {
    place(spots, job.foil + spotAll, `Foil + ${uvLabel}`);
  } else if (!settled && !cold.length) {
    if (foilInScodix && !spots.length) place(scodix, job.foil + spotAll, `Foil + ${uvLabel}`);
    else {
      place(foilInScodix ? scodix : foilRows, job.foil, 'Foil Stamping');
      if (!(scodix.length && spots.length) || foilInScodix) if (!screened) place(scodix.length && !foilInScodix ? scodix : spots, spotAll, uvLabel);
    }
  }
  for (const r of form.product?.rows ?? [form.product?.values]) {
    const list = String(r?.ofs_process_csv ?? '').split(',').map(x => x.trim());
    if (list.some(x => /^foil stamping$/i.test(x)) && list.some(x => /^foil stamping with emboss$/i.test(x)))
      warnings.push(`Note: ${r.ofs_product_name || r.name || 'this product'} has both "Foil Stamping" and "Foil Stamping with Emboss" in the sales inquiry.`);
  }
  if (workAmount && works.length === 1) place(works, workAmount, 'Other Charges');
  if (enveloped) place([enveloped], job.pasting, 'Pasting');
  if (screened) place([screened], spotAll, uvLabel);
  if (litho) { // the notes in the Excel sheet say which amount belongs to which row
    for (const o of litho.other) { const r = form.other.find(x => x.name === o.name); if (r && !near(num(r.cost), o.value)) other.push({ ...o, now: num(r.cost) }); }
    for (const a of litho.lost) manual.push(`₹${round(a.value)} (${a.note}): the form has no row for it. Enter it where it belongs.`);
  }
  if (mixed) place(rowsOf(/^folding$/i), mixed.fold, 'Folding');
  else if (!punching && job.punching) {
    const folds = rowsOf(/fold/i), cuts = rowsOf(/cutting/i);
    if (insert && !folds.length && !cuts.length) { // no row for the cutting: staff use the punching fields
      const [n, rate] = countRate(parseFormula(job.f.punching)) ?? [1, job.punching];
      add('ofs_punching_pulling', 'Punching Pulling', n, 'cutting, the form has no row for it: please check'); add('ofs_punching_cost', 'Punching Cost', rate, 'cutting, the form has no row for it: please check');
    } else place(folds.length ? folds : cuts, job.punching, 'Folding / Cutting');
  }
  if (job.coating) warnings.push(`Coating/Drip-off ₹${job.coating} was not in any sample, so it is not filled.`);
  // The product popup. Total Pasting Cost and Total Price are calculated there. Extra work without a row of its own (two-way tape, thread) is part of the pasting price.
  const extra = tape || (workAmount && !works.length && pastes ? workAmount : 0), pasting = (enveloped ? 0 : job.pasting) + extra, byHand = x => x || (handmade || enveloped ? validType('Manual Pasting', form.product?.types) : ''), sale = enveloped ? { ...job, pasting: 0, f: { ...job.f, pasting: '' } } : job;
  if (workAmount && !works.length && !pastes) manual.push(`${work === 'other1' ? 'Other Charges (1)' : 'Other Charges (2)'} ₹${round(workAmount)}: enter it in the row it belongs to.`);
  if (extra) warnings.push(`${work === 'other1' ? 'Other Charges (1)' : 'Other Charges (2)'} ₹${round(extra)} is work by the piece without a row on the form, so it is added to the pasting price. Please check.`);
  const typeNow = form.product?.values?.ofs_pasting_type || '', type = typeNow || (pasting ? pastingFromProduct(form.product?.values?.ofs_process_csv, form.product?.types) || byHand(validType(pastingType(job.processes), form.product?.types)) : ''); // an existing type is kept
  if (pasting && !type && (form.product?.count ?? 1) === 1) warnings.push('Pasting Type is blank and not clear in the sheet. Choose it in the product popup.');
  const product = { ofs_mis_qty: job.qty, ...(type && { ofs_pasting_type: type }), ...(pasting && job.qty && { ofs_pasting_price: round(pasting / job.qty, 4) }), ...(form.product?.values && { ofs_unit_price_mis: num(form.product.values.ofs_unit_price_mis) }) };
  if (job.ups && form.product?.values && !num(form.product.values.ofs_no_of_ups)) product.ofs_no_of_ups = job.ups;
  const many = (form.product?.count ?? 1) > 1, inRow = form.product?.values, productDone = !!inRow && Object.entries(product).every(([k, x]) => (typeof x === 'string' ? inRow[k] === x : near(num(inRow[k]), x, 0.0005))) && (!pasting || near(num(inRow.ofs_total_pasting_cost), pasting, TOTAL_TOL));
  // One popup per product row. Unit Price (MIS) is written back unchanged here, because the popup would otherwise put in a price calculated
  // before the costing is complete. It is filled at the end, see unitPrices.
  const kept = (row, values, cost) => !!row && Object.entries(values).every(([k, x]) => (typeof x === 'string' ? row[k] === x : near(num(row[k]), x, 0.0005))) && (!cost || near(num(row.ofs_total_pasting_cost), cost, TOTAL_TOL));
  let askPasting = null, products = many ? [] : [{ sid: form.product?.name ?? '', label: job.product, values: product, cost: pasting, done: productDone }];
  if (many) {
    const list = form.product.rows?.length === form.product.count ? splitProducts(sale, handmade ? form.product.rows.map(r => ({ ...r, ofs_pasting_type: r.ofs_pasting_type || byHand(pastingFromProduct(r.ofs_process_csv, form.product.types)) })) : form.product.rows, form.product.types, extra) : [], cost = x => round((x.price ?? 0) * x.qty);
    const pieces = extra ? addends(open(parseFormula(job.f[work]))).map(pieceTerm).filter(Boolean).map(t => t.qty) : [], pasted = list.reduce((t, x) => t + (x.price === 0 ? 0 : x.qty), 0);
    const clear = list.length > 0 && !(extra && (list.some(x => x.price === 0) || pieces.some(q => !near(q, pasted, pasted * 0.02)))) && // which products the extra work is for is then not known
      list.every(x => x.qty && (!pasting || x.price === 0 || (x.price !== null && x.type))) && Math.abs(list.reduce((t, x) => t + cost(x), 0) - pasting) <= Math.max(1, pasting * 0.004);
    if (clear && !extra && new Set(list.map(x => x.price).filter(Boolean)).size > 1) warnings.push(`Several pasting prices, divided by the quantities: ${list.map(x => `${x.product || x.name}: ${x.qty} × ${x.price}`).join('; ')}. Please check.`);
    if (clear && !Object.keys(chosen).length) products = list.map((x, i) => { const values = { ofs_mis_qty: x.qty, ...(pasting && x.price && { ofs_pasting_type: x.type, ofs_pasting_price: x.price }), ofs_unit_price_mis: num(form.product.rows[i].ofs_unit_price_mis) }; return { sid: x.name, label: x.product, values, cost: cost(x), done: kept(form.product.rows[i], values, cost(x)) }; });
    else if (list.length) {
      // The user enters the prices in the panel, next to the quantity and type that are known, and the tool fills the popups. Prices that are already in the popups and add up are taken over.
      const now = form.product.rows, typed = now.reduce((t, r) => t + num(r.ofs_total_pasting_cost), 0), onForm = pasting > 0 && now.every(r => num(r.ofs_mis_qty)) && near(typed, pasting, Math.max(TOTAL_TOL, pasting * 0.0005)), some = list.some(x => x.type);
      const lines = list.map((x, i) => ({ sid: x.name, label: x.product, qty: onForm ? num(now[i].ofs_mis_qty) : x.qty, type: x.type, price: onForm ? num(now[i].ofs_pasting_price) : !pasting || (some && !x.type) ? 0 : null, ...chosen[x.name] }));
      const ways = extra ? [] : list.ways ?? [], rough = extra ? undefined : list.rough, fit = ways.filter(w => lines.every((x, i) => x.price === null || x.price === w[i]));
      const way = fit.length ? likeliest(fit, list) : rough, guessed = !!way && lines.some(x => x.price === null); // every price the tool puts in has to be confirmed, also when it moves after a correction
      if (way) lines.forEach((x, i) => { x.price ??= way[i]; });
      const total = round(lines.reduce((t, x) => t + num(x.price) * x.qty, 0)), diff = round(total - pasting), rs = n => `₹${n.toLocaleString('en-IN')}`, open = lines.some(x => x.price === null), small = pastingRounding(pasting, total) > 0 || !diff;
      askPasting = { lines, formula: `${job.f.pasting || job.pasting}${extra ? ` + ${tape ? round(tape) : job.f[work] || round(extra)} (other work)` : ''}`, prices: [...new Set([...ways.flat(), ...rough ?? []])].filter(Boolean), guessed, ok: !open && small && !guessed, note: guessed ? `The tool GUESSED which price is for which product${fit.length > 1 ? ' (dearer pasting = dearer price, else in the order of the rows)' : ''}. Together ${rs(total)}${small ? ', as in the sheet' : `, but the sheet has ${rs(pasting)}`}. Check each quantity and price, correct it if needed, then press "Prices are right".` : open ? `Together they must be ${rs(pasting)}.` : !diff ? `✓ Together ${rs(total)}, as in the sheet.` : small ? `✓ Together ${rs(total)}: ${rs(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than the sheet (${round(Math.abs(diff) / pasting * 100, 3)}%). This is rounding and is accepted.`
        : `Together ${rs(total)}, but the sheet has ${rs(pasting)}: ${rs(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'}. Please correct it, otherwise the total will not match and the form is not saved.` };
      products = lines.map((x, i) => { const values = { ofs_mis_qty: x.qty, ...(x.price && { ofs_pasting_type: x.type, ofs_pasting_price: x.price }), ofs_unit_price_mis: num(now[i].ofs_unit_price_mis) }, sum = round(num(x.price) * x.qty); return { sid: x.sid, label: x.label, values, cost: sum, done: x.price !== null && kept(now[i], values, sum) }; });
    } else manual.push(`BSS did not give the ${form.product.count} products of this form. Enter MIS Qty, Pasting Type and Pasting Price in each product popup yourself. Pasting must add up to ₹${pasting}.`);
  }
  // BSS fills in its own punching when a SID is saved, also for an Insert without any punching. Last in the list, so after everything that could bring it back. [Told 2 Jan 2027, Inserts only]
  const noPunching = insert && sid.length > 0 && !sid.some(x => /punch/i.test(x)) && !fields.some(f => f.field === 'ofs_punching_cost');
  if (noPunching) for (const [f, label] of [['ofs_punching_pulling', 'Punching Pulling'], ['ofs_punching_cost', 'Punching Cost']]) add(f, label, 0, 'no SID has punching, so what BSS fills in by itself is removed');
  return { askPasting, questions, noPunching, blockInSpot: inSpot, gsmFar, asked, blockAsk: !!split?.ask, fields, rows, other, warnings, manual, product: many ? null : product, productDone, products, many, uvInLami, platePrinting: !uvInLami && !uvByArea };
}

// Without a formula: the plate charge covers the first 1000 sheets, so pulling is charged on the rest.
function pullGuess(job) {
  const n = Math.max(1, Math.ceil(job.actual / 1000) - 1);
  return [n, round(job.pulling / n)];
}

// Problems that must be fixed in the review list before filling. get(field) returns the reviewed value.
// "Envelope Making" is a row of its own in BSS; the sheet has its price under Pasting. Screen printing has its price under Spot UV.
const envelopeRow = (job, form) => (kindOf(form) === INSERT && job.pasting > 0 ? form.other.find(r => /^envelope making$/i.test(r.process)) : undefined);
const screenRow = (job, form) => (kindOf(form) === INSERT && job.spot > 0 && !form.other.some(r => /foil|spot|scodix|cold seal/i.test(r.process)) ? form.other.find(r => /^screen printing$/i.test(r.process)) : undefined);

function validate(job, plan, get, rowValue = r => r.value) {
  const errors = [], sum = (...f) => f.reduce((t, x) => t + num(get(x)), 0);
  const segment = get('ofs_segment');
  if (segment === LITHO && !job.litho) errors.push('This is a Litho job: choose its Excel sheet above.');
  else if (segment && !SEGMENTS.includes(segment) && segment !== LITHO) errors.push(`"${segment}" quotations are costed on a different part of the form. Filling is not supported yet.`);
  if (plan.gsmFar && !near(num(get('ofs_gsm_micron')), job.gsm, 0.01)) errors.push(`GSM ${job.gsm} is more than ${GSM_TOL}% from the ${plan.asked} sales asked for. Tick GSM to confirm it.`);
  if (plan.questions?.some(q => !q.answer)) errors.push('Press one of the buttons in the yellow question box above.');
  if (plan.askPasting?.guessed) errors.push('Check the pasting prices in the yellow box above, then press "Prices are right" there.');
  else if (plan.askPasting?.lines.some(x => x.price === null || !x.qty || (x.price > 0 && !x.type))) errors.push('Enter the quantity, type and pasting price of every product in the yellow box above (price 0 when it is not pasted).');
  if (plan.uvInLami && job.lamiRate) {
    const total = sum('ofs_sq_inch_price_factor', 'ofs_back_sq_inch_price_factor') + plan.rows.reduce((t, r) => t + num(rowValue(r)) * r.weight, 0);
    if (!near(total, job.lamiRate * job.lamiSides, 0.005)) errors.push(`UV price factor + lamination rates are ${round(total, 3)}, sheet says ${round(job.lamiRate * job.lamiSides, 3)}.`);
  }
  if (plan.platePrinting) {
    const plates = sum('ofs_front_plate_charges', 'ofs_front_pantone_plate_charges', 'ofs_back_plate_charges', 'ofs_back_pantone_plate_charges');
    if (!near(plates, job.plate)) errors.push(`Plate charges (front + back) are ₹${plates}, sheet says ₹${job.plate}.`);
    const pull = ['ofs_front_', 'ofs_back_'].reduce((t, p) => t + num(get(p + 'printing_pulling')) * num(get(p + 'printing_pulling_charges')), 0);
    if (!near(pull, job.pulling)) errors.push(`Pulling (front + back, count × rate) is ₹${pull}, sheet says ₹${job.pulling}.`);
  }
  const block = job.block - (plan.blockInSpot ?? 0); // the part that goes in the Spot UV row is not asked for here
  if (block && !near(sum('ofs_emboss_cost', 'ofs_foil_block_cost'), block)) errors.push(`Emboss + foil block must be ₹${block}.${plan.blockAsk ? ' Type it in Emboss Cost or Foil Block Cost.' : ''}`);
  else if (plan.blockAsk && get('ofs_block_required') !== blockRequired(get('ofs_emboss_cost'), get('ofs_foil_block_cost'))) errors.push(`Block Required must be "${blockRequired(get('ofs_emboss_cost'), get('ofs_foil_block_cost'))}".`);
  return errors;
}

// Sheet amount against what the form calculated.
function compareTotals(job, form) {
  const v = form.values, s = (rows, re) => rows.filter(r => !re || re.test(r.process)).reduce((t, r) => t + num(r.total), 0);
  const printing = num(v.ofs_front_printing_total_cost) + num(v.ofs_back_printing_total_cost), uvInLami = readPrinting(job, sidProcesses(form), kindOf(form)).uv && !(job.plate > 0 && !job.pulling);
  const punched = kindOf(form) === INSERT && job.punching > 0 && near(num(v.ofs_total_punching_cost), job.punching), moved = num(envelopeRow(job, form)?.total) ? job.pasting : 0; // folding beside punching is from Other Charges
  const UV = screenRow(job, form) ? /foil|spot|scodix|cold seal|^screen printing$/i : /foil|spot|scodix|cold seal/i, CUT = punched ? /$^/ : /fold|cutting/i, uvForm = s(form.other, UV);
  const block = num(v.ofs_emboss_cost) + num(v.ofs_foil_block_cost), rest = job.litho ? 0 : job.block - block, inUv = rest > 1 && (!block || near(uvForm, job.foil + job.spot + rest)) ? rest : 0; // a block price, or one of two, can be in the Spot UV row
  const pasted = (form.product?.rows ?? [form.product?.values]).reduce((t, r) => t + num(r?.ofs_total_pasting_cost), 0), worked = num(v.ofs_packing_and_forwarding) + num(v.ofs_forwarding) + (job.litho ? 0 : s(form.other.filter(r => !UV.test(r.process) && !CUT.test(r.process)))), more = pasted - job.pasting + moved;
  const extra = more > 1 && near(worked - moved + more, job.pf + job.other1 + job.other2, TOTAL_TOL) ? more : [job.other1, job.other2].find(x => x && near(more, x, TOTAL_TOL)) ?? 0; // extra work (tape, making) can be in the pasting price
  const totals = [
    job.litho ? ['Litho layers + conversion', job.litho.cost, s((form.layers ?? []).filter(l => !l.merged)) + num(v.ofs_total_conversion_cost)] : ['Paper (with other paper charges)', job.paperTotal + job.paperOther, num(v.ofs_total_paper_cost)],
    ...(uvInLami ? [['Printing + lamination (UV rate is in the lamination cell)', job.plate + job.pulling + job.lamiTotal, printing + s(form.surface)]]
      : [['Printing (plates + pulling)', job.plate + job.pulling, printing], ['Lamination', job.lamiTotal, s(form.surface)]]),
    ...(job.litho ? [['Other Process rows', job.litho.other.reduce((t, o) => t + o.value, 0), s(form.other)], ['Punching', job.punching, num(v.ofs_total_punching_cost)]]
      : [[inUv ? 'Foil + Spot UV + Block' : 'Foil + Spot UV', job.foil + job.spot + inUv, uvForm], ['Punching / Folding / Cutting', job.punching, num(v.ofs_total_punching_cost) + s(form.other, CUT)]]),
    ['Die', job.die, num(v.ofs_die_cost)],
    ...(inUv && !block ? [] : [['Emboss / Block', job.block - inUv, block]]),
    ['Packing + Forwarding + other work', job.pf + job.other1 + job.other2 - extra + moved, worked],
    ['Pasting', job.pasting - moved + extra, pasted],
    ['Total Cost (includes pasting)', job.total, num(v.ofs_total_cost)],
  ].map(([label, sheet, onForm]) => ({ label, sheet: round(sheet), form: round(onForm), ok: near(sheet, onForm), note: '' }));
  const paste = totals.at(-2), lithoRounding = job.litho?.rounded ?? 0, rounding = pastingRounding(paste.sheet, paste.form) + lithoRounding; if (pastingRounding(paste.sheet, paste.form)) paste.ok = true;
  if (lithoRounding) totals[0].ok = near(totals[0].sheet, totals[0].form, 1 + lithoRounding); // prices per kg have 2 decimals in BSS
  totals.at(-1).ok = near(totals.at(-1).sheet, totals.at(-1).form, TOTAL_TOL + rounding);
  if (!totals.at(-1).ok && form.dirty) totals.at(-1).note = 'The form updates this when you save, and needs pasting from the product row.';
  // The sheet charges lamination on Paper Width x Length, the form on the cutting size.
  const lami = totals.find(t => /lamination/i.test(t.label)), total = totals.at(-1);
  const top = job.litho && form.layers?.find(l => l.component === 'Top' && !l.merged), formSize = top ? [top.length, top.breadth] : [num(v.ofs_sheet_length), num(v.ofs_sheet_breadth)], area = s => s[0] * s[1];
  const over = round(total.form - total.sheet), diffs = totals.slice(0, -1).filter(t => !t.ok);
  // Litho: BSS laminates the cutting size of the top layer, which often differs a little from the Excel sheet. Up to 0.1% of the total is accepted.
  if (job.litho && !total.ok && diffs.length && diffs.every(t => t === lami || t === totals[0]) && near(total.sheet, total.form, total.sheet * LITHO_SIZE)) { total.ok = true; total.size = true; total.note = `₹${Math.abs(over)} ${over > 0 ? 'more' : 'less'} (${round(Math.abs(over) / total.sheet * 100, 3)}%): the size is ${formSize.join(' × ')} on the form and ${job.size.join(' × ')} in the Excel sheet. Accepted up to ${LITHO_SIZE * 100}%.`; }
  if (lami && !lami.ok && area(job.size) && near(lami.sheet * area(formSize) / area(job.size), lami.form)) {
    const diff = round(lami.sheet - lami.form);
    lami.note = `Rate is the same. Sheet charges ${job.size.join(' × ')}, form charges the cutting size ${formSize.join(' × ')}.`;
    if (!total.ok && near(total.sheet - total.form, diff)) total.note = `Only the ₹${diff} lamination difference.`;
  }
  return totals;
}

// The checkpoint: does the form's total equal the sheet's? The form calculates its Total Cost only when it is saved, so before
// that the parts are added up here. Differences up to 1 rupee are rounding.
// After the form is saved, each product has its calculated Unit Price. The same number goes into Unit Price (MIS).
function unitPrices(form) {
  return (form.product?.rows ?? []).map(r => ({ sid: r.name, label: r.ofs_product_name, price: num(r.ofs_unit_price), done: num(r.ofs_unit_price) > 0 && near(num(r.ofs_unit_price_mis), num(r.ofs_unit_price), 0.0004) }));
}

function checkTotal(job, form) {
  const rows = compareTotals(job, form), parts = rows.slice(0, -1), saved = !form.dirty, last = job.litho && form.dirty ? compareTotals(job, { ...form, values: { ...form.values, ofs_total_cost: parts.reduce((t, r) => t + r.form, 0) } }).at(-1) : rows.at(-1), size = last.size ? round(Math.abs(last.form - last.sheet)) + 0.02 : 0;
  const tol = Math.max(size, TOTAL_TOL + pastingRounding(parts.at(-1).sheet, parts.at(-1).form) + (job.litho?.rounded ?? 0));
  const onForm = round(saved ? num(form.values.ofs_total_cost) : parts.reduce((t, r) => t + r.form, 0)), sheet = round(job.total), diff = round(onForm - sheet);
  const mis = round(job.quoted * job.qty), misForm = num(form.values.ofs_total_cost_mis);
  const pieces = (form.product?.rows ?? []).reduce((t, r) => t + num(r.ofs_mis_qty), 0) || job.qty; // unit prices are rounded to 0.001
  // After a save the total can still hold an old amount of a row that has changed since; the next save would then change it.
  const sum = round(parts.reduce((t, r) => t + r.form, 0)), stale = saved && !!(form.product?.values || form.product?.rows?.length) && near(onForm, sheet, tol) && !near(sum, sheet, tol);
  return { why: size ? last.note : '', saved, sheet, form: onForm, diff, sum, stale, ok: near(onForm, sheet, tol) && !stale, wrong: parts.filter(r => !r.ok).map(r => ({ label: r.label, diff: round(r.form - r.sheet) })), mis, misForm, misOk: near(misForm, onForm, 1 + pieces * 0.0005) };
}

const sameValue = (a, b) => (String(a ?? '').trim() === String(b ?? '').trim())
  || (num(a) === num(b) && !/[a-z]/i.test(`${a ?? ''}${b ?? ''}`));

if (typeof module !== 'undefined') module.exports = { kindOf, compareProcesses, splitBlock, blockRequired, unitPrices, validType, pastingFromProduct, splitProducts, checkTotal, pastingType, findQuotation, readSides, solvePlates, halvePulling, splitUV, fitMinimums, jobsFor, finalJob, chooseStandard, parseTSV, parseFormula, splitPlates, splitPulling, dieFromFormula, readJobs, standardSize, punchingSplit, buildPlan, validate, compareTotals, sameValue, num, round, near, quoteKey, addends, open, sidProcesses, countRate };
