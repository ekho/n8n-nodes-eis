const { test } = require('node:test'),
  a = require('node:assert/strict');
const { Eis } = require('../dist/nodes/Eis/Eis.node');
const { EisApi } = require('../dist/credentials/EisApi.credentials');
const { reply, zip } = require('./fixtures.cjs');
const transport = require('../dist/src/transport');
const { numberOp, regionOp, resumeOp } = require('../dist/src/soap');
const token = require('node:crypto').randomUUID();
async function execute(inputs) {
  const [out] = await new Eis().execute.call({
    getInputData: () => inputs,
    getExecutionCancelSignal: () => undefined,
    getNode: () => ({ name: 'EIS' }),
    getCredentials: async () => ({ token }),
    getNodeParameter: (k, i, d) => inputs[i][k] ?? d,
    helpers: {
      prepareBinaryData: async (data, fileName, mimeType) => ({
        fileName,
        mimeType,
        data: data.toString('base64'),
      }),
    },
  });
  return out;
}
test('actual node adapter: two items, replay with reversed input indices, original binary', async (t) => {
  const node = new Eis().description;
  a.equal(node.credentials[0].name, new EisApi().name);
  a.equal(new EisApi().properties[0].typeOptions.password, true);
  t.mock.method(transport, 'send', async (x) => ({
    status: 200,
    body: x.xml ? Buffer.from(reply(x.xml, 2)) : zip(),
  }));
  const p = {
    operation: numberOp,
    reestrNumber: '0173200001426002612',
    contractVersion: 2,
    pageSize: 1,
  };
  const items = await execute([
    p,
    {
      ...p,
      operation: regionOp,
      orgRegion: '05',
      exactDate: '2026-01-01+03:00',
      documentType44: 'other',
    },
  ]);
  a.deepEqual(
    items.map((i) => i.pairedItem.item),
    [0, 0, 1, 1],
  );
  a.deepEqual(
    items.map((i) => i.json.kind),
    ['archive', 'summary', 'archive', 'summary'],
  );
  const last = await execute(
    [items[3], items[1]].map((i) => ({ operation: resumeOp, continuation: i.json.continuation })),
  );
  a.deepEqual(
    last.map((i) => i.pairedItem.item),
    [0, 0, 1, 1],
  );
  for (const [index, source] of [
    [0, 3],
    [2, 1],
  ]) {
    a.equal(last[index].json.requestId, items[source].json.requestId);
    a.equal(last[index].json.operation, items[source].json.operation);
    a.equal(last[index].json.archiveIndex, 2);
    a.equal(last[index + 1].json.status, 'complete');
    a.deepEqual(Buffer.from(last[index].binary.data.data, 'base64'), zip());
  }
  a.ok(!JSON.stringify(last).includes(token));
});
test('paired v1 empty + success + failed without leaking transport exception', async (t) => {
  t.mock.method(transport, 'send', async (x) => {
    if (x.xml?.includes('1111111111111111111')) throw Error(token);
    return {
      status: 200,
      body: x.xml
        ? Buffer.from(reply(x.xml, x.xml.includes('2222222222222222222') ? 0 : 1))
        : zip(),
    };
  });
  const out = await execute(
    ['2', '0', '1'].map((s) => ({ operation: numberOp, reestrNumber: s.repeat(19) })),
  );
  a.deepEqual(
    out.map((i) => i.json.status ?? i.json.kind),
    ['empty', 'archive', 'complete', 'failed'],
  );
  a.deepEqual(
    out.map((i) => i.pairedItem.item),
    [0, 1, 1, 2],
  );
  a.ok(!JSON.stringify(out).includes(token));
});
