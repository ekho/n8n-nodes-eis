const fs = require('node:fs'),
  a = require('node:assert/strict');
function page(name, index, status) {
  const text = fs.readFileSync(name + '.log', 'utf8');
  a.ok(text.startsWith('200 '));
  const [archive, summary] = JSON.parse(text.slice(4));
  const { zip, binaryMode, ...metadata } = archive;
  const bytes = Buffer.from(zip, 'base64');
  a.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'), metadata.sha256);
  a.equal(summary.status, status);
  a.equal(summary.requestId, metadata.requestId);
  a.equal(summary.archiveCount, 1);
  a.equal(summary.expectedArchiveCount, 2);
  a.equal(metadata.archiveIndex, index);
  a.equal(summary.contractVersion, 2);
  a.equal(binaryMode, 'database');
  console.log(name, 'getBinaryDataBuffer', binaryMode, bytes.length, status);
  return { summary, bytes, metadata };
}
const first = page('first', 1, 'partial'),
  last = page('response', 2, 'complete');
a.deepEqual(last, page('replay', 2, 'complete'));
a.equal(first.summary.requestId, last.summary.requestId);
a.equal(first.summary.manifestSha256, last.summary.manifestSha256);
a.equal(first.summary.continuation.nextArchiveIndex, 2);
a.equal(last.summary.continuation, null);
a.match(fs.readFileSync('history.log', 'utf8'), /manifestSha256/);
async function loader() {
  const { consumeV2 } = require(process.env.EIS_LOADER + '/consume-v2.cjs');
  const job = { params: { region: '63', date: '2026-12-10+04:00', type: 'epNotificationEF2020' } };
  for (const { metadata, summary, bytes } of [first, last]) {
    const items = [
      { json: metadata, pairedItem: { item: 0 }, binary: { data: {} } },
      { json: summary, pairedItem: { item: 0 } },
    ];
    const result = await consumeV2(job, items, async () => bytes);
    a.equal(result.status, summary.status, result.error);
    a.deepEqual(result.parts[0].numbers, ['0173200001426002612']);
    Object.assign(job, {
      previous: result.parts,
      expected: result.expected,
      continuation: result.continuation,
    });
  }
  console.log('Loader consumeV2: CRC, XML and manifest accepted');
}
if (process.env.EIS_LOADER)
  loader().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
