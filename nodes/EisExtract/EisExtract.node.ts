import {
  NodeConnectionTypes,
  NodeOperationError,
  type INodeType,
  type INodeTypeDescription,
  type IExecuteFunctions,
  type INodeExecutionData,
} from 'n8n-workflow';
import { extract, extractionBudget, validatePage } from '../../src/extract';
import { check, Failure } from '../../src/soap';

// Requires the full ordered set of EIS items, including summaries.
// eslint-disable-next-line @n8n/community-nodes/node-usable-as-tool
export class EisExtract implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'EIS Extract',
    name: 'eisExtract',
    subtitle: 'ZIP to JSON',
    icon: { light: 'file:../../icons/extract.svg', dark: 'file:../../icons/extract.dark.svg' },
    group: ['transform'],
    version: 1,
    description: 'Verify EIS ZIP archives and extract procurement XML as JSON',
    defaults: { name: 'EIS Extract' },
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    properties: [
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        default: 'extract',
        options: [{ name: 'Extract', value: 'extract', action: 'Extract EIS documents' }],
      },
      {
        displayName: 'Include XML',
        name: 'includeXml',
        type: 'boolean',
        required: true,
        default: true,
        description: 'Whether to include the parsed XML tree in each document',
      },
      {
        displayName: 'Include XML Base64',
        name: 'includeXmlBase64',
        type: 'boolean',
        required: true,
        default: false,
        description: 'Whether to include the original XML bytes encoded as Base64',
      },
    ],
  };
  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const input = this.getInputData(),
      out: INodeExecutionData[] = [];
    if (!input.length) return [out];
    const budget = extractionBudget();
    let start = 0,
      item = 0,
      selection = 0;
    try {
      // n8n rewrites pairedItem on entry. Read original links from this exact run.
      const source = this.getInputSourceData();
      const original = this.getWorkflowDataProxy(0)
        .$(source.previousNode)
        .all(source.previousNodeOutput ?? 0, source.previousNodeRun ?? 0);
      check(original.length === input.length);
      for (const [index, { json }] of input.entries()) {
        item = index;
        const { pairedItem, json: prior } = original[index];
        check(
          typeof pairedItem === 'object' &&
            !Array.isArray(pairedItem) &&
            pairedItem?.item === selection &&
            prior.requestId === json.requestId &&
            prior.kind === json.kind &&
            prior.archiveIndex === json.archiveIndex,
          'INVALID_PAIRING',
        );
        if (json.kind === 'archive') continue;
        check(json.kind === 'summary');
        validatePage(
          input.slice(start, index).map((p) => p.json),
          json,
        );
        for (item = start; item < index; item++) {
          check(input[item].binary?.data, 'MISSING_BINARY');
          const bytes = await this.helpers.getBinaryDataBuffer(item, 'data');
          for (const doc of extract(bytes, input[item].json, budget, {
            includeXml: this.getNodeParameter('includeXml', item, true) === true,
            includeXmlBase64: this.getNodeParameter('includeXmlBase64', item, false) === true,
          }))
            out.push({ json: doc, pairedItem: { item } });
        }
        out.push({ json, pairedItem: { item: index } });
        selection++;
        start = index + 1;
      }
      check(start === input.length, 'MISSING_SUMMARY');
      return [out];
    } catch (e) {
      throw new NodeOperationError(
        this.getNode(),
        e instanceof Failure ? e.code : 'EIS_EXTRACT_FAILED',
        { itemIndex: item },
      );
    }
  }
}
