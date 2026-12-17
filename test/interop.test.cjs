const test = require('node:test');
const a = require('node:assert/strict');
const { reply, zip } = require('./fixtures.cjs');
const transport = require('../dist/src/transport');
const { Eis } = require('../dist/nodes/Eis/Eis.node');
const { regionOp, resumeOp } = require('../dist/src/soap');
test(
  'optional loader: middle gap, replay, different bytes, two paired inputs and full manifest',
  { skip: !process.env.EIS_LOADER },
  async (t) => {
    const { consumeV2 } = require(process.env.EIS_LOADER + '/consume-v2.cjs');
    const { verifyPrefix } = require(process.env.EIS_LOADER + '/manifest.cjs');
    const params = { region: '63', date: '2026-12-10+04:00', type: 'epNotificationEF2020' };
    const start = {
      operation: regionOp,
      contractVersion: 2,
      pageSize: 1,
      orgRegion: params.region,
      exactDate: params.date,
      documentType44: params.type,
    };
    let changed = false;
    t.mock.method(transport, 'send', async (x) => ({
      status: 200,
      body: x.xml
        ? Buffer.from(reply(x.xml, 3))
        : zip(
            '<export><epNotificationEF2020><commonInfo><purchaseNumber>' +
              (changed ? '0173200001426002611' : '0173200001426002612') +
              '</purchaseNumber></commonInfo></epNotificationEF2020></export>',
          ),
    }));
    async function page(job, index = 1) {
      const inputs = [start, start];
      if (job.continuation)
        inputs[index] = { operation: resumeOp, continuation: job.continuation, pageSize: 1 };
      const [items] = await new Eis().execute.call({
        getInputData: () => inputs,
        getExecutionCancelSignal: () => undefined,
        getNode: () => ({ name: 'EIS' }),
        getCredentials: async () => ({ token: require('node:crypto').randomUUID() }),
        getNodeParameter: (k, i, d) => inputs[i][k] ?? d,
        helpers: { prepareBinaryData: async (data) => ({ data: data.toString('base64') }) },
      });
      return consumeV2(
        job,
        items,
        async (i) => Buffer.from(items[i].binary.data.data, 'base64'),
        index,
      );
    }
    const first = await page({ params });
    a.equal(first.status, 'partial');
    a.deepEqual(first.parts[0].numbers, ['0173200001426002612']);
    const job = { params, continuation: first.continuation, expected: 3, previous: first.parts };
    const middle = await page(job, 0);
    a.equal(middle.status, 'partial');
    a.deepEqual((await page(job)).parts, middle.parts);
    const gap = await page({ ...job, continuation: middle.continuation });
    a.equal(gap.error, 'invalid_contract');
    const last = await page({
      ...job,
      previous: first.parts.concat(middle.parts),
      continuation: middle.continuation,
    });
    a.equal(last.status, 'complete');
    changed = true;
    const conflict = await page(job);
    const meta = {
      requestId: first.request,
      manifestSha256: first.digest,
      expectedArchiveCount: 3,
    };
    const records = [first, middle, conflict, last].map(({ parts: [p] }) => ({
      ...meta,
      archiveIndex: p.index,
      dsUid: p.dsUid,
      sha256: p.sha,
    }));
    a.throws(() => verifyPrefix(records, meta, null));
  },
);

test(
  'v2 byte budget: commit a prefix, resume once and reject an oversized ZIP',
  { skip: !process.env.EIS_LOADER },
  async () => {
    const { consumeV2 } = require(process.env.EIS_LOADER + '/consume-v2.cjs');
    const { budget, collect, MiB } = require('../dist/src/client');
    const { url } = require('./fixtures.cjs');
    const params = { region: '63', date: '2026-12-10+04:00', type: 'epNotificationEF2020' };
    const start = {
      operation: regionOp,
      contractVersion: 2,
      pageSize: 10,
      outputFormat: 'zip',
      subsystemType: 'PRIZ',
      orgRegion: params.region,
      exactDate: params.date,
      documentType44: params.type,
      maxZipMiB: 1,
    };
    const archives = ['0173200001426002612', '0173200001426002613'].map((n) =>
      zip(
        '<export><epNotificationEF2020><commonInfo><purchaseNumber>' +
          n +
          '</purchaseNumber></commonInfo></epNotificationEF2020></export>',
      ),
    );
    async function call(job, bytes, second = archives[1]) {
      const items = [],
        gets = [];
      const pairedItem = { item: 0 };
      const summary = await collect(
        job.continuation
          ? { ...start, operation: resumeOp, continuation: job.continuation }
          : start,
        {
          token: require('node:crypto').randomUUID(),
          budget: { ...budget(), bytes },
          send: async (x) => {
            if (x.xml)
              return {
                status: 200,
                body: Buffer.from(
                  job.continuation
                    ? reply(x.xml, 2)
                    : reply(x.xml, 2).replaceAll('preparedPartInfo', 'preparedNotDownloadPartInfo'),
                ),
              };
            gets.push(x.url);
            return { status: 200, body: x.url === url(1) ? archives[0] : second };
          },
          save: async (data, json) => items.push({ json, pairedItem, binary: { data } }),
        },
      );
      items.push({ json: summary, pairedItem });
      const result = await consumeV2(job, items, async (i) => items[i].binary.data);
      return { summary, result, gets };
    }
    for (const remainder of [0, archives[1].length - 1]) {
      const first = await call({ params }, archives[0].length + remainder);
      a.equal(first.summary.error, null);
      a.equal(first.result.status, 'partial');
      a.equal(first.result.expected, 2);
      a.equal(first.result.continuation.nextArchiveIndex, 2);
      a.deepEqual(
        first.result.parts.map((p) => p.index),
        [1],
      );
      a.deepEqual(first.gets, remainder ? [url(1), url(2)] : [url(1)]);
      const job = {
        params,
        expected: 2,
        previous: first.result.parts,
        continuation: first.result.continuation,
      };
      const last = await call(job, archives[1].length);
      a.equal(last.result.status, 'complete');
      a.equal(last.result.request, first.result.request);
      a.equal(last.result.digest, first.result.digest);
      a.equal(last.result.continuation, null);
      a.deepEqual(last.gets, [url(2)]);
      const parts = job.previous.concat(last.result.parts);
      a.deepEqual(
        parts.map((p) => p.index),
        [1, 2],
      );
      a.equal(new Set(parts.map((p) => p.dsUid)).size, 2);
      a.deepEqual(
        parts.flatMap((p) => p.numbers),
        ['0173200001426002612', '0173200001426002613'],
      );
      const bad = await call(job, 2 * MiB, Buffer.alloc(MiB + 1));
      a.equal(bad.summary.status, 'failed');
      a.equal(bad.summary.continuation, null);
      a.deepEqual(bad.summary.error, { code: 'LIMIT_EXCEEDED', retryable: false });
      a.equal(bad.result.error, 'source_error');
      a.equal(bad.result.retryable, false);
    }
  },
);
