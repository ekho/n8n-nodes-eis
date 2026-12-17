const test = require('node:test');
const a = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { zip, uid } = require('./fixtures.cjs');
const { EisExtract } = require('../dist/nodes/EisExtract/EisExtract.node');
const { sha } = require('../dist/src/client');
const { numberOp } = require('../dist/src/soap');
const { extract } = require('../dist/src/extract');
const number = '0173200001426002612';
const xml =
  '<export xmlns:x="urn:test"><x:epFoo id="1"><commonInfo><purchaseNumber><![CDATA[' +
  number +
  ']]></purchaseNumber></commonInfo><a/><a>2</a></x:epFoo></export>';
const fcs = '<export><fcsFoo><purchaseNumber>' + number + '</purchaseNumber></fcsFoo></export>';
function page(item = 0, data = zip(xml, 'XML/doc.xml'), v = 1, index = 1, total = 1) {
  const common = { operation: numberOp, requestId: randomUUID(), contractVersion: v };
  const hash = sha(Array.from({ length: total }, (_, i) => uid(i + 1)).join('\n'));
  const json = {
    ...common,
    kind: 'archive',
    bytes: data.length,
    sha256: sha(data),
    archiveIndex: index,
    ...(v === 2 ? { dsUid: uid(index) } : {}),
  };
  const summary = {
    ...common,
    kind: 'summary',
    status: index === total ? 'complete' : 'partial',
    archiveCount: 1,
    expectedArchiveCount: total,
    error: null,
    continuation: null,
  };
  if (v === 2) {
    summary.manifestSha256 = hash;
    if (index < total)
      summary.continuation = {
        operation: numberOp,
        requestId: common.requestId,
        manifestSha256: hash,
        nextArchiveIndex: index + 1,
      };
  }
  return [
    { json, binary: { data: { id: 'filesystem-v2:fixture' } }, pairedItem: { item }, data },
    { json: summary, pairedItem: { item } },
  ];
}
async function run(input, reads = [], options = {}) {
  const [result] = await new EisExtract().execute.call({
    getNodeParameter: (key, i, def) => options[key] ?? def,
    getNode: () => ({ name: 'Extract' }),
    getInputData: () => input.map((it, item) => ({ ...it, pairedItem: { item } })),
    getInputSourceData: () => ({ previousNode: 'EIS', previousNodeOutput: 0, previousNodeRun: 3 }),
    getWorkflowDataProxy: () => ({
      $: () => ({
        all: (output, run) => {
          a.deepEqual([output, run], [0, 3]);
          return input;
        },
      }),
    }),
    helpers: {
      getBinaryDataBuffer: async (i, key) => {
        reads.push([i, key]);
        return input[i].data;
      },
    },
  });
  return result;
}
test('v1 and resumed v2 preserve exact links, text, namespaces, repeated elements and cursors', async () => {
  const input = [...page(), ...page(1, zip(fcs), 2, 2, 3), ...page(2, zip(xml), 2, 3, 3)];
  const reads = [],
    out = await run(input, reads);
  a.deepEqual(reads, [
    [0, 'data'],
    [2, 'data'],
    [4, 'data'],
  ]);
  a.deepEqual(
    out.map((i) => i.pairedItem.item),
    [0, 1, 2, 3, 4, 5],
  );
  for (const i of [1, 3, 5]) a.deepEqual(out[i].json, input[i].json);
  const doc = out[0].json;
  a.equal(doc.xmlSha256, sha(xml));
  a.equal(doc.documentType, 'epFoo');
  a.equal(doc.purchaseNumber, number);
  a.equal(doc.xml.children[0].name, 'x:epFoo');
  a.deepEqual(doc.xml.children[0].attributes, [{ name: 'id', value: '1' }]);
  a.deepEqual(
    doc.xml.children[0].children.map((c) => c.name),
    ['commonInfo', 'a', 'a'],
  );
  a.equal(out[2].json.documentType, 'fcsFoo');
  a.equal(out[2].json.purchaseNumber, number);
});
test('summary-only results do not read binary', async () => {
  const input = ['empty', 'pending', 'failed'].map((status, i) => {
    const s = page(i, undefined, 2)[1];
    Object.assign(s.json, {
      status,
      archiveCount: 0,
      expectedArchiveCount: i ? null : 0,
      manifestSha256: null,
    });
    if (i === 1)
      s.json.continuation = {
        operation: numberOp,
        requestId: s.json.requestId,
        manifestSha256: null,
        nextArchiveIndex: 1,
      };
    if (i === 2) s.json.error = { code: 'TIMEOUT', retryable: true };
    return s;
  });
  a.deepEqual(await run(input), input);
});
test('reject broken links, summaries, digest, manifest and cursor', async () => {
  for (const change of [
    (p) => p.pop(),
    (p) => p.push(p[1]),
    (p) => p[1].pairedItem.item++,
    (p) => (p[0].json.requestId = randomUUID()),
    (p) => p[0].json.bytes++,
    (p) => (p[0].json.sha256 = sha('bad')),
    (p) => p[1].json.archiveCount++,
    (p) => (p[1].json.manifestSha256 = sha('bad')),
    (p) => delete p[0].binary,
  ]) {
    const p = page(0, undefined, 2);
    change(p);
    await a.rejects(run(p));
  }
  const p = page(0, undefined, 2, 1, 2);
  p[1].json.continuation.nextArchiveIndex++;
  await a.rejects(run(p));
  p[1].json.continuation = null;
  p[1].json.error = { code: 'LIMIT_EXCEEDED', retryable: false };
  a.deepEqual((await run(p))[1].json, p[1].json);
});
test('CRC, paths, XML structure, encoding and limits fail closed', async () => {
  const corrupt = zip(xml);
  corrupt.writeUInt32LE(0, 14);
  corrupt.writeUInt32LE(0, corrupt.readUInt32LE(corrupt.length - 6) + 16);
  for (const data of [
    corrupt,
    zip(xml, '../doc.xml'),
    zip(xml, 'other/a.xml'),
    zip(xml, 'doc.txt'),
    zip('<!DOCTYPE export>' + xml),
    zip(xml.slice(1)),
    zip(xml.replace(number, '123')),
    zip(
      xml.replace('</commonInfo>', '<purchaseNumber>' + number + '</purchaseNumber></commonInfo>'),
    ),
    zip(Buffer.from([255])),
    zip(xml.replace('<a/>', '<x>'.repeat(81) + '</x>'.repeat(81))),
  ]) {
    await a.rejects(run(page(0, data)));
  }
  const [part] = page();
  a.throws(() => extract(part.data, part.json, { bytes: 1, nodes: 100 }), /XML_LIMIT/);
});
test('XML bytes include BOM and original line endings, payload flags are independent', async () => {
  const bytes = Buffer.from('\uFEFF' + xml.replace('2</a>', 'Привет\r\n</a>'));
  for (const includeXml of [false, true])
    for (const includeXmlBase64 of [false, true]) {
      const [{ json }] = await run(page(0, zip(bytes)), [], { includeXml, includeXmlBase64 });
      a.equal(json.xmlBytes, bytes.length);
      a.equal(json.xmlSha256, sha(bytes));
      a.equal('xml' in json, includeXml);
      a.equal('xmlBase64' in json, includeXmlBase64);
      if (includeXmlBase64) a.deepEqual(Buffer.from(json.xmlBase64, 'base64'), bytes);
    }
  await a.rejects(run(page(0, zip('<bad/>')), [], { includeXml: false }));
});
test('two XML files pair to one ZIP and an unrelated attachment is skipped', async () => {
  const files = [zip(xml, 'a.xml'), zip('unrelated', 'note.txt'), zip(fcs, 'XML/b.xml')];
  const local = [],
    central = [];
  let offset = 0;
  for (const file of files) {
    const start = file.readUInt32LE(file.length - 6);
    local.push(file.subarray(0, start));
    const record = file.subarray(start, -22);
    record.writeUInt32LE(offset, 42);
    central.push(record);
    offset += start;
  }
  const end = files[0].subarray(-22);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(offset, 16);
  const out = await run(page(0, Buffer.concat([...local, ...central, end]), 2));
  a.deepEqual(
    out.map((i) => i.pairedItem.item),
    [0, 0, 1],
  );
  a.deepEqual(
    out.map((i) => i.json.fileName),
    ['a.xml', 'XML/b.xml', undefined],
  );
  a.equal(out[2].json.archiveCount, 1);
});
