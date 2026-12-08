// Nœud « onOffice : appel signé ».
//
// Entrée : un item par appel, avec une liste d'actions onOffice (par défaut {{ $json.actions }}).
// Sortie : un item par entrée, { status, results }, results[i] = réponse à la i-ème action.
// Le jeton et le secret viennent du credential « onOffice API (signé) » et ne sortent jamais du nœud.
//
// Aucun import exécuté depuis n8n-workflow (seulement des types) : le fichier compilé n'a besoin
// de rien d'autre que Node.js, ce qui permet de le déposer tel quel dans le dossier « custom » de n8n.

import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';

import { appelerOnOffice, type OptionsRequete } from '../../lib/onoffice';

export class OnOfficeAppelSigne implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'onOffice : appel signé',
		name: 'onOfficeAppelSigne',
		icon: 'fa:key',
		group: ['transform'],
		version: 1,
		subtitle: '={{ "actions onOffice signées" }}',
		description: "Envoie des actions à l'API onOffice, signées avec le jeton et le secret du credential",
		defaults: { name: 'onOffice : appel signé' },
		inputs: ['main'],
		outputs: ['main'],
		credentials: [{ name: 'onOfficeSigneApi', required: true }],
		properties: [
			{
				displayName: 'Actions',
				name: 'actions',
				type: 'json',
				default: '={{ $json.actions }}',
				required: true,
				description:
					'Liste des actions onOffice : [{ actionid, resourcetype, resourceid?, identifier?, parameters?, paginate? }]. ' +
					'paginate: { pageSize, maxOffset } lit toutes les pages.',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const sortie: INodeExecutionData[] = [];

		const credential = await this.getCredentials('onOfficeSigneApi');
		const identifiants = { token: String(credential.token ?? ''), secret: String(credential.secret ?? '') };

		// Client HTTP de n8n, adapté à la forme attendue par la logique d'appel.
		const requete = (options: OptionsRequete) => {
			const opts: IHttpRequestOptions = { method: options.method, url: options.url };
			if (options.body !== undefined) {
				opts.body = options.body as IDataObject;
				opts.json = true;
			}
			if (options.reponseComplete) {
				opts.returnFullResponse = true;
				opts.ignoreHttpStatusErrors = true;
			}
			return this.helpers.httpRequest(opts);
		};

		for (let i = 0; i < items.length; i++) {
			try {
				let actions = this.getNodeParameter('actions', i) as unknown;
				if (typeof actions === 'string') actions = JSON.parse(actions);
				const reponse = await appelerOnOffice(requete, identifiants, actions);
				sortie.push({ json: reponse as unknown as IDataObject, pairedItem: { item: i } });
			} catch (erreur) {
				// Message d'erreur nettoyé : ni jeton ni secret, même si une bibliothèque les avait recopiés.
				const message = masquer((erreur as Error).message ?? String(erreur), identifiants);
				if (this.continueOnFail()) {
					sortie.push({ json: { error: message }, pairedItem: { item: i } });
					continue;
				}
				throw new Error(message);
			}
		}

		return [sortie];
	}
}

function masquer(texte: string, ids: { token: string; secret: string }): string {
	let resultat = texte;
	for (const valeur of [ids.token, ids.secret]) {
		if (valeur) resultat = resultat.split(valeur).join('***');
	}
	return resultat;
}
