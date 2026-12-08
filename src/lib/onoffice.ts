// Logique d'appel signé à l'API onOffice, sans dépendance à n8n.
//
// Elle reprend le comportement d'un sous-workflow « appel signé » fait avec des nœuds Code et Crypto :
// - heure prise sur le serveur onOffice (la signature n'est valable que ±120 s autour de son heure) ;
// - signature HMAC version 2 de chaque action ;
// - actions simples envoyées par paquets de 10, 4 paquets en parallèle, résultats remis dans l'ordre ;
// - actions avec `paginate` lues page par page (4 pages en parallèle) jusqu'à une page incomplète.
//
// Comparaison Python : c'est un module avec une fonction `appeler_onoffice(requete, identifiants, actions)`.
// `requete` est passé en paramètre (injection) : n8n donne son client HTTP, les tests donnent un faux serveur.

import { createHmac } from 'node:crypto';

export const URL_API = 'https://api.onoffice.de/api/latest/api.php';
export const URL_HEURE = 'https://api.onoffice.de/api/stable/api.php';
export const TAILLE_PAQUET = 10;
export const PARALLELE = 4;

export interface Identifiants {
	token: string;
	secret: string;
}

export interface ActionOnOffice {
	actionid: string;
	resourcetype: string;
	resourceid?: string | number;
	identifier?: string;
	parameters?: Record<string, unknown>;
	paginate?: { pageSize?: number; maxOffset?: number };
}

export interface OptionsRequete {
	method: 'GET' | 'POST';
	url: string;
	body?: unknown;
	/** true : renvoie { headers, body, statusCode } au lieu du seul corps. */
	reponseComplete?: boolean;
}

/** Client HTTP fourni par l'appelant (n8n ou un test). */
export type Requete = (options: OptionsRequete) => Promise<any>;

export interface ReponseOnOffice {
	status: unknown;
	results: unknown[];
}

/**
 * Signature HMAC v2 d'onOffice :
 * base64( HMAC-SHA256( secret, horodatage + jeton + type de ressource + action ) ).
 * En Python : base64.b64encode(hmac.new(secret, f"{ts}{token}{type}{action}".encode(), sha256).digest())
 */
export function signer(
	secret: string,
	horodatage: number,
	token: string,
	resourcetype: string,
	actionid: string,
): string {
	return createHmac('sha256', secret)
		.update(`${horodatage}${token}${resourcetype}${actionid}`)
		.digest('base64');
}

/**
 * Écart (en secondes) entre l'heure d'onOffice et l'horloge locale.
 * L'heure d'onOffice est lue dans l'en-tête HTTP « Date » de sa réponse.
 * Sans en-tête lisible, on garde l'horloge locale (écart 0).
 */
export async function ecartHorloge(requete: Requete, maintenant: () => number = Date.now): Promise<number> {
	let reponse: any;
	try {
		reponse = await requete({ method: 'GET', url: URL_HEURE, reponseComplete: true });
	} catch {
		return 0;
	}
	const date = lireEntete(reponse?.headers, 'date');
	const heureOnOffice = date ? Date.parse(date) : NaN;
	if (Number.isNaN(heureOnOffice)) return 0;
	return Math.round((heureOnOffice - maintenant()) / 1000);
}

function lireEntete(entetes: Record<string, unknown> | undefined, nom: string): string | undefined {
	if (!entetes) return undefined;
	for (const [cle, valeur] of Object.entries(entetes)) {
		if (cle.toLowerCase() === nom) return Array.isArray(valeur) ? String(valeur[0]) : String(valeur);
	}
	return undefined;
}

/** Contrôle la forme des actions reçues et renvoie un message clair en cas d'erreur. */
export function verifierActions(actions: unknown): ActionOnOffice[] {
	if (!Array.isArray(actions)) {
		throw new Error('« actions » doit être une liste : { actions: [ { actionid, resourcetype, … } ] }');
	}
	actions.forEach((a, i) => {
		if (!a || typeof a !== 'object') throw new Error(`Action n° ${i + 1} : ce n'est pas un objet.`);
		const action = a as Record<string, unknown>;
		if (typeof action.actionid !== 'string' || !action.actionid) {
			throw new Error(`Action n° ${i + 1} : « actionid » manquant.`);
		}
		if (typeof action.resourcetype !== 'string' || !action.resourcetype) {
			throw new Error(`Action n° ${i + 1} : « resourcetype » manquant.`);
		}
	});
	return actions as ActionOnOffice[];
}

/**
 * Envoie les actions à onOffice et renvoie { status, results }.
 * results[i] = réponse à actions[i]. Le jeton et le secret ne figurent jamais dans le retour.
 */
export async function appelerOnOffice(
	requete: Requete,
	identifiants: Identifiants,
	actionsRecues: unknown,
	maintenant: () => number = Date.now,
): Promise<ReponseOnOffice> {
	const actions = verifierActions(actionsRecues);
	const { token, secret } = identifiants;
	if (!token || !secret) throw new Error('Le credential onOffice doit contenir le jeton et le secret.');

	const ecart = await ecartHorloge(requete, maintenant);
	// Horodatage recalculé à chaque envoi : une longue pagination reste dans la marge de ±120 s.
	const horodatage = () => Math.floor(maintenant() / 1000) + ecart;

	const construire = (action: ActionOnOffice, parametres: Record<string, unknown>, identifiant?: string) => {
		const ts = horodatage();
		return {
			actionid: action.actionid,
			resourcetype: action.resourcetype,
			resourceid: action.resourceid ?? '',
			identifier: identifiant ?? action.identifier ?? '',
			timestamp: ts,
			hmac_version: '2',
			hmac: signer(secret, ts, token, action.resourcetype, action.actionid),
			parameters: parametres,
		};
	};
	const envoyer = (lot: unknown[]) =>
		requete({ method: 'POST', url: URL_API, body: { token, request: { actions: lot } } });

	const results: unknown[] = new Array(actions.length).fill(null);
	let statusGeneral: unknown = null;

	// 1) Actions simples : paquets de 10, 4 paquets en parallèle.
	const simples = actions.map((action, i) => ({ action, i })).filter(({ action }) => !action.paginate);
	const paquets: { action: ActionOnOffice; i: number }[][] = [];
	for (let c = 0; c < simples.length; c += TAILLE_PAQUET) paquets.push(simples.slice(c, c + TAILLE_PAQUET));
	for (let c = 0; c < paquets.length; c += PARALLELE) {
		const groupe = paquets.slice(c, c + PARALLELE);
		const reponses = await Promise.all(
			groupe.map((paquet) => envoyer(paquet.map(({ action }) => construire(action, action.parameters ?? {})))),
		);
		reponses.forEach((reponse: any, g) => {
			if (statusGeneral === null) statusGeneral = reponse?.status ?? null;
			const rs: unknown[] = reponse?.response?.results ?? [];
			groupe[g].forEach(({ i }, k) => {
				results[i] = rs[k] ?? null;
			});
		});
	}

	// 2) Actions paginées : 4 pages en parallèle jusqu'à une page incomplète ou une erreur.
	for (let i = 0; i < actions.length; i++) {
		const action = actions[i];
		if (!action.paginate) continue;
		const taille = action.paginate.pageSize || 500;
		const maximum = action.paginate.maxOffset || 5000;
		const enregistrements: unknown[] = [];
		let status: unknown = { errorcode: 0, message: 'OK' };
		let fini = false;
		for (let debut = 0; debut < maximum && !fini; debut += taille * PARALLELE) {
			const decalages = [0, 1, 2, 3].map((k) => debut + k * taille).filter((d) => d < maximum);
			const pages = await Promise.all(
				decalages.map((d) =>
					envoyer([
						construire(
							action,
							{ ...(action.parameters ?? {}), listlimit: taille, listoffset: d },
							(action.identifier || 'p') + d,
						),
					]),
				),
			);
			for (const page of pages as any[]) {
				const r = page?.response?.results?.[0] ?? {};
				if (r.status && r.status.errorcode) {
					status = r.status;
					fini = true;
					break;
				}
				const recs: unknown[] = r?.data?.records ?? [];
				enregistrements.push(...recs);
				if (recs.length < taille) fini = true;
			}
		}
		results[i] = {
			actionid: action.actionid,
			resourcetype: action.resourcetype,
			identifier: action.identifier ?? '',
			status,
			data: { records: enregistrements },
		};
	}

	return { status: statusGeneral, results };
}
