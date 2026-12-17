const fs = require('node:fs'),
  { randomUUID } = require('node:crypto');
const token = randomUUID(),
  cred = 'TestCredential01';
const write = (k, v) => fs.writeFileSync(k, JSON.stringify(v));
fs.writeFileSync('marker', token);
write('credentials.json', [{ id: cred, name: 'Synthetic EIS', type: 'eisApi', data: { token } }]);
const trigger = {
  id: randomUUID(),
  type: 'n8n-nodes-base.manualTrigger',
  typeVersion: 1,
  name: 'Start',
  position: [0, 0],
  parameters: {},
};
const node = {
  id: randomUUID(),
  type: 'n8n-nodes-eis.eis',
  typeVersion: 1,
  name: 'EIS',
  position: [250, 0],
  parameters: {
    operation: 'getByOrganizationRegion',
    resource: 'documents',
    subsystemType: 'PRIZ',
    orgRegion: '={{ "63" }}',
    exactDate: '2026-12-10+04:00',
    documentType44: 'epNotificationEF2020',
    outputFormat: 'zip',
    contractVersion: 2,
    pageSize: 1,
  },
  credentials: { eisApi: { id: cred, name: 'Synthetic EIS' } },
};
const workflow = {
  id: 'EisTestWorkflow1',
  name: 'EIS test',
  active: false,
  settings: { executionOrder: 'v1' },
  nodes: [trigger, node],
  connections: { Start: { main: [[{ node: 'EIS', type: 'main', index: 0 }]] } },
};
workflow.nodes.push({
  id: randomUUID(),
  type: 'CUSTOM.readZip',
  typeVersion: 1,
  name: 'Read ZIP',
  position: [500, 0],
  parameters: {},
});
workflow.nodes.push({
  id: randomUUID(),
  type: 'n8n-nodes-eis.eisExtract',
  typeVersion: 1,
  name: 'Extract',
  position: [500, -200],
  parameters: {},
});
workflow.connections.EIS = {
  main: [
    [
      { node: 'Extract', type: 'main', index: 0 },
      { node: 'Read ZIP', type: 'main', index: 0 },
    ],
  ],
};
node.parameters.contractVersion = 1;
write('workflows.json', [workflow]);
node.parameters.contractVersion = 2;
workflow.nodes[3].parameters = { includeXml: false, includeXmlBase64: true };
trigger.type = 'n8n-nodes-base.webhook';
trigger.typeVersion = 2;
trigger.webhookId = randomUUID();
trigger.parameters = {
  path: 'eis-test',
  httpMethod: 'GET',
  responseMode: 'lastNode',
  responseData: 'allEntries',
};
workflow.id = 'EisQueueWorkflow';
workflow.name = 'EIS queue';
const resume = structuredClone(workflow);
resume.id = 'EisResumeWorkflow';
resume.name = 'EIS resume';
resume.nodes[0].webhookId = randomUUID();
resume.nodes[0].parameters.path = 'eis-resume';
resume.nodes[0].parameters.httpMethod = 'POST';
resume.nodes[1].parameters = {
  operation: 'resumePreparedSelection',
  continuation: '={{ $json.body }}',
  pageSize: 1,
  resource: 'documents',
  outputFormat: 'zip',
};
write('queue.json', [workflow, resume]);
