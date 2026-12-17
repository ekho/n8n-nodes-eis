const a = require('node:assert/strict');
const p = require('../package.json');
const [pkg] = require('../pack.json');
a.equal(pkg.name, p.name);
a.equal(pkg.version, p.version);
a.deepEqual(p.dependencies, { saxes: '6.0.0' });
const expected = [
  'README.md',
  'README.ru.md',
  'LICENSE.md',
  'CHANGELOG.md',
  'SECURITY.md',
  'package.json',
  ...p.n8n.nodes,
  ...p.n8n.credentials,
  'dist/icons/eis.svg',
  'dist/icons/eis.dark.svg',
  'dist/icons/extract.svg',
  'dist/icons/extract.dark.svg',
  ...['extract', 'client', 'zip', 'transport', 'soap'].map((name) => 'dist/src/' + name + '.js'),
  'docs/contracts/v1.md',
  'docs/contracts/v2.md',
];
a.deepEqual(pkg.files.map((f) => f.path).sort(), expected.sort());
console.log(pkg.filename, pkg.size, pkg.integrity);
