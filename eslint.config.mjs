import { configWithoutCloudSupport } from '@n8n/node-cli/eslint';

export default [
  ...configWithoutCloudSupport,
  // Transport errors are sanitized into contract codes at the node boundary.
  { files: ['src/**/*.ts'], rules: { '@n8n/community-nodes/require-node-api-error': 'off' } },
  {
    files: ['package.json'],
    rules: { '@n8n/community-nodes/no-runtime-dependencies': 'off' },
  },
];
