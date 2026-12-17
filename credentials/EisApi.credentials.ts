import type { ICredentialType, INodeProperties } from 'n8n-workflow';
// EIS has no authentication-only probe. WSDL is public and searches consume quota.
// eslint-disable-next-line @n8n/community-nodes/credential-test-required
export class EisApi implements ICredentialType {
  name = 'eisApi';
  displayName = 'EIS API';
  documentationUrl = 'https://pmd.zakupki.gov.ru/pmd/lk';
  icon = { light: 'file:../icons/eis.svg', dark: 'file:../icons/eis.dark.svg' } as const;
  properties: INodeProperties[] = [
    {
      displayName: 'Individual Person Token',
      name: 'token',
      type: 'string',
      typeOptions: { password: true },
      noDataExpression: true,
      required: true,
      default: '',
    },
  ];
}
