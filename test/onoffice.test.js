// Tests de la logique d'appel, avec un faux serveur onOffice (aucun appel réseau, aucune vraie clé).
// Lancer : npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const { signer, appelerOnOffice, ecartHorloge, URL_API, URL_HEURE } = require('../dist/lib/onoffice.js');

const IDS = { token: 'jeton-essai', secret: 'secret-essai' };
const READ = 'urn:onoffice-de-ns:smart:2.5:smartml:action:read';
const MAINTENANT = () => 1_700_000_000_000;

// Faux serveur : répond à l'heure et aux POST, garde une trace des requêtes reçues.
function fauxServeur({ date = 'Tue, 14 Nov 2023 22:13:30 GMT', enregistrements = 0 } = {}) {
	const posts = [];
	const requete = async (o) => {
		if (o.method === 'GET') {
			assert.equal(o.url, URL_HEURE);
			return { headers: { Date: date }, body: '', statusCode: 200 };
		}
		assert.equal(o.url, URL_API);
		posts.push(o.body);
		const results = o.body.request.actions.map((a) => {
			const p = a.parameters || {};
			if ('listoffset' in p) {
				const n = Math.max(0, Math.min(p.listlimit, enregistrements - p.listoffset));
				const records = Array.from({ length: n }, (_, k) => ({ id: p.listoffset + k }));
				return { identifier: a.identifier, status: { errorcode: 0 }, data: { records } };
			}
			return { identifier: a.identifier, status: { errorcode: 0 }, data: { echo: a.identifier } };
		});
		return { status: { code: 200 }, response: { results } };
	};
	return { requete, posts };
}

test('signature HMAC v2 identique au calcul Python de référence', () => {
	// python: base64(hmac.new(b'secret-essai', b'1700000000jeton-essaiestate' + READ, sha256))
	assert.equal(signer('secret-essai', 1700000000, 'jeton-essai', 'estate', READ), '5RRGKgfu/yN2Ml2qLl2HLKjqVeKLYuxq0Rwoh19PBpQ=');
});

test("écart d'horloge lu dans l'en-tête Date d'onOffice", async () => {
	const { requete } = fauxServeur({ date: 'Tue, 14 Nov 2023 22:13:30 GMT' }); // = 1700000010 s
	assert.equal(await ecartHorloge(requete, MAINTENANT), 10);
	const sansDate = async () => ({ headers: {} });
	assert.equal(await ecartHorloge(sansDate, MAINTENANT), 0);
	const enPanne = async () => { throw new Error('réseau'); };
	assert.equal(await ecartHorloge(enPanne, MAINTENANT), 0);
});

test('23 actions simples : 3 paquets (10, 10, 3), résultats dans le même ordre', async () => {
	const { requete, posts } = fauxServeur();
	const actions = Array.from({ length: 23 }, (_, i) => ({ actionid: READ, resourcetype: 'estate', identifier: `a${i}` }));
	const r = await appelerOnOffice(requete, IDS, actions, MAINTENANT);
	assert.deepEqual(posts.map((p) => p.request.actions.length), [10, 10, 3]);
	assert.deepEqual(r.results.map((x) => x.data.echo), actions.map((a) => a.identifier));
	assert.deepEqual(r.status, { code: 200 });
	// Chaque action porte un horodatage corrigé (+10 s) et sa signature.
	const a0 = posts[0].request.actions[0];
	assert.equal(a0.timestamp, 1700000010);
	assert.equal(a0.hmac_version, '2');
	assert.equal(a0.hmac, signer('secret-essai', 1700000010, 'jeton-essai', 'estate', READ));
});

test('action paginée : pages lues jusqu’à la page incomplète, enregistrements regroupés', async () => {
	const { requete, posts } = fauxServeur({ enregistrements: 11 });
	const actions = [
		{ actionid: READ, resourcetype: 'estate', identifier: 'biens', paginate: { pageSize: 3, maxOffset: 100 }, parameters: { data: ['Id'] } },
	];
	const r = await appelerOnOffice(requete, IDS, actions, MAINTENANT);
	assert.equal(r.results[0].data.records.length, 11);
	assert.deepEqual(r.results[0].data.records.map((x) => x.id), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
	assert.deepEqual(posts.map((p) => p.request.actions[0].parameters.listoffset), [0, 3, 6, 9]);
	assert.equal(posts[0].request.actions[0].identifier, 'biens0');
	assert.deepEqual(posts[0].request.actions[0].parameters.data, ['Id']);
	assert.equal(r.status, null); // pas d'action simple, donc pas de statut général
});

test('mélange simples + paginée : chaque résultat reste à sa place', async () => {
	const { requete } = fauxServeur({ enregistrements: 2 });
	const actions = [
		{ actionid: READ, resourcetype: 'estate', identifier: 'x' },
		{ actionid: READ, resourcetype: 'estate', identifier: 'p', paginate: { pageSize: 5 } },
		{ actionid: READ, resourcetype: 'address', identifier: 'y' },
	];
	const r = await appelerOnOffice(requete, IDS, actions, MAINTENANT);
	assert.equal(r.results[0].data.echo, 'x');
	assert.equal(r.results[1].data.records.length, 2);
	assert.equal(r.results[2].data.echo, 'y');
});

test('erreur onOffice sur une page : statut remonté, lecture arrêtée', async () => {
	const requete = async (o) => {
		if (o.method === 'GET') return { headers: {} };
		return { status: { code: 200 }, response: { results: [{ status: { errorcode: 74, message: 'erreur' } }] } };
	};
	const r = await appelerOnOffice(requete, IDS, [{ actionid: READ, resourcetype: 'estate', paginate: { pageSize: 2 } }], MAINTENANT);
	assert.deepEqual(r.results[0].status, { errorcode: 74, message: 'erreur' });
	assert.equal(r.results[0].data.records.length, 0);
});

test('ni le jeton ni le secret ne figurent dans la réponse', async () => {
	const { requete } = fauxServeur({ enregistrements: 4 });
	const r = await appelerOnOffice(requete, IDS, [
		{ actionid: READ, resourcetype: 'estate' },
		{ actionid: READ, resourcetype: 'estate', paginate: { pageSize: 2 } },
	], MAINTENANT);
	const texte = JSON.stringify(r);
	assert.ok(!texte.includes(IDS.token));
	assert.ok(!texte.includes(IDS.secret));
});

test('actions mal formées ou credential incomplet : message clair', async () => {
	const { requete } = fauxServeur();
	await assert.rejects(appelerOnOffice(requete, IDS, { pas: 'une liste' }, MAINTENANT), /doit être une liste/);
	await assert.rejects(appelerOnOffice(requete, IDS, [{ resourcetype: 'estate' }], MAINTENANT), /actionid/);
	await assert.rejects(appelerOnOffice(requete, IDS, [{ actionid: READ }], MAINTENANT), /resourcetype/);
	await assert.rejects(appelerOnOffice(requete, { token: '', secret: 'x' }, [], MAINTENANT), /jeton et le secret/);
});
