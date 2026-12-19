// Minimal .xlsx reader for the browser: unzips with DecompressionStream and
// reads cell values with DOMParser. Enough for MacroFactor's export (numbers,
// shared strings, inline strings). No formulas or formatting.

const SIG_EOCD = 0x06054b50;
const SIG_CDIR = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function unzip(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  let eocd = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65557); i--) {
    if (view.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error('Not an .xlsx file (no zip directory found).');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const files = {};
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== SIG_CDIR) throw new Error('Damaged .xlsx file.');
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (view.getUint32(localOffset, true) !== SIG_LOCAL) throw new Error('Damaged .xlsx file.');
    const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const data = bytes.subarray(start, start + compSize);
    files[name] = { method, data };
  }
  return {
    names: Object.keys(files),
    async text(name) {
      const f = files[name];
      if (!f) return null;
      const raw = f.method === 0 ? f.data : f.method === 8 ? await inflateRaw(f.data) : null;
      if (!raw) throw new Error(`Unsupported compression in ${name}.`);
      return decoder.decode(raw);
    },
  };
}

function colIndex(ref) {
  let n = 0;
  for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// Returns { "Sheet name": [[cell, ...], ...] }. Numbers come back as numbers.
export async function readXlsx(buffer) {
  const zip = await unzip(buffer);
  const parse = async name => {
    const t = await zip.text(name);
    return t ? new DOMParser().parseFromString(t, 'application/xml') : null;
  };
  const workbook = await parse('xl/workbook.xml');
  const rels = await parse('xl/_rels/workbook.xml.rels');
  if (!workbook || !rels) throw new Error('Not a spreadsheet file.');
  const targets = {};
  for (const r of rels.getElementsByTagName('Relationship')) targets[r.getAttribute('Id')] = r.getAttribute('Target');

  const shared = [];
  const sst = await parse('xl/sharedStrings.xml');
  if (sst) {
    for (const si of sst.getElementsByTagName('si')) {
      shared.push([...si.getElementsByTagName('t')].map(t => t.textContent).join(''));
    }
  }

  const sheets = {};
  for (const sh of workbook.getElementsByTagName('sheet')) {
    const name = sh.getAttribute('name');
    const rid = sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    let target = targets[rid];
    if (!target) continue;
    target = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    const doc = await parse(target);
    if (!doc) continue;
    const rows = [];
    for (const row of doc.getElementsByTagName('row')) {
      const out = [];
      for (const c of row.getElementsByTagName('c')) {
        const i = colIndex(c.getAttribute('r') || '');
        const type = c.getAttribute('t');
        const v = c.getElementsByTagName('v')[0]?.textContent;
        let value = null;
        if (type === 's') value = shared[Number(v)] ?? null;
        else if (type === 'inlineStr') value = [...c.getElementsByTagName('t')].map(t => t.textContent).join('');
        else if (type === 'str') value = v ?? null;
        else if (type === 'b') value = v === '1';
        else if (v !== undefined) value = Number(v);
        out[i >= 0 ? i : out.length] = value;
      }
      rows.push(Array.from(out, x => (x === undefined ? null : x)));
    }
    sheets[name] = rows;
  }
  return sheets;
}
