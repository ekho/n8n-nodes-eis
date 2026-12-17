// Test-only consumer. No access to EIS credentials.
class ReadZip {
  description = {
    displayName: 'Read ZIP',
    name: 'readZip',
    group: ['transform'],
    version: 1,
    description: 'Test binary API',
    defaults: { name: 'Read ZIP' },
    inputs: ['main'],
    outputs: ['main'],
    properties: [],
  };
  async execute() {
    const items = this.getInputData();
    if (items.length !== 2 || !['partial', 'complete'].includes(items[1].json.status))
      throw Error('Missing complete archive: ' + JSON.stringify(items.at(-1)?.json));
    const [doc, summary] = this.getWorkflowDataProxy(0).$('Extract').all();
    if (
      doc.json.kind !== 'document' ||
      doc.json.purchaseNumber !== '0173200001426002612' ||
      doc.json.documentType !== 'epNotificationEF2020' ||
      !doc.json.xmlBytes ||
      (doc.json.contractVersion === 1
        ? doc.json.xml.name !== 'export' || 'xmlBase64' in doc.json
        : 'xml' in doc.json ||
          Buffer.from(doc.json.xmlBase64, 'base64').length !== doc.json.xmlBytes ||
          require('node:crypto')
            .createHash('sha256')
            .update(Buffer.from(doc.json.xmlBase64, 'base64'))
            .digest('hex') !== doc.json.xmlSha256) ||
      summary.json.status !== items[1].json.status ||
      doc.json.sha256 !== items[0].json.sha256
    )
      throw Error('Wrong extraction result');
    const bytes = await this.helpers.getBinaryDataBuffer(0, 'data');
    if (
      require('node:crypto').createHash('sha256').update(bytes).digest('hex') !==
      items[0].json.sha256
    )
      throw Error('Wrong binary bytes');
    return [
      [
        {
          json: {
            ...items[0].json,
            zip: bytes.toString('base64'),
            binaryMode: items[0].binary.data.id?.split(':')[0],
          },
        },
        items[1],
      ],
    ];
  }
}
module.exports = { ReadZip };
