// Type de credential « onOffice API (signé) ».
//
// n8n chiffre ces deux valeurs dans sa base (clé N8N_ENCRYPTION_KEY) et ne les affiche plus après
// l'enregistrement. Un nœud Code ou une expression ne peut pas les lire : seul le nœud
// « onOffice : appel signé » les reçoit, au moment de l'appel.
//
// Volontairement sans bloc `authenticate` : le nœud HTTP Request ne peut donc pas se servir de ce
// credential pour envoyer le jeton vers une autre adresse.

import type { ICredentialType, INodeProperties } from 'n8n-workflow';

export class OnOfficeSigneApi implements ICredentialType {
	name = 'onOfficeSigneApi';

	displayName = 'onOffice API (signé)';

	documentationUrl = 'https://apidoc.onoffice.de/';

	properties: INodeProperties[] = [
		{
			displayName: 'Jeton API (token)',
			name: 'token',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description: "Jeton de l'utilisateur API onOffice (Extras → Einstellungen → Benutzer → API-Benutzer)",
		},
		{
			displayName: 'Secret API',
			name: 'secret',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description: 'Secret du même utilisateur API, utilisé pour la signature HMAC',
		},
	];
}
