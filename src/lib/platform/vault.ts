/**
 * Secure Multi-Account Vault for Browser & Single-File HTML (`file://`).
 *
 * - Never writes secrets to localStorage or sessionStorage.
 * - Default (`lock_mode: "none"`): encrypts VaultPayload in IndexedDB using a
 *   non-extractable WebCrypto AES-256-GCM CryptoKey stored in IndexedDB `keys`.
 * - Optional Vault Lock (`passkey_prf` on HTTPS origins; `passphrase` via WASM
 *   Argon2id + XChaCha20-Poly1305 everywhere including `file://`).
 */

export type VaultLockMode = 'none' | 'passphrase' | 'passkey_prf';

export interface GroupProperties {
	room_id: string;
	type: 'text' | 'binary';
	name?: string;
	description?: string;
	creator_master_pub?: string;
	creator_session_pub?: string;
	revision: number;
	updated_at: number;
	signer_pub: string;
	signature: string;
}

export interface UserProfile {
	master_pub?: string;
	session_pub: string;
	display_name?: string;
	status?: string;
	avatar_hash?: string;
	avatar_mime?: string;
	avatar_size?: number;
	updated_at: number;
	signature: string;
}

export interface DeviceCert {
	master_sign_pub: string;
	master_enc_pub: string;
	device_sign_pub: string;
	device_enc_pub: string;
	device_id: string;
	label?: string;
	issued_at: number;
	signature: string;
}

export interface DeviceRevocation {
	master_sign_pub: string;
	device_sign_pub: string;
	device_id: string;
	revoked_at: number;
	reason?: string;
	signature: string;
}

export interface SavedRoomRecord {
	room_id: string;
	bootstrap_key: string;
	group_props?: GroupProperties;
	joined_at: number;
	removed_at?: number;
}

export interface SavedDMRecord {
	scope_id: string;
	room_key: string;
	peer_master_pub?: string;
	peer_addr?: string;
	title?: string;
	joined_at: number;
	removed_at?: number;
}

export interface KnownDeviceRecord {
	device_id: string;
	device_sign_pub: string;
	device_enc_pub: string;
	label: string;
	cert?: DeviceCert;
	added_at: number;
	last_seen_at?: number;
}

export interface StoredAccount {
	master_pub: string;
	master_seed_b64: string;
	device_id: string;
	device_label: string;
	device_sign_priv: string;
	device_enc_priv: string;
	device_cert: DeviceCert;
	sync_room_id: string;
	sync_bootstrap_key: string;
	profile?: UserProfile;
	avatar_bytes?: string | number[];
	saved_rooms?: Record<string, SavedRoomRecord>;
	saved_dms?: Record<string, SavedDMRecord>;
	known_devices?: Record<string, KnownDeviceRecord>;
	revoked_devices?: Record<string, DeviceRevocation>;
	created_at: number;
	updated_at: number;
}

export interface VaultPayload {
	active_account_id?: string;
	accounts: Record<string, StoredAccount>;
}

export interface VaultRecord {
	id: 'primary';
	lockMode: VaultLockMode;
	iv?: Uint8Array;
	ciphertext?: Uint8Array;
	envelopeJson?: string; // Used for WASM Argon2id XChaCha20-Poly1305 VaultEnvelope
	prfCredentialId?: string;
	saltB64?: string;
	updatedAt: number;
}

export interface CachedAvatarRecord {
	hash: string;
	mime: string;
	bytes: Uint8Array;
	lastAccessedAt: number;
}

const DB_NAME = 'cotilla_vault_db';
const DB_VERSION = 1;
const STORE_KEYS = 'keys';
const STORE_VAULT = 'vault';
const STORE_AVATARS = 'avatars';
const DEVICE_WRAP_KEY_ID = 'device_wrap_key';
const MAX_CACHED_AVATARS = 256;

// Private closure-held unlock key (never attached to window).
let unlockedLockKey: CryptoKey | null = null;
let unlockedPassphraseKey: Uint8Array | null = null;

export function supportsPasskeyPRF(): boolean {
	if (typeof window === 'undefined') return false;
	return (
		window.isSecureContext &&
		typeof PublicKeyCredential !== 'undefined' &&
		typeof navigator !== 'undefined' &&
		!!navigator.credentials &&
		window.location?.protocol !== 'file:'
	);
}

function bytesToBase64Url(bytes: Uint8Array): string {
	let bin = '';
	for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64: string): Uint8Array {
	const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
	const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + pad);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function openVaultDB(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		if (typeof indexedDB === 'undefined') {
			reject(new Error('IndexedDB is unavailable'));
			return;
		}
		const req = indexedDB.open(DB_NAME, DB_VERSION);
		req.onupgradeneeded = () => {
			const db = req.result;
			if (!db.objectStoreNames.contains(STORE_KEYS)) db.createObjectStore(STORE_KEYS);
			if (!db.objectStoreNames.contains(STORE_VAULT)) db.createObjectStore(STORE_VAULT, { keyPath: 'id' });
			if (!db.objectStoreNames.contains(STORE_AVATARS)) db.createObjectStore(STORE_AVATARS, { keyPath: 'hash' });
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error || new Error('Failed to open vault DB'));
	});
}

function idbGet<T>(db: IDBDatabase, store: string, key: IDBValidKey): Promise<T | undefined> {
	return new Promise((resolve, reject) => {
		const tx = db.transaction(store, 'readonly');
		const req = tx.objectStore(store).get(key);
		req.onsuccess = () => resolve(req.result as T | undefined);
		req.onerror = () => reject(req.error);
	});
}

function idbPut(db: IDBDatabase, store: string, val: unknown, key?: IDBValidKey): Promise<void> {
	return new Promise((resolve, reject) => {
		const tx = db.transaction(store, 'readwrite');
		const os = tx.objectStore(store);
		const req = key !== undefined ? os.put(val, key) : os.put(val);
		req.onsuccess = () => resolve();
		req.onerror = () => reject(req.error);
	});
}

async function getOrCreateDeviceWrapKey(db: IDBDatabase): Promise<CryptoKey> {
	const existing = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_WRAP_KEY_ID);
	if (existing) return existing;
	const key = await crypto.subtle.generateKey(
		{ name: 'AES-GCM', length: 256 },
		false, // non-extractable!
		['encrypt', 'decrypt']
	);
	await idbPut(db, STORE_KEYS, key, DEVICE_WRAP_KEY_ID);
	return key;
}

async function deriveWebCryptoAesKeyFromRaw(raw32: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
	const baseKey = await crypto.subtle.importKey('raw', raw32 as BufferSource, 'HKDF', false, ['deriveKey']);
	return crypto.subtle.deriveKey(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: salt as BufferSource,
			info: new TextEncoder().encode('cotilla-vault-prf-v1')
		},
		baseKey,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);
}

export function lockVaultInMemory(): void {
	unlockedLockKey = null;
	if (unlockedPassphraseKey) {
		unlockedPassphraseKey.fill(0);
		unlockedPassphraseKey = null;
	}
}

export async function readVaultMetadata(): Promise<{ exists: boolean; lockMode: VaultLockMode; prfCredentialId?: string; saltB64?: string }> {
	try {
		const db = await openVaultDB();
		const rec = await idbGet<VaultRecord>(db, STORE_VAULT, 'primary');
		db.close();
		if (!rec) return { exists: false, lockMode: 'none' };
		return {
			exists: true,
			lockMode: rec.lockMode || 'none',
			prfCredentialId: rec.prfCredentialId,
			saltB64: rec.saltB64
		};
	} catch {
		return { exists: false, lockMode: 'none' };
	}
}

export async function loadVault(passphrase?: string): Promise<VaultPayload | null> {
	const db = await openVaultDB();
	try {
		const rec = await idbGet<VaultRecord>(db, STORE_VAULT, 'primary');
		if (!rec) return null;

		if (rec.lockMode === 'passphrase') {
			if (!rec.envelopeJson) return null;
			const wasm = (globalThis as any).cotilla;
			if (!wasm?.decryptVault || !wasm?.deriveVaultKeyArgon2id) {
				throw new Error('WASM crypto not initialized for passphrase vault');
			}
			let key = unlockedPassphraseKey;
			if (!key) {
				if (!passphrase || !rec.saltB64) throw new Error('VAULT_LOCKED');
				const salt = base64UrlToBytes(rec.saltB64);
				key = wasm.deriveVaultKeyArgon2id(passphrase, salt) as Uint8Array;
			}
			const decRaw = wasm.decryptVault(key, rec.envelopeJson);
			const parsed = JSON.parse(decRaw);
			if (parsed?.error) throw new Error(parsed.error);
			unlockedPassphraseKey = key;
			return { active_account_id: parsed.active_account_id || '', accounts: parsed.accounts || {} };
		}

		if (rec.lockMode === 'passkey_prf') {
			if (!rec.iv || !rec.ciphertext) return null;
			if (!unlockedLockKey) {
				await unlockWithPasskeyPRF(rec.prfCredentialId || '', rec.saltB64 || '');
			}
			const plain = await crypto.subtle.decrypt(
				{ name: 'AES-GCM', iv: rec.iv as BufferSource },
				unlockedLockKey!,
				rec.ciphertext as BufferSource
			);
			const parsed = JSON.parse(new TextDecoder().decode(plain));
			return { active_account_id: parsed.active_account_id || '', accounts: parsed.accounts || {} };
		}

		// Default: lockMode === 'none' wrapped by non-extractable IndexedDB CryptoKey
		if (!rec.iv || !rec.ciphertext) return null;
		const wrapKey = await getOrCreateDeviceWrapKey(db);
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: rec.iv as BufferSource },
			wrapKey,
			rec.ciphertext as BufferSource
		);
		const parsed = JSON.parse(new TextDecoder().decode(plain));
		return { active_account_id: parsed.active_account_id || '', accounts: parsed.accounts || {} };
	} finally {
		db.close();
	}
}

export async function saveVault(
	payload: VaultPayload,
	opts?: { lockMode?: VaultLockMode; passphrase?: string; prfCredentialId?: string; saltB64?: string }
): Promise<void> {
	const db = await openVaultDB();
	try {
		const existing = await idbGet<VaultRecord>(db, STORE_VAULT, 'primary');
		const lockMode: VaultLockMode = opts?.lockMode ?? existing?.lockMode ?? 'none';

		if (lockMode === 'passphrase') {
			const wasm = (globalThis as any).cotilla;
			if (!wasm?.encryptVault || !wasm?.deriveVaultKeyArgon2id) {
				throw new Error('WASM crypto not initialized for passphrase vault');
			}
			let saltB64 = opts?.saltB64 || existing?.saltB64;
			if (!saltB64 || opts?.passphrase) {
				const salt = crypto.getRandomValues(new Uint8Array(16));
				saltB64 = bytesToBase64Url(salt);
			}
			let key = unlockedPassphraseKey;
			if (opts?.passphrase) {
				key = wasm.deriveVaultKeyArgon2id(opts.passphrase, base64UrlToBytes(saltB64)) as Uint8Array;
				unlockedPassphraseKey = key;
			}
			if (!key) throw new Error('Vault passphrase key is locked');
			const metaJson = JSON.stringify({
				v: 1,
				lock_mode: 'passphrase',
				kdf: 'argon2id',
				salt_b64: saltB64
			});
			const envJson = wasm.encryptVault(key, metaJson, JSON.stringify(payload));
			const check = JSON.parse(envJson);
			if (check?.error) throw new Error(check.error);
			await idbPut(db, STORE_VAULT, {
				id: 'primary',
				lockMode: 'passphrase',
				envelopeJson: envJson,
				saltB64,
				updatedAt: Date.now()
			} satisfies VaultRecord);
			return;
		}

		if (lockMode === 'passkey_prf') {
			if (!unlockedLockKey) throw new Error('Passkey PRF key not unlocked');
			const iv = crypto.getRandomValues(new Uint8Array(12));
			const ct = new Uint8Array(
				await crypto.subtle.encrypt(
					{ name: 'AES-GCM', iv },
					unlockedLockKey,
					new TextEncoder().encode(JSON.stringify(payload))
				)
			);
			await idbPut(db, STORE_VAULT, {
				id: 'primary',
				lockMode: 'passkey_prf',
				iv,
				ciphertext: ct,
				prfCredentialId: opts?.prfCredentialId || existing?.prfCredentialId,
				saltB64: opts?.saltB64 || existing?.saltB64,
				updatedAt: Date.now()
			} satisfies VaultRecord);
			return;
		}

		// Default: non-extractable device wrap key
		const wrapKey = await getOrCreateDeviceWrapKey(db);
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const ct = new Uint8Array(
			await crypto.subtle.encrypt(
				{ name: 'AES-GCM', iv },
				wrapKey,
				new TextEncoder().encode(JSON.stringify(payload))
			)
		);
		await idbPut(db, STORE_VAULT, {
			id: 'primary',
			lockMode: 'none',
			iv,
			ciphertext: ct,
			updatedAt: Date.now()
		} satisfies VaultRecord);
	} finally {
		db.close();
	}
}

export async function enrollPasskeyPRF(): Promise<{ credentialId: string; saltB64: string }> {
	if (!supportsPasskeyPRF()) {
		throw new Error('WebAuthn Passkey PRF is unavailable on this origin');
	}
	const salt = crypto.getRandomValues(new Uint8Array(32));
	const userId = crypto.getRandomValues(new Uint8Array(16));
	const challenge = crypto.getRandomValues(new Uint8Array(32));
	const cred = (await navigator.credentials.create({
		publicKey: {
			challenge,
			rp: { name: 'Cotilla Vault' },
			user: { id: userId, name: 'cotilla-vault', displayName: 'Cotilla Vault' },
			pubKeyCredParams: [
				{ type: 'public-key', alg: -7 },
				{ type: 'public-key', alg: -257 }
			],
			authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
			extensions: { prf: { eval: { first: salt } } } as any
		}
	})) as PublicKeyCredential | null;
	if (!cred) throw new Error('Passkey enrollment cancelled');
	const ext = cred.getClientExtensionResults() as any;
	if (!ext?.prf?.enabled) {
		throw new Error('This authenticator does not support WebAuthn PRF');
	}
	const credentialId = bytesToBase64Url(new Uint8Array(cred.rawId));
	const saltB64 = bytesToBase64Url(salt);
	if (ext.prf.results?.first) {
		unlockedLockKey = await deriveWebCryptoAesKeyFromRaw(new Uint8Array(ext.prf.results.first), salt);
	} else {
		await unlockWithPasskeyPRF(credentialId, saltB64);
	}
	return { credentialId, saltB64 };
}

export async function unlockWithPasskeyPRF(credentialId: string, saltB64: string): Promise<void> {
	if (!supportsPasskeyPRF()) {
		throw new Error('WebAuthn Passkey PRF is unavailable on this origin');
	}
	const salt = base64UrlToBytes(saltB64);
	const credIdBytes = base64UrlToBytes(credentialId);
	const challenge = crypto.getRandomValues(new Uint8Array(32));
	const assertion = (await navigator.credentials.get({
		publicKey: {
			challenge,
			allowCredentials: [{ type: 'public-key', id: credIdBytes as BufferSource }],
			userVerification: 'required',
			extensions: { prf: { eval: { first: salt } } } as any
		}
	})) as PublicKeyCredential | null;
	if (!assertion) throw new Error('Passkey unlock cancelled');
	const ext = assertion.getClientExtensionResults() as any;
	const prfOut: ArrayBuffer | undefined = ext?.prf?.results?.first;
	if (!prfOut) throw new Error('Passkey did not return PRF output');
	unlockedLockKey = await deriveWebCryptoAesKeyFromRaw(new Uint8Array(prfOut), salt);
}

export async function putCachedAvatar(hash: string, mime: string, bytes: Uint8Array): Promise<void> {
	try {
		const db = await openVaultDB();
		await idbPut(db, STORE_AVATARS, {
			hash,
			mime,
			bytes,
			lastAccessedAt: Date.now()
		} satisfies CachedAvatarRecord);
		// Prune if over cap
		const tx = db.transaction(STORE_AVATARS, 'readwrite');
		const os = tx.objectStore(STORE_AVATARS);
		const allReq = os.getAll();
		allReq.onsuccess = () => {
			const all = (allReq.result as CachedAvatarRecord[]) || [];
			if (all.length > MAX_CACHED_AVATARS) {
				all.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
				for (const item of all.slice(0, all.length - MAX_CACHED_AVATARS)) {
					os.delete(item.hash);
				}
			}
		};
		db.close();
	} catch {
		// Best-effort cache
	}
}

export async function getCachedAvatar(hash: string): Promise<CachedAvatarRecord | null> {
	try {
		const db = await openVaultDB();
		const rec = await idbGet<CachedAvatarRecord>(db, STORE_AVATARS, hash);
		db.close();
		return rec || null;
	} catch {
		return null;
	}
}
