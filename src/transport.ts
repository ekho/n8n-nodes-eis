import { request } from 'node:https';
import { lookup } from 'node:dns';
import { BlockList } from 'node:net';
import { check, Failure } from './soap';
const host = 'int.zakupki.gov.ru';
const blocked = new BlockList();
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [address, prefix] = range.split('/');
  blocked.addSubnet(address, Number(prefix));
}
export function archivePath(url: string) {
  const m =
    /^https:\/\/int\.zakupki\.gov\.ru(?::443)?(\/dstore\/(?:common|ip)\/download\/[^?#]+(?:\?[^#]*)?)$/.exec(
      url,
    );
  check(m && !/[^\x21-\x7e]|\\/.test(url), 'UNTRUSTED_URL');
  const path = m[1].split('?')[0];
  check(
    !/%(?:25|2e|2f|5c|0[0-9a-f]|1[0-9a-f]|7f)|\/\/|\/\.{1,2}(?:\/|$)/i.test(path),
    'UNTRUSTED_URL',
  );
  return m[1];
}
// A stream may have no Content-Length. Only report the minimum known size.
export class ResponseTooLarge extends Failure {
  constructor(
    readonly minimumBytes: number,
    readonly bytesRead = 0,
  ) {
    super('LIMIT_EXCEEDED');
  }
}
export type Send = (input: {
  token: string;
  xml?: string;
  url?: string;
  limit: number;
  signal: AbortSignal;
}) => Promise<{ body: Buffer; status: number; delay: number }>;
export const send: Send = async ({ token, xml, url, limit, signal }) => {
  const path = url === undefined ? '/eis-integration/services/getDocsIP' : archivePath(url);
  check(Boolean(xml) !== Boolean(url), 'INVALID_REQUEST');
  return await new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: host,
        port: 443,
        path,
        method: xml ? 'POST' : 'GET',
        agent: false,
        signal,
        family: 4,
        rejectUnauthorized: true,
        lookup: (name, _opts, cb) =>
          lookup(name, { family: 4 }, (err, ip) => {
            if (err || blocked.check(ip)) return cb(err ?? new Failure('UNTRUSTED_ADDRESS'), '', 4);
            cb(null, ip, 4);
          }),
        headers: {
          'User-Agent': 'n8n-nodes-eis/0.1',
          'Accept-Encoding': 'identity',
          ...(xml
            ? {
                'Content-Type': 'text/xml; charset=utf-8',
                'Content-Length': Buffer.byteLength(xml),
                SOAPAction: '"http://zakupki.gov.ru/fz44/queue/ws/get-docs-ip"',
              }
            : { individualPerson_token: token }),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const retry = res.headers['retry-after'] ?? '';
        const delay = /^\d+$/.test(retry)
          ? Number(retry) * 1000
          : Math.max(0, Date.parse(retry) - Date.now() || 0);
        if (status !== 200 && !(xml && status >= 500)) {
          resolve({ status, body: Buffer.alloc(0), delay });
          res.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const stop = (error: Failure) => {
          reject(error);
          res.destroy();
        };
        if (!['identity', undefined].includes(res.headers['content-encoding']))
          return stop(new Failure('LIMIT_EXCEEDED'));
        const length = Number(res.headers['content-length']);
        if (length > limit) return stop(new ResponseTooLarge(length));
        res.on('data', (b: Buffer) => {
          size += b.length;
          if (size > limit) return stop(new ResponseTooLarge(size, size));
          chunks.push(b);
        });
        res.on('error', () => reject(new Failure('NETWORK', true)));
        res.on('end', () => resolve({ status, body: Buffer.concat(chunks, size), delay }));
      },
    );
    req.on('error', (e) => {
      if (e instanceof Failure) return reject(e);
      const code = (e as NodeJS.ErrnoException).code ?? '';
      reject(
        /CERT|TLS|SSL|VERIFY|SELF_SIGNED/.test(code)
          ? new Failure('TLS')
          : new Failure('NETWORK', true),
      );
    });
    req.end(xml);
  });
};
