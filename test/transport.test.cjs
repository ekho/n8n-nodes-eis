const test = require('node:test'),
  a = require('node:assert/strict'),
  https = require('node:https'),
  dns = require('node:dns');
const { PassThrough } = require('node:stream');
const { send } = require('../dist/src/transport');
const { url } = require('./fixtures.cjs');
const token = require('node:crypto').randomUUID();
const input = { url: url(1), token, limit: 8, signal: new AbortController().signal };
function stub(t, callback) {
  t.mock.method(https, 'request', (opts, onResponse) => {
    const req = new PassThrough();
    req.end = () => queueMicrotask(() => callback(opts, onResponse, req));
    return req;
  });
}
test('redirect never followed and token sent only to allowed download path', async (t) => {
  let requests = 0;
  stub(t, (opts, cb) => {
    requests++;
    a.equal(opts.hostname, 'int.zakupki.gov.ru');
    a.equal(opts.rejectUnauthorized, true);
    a.equal(opts.headers.individualPerson_token, token);
    cb(
      Object.assign(new PassThrough(), {
        statusCode: 302,
        headers: { location: 'https://example.invalid' },
      }),
    );
  });
  a.equal((await send(input)).status, 302);
  await a.rejects(send({ ...input, url: 'https://example.invalid/' }), /UNTRUSTED_URL/);
  a.equal(requests, 1);
});
test('stream cut off without Content-Length, SOAP headers do not include token', async (t) => {
  stub(t, (opts, cb) => {
    a.equal(opts.headers.individualPerson_token, undefined);
    a.equal(opts.headers.SOAPAction, '"http://zakupki.gov.ru/fz44/queue/ws/get-docs-ip"');
    const res = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
    cb(res);
    res.write(Buffer.alloc(6));
    res.end(Buffer.alloc(4));
  });
  await a.rejects(send({ ...input, url: undefined, xml: '<xml/>' }), /LIMIT_EXCEEDED/);
});
test('private DNS rejected at connection and no certificate fallback', async (t) => {
  let ip = '127.0.0.1';
  t.mock.method(dns, 'lookup', (_host, _opts, cb) => cb(null, ip, 4));
  stub(t, (opts, cb, req) =>
    opts.lookup(opts.hostname, {}, (err) =>
      req.emit('error', err ?? Object.assign(Error(token), { code: 'CERT_HAS_EXPIRED' })),
    ),
  );
  for (ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '192.168.10.1'])
    await a.rejects(send(input), /UNTRUSTED_ADDRESS/);
  ip = '8.8.8.8';
  await a.rejects(send(input), /TLS/);
});

test('ZIP streaming: short remaining budget versus a known oversized file', async (t) => {
  const { collect, budget, MiB } = require('../dist/src/client');
  const { reply, zip } = require('./fixtures.cjs');
  const { regionOp, resumeOp } = require('../dist/src/soap');
  const data = zip();
  let length;
  stub(t, (opts, cb) => {
    const headers = length === undefined ? {} : { 'content-length': String(length) };
    const res = Object.assign(new PassThrough(), { statusCode: 200, headers });
    cb(res);
    res.write(data.subarray(0, 8));
    res.end(data.subarray(8));
  });
  const start = {
    operation: regionOp,
    orgRegion: '63',
    exactDate: '2026-12-10+04:00',
    documentType44: 'sample',
    subsystemType: 'PRIZ',
    contractVersion: 2,
    maxZipMiB: 1,
    outputFormat: 'zip',
  };
  const call = (p, bytes, remaining = { ...budget(), bytes }) =>
    collect(p, {
      token,
      budget: remaining,
      save: async () => {},
      send: async (x) => (x.xml ? { status: 200, body: Buffer.from(reply(x.xml, 2)) } : send(x)),
    });
  for (length of [undefined, data.length]) {
    const shared = { ...budget(), bytes: data.length + 7 };
    const page = await call(start, shared.bytes, shared);
    a.equal(shared.bytes, length === undefined ? 0 : 7);
    a.equal(page.error, null);
    a.equal(page.continuation.nextArchiveIndex, 2);
    const last = await call(
      { ...start, operation: resumeOp, continuation: page.continuation },
      data.length,
    );
    a.equal(last.status, 'complete');
  }
  length = MiB + 1;
  const bad = await call(start, 8);
  a.deepEqual(bad.error, { code: 'LIMIT_EXCEEDED', retryable: false });
  a.equal(bad.continuation, null);
});
