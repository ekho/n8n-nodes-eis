# Security

Report vulnerabilities privately to the maintainer listed in package.json. Include package and n8n versions and a synthetic reproduction. Never send tokens, raw SOAP, signed download URLs, credentials, production archives or exported execution history.

The only endpoint is getDocsIP on int.zakupki.gov.ru. Only HTTPS port 443 and the common/ip dstore download paths are permitted. DNS resolution uses IPv4 and checks the address at connection time. Redirects are rejected. Install trustworthy CA certificates before process startup. Disable HTTP body tracing and diagnostic interception of authenticated traffic in the host. Limit permission to use EIS API credentials and view execution data. Use a storage and retention policy appropriate to the contents of downloaded documents.

The SOAP parser refuses DTDs. ZIP validation supports single-disk non-ZIP64 stored and deflated entries, up to 10000 entries, 32 MiB per inflated entry, 256 MiB expanded per archive and 200:1 per-entry expansion. It checks paths, local and central records, sizes and CRC without filesystem extraction. An integrity check cannot authenticate the publisher. Treat content as untrusted. Enforce independent limits and path safety when extracting, and disable DTDs and external entities in downstream XML parsers. Unsupported archives fail explicitly.

Never use a continuation as authorization. Persist it alongside the verified prefix for the matching selection. A hash protects against a changed set of identifiers but does not sign a workflow input. Verify the complete manifest before applying results. Avoid automatic retries of whole workflows.
