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
