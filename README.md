# n8n-nodes-eis

Download original ZIP archives of public Russian procurement documents from the EIS getDocsIP service. EIS downloads archives and EIS Extract converts their XML to JSON. 44-FZ / PRIZ, production endpoint only. Intended for self-hosted n8n. This is an independent, unverified community package. [Русский](README.ru.md)

## Install from npm

In self-hosted n8n, open **Settings → Community nodes → Install**, enter [n8n-nodes-eis](https://www.npmjs.com/package/n8n-nodes-eis) and review the package before confirming. For queue deployments install the same version on the main instance and all workers. Use the latest release, not the bootstrap tag.

[Releases](https://github.com/ekho/n8n-nodes-eis/releases) include the tested npm tarball. You can compare the SHA-512 integrity with `npm view n8n-nodes-eis@latest dist.integrity`.

## Build from source

Use Node.js 22.16+ compatible with your n8n version. The integration target is n8n 3.6.4. Build with `npm ci --legacy-peer-deps && npm test && npm pack`. In a **disposable** n8n user directory, install the resulting tarball into the nodes directory with `npm install --ignore-scripts --legacy-peer-deps /absolute/path/to/package.tgz`. Use the same version on every worker and restart the isolated processes.

## EIS Extract

Every document includes `xmlBytes` (uncompressed XML byte length). Disable **Include XML** (`includeXml`, default true) to omit the tree. Enable **Include XML Base64** (`includeXmlBase64`, default false) for `xmlBase64` from the exact original bytes. Validation always runs.

Connect **EIS → EIS Extract → Switch** directly. Send the entire ordered ZIP v1 or v2 output, including summaries. Extract needs no credentials. It reads `binary.data` through n8n, verifies size, SHA-256 and ZIP CRC, then emits one JSON item per XML and forwards each summary unchanged. Keep a separate branch from EIS if you need the original ZIP.

Switch on `{{ $json.kind }}`. Each `document` carries archive metadata, `fileName`, `xmlSha256`, `documentType`, a 19-digit `purchaseNumber` string and an `xml` tree. Elements have a qualified `name`, an array of `attributes` (name/value) and ordered `children` (elements or text). Repeated elements stay separate. Each output links to its immediate input. Treat extracted content as untrusted and limit execution history retention.

The `summary` counts archives. A partial page can contain documents. A resumed complete page ends the selection, but Extract has no prior pages. Verify the saved prefix and full manifest before committing a selection. See [examples](https://github.com/ekho/n8n-nodes-eis/blob/main/docs/examples.md) and [limits](SECURITY.md).

## Access

Create **EIS API** using the individual person token from the [EIS account](https://pmd.zakupki.gov.ru/pmd/lk). Only enter it in Credentials. For migration from Header Auth, ask the owner to provision the new Credential from the original trusted source, test on a workflow copy and retain the old binding for rollback. Never export decrypted credentials. The public WSDL cannot validate a token. Test access explicitly with one known procurement. Each search can consume quota.

Provide the required trusted CA to every n8n process before startup. The transport uses direct HTTPS over IPv4 to int.zakupki.gov.ru, without an application proxy or redirects. Allow outbound TCP 443 and DNS. Keep TLS verification enabled.

## Documents

Each input item represents one selection. Map the fields with expressions in the editor.

- **Get by Procurement Number** — Procurement Number = `{{ $json.reestrNumber }}`. Use a 19-digit **string** such as `0173200001426002612`. Never convert to a JavaScript number.
- **Get by Organization Region** — Organization Region = `{{ $json.orgRegion }}`, Publication Date With Offset = `{{ $json.exactDate }}`, Document Type = `{{ $json.documentType44 }}`. Example values are `63`, `2026-12-10+04:00`, `epNotificationEF2020`. Use the organization’s two-digit KLADR code and local publication date, independent of the place of performance. Enter any publicly distributed PRIZ code from nsiDocumentTypes.
- **Resume Prepared Selection** — use the v2 summary’s stored `{{ $json.continuation }}` object. No credential or signed URL belongs in this object.

Route by json.kind. Each archive item contains binary.data, archiveIndex, bytes and SHA-256. A final summary per input reports status, archiveCount for this call, expectedArchiveCount for the selection or null, error and continuation. Use pairedItem to recover the input selection. Never infer completeness from the presence of a ZIP or absence of errors.

**v1** (default) returns the full selection in one call or reports incompleteness. **v2** returns at most Page Size archives (default 10). Store each page and its cursor atomically. Use a new execution for large pages to bound retained execution history. After pending, wait at least ten seconds. After partial with no error, resume from the saved cursor. Set a workflow deadline. For errors, inspect error.retryable and retry only from a committed checkpoint. A repeat of the initial search creates a new requestId. Do not mix attempts.

If EIS lists any archives only in preparedNotDownloadPartInfo, the node checks the combined manifest against the original archive count or the saved digest. A pending cursor carries neither. Resuming with such a cursor and additional archives in that list fails with INVALID_MANIFEST before downloading. Start a separate selection in this case.

A v2 complete summary means the last page. Verify all global indices 1..N, unique dsUid values and SHA-256 of sorted uppercase IDs joined by LF without trailing LF. On replay, reject different bytes for the same requestId and dsUid. Only explicit noData produces empty. A missing summary is an interruption. See [v1](docs/contracts/v1.md) and [v2](docs/contracts/v2.md).

## Limits

Default request timeout 30 s, preparation wait 60 s (0 allows a single poll), execution budget 300 s. Default maximum ZIP 32 MiB, total ZIP budget 256 MiB, inline data budget 8 MiB encoded. SOAP limit 8 MiB. Managed binary storage is recommended. n8n returns the array at the end of execute. The node downloads sequentially, validates ZIP structure and CRC in memory and preserves original bytes. It does not interpret XML inside ZIP files or download attachments. See [security](SECURITY.md) before unpacking.
