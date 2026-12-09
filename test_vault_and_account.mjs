import assert from 'node:assert/strict';
import { readVaultMetadata, saveVault, loadVault, lockVaultInMemory } from './src/lib/platform/vault.ts';

// Minimal in-memory IndexedDB + WebCrypto/WASM mock for Node unit tests
const stores = new Map();
function getStore(name) {
	if (!stores.has(name)) stores.set(name, new Map());
	return stores.get(name);
}

globalThis.indexedDB = {
	open() {
		const req = {};
		queueMicrotask(() => {
			const db = {
				close: () => {},
				objectStoreNames: { contains: (n) => stores.has(n) },
				createObjectStore: (n) => {
					getStore(n);
				},
				transaction: (names) => {
					const name = Array.isArray(names) ? names[0] : names;
					const tx = {
						objectStore: (n) => ({
							get: (k) => {
								const r = {};
								queueMicrotask(() => {
									r.result = getStore(n).get(k);
									r.onsuccess?.();
								});
								return r;
							},
							put: (v, k) => {
								const r = {};
								const key = k !== undefined ? k : (v?.id ?? v?.hash);
								queueMicrotask(() => {
									getStore(n).set(key, v);
									r.onsuccess?.();
								});
								return r;
							},
							delete: (k) => {
								const r = {};
								queueMicrotask(() => {
									getStore(n).delete(k);
									r.onsuccess?.();
								});
								return r;
							}
						}),
						oncomplete: null,
						onerror: null
					};
					queueMicrotask(() => tx.oncomplete?.());
					return tx;
				}
			};
			req.result = db;
			req.onupgradeneeded?.({ target: req });
			req.onsuccess?.({ target: req });
		});
		return req;
	}
};

// Mock WASM vault crypto functions for deterministic round-trip testing
globalThis.cotilla = {
	deriveVaultKeyArgon2id(passphrase, salt) {
		const out = new Uint8Array(32);
		for (let i = 0; i < 32; i++) {
			out[i] = (passphrase.charCodeAt(i % passphrase.length) ^ salt[i % salt.length]) & 0xff;
		}
		return out;
	},
	encryptVault(key, metaJson, payloadJson) {
		const meta = JSON.parse(metaJson);
		const keyHex = Buffer.from(key).toString('hex');
		return JSON.stringify({
			...meta,
			nonce_b64: Buffer.from('mocknonce123').toString('base64'),
			ciphertext_b64: Buffer.from(keyHex + '::' + payloadJson).toString('base64')
		});
	},
	decryptVault(key, envJson) {
		const env = JSON.parse(envJson);
		const raw = Buffer.from(env.ciphertext_b64, 'base64').toString('utf8');
		const keyHex = Buffer.from(key).toString('hex');
		if (!raw.startsWith(keyHex + '::')) {
			return JSON.stringify({ error: 'wrong passphrase' });
		}
		return raw.slice(keyHex.length + 2);
	}
};

// 1. Empty vault reports exists: false
const emptyMeta = await readVaultMetadata();
assert.equal(emptyMeta.exists, false);
assert.equal(emptyMeta.lockMode, 'none');

// 2. Save unlocked vault ('none') with 2 accounts, reload and verify
const samplePayload = {
	active_account_id: 'master_alice',
	accounts: {
		master_alice: {
			master_pub: 'master_alice',
			master_seed_b64: 'seedA',
			device_id: 'devA',
			device_label: 'Alice Web',
			device_sign_priv: 'privA',
			device_enc_priv: 'encA',
			device_cert: null,
			sync_room_id: 'sync-alice',
			sync_bootstrap_key: 'keyA',
			created_at: 1000,
			updated_at: 1000
		},
		master_bob: {
			master_pub: 'master_bob',
			master_seed_b64: 'seedB',
			device_id: 'devB',
			device_label: 'Bob Web',
			device_sign_priv: 'privB',
			device_enc_priv: 'encB',
			device_cert: null,
			sync_room_id: 'sync-bob',
			sync_bootstrap_key: 'keyB',
			created_at: 2000,
			updated_at: 2000
		}
	}
};
await saveVault(samplePayload, { lockMode: 'none' });
const metaNone = await readVaultMetadata();
assert.equal(metaNone.exists, true);
assert.equal(metaNone.lockMode, 'none');

const loadedNone = await loadVault();
assert.equal(loadedNone.active_account_id, 'master_alice');
assert.equal(Object.keys(loadedNone.accounts).length, 2);

// 3. Re-encrypt with passphrase lock ('passphrase'), lock RAM, verify wrong passphrase fails and right passphrase succeeds
await saveVault(samplePayload, { lockMode: 'passphrase', passphrase: 'correct horse battery staple' });
lockVaultInMemory();
const metaPass = await readVaultMetadata();
assert.equal(metaPass.exists, true);
assert.equal(metaPass.lockMode, 'passphrase');

await assert.rejects(() => loadVault('wrong-passphrase'), /wrong passphrase/);
const loadedPass = await loadVault('correct horse battery staple');
assert.equal(loadedPass.active_account_id, 'master_alice');
assert.equal(loadedPass.accounts.master_bob.device_label, 'Bob Web');

console.log('test_vault_and_account.mjs: ALL PASSED');
