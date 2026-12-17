import {
  NodeConnectionTypes,
  NodeOperationError,
  type INodeType,
  type INodeTypeDescription,
  type IExecuteFunctions,
  type INodeExecutionData,
  type INodeProperties,
} from 'n8n-workflow';
import { budget, collect, MiB } from '../../src/client';
import { numberOp, regionOp, resumeOp, Failure, check } from '../../src/soap';
const start = { show: { operation: [numberOp, regionOp] } };
const region = { show: { operation: [regionOp] } };
const numeric = (
  displayName: string,
  name: string,
  value: number,
  min: number,
  max: number,
): INodeProperties => ({
  displayName,
  name,
  type: 'number',
  default: value,
  typeOptions: { minValue: min, maxValue: max, numberPrecision: 0 },
});
// Binary archives and resumable pagination require an explicit workflow.
// eslint-disable-next-line @n8n/community-nodes/node-usable-as-tool
export class Eis implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'EIS',
    name: 'eis',
    icon: { light: 'file:../../icons/eis.svg', dark: 'file:../../icons/eis.dark.svg' },
    group: ['transform'],
    version: 1,
    description:
      'Download public procurement archives from Russia’s Unified Information System (ЕИС)',
    defaults: { name: 'EIS' },
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: 'eisApi', required: true }],
    subtitle: '={{$parameter["operation"]}}',
    properties: [
      {
        displayName: 'Resource',
        name: 'resource',
        type: 'options',
        noDataExpression: true,
        default: 'documents',
        options: [{ name: 'Document', value: 'documents' }],
      },
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        default: numberOp,
        options: [
          {
            name: 'Get by Organization Region',
            value: regionOp,
            action: 'Get documents by organization region',
          },
          {
            name: 'Get by Procurement Number',
            value: numberOp,
            action: 'Get documents by procurement number',
          },
          {
            name: 'Resume Prepared Selection',
            value: resumeOp,
            action: 'Resume a prepared document selection',
          },
        ],
      },
      {
        displayName: 'Subsystem',
        name: 'subsystemType',
        required: true,
        type: 'options',
        default: 'PRIZ',
        options: [{ name: 'PRIZ (44-FZ)', value: 'PRIZ' }],
        displayOptions: start,
      },
      {
        displayName: 'Procurement Number',
        name: 'reestrNumber',
        type: 'string',
        default: '',
        placeholder: '0173200001426002612',
        required: true,
        description: 'Keep all 19 digits as text, including leading zeros',
        displayOptions: { show: { operation: [numberOp] } },
      },
      {
        displayName: 'Organization Region',
        name: 'orgRegion',
        type: 'string',
        default: '',
        required: true,
        description:
          'Two-digit KLADR code of the organization, independent of the place of performance',
        displayOptions: region,
      },
      {
        displayName: 'Publication Date With Offset',
        name: 'exactDate',
        type: 'string',
        default: '',
        placeholder: '2026-12-10+04:00',
        required: true,
        displayOptions: region,
      },
      {
        displayName: 'Document Type (44-FZ)',
        name: 'documentType44',
        type: 'string',
        default: '',
        placeholder: 'epNotificationEF2020',
        description: 'Public code from nsiDocumentTypes (isDistributedPublicly)',
        required: true,
        displayOptions: region,
      },
      {
        displayName: 'Output Format',
        name: 'outputFormat',
        required: true,
        type: 'options',
        default: 'zip',
        options: [{ name: 'ZIP Archives', value: 'zip' }],
      },
      {
        displayName: 'Contract Version',
        name: 'contractVersion',
        required: true,
        type: 'options',
        noDataExpression: true,
        default: 1,
        options: [
          { name: '1 — Full Selection', value: 1 },
          { name: '2 — Resumable', value: 2 },
        ],
        displayOptions: start,
      },
      {
        displayName: 'Continuation',
        name: 'continuation',
        type: 'json',
        default: '',
        required: true,
        placeholder: '={{ $json.continuation }}',
        displayOptions: { show: { operation: [resumeOp] } },
      },
      {
        ...numeric('Page Size', 'pageSize', 10, 1, 1000),
        displayOptions: { show: { operation: [numberOp, regionOp], contractVersion: [2] } },
      },
      {
        ...numeric('Page Size', 'pageSize', 10, 1, 1000),
        displayOptions: { show: { operation: [resumeOp] } },
      },
      {
        displayName: 'Options',
        name: 'options',
        type: 'collection',
        placeholder: 'Add Option',
        default: {},
        options: [
          numeric('Maximum ZIP Size (MiB)', 'maxZipMiB', 32, 1, 32),
          numeric('Preparation Wait (Seconds)', 'waitSeconds', 60, 0, 180),
          numeric('Request Timeout (Seconds)', 'timeout', 30, 1, 90),
        ],
      },
    ],
  };
  async execute(this: IExecuteFunctions) {
    const out: INodeExecutionData[] = [],
      b = budget(),
      signal = this.getExecutionCancelSignal();
    const { token } = await this.getCredentials('eisApi');
    if (typeof token !== 'string' || !/^[!-~]{1,2048}$/.test(token))
      throw new NodeOperationError(this.getNode(), 'Invalid EIS credential');
    const inputs = this.getInputData();
    for (let item = 0; item < inputs.length; item++) {
      const pairedItem = { item };
      try {
        const get = (key: string, def: unknown = '') =>
          this.getNodeParameter(key, item, def as string);
        const operation = get('operation'),
          contractVersion = operation === resumeOp ? 2 : get('contractVersion', 1);
        const options = get('options', {}) as Record<string, unknown>;
        check(get('resource', 'documents') === 'documents', 'INVALID_RESOURCE');
        const p = {
          operation,
          contractVersion,
          outputFormat: get('outputFormat', 'zip'),
          pageSize: contractVersion === 2 ? get('pageSize', 10) : undefined,
          timeout: options.timeout,
          maxZipMiB: options.maxZipMiB,
          waitSeconds: options.waitSeconds,
          ...(operation === resumeOp
            ? { continuation: get('continuation') }
            : {
                subsystemType: get('subsystemType', 'PRIZ'),
                ...(operation === numberOp
                  ? { reestrNumber: get('reestrNumber') }
                  : {
                      orgRegion: get('orgRegion'),
                      exactDate: get('exactDate'),
                      documentType44: get('documentType44'),
                    }),
              }),
        };
        const json = await collect(p, {
          token,
          budget: b,
          signal,
          save: async (data, metadata) => {
            const file = await this.helpers.prepareBinaryData(
              data,
              metadata.requestId + '-' + metadata.archiveIndex + '.zip',
              'application/zip',
            );
            if (!file.id) {
              b.inline += file.data.length;
              check(b.inline <= 8 * MiB, 'LIMIT_EXCEEDED');
            }
            out.push({ pairedItem, json: metadata, binary: { data: file } });
          },
        });
        out.push({ pairedItem, json });
      } catch (e) {
        throw new NodeOperationError(
          this.getNode(),
          e instanceof Failure ? e.code : 'EIS execution interrupted',
          { itemIndex: item },
        );
      }
    }
    return [out];
  }
}
