// Minimal .xlsx reader: an .xlsx is a zip of XML files. Unlike copy and paste it keeps the formulas,
// which hold the front/back split of plates and pulling.

async function unzip(buffer) {
  const view = new DataView(buffer), bytes = new Uint8Array(buffer), files = {};
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This is not an Excel .xlsx file.');
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    const u16 = o => view.getUint16(at + o, true), u32 = o => view.getUint32(at + o, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + u16(28)));
    if (/^xl\/(sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml|worksheets\/_rels\/[^/]+\.rels)$/.test(name)) {
      const local = u32(42), start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = new Blob([bytes.subarray(start, start + u32(20))]);
      files[name] = await new Response(u16(10) === 8 ? data.stream().pipeThrough(new DecompressionStream('deflate-raw')) : data).text();
    }
    at += 46 + u16(28) + u16(30) + u16(32);
  }
  return files;
}

const unescapeXml = s => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (_, h, d, n) =>
  (n ? { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[n] : String.fromCodePoint(h ? parseInt(h, 16) : +d)));
const textOf = xml => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => unescapeXml(m[1])).join('');

const column = letters => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

// Every worksheet as { name, values, formulas, links }, each [row][column] of text.
async function readXlsx(buffer) {
  const files = await unzip(buffer);
  const strings = [...(files['xl/sharedStrings.xml'] ?? '').matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map(m => textOf(m[1] ?? ''));
  const attr = (s, name) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(s)?.[1] ?? '', names = {}, paths = {};
  for (const [, a] of (files['xl/_rels/workbook.xml.rels'] ?? '').matchAll(/<Relationship\b([^>]*)>/g)) paths[attr(a, 'Id')] = attr(a, 'Target').replace(/^\/?(?:xl\/)?/, 'xl/');
  for (const [, a] of (files['xl/workbook.xml'] ?? '').matchAll(/<sheet\b([^>]*)>/g)) names[paths[attr(a, 'r:id')]] = unescapeXml(attr(a, 'name'));
  return Object.keys(files).filter(f => /worksheets\/[^/]+\.xml$/.test(f)).sort().map(f => {
    const values = [], formulas = [], links = [], shared = {};
    for (const [, attrs, body = ''] of files[f].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]+)(\d+)"/.exec(attrs);
      if (!ref) continue;
      const col = column(ref[1]), row = ref[2] - 1;
      const type = /\bt="(\w+)"/.exec(attrs)?.[1], v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '';
      (values[row] ??= [])[col] = type === 's' ? strings[v] ?? '' : type === 'inlineStr' ? textOf(body)
        : v && !type && !isNaN(v) ? String(Number(v)) : unescapeXml(v); // Google writes 1 as "1.0"
      const fm = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(body);
      if (fm) {
        // Excel stores a formula repeated across cells once, under a shared id.
        const id = /\bsi="(\d+)"/.exec(fm[1])?.[1], text = unescapeXml(fm[2] ?? '');
        if (id && text) shared[id] = text;
        (formulas[row] ??= [])[col] = text || shared[id] || '';
      }
    }
    const targets = {};
    for (const [, a] of (files[f.replace('worksheets/', 'worksheets/_rels/') + '.rels'] ?? '').matchAll(/<Relationship\b([^>]*)>/g)) targets[attr(a, 'Id')] = unescapeXml(attr(a, 'Target'));
    for (const [, a] of files[f].matchAll(/<hyperlink\b([^>]*)>/g)) {
      const ref = /^([A-Z]+)(\d+)/.exec(attr(a, 'ref')), to = targets[attr(a, 'r:id')];
      if (ref && to) (links[ref[2] - 1] ??= [])[column(ref[1])] = to;
    }
    return { name: names[f] ?? '', values: Array.from(values, r => Array.from(r ?? [], c => c ?? '')), formulas: Array.from(formulas, r => r ?? []), links: Array.from(links, r => r ?? []) };
  });
}

if (typeof module !== 'undefined') module.exports = { readXlsx };
