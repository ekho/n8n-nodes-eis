import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import {
  check,
  cursor,
  envelope,
  Failure,
  numberOp,
  parse,
  resumeOp,
  selection,
  type Cursor,
} from './soap';
import { archivePath, ResponseTooLarge, send, type Send } from './transport';
import { verifyZip } from './zip';

export const MiB = 1024 ** 2;
export const sha = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
export function budget() {
  return { deadline: Date.now() + 300000, bytes: 256 * MiB, inline: 0 };
}
type Context = {
  token: string;
  signal?: AbortSignal;
  budget: ReturnType<typeof budget>;
  send?: Send;
  save: (data: Buffer, metadata: Record<string, string | number>) => Promise<void>;
};
function option(v: unknown, def: number, max: number, min = 1) {
  const n = v ?? def;
  check(typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max, 'INVALID_OPTION');
  return n;
}
export async function collect(p: Record<string, unknown>, ctx: Context) {
  const resume = p.operation === resumeOp;
  const version = resume ? 2 : option(p.contractVersion, 1, 2);
  const page = version === 2 ? option(p.pageSize, 10, 1000) : 1000;
  const timeout = option(p.timeout, 30, 90) * 1000,
    limit = option(p.maxZipMiB, 32, 32) * MiB;
  const waitMs = option(p.waitSeconds, 60, 180, 0) * 1000;
  check(p.outputFormat === 'zip', 'INVALID_FORMAT');
  const params = resume ? undefined : selection(p.operation as Cursor['operation'], p);
  const c: Cursor = resume
    ? cursor(p.continuation)
    : {
        operation: p.operation as Cursor['operation'],
        requestId: randomUUID(),
        manifestSha256: null,
        nextArchiveIndex: 1,
      };
  const { requestId, operation } = c,
    common = { requestId, operation, contractVersion: version };
  let expected: number | null = null,
    digest: string | null = null,
    count = 0;
  const summary = (status: string, error: Failure | null = null, more = false) => ({
    ...common,
    kind: 'summary',
    status,
    archiveCount: count,
    expectedArchiveCount: expected,
    ...(version === 2 ? { manifestSha256: digest } : {}),
    error: error ? { code: error.code, retryable: error.retryable } : null,
    continuation:
      more && version === 2
        ? { ...c, manifestSha256: digest, nextArchiveIndex: c.nextArchiveIndex + count }
        : null,
  });
  const { signal, budget: b } = ctx;
  async function exchange(url?: string, initial?: string) {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      check(Date.now() < b.deadline, 'LIMIT_EXCEEDED');
      const canSplit = url !== undefined && version === 2 && count > 0;
      if (canSplit && b.bytes === 0) return null;
      check(b.bytes > 0, 'LIMIT_EXCEEDED');
      const q = url ? undefined : envelope(ctx.token, c, initial);
      const timer = AbortSignal.timeout(Math.min(timeout, Math.max(1, b.deadline - Date.now())));
      const max = url ? Math.min(limit, b.bytes) : 8 * MiB;
      try {
        const { body, status, delay } = await (ctx.send ?? send)({
          token: ctx.token,
          url,
          xml: q?.xml,
          signal: signal ? AbortSignal.any([signal, timer]) : timer,
          limit: max,
        });
        if (status !== 200) {
          if (q && status >= 500 && body.length) {
            try {
              parse(body, q, requestId);
            } catch (e) {
              if (e instanceof Failure && (e.code === 'SOAP_FAULT' || e.code.startsWith('EIS_')))
                throw e;
            }
          }
          throw new Failure(
            status >= 300 && status < 400 ? 'REDIRECT' : 'HTTP_' + status,
            status === 429 || status >= 500,
            delay,
          );
        }
        if (body.length > max) throw new ResponseTooLarge(body.length, body.length);
        if (q) return parse(body, q, requestId);
        b.bytes -= body.length;
        verifyZip(body);
        return body;
      } catch (e) {
        signal?.throwIfAborted();
        const f = timer.aborted
          ? new Failure('TIMEOUT', true)
          : e instanceof Failure
            ? e
            : new Failure('NETWORK', true);
        if (url && f instanceof ResponseTooLarge) b.bytes = Math.max(0, b.bytes - f.bytesRead);
        // A short remaining budget can split a page, never a hard per-ZIP limit.
        // Unknown lengths are checked again with a fresh budget on resume.
        if (canSplit && f instanceof ResponseTooLarge && max < limit && f.minimumBytes <= limit)
          return null;
        const delay = Math.max(
          url ? 500 : 10000,
          f.delay,
          500 * 2 ** attempt + Math.random() * 200,
        );
        // Only prepared-part queries and GETs may be retried automatically.
        if (initial || attempt >= 2 || !f.retryable || Date.now() + delay >= b.deadline) throw f;
        await wait(delay, undefined, { signal });
      }
    }
  }
  try {
    let initialCount: number | undefined;
    if (params) {
      const res = await exchange(undefined, params);
      check(res && !Buffer.isBuffer(res) && res.kind !== 'parts');
      if (res.kind === 'empty') {
        expected = 0;
        return summary('empty');
      }
      for (const link of res.links) archivePath(link);
      initialCount = res.links.length;
    }
    const until = Math.min(b.deadline, Date.now() + waitMs);
    for (;;) {
      const res = await exchange();
      check(res && !Buffer.isBuffer(res) && res.kind === 'parts');
      if (!res.ready) {
        check(!c.manifestSha256, 'MANIFEST_CHANGED');
        if (Date.now() + 10000 >= until) return summary('pending', null, true);
        await wait(10000, undefined, { signal });
        continue;
      }
      // The service may change URL signatures or list order between polls.
      // A pending cursor has neither the original count nor a verified digest.
      check(
        !res.needsConfirmation || initialCount !== undefined || c.manifestSha256,
        'INVALID_MANIFEST',
      );
      const ids = [...res.parts.keys()].sort();
      check(
        ids.length <= (operation === numberOp ? 10 : 1000) &&
          (initialCount === undefined || initialCount === ids.length),
        'MANIFEST_MISMATCH',
      );
      expected = ids.length;
      digest = sha(ids.join('\n'));
      check(!c.manifestSha256 || digest === c.manifestSha256, 'MANIFEST_CHANGED');
      check(c.nextArchiveIndex <= expected, 'INVALID_CURSOR');
      for (const url of res.parts.values()) archivePath(url);
      for (let i = c.nextArchiveIndex - 1; i < ids.length; i++) {
        if (count === page) return summary('partial', null, true);
        const dsUid = ids[i],
          data = await exchange(res.parts.get(dsUid)!);
        if (data === null) return summary('partial', null, true);
        check(Buffer.isBuffer(data));
        signal?.throwIfAborted();
        await ctx.save(data, {
          ...common,
          kind: 'archive',
          archiveIndex: i + 1,
          bytes: data.length,
          sha256: sha(data),
          ...(version === 2 ? { dsUid } : {}),
        });
        count++;
      }
      return summary('complete');
    }
  } catch (e) {
    signal?.throwIfAborted();
    if (!(e instanceof Failure)) throw e;
    return summary(count ? 'partial' : 'failed', e, count > 0 && e.retryable);
  }
}
