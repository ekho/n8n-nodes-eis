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
