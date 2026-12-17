const test = require('node:test'),
  a = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { zip, reply, uid, url, wrap } = require('./fixtures.cjs');
const { collect, budget, sha } = require('../dist/src/client');
const { archivePath } = require('../dist/src/transport');
const { verifyZip } = require('../dist/src/zip');
const { selection, numberOp, regionOp, resumeOp, cursor } = require('../dist/src/soap');
const token = randomUUID(),
  number = '0173200001426002612';
const base = {
  operation: numberOp,
  reestrNumber: number,
  outputFormat: 'zip',
  subsystemType: 'PRIZ',
  waitSeconds: 0,
};
const region = {
  ...base,
  operation: regionOp,
  orgRegion: '63',
  exactDate: '2026-12-10+04:00',
  documentType44: 'epNotificationEF2020',
};
const ok = (s, status = 200) => ({ status, body: Buffer.from(s), delay: 0 });
async function run(p = base, n = 1, fn = () => {}, opts = {}) {
  const calls = [],
    items = [];
  const s = await collect(p, {
    token,
    budget: budget(),
    save: async (data, m) => {
      items.push(m);
    },
    send: async (x) => {
      calls.push(x);
      return fn(x, calls.length) ?? ok(x.xml ? reply(x.xml, n) : zip());
    },
    ...opts,
  });
  a.ok(
    !JSON.stringify([s, items]).includes(token) &&
      !JSON.stringify([s, items]).includes('signed-marker'),
  );
  return { s, calls, items };
}
test('number, UUID correlation, original ZIP, explicit v1 summary', async () => {
  const { s, calls, items } = await run();
  a.equal(s.status, 'complete');
  a.equal(s.contractVersion, 1);
  a.equal(s.continuation, null);
  a.equal(items[0].sha256, sha(zip()));
  a.equal(items[0].bytes, zip().length);
  a.ok(calls[0].xml.includes('<reestrNumber>' + number + '</reestrNumber>'));
  a.ok(calls[0].xml.includes('<individualPerson_token>' + token + '</individualPerson_token>'));
  a.ok(calls[1].xml.includes('<docRequestUid>' + s.requestId + '</docRequestUid>'));
  a.ok(!calls[1].xml.includes('<id>' + s.requestId + '</id>'));
  a.throws(() => selection(numberOp, { ...base, reestrNumber: Number(number) }));
});
test('regions, offset, free type, escaping and validation', async () => {
  for (const [orgRegion, exactDate, documentType44] of [
    ['05', '2024-02-29+03:00', 'epNotificationEZK2020'],
    ['75', '2026-01-01+09:00', 'A&B<C'],
    ['63', '2026-12-10+04:00', 'epNotificationEOK2020'],
  ]) {
    const { calls } = await run({ ...region, orgRegion, exactDate, documentType44 });
    a.ok(calls[0].xml.includes('<orgRegion>' + orgRegion + '</orgRegion>'));
    a.ok(calls[0].xml.includes(exactDate));
    if (orgRegion === '75') a.ok(calls[0].xml.includes('A&amp;B&lt;C'));
  }
  for (const exactDate of ['2026-02-29+03:00', '2026-02-01', '2026-12-01+14:59'])
    a.throws(() => selection(regionOp, { ...region, exactDate }));
});
for (const n of [2, 11, 1000])
  test('all ' + n + ' region archives', async () => {
    const { s, items } = await run(region, n);
    a.equal(s.archiveCount, n);
    a.equal(s.status, 'complete');
    a.equal(items.at(-1).archiveIndex, n);
  });
test('duplicate URLs, explicit noData and contradictory data', async () => {
  const link = '<archiveUrl>' + url(1) + '</archiveUrl>';
  const r = await run(region, 1, ({ xml }, i) =>
    i === 1 ? ok(reply(xml, 1, true, link + link)) : undefined,
  );
  a.equal(r.items.length, 1);
  a.equal((await run(region, 0)).s.status, 'empty');
  for (const v of [
    '',
    link + '<noData>true</noData>',
    '<noData>false</noData>',
    '<archiveUrl>http://localhost</archiveUrl>',
  ]) {
    a.equal((await run(region, 1, ({ xml }) => ok(reply(xml, 1, true, v)))).s.status, 'failed');
  }
});
test('faults, invalid XML, XXE, application, redirect, 429, 5xx and timeouts', async () => {
  for (const [fn, code] of [
    [() => ok(wrap('<s:Fault>' + token + '</s:Fault>'), 500), 'SOAP_FAULT'],
    [() => ok('<malformed>'), 'INVALID_XML'],
    [() => ok('<!DOCTYPE a SYSTEM "file:///unused"><a/>'), 'UNSAFE_XML'],
    [
      ({ xml }) =>
        ok(
          reply(
            xml,
            1,
            true,
            '<errorInfo><code>13</code><message>' + token + '</message></errorInfo>',
          ),
        ),
      'EIS_13',
    ],
    [() => ok('', 302), 'REDIRECT'],
    [() => ok('', 429), 'HTTP_429'],
    [() => ok('', 503), 'HTTP_503'],
    [
      () => {
        throw Error(token);
      },
      'NETWORK',
    ],
    [
      ({ signal }) =>
        new Promise((_, reject) => {
          const t = setTimeout(reject, 2000);
          signal.addEventListener('abort', () => {
            clearTimeout(t);
            reject(Error(token));
          });
        }),
      'TIMEOUT',
    ],
  ]) {
    const { s, calls } = await run({ ...base, timeout: 1 }, 1, fn);
    a.equal(s.error.code, code);
    a.equal(calls.length, 1);
    a.equal(s.status, 'failed');
  }
});
test('URL and cursor policies', () => {
  a.equal(
    archivePath(url(1).replace('/ip/', '/common/')),
    '/dstore/common/download/1?ticket=signed-marker',
  );
  for (const u of [
    'http://localhost',
    url(1).replace('.ru/', '.ru:444/'),
    url(1).replace('int.', 'a@int.'),
    url('../a'),
    url('%252e'),
    url('a#x'),
    url('a\\b'),
    url(1).replace('ip/', 'other/'),
  ])
    a.throws(() => archivePath(u));
  a.throws(() =>
    cursor({
      requestId: randomUUID(),
      operation: numberOp,
      nextArchiveIndex: 2,
      manifestSha256: null,
    }),
  );
});
test('ZIP damage, traversal, expansion and response limits', async () => {
  const broken = zip();
  broken[40] ^= 1;
  for (const z of [broken, zip().subarray(0, 30), zip('a', '../escape'), zip('x'.repeat(500000))])
    a.throws(() => verifyZip(z));
  const { s } = await run({ ...base, maxZipMiB: 1 }, 1, (x) =>
    !x.xml ? ok(Buffer.alloc(1024 ** 2 + 1)) : undefined,
  );
  a.equal(s.error.code, 'LIMIT_EXCEEDED');
});
test('six pending polls, resume, replay, manifest change and final page', async () => {
  let p = { ...region, contractVersion: 2, pageSize: 1 },
    id;
  for (let i = 0; i < 6; i++) {
    const { s } = await run(p, 3, ({ xml }) => ok(reply(xml, 3, false)));
    id ??= s.requestId;
    a.equal(s.status, 'pending');
    a.equal(s.error, null);
    a.equal(s.requestId, id);
    p = {
      waitSeconds: 0,
      operation: resumeOp,
      continuation: s.continuation,
      pageSize: 1,
      outputFormat: 'zip',
    };
  }
  const first = await run(p, 3);
  a.equal(first.s.manifestSha256, sha([1, 2, 3].map(uid).join('\n')));
  a.equal(first.items[0].dsUid, uid(1));
  a.equal(first.s.status, 'partial');
  p.continuation = JSON.stringify(first.s.continuation);
  const changed = await run(p, 2);
  a.equal(changed.s.error.code, 'MANIFEST_CHANGED');
  a.equal(changed.calls.length, 1);
  const second = await run(p, 3);
  a.deepEqual(second.items, (await run(p, 3)).items);
  const last = await run({ ...p, continuation: second.s.continuation }, 3);
  a.equal(last.s.status, 'complete');
  a.equal(last.s.archiveCount, 1);
  a.equal(last.s.expectedArchiveCount, 3);
  a.equal(last.items[0].archiveIndex, 3);
  a.equal(last.s.requestId, id);
  a.equal(last.s.operation, regionOp);
});
test('partial on a failed second GET and retry after 429', async () => {
  const { s } = await run(region, 2, (x, i) => (i === 4 ? ok('bad') : undefined));
  a.equal(s.status, 'partial');
  a.equal(s.archiveCount, 1);
  a.equal(s.error.code, 'INVALID_ZIP');
  a.equal(
    (await run(region, 1, (x, i) => (i === 3 ? ok('', 429) : undefined))).s.status,
    'complete',
  );
});
