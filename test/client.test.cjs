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

test('byte boundaries require v2 progress and never mask hard, inline or time limits', async () => {
  const p = { ...region, contractVersion: 2, maxZipMiB: 1 };
  const size = zip().length;
  const bytes = (n) => ({ budget: { ...budget(), bytes: n } });
  const hard = { code: 'LIMIT_EXCEEDED', retryable: false };
  for (const [input, n, status] of [
    [region, size, 'partial'],
    [p, size - 1, 'failed'],
    [p, 0, 'failed'],
  ]) {
    const { s } = await run(input, 2, undefined, bytes(n));
    a.equal(s.status, status);
    a.deepEqual(s.error, hard);
    a.equal(s.continuation, null);
  }
  for (const n of [size, size + 1]) {
    const { s } = await run(p, 2, undefined, bytes(n));
    a.equal(s.status, 'partial');
    a.equal(s.error, null);
    a.equal(s.continuation.nextArchiveIndex, 2);
  }
  const oversized = await run(
    p,
    2,
    (x, i) => (i === 4 ? ok(Buffer.alloc(1024 ** 2 + 1)) : undefined),
    bytes(size + 1),
  );
  a.equal(oversized.s.status, 'partial');
  a.deepEqual(oversized.s.error, hard);
  a.equal(oversized.s.continuation, null);
  const ctx = bytes(size);
  ctx.save = async () => {
    ctx.budget.deadline = 0;
  };
  const expired = await run(p, 2, undefined, ctx);
  a.deepEqual(expired.s.error, hard);
  a.equal(expired.s.continuation, null);
  const { Failure } = require('../dist/src/soap');
  let saved = 0;
  const inline = await run(p, 2, undefined, {
    ...bytes(size * 2),
    save: async () => {
      if (saved++) throw new Failure('LIMIT_EXCEEDED');
    },
  });
  a.deepEqual(inline.s.error, hard);
  a.equal(inline.s.continuation, null);
});
test('ready manifest rejects ambiguous identities and empty lists before GET', async () => {
  const part = (id, link) =>
    `<preparedPartInfo><dsUid>${id}</dsUid><url>${link}</url></preparedPartInfo>`;
  const first = part(uid(1), url(1));
  for (const entries of [
    '',
    first + part(uid(2), url(1)),
    first + part(uid(1), url(2)),
    first + part(uid(2), url(1)).replaceAll('preparedPartInfo', 'preparedNotDownloadPartInfo'),
    first + part(uid(1), url(2)).replaceAll('preparedPartInfo', 'preparedNotDownloadPartInfo'),
    part('G'.repeat(32), url(1)),
    part(uid(1).slice(1), url(1)),
  ]) {
    const { s, calls, items } = await run(
      { ...region, contractVersion: 2, pageSize: 1 },
      1,
      ({ xml }, i) =>
        i === 2
          ? ok(
              reply(
                xml,
                1,
                true,
                '<isPreparationCompleted>true</isPreparationCompleted>' + entries,
              ),
            )
          : undefined,
    );
    a.equal(s.status, 'failed');
    a.equal(s.error.code, 'INVALID_MANIFEST');
    a.equal(s.expectedArchiveCount, null);
    a.equal(s.continuation, null);
    a.equal(items.length, 0);
    a.equal(calls.length, 2);
  }
});
const remainingOnly = (xml, n) =>
  reply(xml, n).replaceAll('preparedPartInfo', 'preparedNotDownloadPartInfo');
test('ready undownloaded archives match the initial count for number and region', async () => {
  for (const contractVersion of [1, 2]) {
    const { s, items } = await run({ ...base, contractVersion, pageSize: 1 }, 1, ({ xml }, i) =>
      i === 2 ? ok(remainingOnly(xml, 1)) : undefined,
    );
    a.equal(s.status, 'complete');
    a.equal(s.expectedArchiveCount, 1);
    a.equal(items[0].dsUid, contractVersion === 2 ? uid(1) : undefined);
  }
  const first = await run({ ...region, contractVersion: 2, pageSize: 1 }, 2, ({ xml }, i) =>
    i === 2 ? ok(remainingOnly(xml, 2)) : undefined,
  );
  a.equal(first.s.status, 'partial');
  a.equal(first.s.expectedArchiveCount, 2);
  a.equal(first.items[0].dsUid, uid(1));
  a.equal(first.s.manifestSha256, sha(uid(1) + '\n' + uid(2)));
  const resume = { ...base, operation: resumeOp, continuation: first.s.continuation };
  const last = await run(resume, 2, ({ xml }, i) =>
    i === 1
      ? ok(
          reply(xml, 2).replace(/<preparedPartInfo>.*?<\/preparedPartInfo>/, (part) =>
            part.replaceAll('preparedPartInfo', 'preparedNotDownloadPartInfo'),
          ),
        )
      : undefined,
  );
  a.equal(last.s.status, 'complete');
  a.equal(last.items[0].dsUid, uid(2));
  a.equal(last.items[0].archiveIndex, 2);
  const changed = await run(resume, 1, ({ xml }) => ok(remainingOnly(xml, 1)));
  a.equal(changed.s.error.code, 'MANIFEST_CHANGED');
  a.equal(changed.calls.length, 1);
});
test('undownloaded subset needs independent evidence of completeness', async () => {
  const p = { ...region, contractVersion: 2 };
  const short = await run(p, 2, ({ xml }, i) => (i === 2 ? ok(remainingOnly(xml, 1)) : undefined));
  a.equal(short.s.error.code, 'MANIFEST_MISMATCH');
  a.equal(short.calls.length, 2);
  const pending = await run(p, 2, ({ xml }, i) => (i === 2 ? ok(reply(xml, 2, false)) : undefined));
  const resumed = await run(
    { ...base, operation: resumeOp, continuation: pending.s.continuation },
    1,
    ({ xml }) => ok(remainingOnly(xml, 1)),
  );
  a.equal(resumed.s.status, 'failed');
  a.equal(resumed.s.error.code, 'INVALID_MANIFEST');
  a.equal(resumed.s.continuation, null);
  a.equal(resumed.calls.length, 1);
});

test('identical overlap is one archive and outstanding URLs must be trusted', async () => {
  const overlap = await run(base, 1, ({ xml }, i) =>
    i === 2
      ? ok(
          reply(xml).replace(
            /<preparedPartInfo>.*?<\/preparedPartInfo>/,
            (part) => part + part.replaceAll('preparedPartInfo', 'preparedNotDownloadPartInfo'),
          ),
        )
      : undefined,
  );
  a.equal(overlap.s.status, 'complete');
  a.equal(overlap.items.length, 1);
  const unsafe = await run(base, 1, ({ xml }, i) =>
    i === 2 ? ok(remainingOnly(xml, 1).replace(url(1), 'https://example.org/')) : undefined,
  );
  a.equal(unsafe.s.error.code, 'UNTRUSTED_URL');
  a.equal(unsafe.calls.length, 2);
});
