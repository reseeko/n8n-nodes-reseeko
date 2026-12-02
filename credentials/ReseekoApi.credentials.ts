import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	Icon,
	INodeProperties,
} from 'n8n-workflow';

export class ReseekoApi implements ICredentialType {
	name = 'reseekoApi';

	displayName = 'Reseeko API';

	icon: Icon = { light: 'file:../nodes/Reseeko/reseeko.svg', dark: 'file:../nodes/Reseeko/reseeko.dark.svg' };

	documentationUrl = 'https://reseeko.com/docs#n8n';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description: 'Starts with rsko_. Create or rotate it in Reseeko under Settings → API & Zapier.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
				'Reseeko-Schema': '1',
				Accept: 'application/json',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://reseeko.com',
			url: '/api/v1/me',
		},
	};
}
