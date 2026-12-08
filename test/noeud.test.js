// Test du nœud et du credential tels que n8n les charge (n8n-core 2.48, custom-directory-loader) :
// n8n cherche **/*.node.js et **/*.credentials.js, puis exécute `new (require(fichier).NomDuFichier)()`
// dans un contexte vm. Ici, même chargement, puis exécution avec un faux contexte n8n.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');

const DIST = path.join(__dirname, '..', 'dist');

function chargerCommeN8n(fichier) {
	const nomClasse = path.basename(fichier).replace(/\.(node|credentials)\.js$/, '');
	const chemin = fichier.replace(/\\/g, '/');
	return new vm.Script(`new (require('${chemin}').${nomClasse})()`).runInContext(vm.createContext({ require }));
}

function trouver(dossier, suffixe) {
	return fs.readdirSync(dossier, { recursive: true }).filter((f) => f.endsWith(suffixe)).map((f) => path.join(dossier, f));
}

test('n8n trouve exactement un nœud et un credential dans dist/', () => {
	assert.equal(trouver(DIST, '.node.js').length, 1);
	assert.equal(trouver(DIST, '.credentials.js').length, 1);
});

test('le credential se charge et masque ses deux champs', () => {
	const cred = chargerCommeN8n(trouver(DIST, '.credentials.js')[0]);
	assert.equal(cred.name, 'onOfficeSigneApi');
	assert.deepEqual(cred.properties.map((p) => p.name), ['token', 'secret']);
	assert.ok(cred.properties.every((p) => p.typeOptions && p.typeOptions.password === true));
	assert.equal(cred.authenticate, undefined); // inutilisable par le nœud HTTP Request
});

test('le nœud se charge, déclare le credential et ne dépend que de Node.js', () => {
	const fichier = trouver(DIST, '.node.js')[0];
	const noeud = chargerCommeN8n(fichier);
	assert.equal(noeud.description.name, 'onOfficeAppelSigne');
	assert.deepEqual(noeud.description.credentials, [{ name: 'onOfficeSigneApi', required: true }]);
	// Aucun require hors Node.js et fichiers du paquet (n8n-workflow n'est importé que pour les types).
	for (const f of trouver(DIST, '.js')) {
		const requis = [...fs.readFileSync(f, 'utf8').matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
		for (const r of requis) assert.ok(r.startsWith('node:') || r.startsWith('.'), `${f} requiert ${r}`);
	}
});

function fauxContexte({ items, actionsParItem, continuer = false, requete }) {
	return {
		getInputData: () => items,
		getCredentials: async (nom) => {
			assert.equal(nom, 'onOfficeSigneApi');
			return { token: 'jeton-essai', secret: 'secret-essai' };
		},
		getNodeParameter: (nom, i) => actionsParItem[i],
		continueOnFail: () => continuer,
		helpers: { httpRequest: requete },
	};
}

const READ = 'urn:onoffice-de-ns:smart:2.5:smartml:action:read';

test('execute : un item de sortie par item d’entrée, { status, results }, sans jeton', async () => {
	const noeud = chargerCommeN8n(trouver(DIST, '.node.js')[0]);
	const requete = async (o) => {
		if (o.method === 'GET') {
			assert.equal(o.returnFullResponse, true);
			return { headers: { date: new Date().toUTCString() } };
		}
		assert.equal(o.json, true);
		assert.equal(o.body.token, 'jeton-essai');
		return { status: { code: 200 }, response: { results: o.body.request.actions.map((a) => ({ id: a.identifier })) } };
	};
	const ctx = fauxContexte({
		items: [{ json: {} }, { json: {} }],
		actionsParItem: [
			[{ actionid: READ, resourcetype: 'estate', identifier: 'a' }],
			JSON.stringify([{ actionid: READ, resourcetype: 'address', identifier: 'b' }]), // texte JSON accepté
		],
		requete,
	});
	const [sortie] = await noeud.execute.call(ctx);
	assert.equal(sortie.length, 2);
	assert.deepEqual(sortie[0].json.results, [{ id: 'a' }]);
	assert.deepEqual(sortie[1].json.results, [{ id: 'b' }]);
	assert.deepEqual(sortie.map((s) => s.pairedItem), [{ item: 0 }, { item: 1 }]);
	assert.ok(!JSON.stringify(sortie).includes('jeton-essai'));
});

test('erreur réseau : jeton et secret masqués dans le message', async () => {
	const noeud = chargerCommeN8n(trouver(DIST, '.node.js')[0]);
	const requete = async (o) => {
		if (o.method === 'GET') return { headers: {} };
		throw new Error(`échec avec ${JSON.stringify(o.body)} secret-essai`);
	};
	const ctx = fauxContexte({ items: [{ json: {} }], actionsParItem: [[{ actionid: READ, resourcetype: 'estate' }]], requete });
	await assert.rejects(noeud.execute.call(ctx), (e) => {
		assert.ok(!e.message.includes('jeton-essai') && !e.message.includes('secret-essai'));
		assert.ok(e.message.includes('***'));
		return true;
	});
	const ctx2 = fauxContexte({ items: [{ json: {} }], actionsParItem: [[{ actionid: READ, resourcetype: 'estate' }]], requete, continuer: true });
	const [sortie] = await noeud.execute.call(ctx2);
	assert.ok(sortie[0].json.error.includes('***'));
	assert.ok(!sortie[0].json.error.includes('jeton-essai'));
});
