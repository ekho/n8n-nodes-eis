// Compare managed-descriptor retention across synthetic sizes, in fresh processes.
const { randomBytes, randomUUID } = require('node:crypto');
const { zip, reply } = require('./fixtures.cjs');
const { Eis } = require('../dist/nodes/Eis/Eis.node');
const { regionOp } = require('../dist/src/soap');
const transport = require('../dist/src/transport');
const count = Number(process.argv[2] || 100);
const inline = process.argv.includes('--inline');
const archive = zip(randomBytes(256 * 1024));
const p = {
  operation: regionOp,
  orgRegion: '63',
  exactDate: '2026-12-10+04:00',
  documentType44: 'example',
};
let peak = 0,
  heap = 0,
  processed = 0;
transport.send = async ({ xml }) => ({
  status: 200,
  body: xml ? Buffer.from(reply(xml, count)) : Buffer.from(archive),
});
new Eis().execute
  .call({
    getInputData: () => [{}],
    getNode: () => ({ name: 'EIS' }),
    getCredentials: async () => ({ token: randomUUID() }),
    getExecutionCancelSignal: () => undefined,
    getNodeParameter: (k, i, d) => p[k] ?? d,
    helpers: {
      prepareBinaryData: async (data) => {
        const { rss, heapUsed } = process.memoryUsage();
        peak = Math.max(peak, rss);
        heap = Math.max(heap, heapUsed);
        processed += data.length;
        return inline ? { data: data.toString('base64') } : { data: 'database', id: randomUUID() };
      },
    },
  })
  .then(([items]) => {
    const { status, archiveCount, error } = items.at(-1).json;
    console.log({
      count,
      inline,
      processed,
      peak,
      heap,
      resultBytes: Buffer.byteLength(JSON.stringify(items)),
      status,
      archiveCount,
      error,
    });
    require('node:assert/strict').equal(status, inline ? 'partial' : 'complete');
  });
