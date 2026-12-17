import { SaxesParser } from 'saxes';
import { randomUUID } from 'node:crypto';

export class Failure extends Error {
  constructor(
    readonly code: string,
    readonly retryable = false,
    readonly delay = 0,
  ) {
    super(code);
  }
}
export function check(value: unknown, code = 'INVALID_RESPONSE'): asserts value {
  if (!value) throw new Failure(code);
}
export const numberOp = 'getByProcurementNumber',
  regionOp = 'getByOrganizationRegion',
  resumeOp = 'resumePreparedSelection';
export type Operation = typeof numberOp | typeof regionOp;
export type Cursor = {
  operation: Operation;
  requestId: string;
  manifestSha256: string | null;
  nextArchiveIndex: number;
};
export const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
export function cursor(input: unknown): Cursor {
  let v = input;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      throw new Failure('INVALID_CURSOR');
    }
  }
  check(
    v &&
      typeof v === 'object' &&
      Object.keys(v).sort().join(',') === 'manifestSha256,nextArchiveIndex,operation,requestId',
    'INVALID_CURSOR',
  );
  const { operation, requestId, manifestSha256, nextArchiveIndex } = v as Cursor;
  check(
    (operation === numberOp || operation === regionOp) &&
      typeof requestId === 'string' &&
      uuid.test(requestId) &&
      Number.isInteger(nextArchiveIndex) &&
      nextArchiveIndex >= 1 &&
      nextArchiveIndex <= (operation === numberOp ? 10 : 1000) &&
      (manifestSha256 === null
        ? nextArchiveIndex === 1
        : typeof manifestSha256 === 'string' && /^[a-f0-9]{64}$/.test(manifestSha256)),
    'INVALID_CURSOR',
  );
  return { operation, requestId, manifestSha256, nextArchiveIndex };
}
const soap = 'http://schemas.xmlsoap.org/soap/envelope/',
  api = 'http://zakupki.gov.ru/fz44/get-docs-ip/ws';
export const escapeXml = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
export function selection(op: Operation, p: Record<string, unknown>) {
  const { reestrNumber: n, orgRegion: r, exactDate: d, documentType44: t } = p;
  check(p.subsystemType === 'PRIZ', 'INVALID_SUBSYSTEM');
  if (op === numberOp) {
    check(typeof n === 'string' && /^\d{19}$/.test(n), 'INVALID_NUMBER');
    return '<subsystemType>PRIZ</subsystemType><reestrNumber>' + n + '</reestrNumber>';
  }
  check(op === regionOp && typeof r === 'string' && /^\d{2}$/.test(r), 'INVALID_REGION');
  check(
    typeof d === 'string' &&
      /^[1-9]\d{3}-\d\d-\d\d[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/.test(d) &&
      Number.isFinite(Date.parse(d.slice(0, 10))) &&
      new Date(d.slice(0, 10)).toISOString().startsWith(d.slice(0, 10)),
    'INVALID_DATE',
  );
  check(
    typeof t === 'string' && t.trim() === t && /^[^\p{Cc}\p{Cs}\ufffe\uffff]{1,50}$/u.test(t),
    'INVALID_DOCUMENT_TYPE',
  );
  return (
    '<orgRegion>' +
    r +
    '</orgRegion><subsystemType>PRIZ</subsystemType><documentType44>' +
    escapeXml(t) +
    '</documentType44><periodInfo><exactDate>' +
    d +
    '</exactDate></periodInfo>'
  );
}
export function envelope(token: string, c: Cursor, params?: string) {
  const id = params ? c.requestId : randomUUID();
  const name = params
    ? c.operation === numberOp
      ? 'getDocsByReestrNumber'
      : 'getDocsByOrgRegion'
    : 'getPreparedPart';
  const body = params
    ? '<selectionParams>' + params + '</selectionParams>'
    : '<docRequestUid>' + c.requestId + '</docRequestUid>';
  return {
    name,
    id,
    xml:
      '<s:Envelope xmlns:s="' +
      soap +
      '" xmlns:w="' +
      api +
      '"><s:Header><individualPerson_token>' +
      escapeXml(token) +
      '</individualPerson_token></s:Header><s:Body><w:' +
      name +
      'Request><index><id>' +
      id +
      '</id><createDateTime>' +
      new Date().toISOString() +
      '</createDateTime><mode>PROD</mode></index>' +
      body +
      '</w:' +
      name +
      'Request></s:Body></s:Envelope>',
  };
}
type Element = { name: string; uri: string; text: string; children: Element[] };
function tree(xml: Buffer) {
  const p = new SaxesParser({ xmlns: true }),
    stack: Element[] = [{ name: '', uri: '', text: '', children: [] }];
  let count = 0;
  p.on('doctype', () => {
    throw new Failure('UNSAFE_XML');
  });
  p.on('opentag', (tag) => {
    check(
      stack.length <= 32 && ++count <= 20000 && Object.keys(tag.attributes).length <= 64,
      'XML_LIMIT',
    );
    const node = { name: tag.local, uri: tag.uri, text: '', children: [] };
    stack.at(-1)!.children.push(node);
    stack.push(node);
  });
  const append = (v: string) => {
    const n = stack.at(-1)!;
    n.text += v;
    check(n.text.length <= 65536, 'XML_LIMIT');
  };
  p.on('text', append);
  p.on('cdata', append);
  p.on('closetag', () => {
    stack.pop();
  });
  try {
    p.write(new TextDecoder('utf-8', { fatal: true }).decode(xml)).close();
  } catch (e) {
    if (e instanceof Failure) throw e;
    throw new Failure('INVALID_XML');
  }
  return stack[0];
}
function all(n: Element, name: string, uri = '') {
  return n.children.filter((c) => c.name === name && c.uri === uri);
}
function one(n: Element, name: string, uri = '') {
  const a = all(n, name, uri);
  check(a.length === 1);
  return a[0];
}
function value(n: Element) {
  check(!n.children.length && n.text.trim());
  return n.text.trim();
}
function field(n: Element, name: string) {
  return value(one(n, name));
}
function bool(n: Element) {
  const v = value(n);
  check(['true', 'false', '1', '0'].includes(v));
  return v === '1' || v === 'true';
}
function serviceError(n: Element) {
  const code = field(n, 'code');
  check(/^-?\d{1,9}$/.test(code));
  throw new Failure('EIS_' + code, code === '13');
}
export function parse(xml: Buffer, q: { name: string; id: string }, origin: string) {
  const body = one(one(tree(xml), 'Envelope', soap), 'Body', soap);
  check(body.children.length === 1);
  if (all(body, 'Fault', soap).length) throw new Failure('SOAP_FAULT');
  const response = one(body, q.name + 'Response', api),
    index = one(response, 'index');
  check(
    field(index, 'refId').toLowerCase() === q.id.toLowerCase() && field(index, 'mode') === 'PROD',
    'REQUEST_MISMATCH',
  );
  const prepared = q.name === 'getPreparedPart';
  if (prepared)
    check(
      field(response, 'docRequestUid').toLowerCase() === origin.toLowerCase(),
      'REQUEST_MISMATCH',
    );
  check(response.children.length === (prepared ? 3 : 2));
  if (all(response, 'errorInfo').length) serviceError(one(response, 'errorInfo'));
  const data = one(response, 'dataInfo');
  if (!prepared) {
    if (all(data, 'errorInfo').length) {
      check(data.children.length === 1);
      serviceError(one(data, 'errorInfo'));
    }
    if (all(data, 'noData').length) {
      check(data.children.length === 1 && bool(one(data, 'noData')));
      return { kind: 'empty' } as const;
    }
    const links = all(data, 'archiveUrl').map(value);
    check(
      links.length &&
        links.length === data.children.length &&
        links.length <= (q.name === 'getDocsByReestrNumber' ? 10 : 1000),
      'INVALID_ARCHIVE_LIST',
    );
    return { kind: 'links', links: [...new Set(links)] } as const;
  }
  const ready = bool(one(data, 'isPreparationCompleted'));
  const entries = all(data, 'preparedPartInfo'),
    remaining = all(data, 'preparedNotDownloadPartInfo');
  check(data.children.length === 1 + entries.length + remaining.length);
  const parts = new Map<string, string>(),
    urls = new Set<string>();
  // EIS can split downloaded and outstanding archives across the two lists.
  let needsConfirmation = false;
  for (const e of [...entries, ...remaining]) {
    const id = field(e, 'dsUid'),
      url = field(e, 'url');
    check(
      /^[A-F0-9]{32}$/.test(id) && (!urls.has(url) || parts.get(id) === url),
      'INVALID_MANIFEST',
    );
    check(!parts.has(id) || parts.get(id) === url, 'INVALID_MANIFEST');
    if (e.name === 'preparedNotDownloadPartInfo' && !parts.has(id)) needsConfirmation = true;
    urls.add(url);
    parts.set(id, url);
  }
  check(!ready || parts.size, 'INVALID_MANIFEST');
  return { kind: 'parts', ready, parts, needsConfirmation } as const;
}
