import { SvelteMap } from 'svelte/reactivity';
import {
	enrollPasskeyPRF,
	getCachedAvatar,
	loadVault,
	lockVaultInMemory,
	putCachedAvatar,
	readVaultMetadata,
	saveVault,
	supportsPasskeyPRF,
	type GroupProperties,
	type SavedDMRecord,
	type SavedRoomRecord,
	type StoredAccount,
	type UserProfile,
	type VaultLockMode,
	type VaultPayload
} from '../platform/vault';

export interface AccountSummary {
	masterPub: string;
	fingerprint: string;
	displayName: string;
	deviceLabel: string;
	deviceCount: number;
}

export interface PendingPairingRequest {
	token: string;
	new_device_pub: string;
	new_device_id: string;
	new_device_label: string;
	sasCode: string;
}

export class AccountStore {
	vaultInitialized = $state(false);
	vaultLocked = $state(false);
	lockMode = $state<VaultLockMode>('none');
	activeAccount = $state<StoredAccount | null>(null);
	accounts = $state<AccountSummary[]>([]);
	syncStatus = $state<'idle' | 'connecting' | 'synced'>('idle');
	pendingPairingRequest = $state<PendingPairingRequest | null>(null);
	localDisplayName = $state('');
	localStatus = $state('');

	profilesByKey = new SvelteMap<string, UserProfile>();
	profilesVersion = $state(0);
	avatarsByHash = new SvelteMap<string, string>(); // hash -> ObjectURL
	groupPropsByRoom = new SvelteMap<string, GroupProperties>();
	savedRoomStatuses = new SvelteMap<string, 'connecting' | 'online' | 'offline'>();

	private vaultPayload: VaultPayload = { active_account_id: '', accounts: {} };
	private wasmBound = false;
	private onPairingCompleteCb: ((acct: StoredAccount) => void) | null = null;
	private onProfileBoundCb: ((masterPub: string, aliases: string[]) => void) | null = null;

	setOnPairingComplete(cb: ((acct: StoredAccount) => void) | null) {
		this.onPairingCompleteCb = cb;
	}

	setOnProfileBound(cb: ((masterPub: string, aliases: string[]) => void) | null) {
		this.onProfileBoundCb = cb;
	}

	get isClaimed(): boolean {
		return this.activeAccount !== null;
	}

	get passkeySupported(): boolean {
		return supportsPasskeyPRF();
	}

	get activeFingerprint(): string {
		if (!this.activeAccount) return '';
		const wasm = (globalThis as any).cotilla;
		return wasm?.masterFingerprint?.(this.activeAccount.master_pub) || this.activeAccount.master_pub.slice(0, 16);
	}

	get savedRooms(): SavedRoomRecord[] {
		if (!this.activeAccount?.saved_rooms) return [];
		return Object.values(this.activeAccount.saved_rooms)
			.filter((r) => !(r.removed_at && r.removed_at >= r.joined_at))
			.sort((a, b) => b.joined_at - a.joined_at);
	}

	async initVault(): Promise<StoredAccount | null> {
		const meta = await readVaultMetadata();
		this.lockMode = meta.lockMode;
		if (!meta.exists) {
			this.vaultInitialized = true;
			this.vaultLocked = false;
			this.activeAccount = null;
			this.accounts = [];
			return null;
		}
		if (meta.lockMode !== 'none') {
			this.vaultInitialized = true;
			this.vaultLocked = true;
			return null;
		}
		try {
			const payload = await loadVault();
			this.applyVaultPayload(payload);
			this.vaultInitialized = true;
			this.vaultLocked = false;
			return this.activeAccount;
		} catch {
			this.vaultInitialized = true;
			this.vaultLocked = true;
			return null;
		}
	}

	async unlockVault(passphrase?: string): Promise<StoredAccount | null> {
		const payload = await loadVault(passphrase);
		this.applyVaultPayload(payload);
		this.vaultLocked = false;
		return this.activeAccount;
	}

	private applyVaultPayload(payload: VaultPayload | null) {
		this.vaultPayload = payload || { active_account_id: '', accounts: {} };
		const list: AccountSummary[] = [];
		const wasm = (globalThis as any).cotilla;
		for (const acct of Object.values(this.vaultPayload.accounts || {})) {
			list.push({
				masterPub: acct.master_pub,
				fingerprint: wasm?.masterFingerprint?.(acct.master_pub) || acct.master_pub.slice(0, 16),
				displayName: acct.profile?.display_name || acct.device_label || acct.master_pub.slice(0, 10),
				deviceLabel: acct.device_label,
				deviceCount: Object.keys(acct.known_devices || {}).length || 1
			});
		}
		this.accounts = list;
		const activeId = this.vaultPayload.active_account_id || '';
		this.activeAccount = activeId ? this.vaultPayload.accounts[activeId] || null : null;
		if (!this.activeAccount) {
			this.localDisplayName = '';
			this.localStatus = '';
		} else if (this.activeAccount.profile) {
			this.localDisplayName = this.activeAccount.profile.display_name || '';
			this.localStatus = this.activeAccount.profile.status || '';
			const avHash = this.activeAccount.profile.avatar_hash;
			const avMime = this.activeAccount.profile.avatar_mime || 'image/webp';
			const avRaw = this.activeAccount.avatar_bytes;
			if (avHash && avRaw && !this.avatarsByHash.has(avHash)) {
				try {
					let bytes: Uint8Array | null = null;
					if (typeof avRaw === 'string' && avRaw.length > 0) {
						const bin = atob(avRaw);
						bytes = new Uint8Array(bin.length);
						for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
					} else if (Array.isArray(avRaw) && avRaw.length > 0) {
						bytes = new Uint8Array(avRaw);
					}
					if (bytes && bytes.byteLength > 0) {
						this.installAvatarObjectUrl(avHash, avMime, bytes);
					}
				} catch {}
			}
		}
	}

	async persistVault(opts?: { lockMode?: VaultLockMode; passphrase?: string; prfCredentialId?: string; saltB64?: string }) {
		await saveVault(this.vaultPayload, opts);
		if (opts?.lockMode) this.lockMode = opts.lockMode;
		this.applyVaultPayload(this.vaultPayload);
	}

	async upsertStoredAccount(acct: StoredAccount, makeActive = true): Promise<void> {
		if (!this.vaultPayload.accounts) this.vaultPayload.accounts = {};
		this.vaultPayload.accounts[acct.master_pub] = acct;
		if (makeActive) {
			this.vaultPayload.active_account_id = acct.master_pub;
		}
		await this.persistVault();
	}

	async setActiveAccountId(masterPubOrEmpty: string): Promise<StoredAccount | null> {
		this.vaultPayload.active_account_id = masterPubOrEmpty;
		await this.persistVault();
		return this.activeAccount;
	}

	async removeAccount(masterPub: string): Promise<void> {
		if (!this.vaultPayload.accounts) return;
		delete this.vaultPayload.accounts[masterPub];
		if (this.vaultPayload.active_account_id === masterPub) {
			this.vaultPayload.active_account_id = '';
		}
		await this.persistVault();
	}

	async setVaultLock(mode: VaultLockMode, passphrase?: string): Promise<void> {
		if (mode === 'passkey_prf') {
			const { credentialId, saltB64 } = await enrollPasskeyPRF();
			await this.persistVault({ lockMode: 'passkey_prf', prfCredentialId: credentialId, saltB64 });
			return;
		}
		if (mode === 'passphrase') {
			if (!passphrase) throw new Error('Passphrase is required');
			await this.persistVault({ lockMode: 'passphrase', passphrase });
			return;
		}
		lockVaultInMemory();
		await this.persistVault({ lockMode: 'none' });
	}

	rebindWasmCallbacks() {
		this.wasmBound = false;
		this.bindWasmCallbacks();
	}

	bindWasmCallbacks() {
		if (this.wasmBound) return;
		const wasm = (globalThis as any).cotilla;
		if (!wasm) return;
		this.wasmBound = true;

		wasm.setOnGroupProperties?.((roomID: string, propsJson: string) => {
			try {
				const gp = JSON.parse(propsJson) as GroupProperties;
				this.groupPropsByRoom.set(roomID, gp);
			} catch {}
		});

		wasm.setOnUserProfile?.((roomID: string, profileJson: string) => {
			try {
				const prof = JSON.parse(profileJson) as UserProfile;
				const key = prof.master_pub || prof.session_pub;
				if (key) {
					this.profilesByKey.set(key, prof);
					if (prof.session_pub) this.profilesByKey.set(prof.session_pub, prof);
					const tp =
						wasm.resolvePeerTransport?.(roomID, prof.session_pub || '') ||
						(prof.master_pub ? wasm.resolvePeerTransport?.(roomID, prof.master_pub) : '');
					if (tp) this.profilesByKey.set(tp, prof);
					if (prof.master_pub) {
						const aliases = [prof.session_pub, tp].filter((x): x is string => Boolean(x));
						if (aliases.length > 0) {
							this.onProfileBoundCb?.(prof.master_pub, aliases);
						}
					}
					this.profilesVersion++;
				}
				if (prof.avatar_hash && !this.avatarsByHash.has(prof.avatar_hash)) {
					void this.ensureAvatarLoaded(roomID, prof.avatar_hash);
				}
			} catch {}
		});

		wasm.setOnAvatarReady?.((hash: string, mime: string, bytes: Uint8Array) => {
			this.inFlightAvatars.delete(hash);
			this.installAvatarObjectUrl(hash, mime, bytes);
			this.profilesVersion++;
			void putCachedAvatar(hash, mime, bytes);
		});

		wasm.setOnPairingRequest?.((reqJson: string, sasCode: string) => {
			try {
				const req = JSON.parse(reqJson);
				this.pendingPairingRequest = {
					token: req.token,
					new_device_pub: req.new_device_pub,
					new_device_id: req.new_device_id,
					new_device_label: req.new_device_label || 'New Device',
					sasCode
				};
			} catch {}
		});

		wasm.setOnPairingComplete?.((acctJson: string) => {
			try {
				const acct = JSON.parse(acctJson) as StoredAccount;
				this.syncStatus = 'synced';
				void this.upsertStoredAccount(acct, true).then(() => {
					this.onPairingCompleteCb?.(acct);
				});
			} catch {}
		});

		wasm.setOnAccountSyncUpdate?.((acctJson: string) => {
			try {
				const acct = JSON.parse(acctJson) as StoredAccount;
				this.syncStatus = 'synced';
				void this.upsertStoredAccount(acct, this.activeAccount?.master_pub === acct.master_pub).then(() => {
					this.onAccountSyncUpdateCb?.(acct);
				});
			} catch {}
		});
	}

	private onAccountSyncUpdateCb: ((acct: StoredAccount) => void) | null = null;
	private inFlightAvatars = new Map<string, number>();

	setOnAccountSyncUpdate(cb: (acct: StoredAccount) => void) {
		this.onAccountSyncUpdateCb = cb;
	}

	async ensureAvatarLoaded(roomID: string, hash: string): Promise<void> {
		if (!hash || this.avatarsByHash.has(hash)) return;
		const now = Date.now();
		const lastReq = this.inFlightAvatars.get(hash);
		if (lastReq && now - lastReq < 15_000) return;
		this.inFlightAvatars.set(hash, now);
		const cached = await getCachedAvatar(hash);
		if (cached) {
			this.inFlightAvatars.delete(hash);
			this.installAvatarObjectUrl(hash, cached.mime, cached.bytes);
			return;
		}
		const wasm = (globalThis as any).cotilla;
		const mem = wasm?.getAvatar?.(hash);
		if (mem?.data) {
			this.inFlightAvatars.delete(hash);
			this.installAvatarObjectUrl(hash, mem.mime, mem.data);
			return;
		}
		wasm?.requestAvatar?.(roomID, hash);
	}

	installAvatarObjectUrl(hash: string, mime: string, bytes: Uint8Array) {
		const prev = this.avatarsByHash.get(hash);
		if (prev) URL.revokeObjectURL(prev);
		const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
		this.avatarsByHash.set(hash, url);
	}

	revokeAllAvatarUrls() {
		for (const url of this.avatarsByHash.values()) {
			URL.revokeObjectURL(url);
		}
		this.avatarsByHash.clear();
	}

	resetOnSwitch() {
		this.revokeAllAvatarUrls();
		this.inFlightAvatars.clear();
		this.profilesByKey.clear();
		this.groupPropsByRoom.clear();
		this.savedRoomStatuses.clear();
		this.localDisplayName = '';
		this.localStatus = '';
		this.pendingPairingRequest = null;
		this.syncStatus = 'idle';
	}

	getProfile(masterOrSession: string): UserProfile | undefined {
		return this.profilesByKey.get(masterOrSession);
	}

	getAvatarUrl(hash?: string): string | undefined {
		if (!hash) return undefined;
		return this.avatarsByHash.get(hash);
	}

	getGroupProps(roomID?: string | null): GroupProperties | undefined {
		if (!roomID) return undefined;
		return this.groupPropsByRoom.get(roomID);
	}
}
