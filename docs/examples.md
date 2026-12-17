# Примеры к [контракту](contracts/v1.md) · ZIP v1

Один input item задаёт одну выборку. Параметры вычисляются для каждого индекса через expressions. Попыткой (attempt) управляет загрузчик. Примеры значений параметров после вычисления выражений

```json
[
  {"resource":"documents","operation":"getByProcurementNumber","subsystemType":"PRIZ","reestrNumber":"0173200001426002612","outputFormat":"zip"},
  {"resource":"documents","operation":"getByOrganizationRegion","subsystemType":"PRIZ","orgRegion":"63","exactDate":"2026-12-10+04:00","documentType44":"epNotificationEF2020","outputFormat":"zip"}
]
```

Номер — строка из 19 цифр, регион организации — строка из двух цифр, дата публикации — календарная YYYY-MM-DD±HH:MM с явным смещением, тип документа — строка. Регион не определяет место исполнения.

Один обычный выход. На каждый вход подряд 0..N archive и ровно один завершающий summary. У всех items вне json стоит pairedItem.item с нулевым индексом входа. Общие поля json — contractVersion=1, operation из входа, requestId (UUID исходного SOAP, сохраняется при продолжении), kind. Пример формы успешной выдачи с условными данными. binary.data обозначает объект n8n с исходным ZIP, его внутреннее представление зависит от хранилища.

```json
[
  {
    "json":{"contractVersion":1,"operation":"getByProcurementNumber","requestId":"cc992390-87a2-42de-be30-b01887c50783","kind":"archive","archiveIndex":1,"bytes":4096,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
    "binary":{"data":{"mimeType":"application/zip","fileName":"1.zip","data":"<managed by n8n>"}},
    "pairedItem":{"item":0}
  },
  {
    "json":{"contractVersion":1,"operation":"getByProcurementNumber","requestId":"cc992390-87a2-42de-be30-b01887c50783","kind":"summary","status":"complete","archiveCount":1,"expectedArchiveCount":1,"error":null,"continuation":null},
    "pairedItem":{"item":0}
  },
  {
    "json":{"contractVersion":1,"operation":"getByOrganizationRegion","requestId":"4012b28f-9b1c-4c50-a51c-95c321359a22","kind":"summary","status":"empty","archiveCount":0,"expectedArchiveCount":0,"error":null,"continuation":null},
    "pairedItem":{"item":1}
  }
]
```

archiveIndex начинается с 1 в пределах ответа. bytes — размер оригинала, sha256 — 64 шестнадцатеричных символа. archiveCount считает только выданные в этом вызове архивы. expectedArchiveCount — число уникальных архивов выборки либо null, если неизвестно. error — null либо объект с code (строка) и retryable (boolean). continuation — null либо отдельно согласованные безопасные данные. Для типовых тестов пока только null. Секреты и временные URL запрещены во всех полях.

| status | Условие | Действие загрузчика |
|---|---|---|
| complete | Транспорт выдал весь комплект | Сверить состав, ZIP, CRC и XML до закрытия снимка |
| empty | Только явное noData=true | Учесть пустую выборку |
| pending | Подготовка продолжается | Оставить открытой, дождаться продолжения |
| partial | Выдана часть, остались архивы или произошёл сбой | Сохранить полученное, не закрывать |
| failed | Ошибка без полезной выдачи | Обработать error, не закрывать |

Нет ссылок без объяснения — ошибка. Превышение лимита без безопасного продолжения требует явного error даже при partial. Исключения самого n8n (например, недоступные Credentials или остановленный worker) отдельно от контракта. Отсутствие summary никогда не означает успех.

## EIS Extract · ZIP v1 и v2

Соедините EIS напрямую с EIS Extract. Например, для файла XML/notice.xml

```xml
<export><epNotificationEF2020><commonInfo><purchaseNumber>0173200001426002612</purchaseNumber></commonInfo></epNotificationEF2020></export>
```

В ветке Switch с условием `{{ $json.kind === "document" }}` выражение `{{ $json.purchaseNumber }}` вернёт строку `0173200001426002612`, а `{{ $json.documentType }}` — `epNotificationEF2020`. Для типов с префиксом fcs номер читается прямо из документа. Узел берёт тип из единственного дочернего элемента export без префикса пространства имён. Дерево xml сохраняет префиксы, текст и CDATA как строки, пропускает комментарии и инструкции обработки.

Если у первого входа два XML в одном ZIP, а у второго пустой ответ, на выходе будут два document со ссылкой на вход Extract 0 и два summary со ссылками на 1 и 2. Для v2 при partial сохраните порцию вместе с continuation. Передавайте курсор в Resume Prepared Selection только при разрешённом продолжении. При pending подождите минимум 10 секунд. При failed обработайте ошибку. Для complete после возобновления сверьте все индексы и хеш [манифеста v2](contracts/v2.md). Сам Extract не хранит предыдущие порции.

Для одних метаданных задайте `{"includeXml":false,"includeXmlBase64":false}`. Для хранения оригинала без дерева используйте `{"includeXml":false,"includeXmlBase64":true}`. После декодирования xmlBase64 размер равен xmlBytes, а SHA-256 равен xmlSha256. Для общего размера суммируйте xmlBytes по документам, исключая повторно полученные порции. Поля bytes и sha256 относятся к ZIP.
