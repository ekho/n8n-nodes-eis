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
