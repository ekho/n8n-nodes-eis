import { SaxesParser } from 'saxes';
import type { IDataObject } from 'n8n-workflow';
import { MiB, sha } from './client';
import { check, cursor, Failure, numberOp, regionOp, uuid } from './soap';
import { verifyZip } from './zip';

export const extractionBudget = () => ({ bytes: 64 * MiB, nodes: 300000 });
type Budget = ReturnType<typeof extractionBudget>;
type Element = IDataObject & { name: string; children: (Element | string)[] };

function document(bytes: Buffer, budget: Budget, includeXml: boolean) {
  const parser = new SaxesParser({ xmlns: true });
  const stack: Element[] = [];
  let root: Element | undefined;
  parser.on('doctype', () => {
    throw new Failure('INVALID_XML');
  });
  parser.on('xmldecl', ({ encoding }) => check(!encoding || /^utf-?8$/i.test(encoding)));
  let depth = 0;
  let documentType = '';
  let numberContainer: string | undefined;
  let inNumberContainer = false;
  let seenNumberContainer = false;
  let inNumber = false;
  let number: string[] | undefined;
  parser.on('opentag', (tag) => {
    const attributes = Object.values(tag.attributes);
    budget.nodes -= 1 + attributes.length;
    check(++depth <= 80 && budget.nodes >= 0, 'XML_LIMIT');

    // Only the expected direct child of the document body may wrap purchaseNumber.
    check(!inNumber, 'INVALID_DOCUMENT');
    if (depth === 1) check(tag.local === 'export', 'INVALID_DOCUMENT');
    else if (depth === 2) {
      check(!documentType, 'INVALID_DOCUMENT');
      documentType = tag.local;
      if (documentType === 'fcsPurchaseApproval') numberContainer = 'purchase';
      else if (!documentType.startsWith('fcs')) numberContainer = 'commonInfo';
    } else if (depth === 3 && tag.local === numberContainer) {
      check(!seenNumberContainer, 'INVALID_DOCUMENT');
      seenNumberContainer = inNumberContainer = true;
    } else if (
      tag.local === 'purchaseNumber' &&
      ((depth === 3 && !numberContainer) || (depth === 4 && inNumberContainer))
    ) {
      check(!number, 'INVALID_DOCUMENT');
      inNumber = true;
      number = [];
    }

    if (!includeXml) return;
    const element: Element = {
      name: tag.name,
      attributes: attributes.map((a) => ({ name: a.name, value: a.value })),
      children: [],
    };
    if (!stack.length) root = element;
    else stack.at(-1)!.children.push(element);
    stack.push(element);
  });
  const write = (value: string) => {
    if (!depth) return;
    check(--budget.nodes >= 0, 'XML_LIMIT');
    if (depth === 1) check(!value.trim(), 'INVALID_DOCUMENT');
    if (inNumber) number!.push(value);
    if (includeXml) stack.at(-1)!.children.push(value);
  };
  parser.on('text', write);
  parser.on('cdata', write);
  parser.on('closetag', () => {
    inNumber = false;
    if (depth === 3) inNumberContainer = false;
    depth--;
    if (includeXml) stack.pop();
  });
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close();
  check(number, 'INVALID_DOCUMENT');
  const purchaseNumber = number.join('').trim();
  check(/^\d{19}$/.test(purchaseNumber), 'INVALID_DOCUMENT');
  return { documentType, purchaseNumber, xmlSha256: sha(bytes), xml: root };
}

export function extract(
  data: Buffer,
  meta: IDataObject,
  budget: Budget,
  options = { includeXml: true, includeXmlBase64: false },
) {
  check(
    data.length <= 32 * MiB && data.length === meta.bytes && sha(data) === meta.sha256,
    'INVALID_ARCHIVE',
  );
  const docs: IDataObject[] = [];
  // Metadata retains no XML tree. Bound parsing per ZIP and keep the shared byte cap.
  const nodeBudget = options.includeXml || options.includeXmlBase64 ? budget : extractionBudget();
  verifyZip(data, (fileName, bytes) => {
    if (!/\.xml$/i.test(fileName)) return;
    check(/^(?:XML\/)?[^/]+\.xml$/i.test(fileName), 'INVALID_PATH');
    check(bytes.length <= 8 * MiB && (budget.bytes -= bytes.length) >= 0, 'XML_LIMIT');
    try {
      const { xml, ...fields } = document(bytes, nodeBudget, options.includeXml);
      const {
        contractVersion,
        operation,
        requestId,
        archiveIndex,
        bytes: zipBytes,
        sha256,
        dsUid,
      } = meta;
      docs.push({
        contractVersion,
        operation,
        requestId,
        archiveIndex,
        bytes: zipBytes,
        sha256,
        ...(contractVersion === 2 ? { dsUid } : {}),
        kind: 'document',
        fileName,
        ...fields,
        xmlBytes: bytes.length,
        ...(options.includeXml ? { xml } : {}),
        ...(options.includeXmlBase64 ? { xmlBase64: bytes.toString('base64') } : {}),
      });
    } catch (e) {
      if (e instanceof Failure && e.code !== 'INVALID_RESPONSE') throw e;
      throw new Failure('INVALID_XML');
    }
  });
  check(docs.length, 'NO_XML');
  return docs;
}

export function validatePage(parts: IDataObject[], s: IDataObject) {
  const {
    requestId,
    operation,
    contractVersion: v,
    status,
    expectedArchiveCount: total,
    manifestSha256: hash,
    error,
    continuation,
  } = s;
  const max = operation === numberOp ? 10 : 1000;
  check(
    (v === 1 || v === 2) &&
      (operation === numberOp || operation === regionOp) &&
      typeof requestId === 'string' &&
      uuid.test(requestId) &&
      s.archiveCount === parts.length,
  );
  check(
    total === null ||
      (typeof total === 'number' && Number.isInteger(total) && total >= 0 && total <= max),
  );
  const first = parts[0]?.archiveIndex ?? 1;
  check(
    typeof first === 'number' && Number.isInteger(first) && first >= 1 && (v === 2 || first === 1),
  );
  const last = first + parts.length - 1;
  check(last <= max && (total === null || last <= total));
  const ids: string[] = [];
  for (const [i, p] of parts.entries()) {
    check(
      p.requestId === requestId &&
        p.operation === operation &&
        p.contractVersion === v &&
        p.archiveIndex === first + i,
    );
    if (v === 2) {
      check(
        typeof p.dsUid === 'string' &&
          /^[A-F0-9]{32}$/.test(p.dsUid) &&
          (!i || ids[i - 1] < p.dsUid),
      );
      ids.push(p.dsUid);
    }
  }
  if (v === 2) {
    if (total) {
      check(typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash));
      if (parts.length === total) check(hash === sha(ids.join('\n')));
    } else check(hash === null && !parts.length);
  }
  if (error !== null) {
    const err = error as IDataObject;
    check(err && typeof err.code === 'string' && typeof err.retryable === 'boolean');
  }
  if (continuation !== null) {
    check(
      v === 2 && (status === 'partial' || status === 'pending') && typeof continuation === 'object',
    );
    const c = cursor(continuation);
    check(
      c.requestId === requestId &&
        c.operation === operation &&
        c.manifestSha256 === hash &&
        c.nextArchiveIndex === last + 1,
    );
  }
  switch (status) {
    case 'complete':
      check(last && (total === null || last === total) && error === null);
      break;
    case 'partial':
      check(
        last &&
          (total === null || last < total) &&
          (v === 1 || error !== null || continuation !== null),
      );
      break;
    case 'empty':
      check(total === 0 && error === null);
      break;
    case 'pending':
      check(!last && total === null && error === null && (v === 1 || continuation !== null));
      break;
    case 'failed':
      check(!last && error !== null);
      break;
    default:
      throw new Failure('INVALID_RESPONSE');
  }
}
