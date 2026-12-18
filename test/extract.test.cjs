const test = require('node:test');
const a = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { zip, uid } = require('./fixtures.cjs');
const { EisExtract } = require('../dist/nodes/EisExtract/EisExtract.node');
const { sha } = require('../dist/src/client');
const { numberOp, regionOp } = require('../dist/src/soap');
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
    zip(xml.replace('<x:epFoo', 'bad<x:epFoo')),
    zip(xml.replace('</export>', '<other/></export>')),
    zip(xml.replace('<a/>', '<commonInfo/>')),
    zip(xml.replace('</purchaseNumber>', '<child/></purchaseNumber>')),
    zip(fcs.replace('<purchaseNumber>', '<purchaseNumber/><purchaseNumber>')),
    zip(fcs.replace(number, '123')),
    zip(xml.replace(number, '123')),
    zip(
      xml.replace('</commonInfo>', '<purchaseNumber>' + number + '</purchaseNumber></commonInfo>'),
    ),
    zip(Buffer.from([255])),
    zip(xml.replace('<a/>', '<x>'.repeat(81) + '</x>'.repeat(81))),
  ]) {
    await a.rejects(run(page(0, data)));
    await a.rejects(run(page(0, data), [], { includeXml: false }));
  }
  const [part] = page();
  const budget = { bytes: Buffer.byteLength(xml), nodes: 100 };
  const flags = { includeXml: false, includeXmlBase64: false };
  extract(part.data, part.json, budget, flags);
  a.throws(() => extract(part.data, part.json, budget, flags), /XML_LIMIT/);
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
  const data = combine([zip(xml, 'a.xml'), zip('unrelated', 'note.txt'), zip(fcs, 'XML/b.xml')]);
  const out = await run(page(0, data, 2));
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

function combine(files) {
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
  return Buffer.concat([...local, ...central, end]);
}

test('metadata from 209 notifications across three v2 archives exceeds the shared tree budget', async () => {
  const body = xml
    .replace('epFoo', 'epNotificationEF2020')
    .replace('/x:epFoo', '/x:epNotificationEF2020')
    .replace('<a/>', Array.from({ length: 510 }, (_, i) => '<a i="' + i + '">x</a>').join(''));
  const archives = [70, 70, 69].map((count) =>
    combine(Array.from({ length: count }, (_, i) => zip(body, i + '.xml'))),
  );
  const summary = page(0, archives[2], 2, 3, 3)[1];
  Object.assign(summary.json, { operation: regionOp, archiveCount: 3 });
  const input = archives.map((data, i) => {
    const part = page(0, data, 2, i + 1, 3)[0];
    Object.assign(part.json, { operation: regionOp, requestId: summary.json.requestId });
    return part;
  });
  input.push(summary);
  const out = await run(input, [], { includeXml: false, includeXmlBase64: false });
  a.deepEqual(out.pop(), { json: summary.json, pairedItem: { item: 3 } });
  a.equal(out.length, 209);
  for (const [i, { json, pairedItem }] of out.entries()) {
    a.equal(pairedItem.item, Math.floor(i / 70));
    a.equal(json.purchaseNumber, number);
    a.equal(json.documentType, 'epNotificationEF2020');
    a.equal(json.xmlSha256, sha(body));
    a.equal('xml' in json || 'xmlBase64' in json, false);
  }
  await a.rejects(run(input), /XML_LIMIT/);
  await a.rejects(
    run(page(0, combine(Array.from({ length: 209 }, (_, i) => zip(body, i + '.xml')))), [], {
      includeXml: false,
    }),
    /XML_LIMIT/,
  );
});

test('metadata ignores nested decoys and joins text and CDATA in the direct number', async () => {
  for (const source of [fcs, xml]) {
    const data = zip(
      source.replace(
        /<purchaseNumber>.*?<\/purchaseNumber>/,
        '<other><purchaseNumber>bad</purchaseNumber></other><purchaseNumber>' +
          number.slice(0, 5) +
          '<![CDATA[' +
          number.slice(5) +
          ']]></purchaseNumber>',
      ),
    );
    const [{ json }] = await run(page(0, data), [], { includeXml: false });
    a.equal(json.purchaseNumber, number);
  }
});

test('fcsPurchaseApproval requires its direct purchase/purchaseNumber in both modes', async () => {
  const field = `<x:purchaseNumber>${number}</x:purchaseNumber>`;
  const purchase = `<x:purchase>${field}</x:purchase>`;
  const approval = (body) =>
    `<export xmlns:x="urn:test"><x:fcsPurchaseApproval>${body}</x:fcsPurchaseApproval></export>`;
  for (const includeXml of [true, false]) {
    const data = zip(approval(`<other>${purchase}</other>${purchase}`));
    const [{ json }] = await run(page(0, data), [], { includeXml });
    a.equal(json.documentType, 'fcsPurchaseApproval');
    a.equal(json.purchaseNumber, number);
    a.equal('xml' in json, includeXml);

    for (const source of [
      approval(field),
      approval(`<commonInfo>${field}</commonInfo>`),
      approval(`<other>${purchase}</other>`),
      approval(`<purchase><other>${field}</other></purchase>`),
      approval(`<purchase/><other>${field}</other>`),
      approval(`<purchase/>${purchase}`),
      approval(`<purchase>${field}${field}</purchase>`),
      approval(purchase.replace(number, '123')),
      approval(purchase).replaceAll('fcsPurchaseApproval', 'fcsFoo'),
    ]) {
      const [part] = page(0, zip(source));
      a.throws(
        () => extract(part.data, part.json, { bytes: 4096, nodes: 100 }, { includeXml }),
        /INVALID_DOCUMENT/,
      );
    }
  }
});
