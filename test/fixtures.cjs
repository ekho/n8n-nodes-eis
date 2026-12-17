const { crc32, deflateRawSync } = require('node:zlib');
const soap = 'http://schemas.xmlsoap.org/soap/envelope/',
  api = 'http://zakupki.gov.ru/fz44/get-docs-ip/ws';
const wrap = (body) =>
  '<s:Envelope xmlns:s="' +
  soap +
  '" xmlns:a="' +
  api +
  '"><s:Body>' +
  body +
  '</s:Body></s:Envelope>';
function zip(data = '<document/>', name = 'doc.xml') {
  const text = Buffer.from(data),
    packed = deflateRawSync(text);
  const a = Buffer.alloc(30),
    b = Buffer.alloc(46),
    end = Buffer.alloc(22);
  a.writeUInt32LE(0x04034b50);
  a.writeUInt16LE(20, 4);
  a.writeUInt16LE(8, 8);
  a.writeUInt32LE(crc32(text), 14);
  a.writeUInt32LE(packed.length, 18);
  a.writeUInt32LE(text.length, 22);
  a.writeUInt16LE(name.length, 26);
  b.writeUInt32LE(0x02014b50);
  a.copy(b, 6, 4, 30);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + packed.length, 16);
  return Buffer.concat([a, Buffer.from(name), packed, b, Buffer.from(name), end]);
}
const uid = (i) => i.toString(16).toUpperCase().padStart(32, '0');
const url = (i) => 'https://int.zakupki.gov.ru/dstore/ip/download/' + i + '?ticket=signed-marker';
function reply(xml, n = 1, ready = true, override) {
  const name = xml.match(/<w:(\w+)Request>/)[1],
    id = xml.match(/<id>(.*?)<\/id>/)[1],
    origin = xml.match(/<docRequestUid>.*?<\/docRequestUid>/)?.[0] ?? '';
  const list = Array.from({ length: n }, (_, i) => n - i);
  const content = origin
    ? '<isPreparationCompleted>' +
      ready +
      '</isPreparationCompleted>' +
      list
        .map(
          (i) =>
            '<preparedPartInfo><dsUid>' +
            uid(i) +
            '</dsUid><url>' +
            url(i) +
            '</url></preparedPartInfo>',
        )
        .join('')
    : n
      ? list.map((i) => '<archiveUrl><![CDATA[' + url(i) + ']]></archiveUrl>').join('')
      : '<noData>true</noData>';
  return wrap(
    '<a:' +
      name +
      'Response><index><id>' +
      require('node:crypto').randomUUID() +
      '</id><refId>' +
      id +
      '</refId><createDateTime>2026-01-02T03:04:05Z</createDateTime><mode>PROD</mode></index>' +
      origin +
      '<dataInfo>' +
      (override ?? content) +
      '</dataInfo></a:' +
      name +
      'Response>',
  );
}
module.exports = { zip, reply, uid, url, wrap };
