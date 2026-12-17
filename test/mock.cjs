// Isolated test process only. Route the fixed EIS host to a loopback TLS fixture.
const https = require('node:https'),
  fs = require('node:fs'),
  { reply, zip } = require('./fixtures.cjs');
const real = https.request,
  token = fs.readFileSync('/lab/marker', 'utf8');
let server;
https.request = function (opts, callback) {
  if (opts?.hostname !== 'int.zakupki.gov.ru') return real.apply(this, arguments);
  if (!server) {
    server = https.createServer(
      { key: fs.readFileSync('/lab/key'), cert: fs.readFileSync('/lab/cert') },
      (req, res) => {
        let xml = '';
        req.on('data', (b) => (xml += b));
        req.on('end', () => {
          if (
            req.method === 'POST' &&
            xml.includes('<individualPerson_token>' + token + '</individualPerson_token>') &&
            !req.headers.individualperson_token
          ) {
            res.end(reply(xml, process.env.EXECUTIONS_MODE === 'queue' ? 2 : 1));
          } else if (
            req.method === 'GET' &&
            req.headers.individualperson_token === token &&
            req.url.includes('signed-marker')
          )
            res.end(
              zip(
                '<export><epNotificationEF2020><commonInfo><purchaseNumber>0173200001426002612</purchaseNumber></commonInfo></epNotificationEF2020></export>',
              ),
            );
          else {
            res.statusCode = 403;
            res.end();
          }
        });
      },
    );
    server.listen(8443);
    server.unref();
  }
  return real(
    {
      ...opts,
      port: 8443,
      ca: fs.readFileSync('/lab/cert'),
      lookup: (_h, _o, cb) => cb(null, '127.0.0.1', 4),
    },
    callback,
  ).on('error', (e) => console.error('test transport error', e.code));
};
