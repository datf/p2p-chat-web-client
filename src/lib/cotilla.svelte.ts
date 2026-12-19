import type {
	ChatMessage,
	EchoCancellationMode,
	NoiseSuppressionMode,
	PeerInfo,
	ScreenResolutionPreset,
	UnifiedPeer,
	WebcamResolutionPreset
} from './types';
import { formatError, normalizeAttachmentMeta, parseInviteInput, short } from './utils/format';
import {
	loadIceServerPrefs,
	resolveIceServers,
	resolveSignalingUrl,
	saveIceServerPrefs,
	saveSignalingUrl,
	type IceServerPrefs
} from './platform/storage';
import type { StoredAccount, VaultLockMode } from './platform/vault';
import { copyTextToClipboard } from './platform/clipboard';
import { type DeviceList } from './platform/mediaDevices';
import { notifications } from './stores/notifications.svelte';
import { ui } from './stores/ui.svelte';
import { RoomStore } from './stores/room.svelte';
import { ChatStore } from './stores/chat.svelte';
import { CallStore, resolveCanonicalVolumeKey, type CallTarget, type JoinCallOptions } from './stores/calls.svelte';
import { DeviceStore } from './stores/devices.svelte';
import { AccountStore } from './stores/account.svelte';

export { short };

/**
 * Coordinates the CotillaClient bridge, lifecycle, and focused reactive domain stores
 * (`room`, `chat`, `calls`, `devices`, `account`) for the Svelte UI.
 */
export class CotillaStore {
	readonly room = new RoomStore();
	readonly chat = new ChatStore();
	readonly calls = new CallStore();
	readonly devices = new DeviceStore();
	readonly account = new AccountStore();

	initialized = $state(false);
	wasmLoading = $state(false);
	wasmReady = $state(false);
	latencyMs = $state(18);
	client: any = null;

	private hashChangeHandler: (() => void) | null = null;
	private initPromise: Promise<void> | null = null;

	constructor() {
		this.calls.setLocalMicGain(this.devices.micGain);
		this.calls.setStatusCallback((status) => {
			this.devices.audioProcessorStatus = status;
		});
		this.calls.setTrackAcquiredCallback((track) => {
			this.devices.setActiveAudioInputTrack(track);
			if (track) {
				void this.devices.refreshDevices();
			}
		});
		this.calls.setPeerKeyResolver((peerAddr, masterPubHint) =>
			this.resolvePeerVolumeKey(peerAddr, masterPubHint)
		);
		this.account.setOnProfileBound((masterPub, aliases) => {
			this.calls.migratePeerGainToMaster(aliases, masterPub);
		});
	}

	// ---- Focused Read Accessors ----
	get inRoom() { return this.room.inRoom; }
	get connected() { return this.room.connected; }
	get statusText() { return this.room.statusText; }
	get me() { return this.room.me; }
	get roomID() { return this.room.roomID; }
	get roomKey() { return this.room.roomKey; }
	get isCreator() { return this.room.isCreator; }
	get isEvicted() { return this.room.isEvicted; }
	get activeEpoch() { return this.room.activeEpoch; }
	get peers() { return this.room.peers; }
	get peerCount() { return this.room.peerCount; }
	get directPeerCount() { return this.room.directPeerCount; }
	get overlayPeerCount() { return this.room.overlayPeerCount; }
	get recentRooms() { return this.room.recentRooms; }
	get currentRoomHash() { return this.room.currentRoomHash; }

	get sessions() { return this.chat.sessions; }
	get activeSessionId() { return this.chat.activeSessionId; }
	get messages() { return this.chat.messages; }
	get pendingDMInvite() { return this.chat.pendingDMInvite; }

	get callJoined() { return this.calls.callJoined; }
	get callScopeID() { return this.calls.callScopeID; }
	get callIsDM() { return this.calls.callIsDM; }
	get callPeerAddr() { return this.calls.callPeerAddr; }
	get callEpoch() { return this.calls.callEpoch; }
	get micEnabled() { return this.calls.micEnabled; }
	get camEnabled() { return this.calls.camEnabled; }
	get screenSharing() { return this.calls.screenSharing; }
	get callDurationSec() { return this.calls.callDurationSec; }
	get activeSpeakerAddr() { return this.calls.activeSpeakerAddr; }
	get callParticipants() { return this.calls.callParticipants; }
	get localStream() { return this.calls.localStream; }
	get camStream() { return this.calls.camStream; }
	get screenStream() { return this.calls.screenStream; }

	get selectedAudioInputId() { return this.devices.selectedAudioInputId; }
	set selectedAudioInputId(id: string) {
		this.setSelectedAudioInput(id);
	}

	setSelectedAudioInput(id: string) {
		this.devices.setSelectedAudioInput(id);
		if (this.calls.callJoined && this.calls.localStream) {
			void this.calls.switchAudioInput(
				this.client,
				this.room.me,
				this.devices.getAudioConstraintsOptions(this.devices.effectiveAudioInputId)
			);
		}
	}

	get effectiveAudioInputId() { return this.devices.effectiveAudioInputId; }
	get effectiveAudioOutputId() { return this.devices.effectiveAudioOutputId; }
	get effectiveVideoInputId() { return this.devices.effectiveVideoInputId; }
	get activeAudioInputLabel() { return this.devices.activeAudioInputLabel; }
	get hasDeviceLabels() { return this.devices.hasDeviceLabels; }

	get micGain(): number {
		return this.devices.micGain;
	}
	set micGain(val: number) {
		const clamped = Math.max(0, Math.min(2, Math.round(val * 100) / 100));
		this.devices.micGain = clamped;
		this.devices.persistAudioPrefs();
		this.calls.setLocalMicGain(clamped);
	}

	get noiseSuppressionMode(): NoiseSuppressionMode {
		return this.devices.noiseSuppressionMode;
	}
	set noiseSuppressionMode(mode: NoiseSuppressionMode) {
		this.devices.noiseSuppressionMode = mode;
		this.devices.persistAudioPrefs();
		void this.applyAudioProcessingConstraints();
	}

	get echoCancellationMode(): EchoCancellationMode {
		return this.devices.echoCancellationMode;
	}
	set echoCancellationMode(mode: EchoCancellationMode) {
		this.devices.echoCancellationMode = mode;
		this.devices.persistAudioPrefs();
		void this.applyAudioProcessingConstraints();
	}

	get autoGainControl() { return this.devices.autoGainControl; }
	set autoGainControl(val: boolean) {
		this.devices.autoGainControl = val;
		this.devices.persistAudioPrefs();
		void this.applyAudioProcessingConstraints();
	}

	get voiceIsolation() { return this.devices.voiceIsolation; }
	set voiceIsolation(val: boolean) {
		this.devices.voiceIsolation = val;
		this.devices.persistAudioPrefs();
		void this.applyAudioProcessingConstraints();
	}

	get audioProcessorStatus() { return this.devices.audioProcessorStatus; }

	async applyAudioProcessingConstraints() {
		await this.calls.applyAudioProcessing(
			this.client,
			this.room.me,
			this.devices.getAudioConstraintsOptions()
		);
	}

	get selectedAudioOutputId() { return this.devices.selectedAudioOutputId; }
	set selectedAudioOutputId(id: string) {
		this.setSelectedAudioOutput(id);
	}

	setSelectedAudioOutput(id: string) {
		this.devices.setSelectedAudioOutput(id);
	}

	get selectedVideoInputId() { return this.devices.selectedVideoInputId; }
	set selectedVideoInputId(id: string) {
		this.setSelectedVideoInput(id);
	}

	setSelectedVideoInput(id: string) {
		this.devices.setSelectedVideoInput(id);
		if (this.calls.callJoined && this.calls.camEnabled) {
			void this.calls.switchVideoInput(
				this.client,
				this.room.me,
				this.devices.getCameraConstraintsOptions(this.devices.effectiveVideoInputId)
			);
		}
	}

	get camResolution(): WebcamResolutionPreset { return this.devices.camResolution; }
	set camResolution(val: WebcamResolutionPreset) {
		this.devices.camResolution = val;
		this.devices.persistVideoPrefs();
		void this.applyVideoCapturePrefs();
	}

	get camFps(): number { return this.devices.camFps; }
	set camFps(val: number) {
		this.devices.camFps = val;
		this.devices.persistVideoPrefs();
		void this.applyVideoCapturePrefs();
	}

	get screenMaxResolution(): ScreenResolutionPreset { return this.devices.screenMaxResolution; }
	set screenMaxResolution(val: ScreenResolutionPreset) {
		this.devices.screenMaxResolution = val;
		this.devices.persistVideoPrefs();
		void this.applyVideoCapturePrefs();
	}

	get screenMaxFps(): number { return this.devices.screenMaxFps; }
	set screenMaxFps(val: number) {
		this.devices.screenMaxFps = val;
		this.devices.persistVideoPrefs();
		void this.applyVideoCapturePrefs();
	}

	async applyVideoCapturePrefs() {
		await this.calls.applyVideoCapturePrefs(
			this.client,
			this.devices.getCameraConstraintsOptions(),
			this.devices.getScreenConstraintsOptions()
		);
	}

	get availableAudioInputs() { return this.devices.availableAudioInputs; }
	get availableAudioOutputs() { return this.devices.availableAudioOutputs; }
	get availableVideoInputs() { return this.devices.availableVideoInputs; }

	// ---- Lifecycle & Configuration ----

	private getBaseUrl(): string {
		if (typeof window === 'undefined') return '';
		return `${window.location.origin}${window.location.pathname}`;
	}

	resolveSignalingUrl(): string {
		return resolveSignalingUrl();
	}

	setSignalingUrl(url: string) {
		saveSignalingUrl(url);
		if (this.client?.config) {
			this.client.config.signalingUrl = resolveSignalingUrl();
		}
	}

	getIceServerPrefs(): IceServerPrefs {
		return loadIceServerPrefs();
	}

	setIceServerPrefs(prefs: IceServerPrefs) {
		saveIceServerPrefs(prefs);
		const custom = resolveIceServers();
		if (this.client) {
			this.client._hasCustomIceServers = Boolean(custom && custom.length > 0);
			const nextServers = custom ?? (window as any).__COTILLA_BOOTSTRAP__?.iceServers ?? [
				{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }
			];
			if (this.client.config) {
				this.client.config.iceServers = nextServers;
			}
			const wasm = this.client._wasm?.();
			if (wasm && typeof wasm.setICEServers === 'function') {
				wasm.setICEServers(JSON.stringify(nextServers));
			}
		}
	}

	async refreshDevices(): Promise<DeviceList> {
		return this.devices.refreshDevices();
	}

	async init() {
		if (this.initialized) return;
		if (this.initPromise) return this.initPromise;

		this.initPromise = this.performInit();
		try {
			await this.initPromise;
		} finally {
			this.initPromise = null;
		}
	}

	private async performInit() {
		this.initialized = true;
		if (typeof window === 'undefined') return;

		await this.devices.refreshDevices();
		this.devices.startListening();

		if (!window.CotillaClient) {
			await new Promise<void>((resolve) => {
				const check = setInterval(() => {
					if (window.CotillaClient) {
						clearInterval(check);
						resolve();
					}
				}, 50);
				setTimeout(() => {
					clearInterval(check);
					resolve();
				}, 3000);
			});
		}

		if (!window.CotillaClient) {
			this.initialized = false;
			console.warn('CotillaClient not found on window object.');
			return;
		}

		const signalingUrl = this.resolveSignalingUrl();
		const customIceServers = resolveIceServers();
		this.client = new window.CotillaClient({
			signalingUrl,
			...(customIceServers ? { iceServers: customIceServers } : {}),
			wasmUrl: '/cotilla.wasm',
			sframeWorkerUrl: '/sframe-worker.js',
			getBaseUrl: () => this.getBaseUrl()
		});

		window.cotillaClient = this.client;
		window.cotillaApp = this;

		this.setupClientEvents();
		this.attachHashChangeListener();

		this.wasmLoading = true;
		try {
			await this.client.loadWasm();
			this.wasmReady = true;
			this.account.bindWasmCallbacks();
		} catch (e) {
			console.error('Crypto engine load error:', e);
			notifications.notifyError('Failed to initialize zero-knowledge crypto engine.');
			return;
		} finally {
			this.wasmLoading = false;
		}

		// Auto-join when arriving on an invite URL (#room=...&key=...)
		if (window.location.hash && window.CotillaClient.parseLink?.(window.location.hash)) {
			try {
				await this.joinRoomFromHash(window.location.hash);
			} catch (err: unknown) {
				notifications.notifyError(err, 'Unable to Join Room');
			}
		}
	}

	private attachHashChangeListener() {
		if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
		if (this.hashChangeHandler) return;

		this.hashChangeHandler = () => {
			if (typeof window === 'undefined' || !window.location?.hash) return;
			const parsed = window.CotillaClient?.parseLink?.(window.location.hash);
			if (!parsed) return;
			if (parsed.room !== this.room.roomID || parsed.key !== this.room.roomKey) {
				void this.joinRoomFromHash(window.location.hash).catch((err) => {
					notifications.notifyError(err, 'Invite Link Error');
				});
			}
		};
		window.addEventListener('hashchange', this.hashChangeHandler);
	}

	destroy() {
		this.devices.stopListening();
		if (
			typeof window !== 'undefined' &&
			typeof window.removeEventListener === 'function' &&
			this.hashChangeHandler
		) {
			window.removeEventListener('hashchange', this.hashChangeHandler);
		}
		this.hashChangeHandler = null;
	}

	private setupClientEvents() {
		if (!this.client) return;

		this.client.on('status', (ev: any) => {
			const isOnline = typeof ev?.online === 'boolean' ? ev.online : !!ev?.connected;
			this.room.connected = isOnline;
			this.room.statusText = ev?.text || (isOnline ? 'Connected' : 'Disconnected');
			if (ev?.role) this.room.signalingRole = ev.role;
		});

		this.client.on('sessionStarted', (ev: any) => {
			let epoch = ev.isCreator ? 1 : 0;
			try {
				const wasm = this.client._wasm?.();
				if (wasm && typeof wasm.currentEpoch === 'function') {
					const cur = wasm.currentEpoch();
					if (typeof cur === 'number' && !Number.isNaN(cur)) {
						epoch = cur;
					}
				}
			} catch {}

			this.room.startSession({
				roomID: ev.roomID,
				roomKey: ev.roomKey,
				isCreator: !!ev.isCreator,
				me: ev.me || { address: this.client.me?.address || 'You' },
				epoch
			});

			let inviteHash =
				window.CotillaClient?.buildHash?.(ev.roomID, ev.roomKey, ev.invite) ||
				`#room=${encodeURIComponent(ev.roomID)}&key=${encodeURIComponent(ev.roomKey)}`;
			if (ev.isCreator) {
				try {
					const invData = this.client.getInviteData?.(15 * 60 * 1000);
					if (invData?.hash) {
						inviteHash = invData.hash;
					}
				} catch {}
			}

			this.room.setCurrentRoomHash(inviteHash);
			this.room.addRecentRoom(ev.roomID, ev.roomKey, inviteHash);
			this.chat.restoreTabMessages(ev.roomID);
			this.restoreSavedDMs();
			this.backfillChannelMetadata(ev.roomID);

			if (typeof window !== 'undefined' && window.location?.hash) {
				window.history?.replaceState?.(null, '', window.location.pathname + (window.location.search || ''));
			}
		});

		this.client.on('sessionLeft', () => {
			this.calls.clearPeerGains();
			this.calls.leaveCallUIOnly(this.client);
			this.chat.resetForLeave();
			this.room.resetForLeave();
			ui.resetForRoomLeave();
		});

		this.client.on('peersChanged', (ev: any) => {
			this.room.updatePeers(ev, (removedAddr) => {
				if (!this.calls.callIsDM) {
					this.calls.removePeerMedia(removedAddr);
				}
			});
			this.room.bumpMembership();
		});

		this.client.on('channelMembersChanged', (ev: any) => {
			this.room.bumpMembership();
			if (ev?.roomID) {
				this.backfillChannelMetadata(ev.roomID);
			}
			if (ev?.roomID && this.account.savedRoomStatuses.has(ev.roomID)) {
				this.account.savedRoomStatuses.set(ev.roomID, 'online');
			}
		});

		this.client.on('memberEvicted', (ev: any) => {
			const reason = ev?.reason || 'policy violation';
			const evictor = short(ev?.evictor);

			if (ev?.selfEvicted) {
				this.room.isEvicted = true;
				// Close only group call; 1:1 DM calls remain cryptographically isolated per AGENTS.md.
				if (this.calls.callJoined && !this.calls.callIsDM) {
					this.calls.leaveCallUIOnly(this.client);
					if (ui.showCallStage) ui.showCallStage = false;
				}
				this.chat.appendSystemMessage(
					'main',
					`🚫 You were evicted from this burner room by ${evictor}. Reason: ${reason}. Group messaging is locked.`
				);
				ui.openEvictionNotice();
				notifications.notifyError(`You were evicted from room #${short(this.room.roomID)}. Reason: ${reason}`);
				return;
			}

			if (ev?.evictedPeer) {
				this.room.removePeer(ev.evictedPeer);
				if (!this.calls.callIsDM) {
					this.calls.removePeerMedia(ev.evictedPeer);
				}
			}
			if (ev?.epochID) {
				this.room.activeEpoch = ev.epochID;
			}
			this.chat.appendSystemMessage(
				'main',
				import.meta.env.DEV
					? `🚫 Member ${short(ev?.evictedPeer)} was evicted by ${evictor} (${reason}). Rotated to Epoch ${ev?.epochID ?? this.room.activeEpoch}.`
					: `🚫 Member ${short(ev?.evictedPeer)} was evicted by ${evictor} (${reason}). Forward-secret encryption keys rotated.`
			);
		});

		this.client.on('message', (ev: any) => {
			if (this.room.isEvicted) return;
			const msgId =
				ev.msgID ||
				ev.envelope?.msg_id ||
				`msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

			const isMine = this.room.me ? ev.author === this.room.me.address : false;
			this.chat.appendChatMessage({
				id: msgId,
				type: 'text',
				author: ev.author,
				shortAuthor: short(ev.author),
				text: ev.text,
				ts: ev.ts || Date.now(),
				mine: isMine,
				scopeID: 'main'
			});
		});

		this.client.on('messageEdited', (ev: any) => {
			if (this.room.isEvicted) return;
			if (ev?.targetMsgID && typeof ev.text === 'string') {
				this.chat.applyMessageEdit('main', ev.targetMsgID, ev.text, ev.ts || Date.now());
			}
		});

		this.client.on('messageDeleted', (ev: any) => {
			if (this.room.isEvicted) return;
			if (ev?.targetMsgID) {
				this.chat.applyMessageDelete('main', ev.targetMsgID);
			}
		});

		// DMs stay active even if the user is evicted from the group channel (AGENTS.md DM isolation)
		this.client.on('dmMessage', (ev: any) => {
			const isMine = this.room.me ? ev.author === this.room.me.address : false;
			const byRoom = ev.roomID ? this.chat.findSessionByRoomID(ev.roomID) : undefined;
			let targetSessionId = byRoom?.id;
			if (!targetSessionId) {
				if (!isMine && ev.author) {
					this.chat.ensureDMSession(ev.author, ev.roomID || '');
					targetSessionId = ev.author;
				} else {
					targetSessionId = this.chat.activeSessionId !== 'main' ? this.chat.activeSessionId : ev.author;
				}
			}
			if (!targetSessionId) return;

			const msgId = ev.msgID || `dm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
			this.chat.appendChatMessage({
				id: msgId,
				type: 'text',
				author: ev.author,
				shortAuthor: short(ev.author),
				text: ev.text,
				ts: ev.ts || Date.now(),
				mine: isMine,
				scopeID: targetSessionId
			});
		});

		this.client.on('dmMessageEdited', (ev: any) => {
			const byRoom = ev?.roomID ? this.chat.findSessionByRoomID(ev.roomID) : undefined;
			const targetSessionId = byRoom?.id || ev?.author;
			if (targetSessionId && ev?.targetMsgID && typeof ev.text === 'string') {
				this.chat.applyMessageEdit(targetSessionId, ev.targetMsgID, ev.text, ev.ts || Date.now());
			}
		});

		this.client.on('dmMessageDeleted', (ev: any) => {
			const byRoom = ev?.roomID ? this.chat.findSessionByRoomID(ev.roomID) : undefined;
			const targetSessionId = byRoom?.id || ev?.author;
			if (targetSessionId && ev?.targetMsgID) {
				this.chat.applyMessageDelete(targetSessionId, ev.targetMsgID);
			}
		});

		this.client.on('attachmentOffer', (ev: any) => {
			this.chat.appendAttachmentOffer(ev.meta, false, this.room.me?.address);
		});

		this.client.on('attachmentProgress', (ev: any) => {
			this.chat.updateAttachmentProgress(ev.fileID, ev.received, ev.total);
		});

		this.client.on('attachment', (ev: any) => {
			const norm = normalizeAttachmentMeta(ev.meta);
			if (norm) {
				const bytes = this.client.getAttachmentData?.(norm.fileID) || null;
				this.chat.handleAttachmentCompleted(norm, bytes);
			}
		});

		this.client.on('directInvite', (ev: any) => {
			const from = ev.inv?.from_sign_pub || ev.pay?.from || 'Peer';
			this.chat.pendingDMInvite = {
				from,
				title: ev.pay?.title || 'Private 1:1 Direct Message',
				raw: ev.raw,
				inv: ev.inv,
				pay: ev.pay
			};
		});

		this.client.on('inviteResponse', (ev: any) => {
			const res = ev?.res;
			if (res?.accepted && res.from_sign_pub) {
				this.chat.switchSession(res.from_sign_pub);
				this.chat.appendSystemMessage(
					res.from_sign_pub,
					`Peer ${short(res.from_sign_pub)} accepted DM invite. Private channel active.`
				);
				notifications.notifySuccess(`Peer ${short(res.from_sign_pub)} accepted DM invite.`);
			} else if (res && !res.accepted && res.from_sign_pub) {
				this.chat.appendSystemMessage(
					res.from_sign_pub,
					`Peer ${short(res.from_sign_pub)} declined your DM invite.`
				);
				notifications.notifyInfo(`Peer ${short(res.from_sign_pub)} declined DM invite.`);
			}
		});

		this.client.on('epochCommit', (ev: any) => {
			if (ev?.commit?.epoch_id && (!ev.commit.room_id || ev.commit.room_id === this.room.roomID)) {
				this.room.activeEpoch = ev.commit.epoch_id;
			}
			this.room.bumpMembership();
		});

		this.client.on('sframeKeysUpdated', (ev: any) => {
			this.calls.setSFrameEpoch(ev?.scopeID, ev?.epoch);
		});

		// Call media events (matching exact CotillaClient event names & payloads)
		this.client.on('callPresence', (ev: any) => {
			const peerAddr = ev?.from || ev?.peerAddr;
			this.calls.handleRemotePresence(this.room.me?.address, ev?.scopeID, peerAddr, ev?.payload);
		});

		this.client.on('callRemoteTrack', (ev: any) => {
			this.calls.handleRemoteTrack(
				this.client,
				ev?.scopeID,
				ev?.peerAddr,
				ev?.mediaKind || ev?.kind,
				ev?.track,
				ev?.stream
			);
		});

		this.client.on('callPeerLeft', (ev: any) => {
			this.calls.handlePeerLeft(ev?.scopeID, ev?.peerAddr);
		});

		this.client.on('callPeerRemoved', (ev: any) => {
			this.calls.handlePeerLeft(ev?.scopeID, ev?.peerAddr);
		});

		this.client.on('callPeerClosed', (ev: any) => {
			this.calls.handlePeerClosed(this.client, ev?.scopeID, ev?.peerAddr);
			if (!ev?.peerAddr && !this.calls.callJoined) {
				ui.showCallStage = false;
			}
		});
	}

	// ---- Room Actions ----

	async createRoom(ttlMs = 15 * 60 * 1000, name = '', description = ''): Promise<any> {
		if (!this.client) await this.init();
		if (!this.client) throw new Error('CotillaClient failed to load.');
		const created = await this.client.createRoom(ttlMs);
		if (created?.hash && this.room.roomID && this.room.roomKey) {
			this.room.setCurrentRoomHash(created.hash);
			this.room.addRecentRoom(this.room.roomID, this.room.roomKey, created.hash);
			if (name.trim() || description.trim()) {
				try {
					const gpRes = this.wasm?.createRoomWithProps?.(
						this.room.roomID,
						this.room.roomKey,
						'text',
						name.trim(),
						description.trim()
					);
					if (gpRes) {
						const gp = JSON.parse(gpRes);
						if (!gp?.error) this.account.groupPropsByRoom.set(this.room.roomID, gp);
					}
				} catch {}
			}
			this.saveActiveRoomToAccount();
		}
		return created;
	}

	async joinRoomFromHash(linkOrHash: string): Promise<any> {
		if (!this.client) await this.init();
		if (!this.client) throw new Error('CotillaClient failed to load.');
		const parsed = parseInviteInput(linkOrHash);
		const joined = await this.client.joinRoomFromLink(parsed.rawHash);
		const finalHash = joined?.hash || parsed.rawHash;
		if (this.room.roomID && this.room.roomKey) {
			this.room.setCurrentRoomHash(finalHash);
			this.room.addRecentRoom(this.room.roomID, this.room.roomKey, finalHash);
			this.saveActiveRoomToAccount();
		}
		return joined;
	}

	leaveRoom(forgetSaved = false) {
		const leavingID = this.room.roomID;
		if (this.client) {
			this.client.leaveRoom();
		}
		if (forgetSaved && leavingID && this.account.isClaimed) {
			void this.forgetSavedRoom(leavingID);
		}
	}

	private saveActiveRoomToAccount() {
		if (!this.account.isClaimed || !this.room.roomID || !this.room.roomKey) return;
		const gp = this.account.getGroupProps(this.room.roomID);
		const rec = {
			room_id: this.room.roomID,
			bootstrap_key: this.room.roomKey,
			joined_at: Date.now(),
			...(gp ? { group_props: gp } : {})
		};
		try {
			this.wasm?.saveSyncedRoom?.(JSON.stringify(rec));
		} catch {}
	}

	connectOverlay() {
		try {
			this.client?.connectSignaling?.(true);
		} catch {}
	}

	private savedRoomStatusTimer: ReturnType<typeof setTimeout> | null = null;

	restoreSavedDMs() {
		const savedDMs = Object.values(this.account.activeAccount?.saved_dms ?? {});
		for (const dm of savedDMs) {
			if (!dm?.scope_id || !dm.room_key) continue;
			if (dm.removed_at && dm.removed_at >= (dm.joined_at || 0)) continue;
			const peerAddr = dm.peer_addr || dm.peer_master_pub || '';
			if (!peerAddr) continue;
			try {
				this.client?.registerDMSession?.(dm.scope_id, dm.room_key, peerAddr, dm.peer_master_pub || '');
			} catch {}
			this.chat.ensureDMSession(peerAddr, dm.scope_id, dm.room_key, dm.peer_master_pub);
		}
	}

	backfillChannelMetadata(roomID: string) {
		if (!roomID || !this.wasm) return;
		try {
			const gpRaw = this.wasm.channelGroupProperties?.(roomID);
			if (gpRaw) {
				const gp = JSON.parse(gpRaw);
				if (gp && typeof gp === 'object' && !gp.error && (gp.name || gp.description)) {
					this.account.groupPropsByRoom.set(roomID, gp);
				}
			}
		} catch {}
		try {
			const profsRaw = this.wasm.channelProfiles?.(roomID);
			if (profsRaw) {
				const list = JSON.parse(profsRaw);
				if (Array.isArray(list)) {
					let changed = false;
					for (const prof of list) {
						const key = prof?.master_pub || prof?.session_pub;
						if (!key) continue;
						this.account.profilesByKey.set(key, prof);
						if (prof.session_pub) this.account.profilesByKey.set(prof.session_pub, prof);
						const tp =
							this.wasm.resolvePeerTransport?.(roomID, prof.session_pub || '') ||
							(prof.master_pub ? this.wasm.resolvePeerTransport?.(roomID, prof.master_pub) : '');
						if (tp) this.account.profilesByKey.set(tp, prof);
						if (prof.master_pub) {
							const aliases = [prof.session_pub, tp].filter((x): x is string => Boolean(x));
							if (aliases.length > 0) {
								this.calls.migratePeerGainToMaster(aliases, prof.master_pub);
							}
						}
						changed = true;
						if (prof.avatar_hash && !this.account.avatarsByHash.has(prof.avatar_hash)) {
							void this.account.ensureAvatarLoaded(roomID, prof.avatar_hash);
						}
					}
					if (changed) {
						this.account.profilesVersion++;
					}
				}
			}
		} catch {}
	}

	autoRejoinSavedRooms() {
		this.restoreSavedDMs();

		const rooms = this.account.savedRooms;
		if (!rooms.length || !this.wasm?.joinChannel) return;
		const scheduleSlice = (fn: () => void) => {
			if (typeof requestIdleCallback === 'function') {
				requestIdleCallback(() => fn(), { timeout: 500 });
			} else {
				queueMicrotask(fn);
			}
		};
		for (const r of rooms) {
			if (!r.room_id || !r.bootstrap_key) continue;
			if (r.room_id === this.room.roomID) {
				this.account.savedRoomStatuses.set(r.room_id, 'online');
				continue;
			}
			this.account.savedRoomStatuses.set(r.room_id, 'connecting');
			scheduleSlice(() => {
				try {
					this.wasm?.joinChannel?.(r.room_id, r.bootstrap_key);
				} catch {}
			});
		}
		if (this.savedRoomStatusTimer) {
			clearTimeout(this.savedRoomStatusTimer);
		}
		this.savedRoomStatusTimer = setTimeout(() => {
			this.savedRoomStatusTimer = null;
			for (const r of this.account.savedRooms) {
				if (!r.room_id || this.account.savedRoomStatuses.get(r.room_id) !== 'connecting') continue;
				let count = 0;
				try {
					const raw = this.wasm?.channelMembers?.(r.room_id);
					if (raw) {
						const arr = JSON.parse(raw);
						if (Array.isArray(arr)) count = arr.length;
					}
				} catch {}
				this.account.savedRoomStatuses.set(r.room_id, count > 1 ? 'online' : 'offline');
			}
		}, 4500);
	}

	clearRecentRooms() {
		this.room.clearRecentRooms();
	}

	async copyInviteLink(): Promise<boolean> {
		if (!this.room.roomID || !this.room.roomKey) return false;
		if (this.room.isEvicted) {
			notifications.notifyError('You have been evicted from this burner room and cannot create invite links.');
			return false;
		}

		const baseUrl = this.getBaseUrl();
		const fallbackHash = this.room.currentRoomHash
			? this.room.currentRoomHash.startsWith('#')
				? this.room.currentRoomHash
				: `#${this.room.currentRoomHash}`
			: `#room=${encodeURIComponent(this.room.roomID)}&key=${encodeURIComponent(this.room.roomKey)}`;

		let url = '';
		try {
			const invData = this.client?.getInviteData?.(15 * 60 * 1000);
			if (invData?.url && /^https?:\/\//i.test(invData.url)) {
				url = invData.url;
			} else if (invData?.hash) {
				url = `${baseUrl}${invData.hash}`;
			}
		} catch {}

		if (!url) {
			url = `${baseUrl}${fallbackHash}`;
		}

		return copyTextToClipboard(url);
	}

	rotateKey() {
		if (!this.client) return;
		try {
			const res = this.client.rotateEpochKey();
			const ep = res?.epoch_id || this.room.activeEpoch + 1;
			this.room.activeEpoch = ep;
			this.chat.appendSystemMessage(
				'main',
				import.meta.env.DEV
					? `🔄 Key ratchet advanced to Epoch ${ep}. Distributed forward-secret key to active peers.`
					: `🔄 Forward-secret encryption keys rotated and distributed to active peers.`
			);
			notifications.notifySuccess(
				import.meta.env.DEV ? `Key rotated to Epoch ${ep}.` : 'Encryption keys rotated.'
			);
		} catch (err: unknown) {
			notifications.notifyError(`Failed to rotate encryption key: ${formatError(err)}`);
		}
	}

	evictPeer(peer: string, reason: string) {
		if (!this.client) return;
		if (this.room.isEvicted) {
			notifications.notifyError('You have been evicted and cannot evict other members.');
			return;
		}
		try {
			this.client.evictPeer(peer, reason || 'policy violation');
			this.chat.appendSystemMessage('main', `Proposed eviction of ${short(peer)}. Rotated room key.`);
			notifications.notifySuccess(`Eviction commit proposed for ${short(peer)}.`);
		} catch (err: unknown) {
			notifications.notifyError(`Eviction failed: ${formatError(err)}`);
		}
	}

	getInvitedBy(peerAddr: string): string {
		try {
			return this.client?.invitedBy?.(peerAddr) || '';
		} catch {
			return '';
		}
	}

	resolvePeerVolumeKey(peerAddr: string, masterPubHint?: string | null): string {
		if (!peerAddr) return 'peer:';
		if (peerAddr.startsWith('master:') || peerAddr.startsWith('peer:')) {
			return peerAddr;
		}
		if (masterPubHint) {
			return resolveCanonicalVolumeKey(peerAddr, masterPubHint);
		}
		// Establish reactive dependency on profile updates
		void this.account.profilesVersion;
		const prof = this.account.getProfile(peerAddr);
		if (prof?.master_pub) {
			return `master:${prof.master_pub}`;
		}
		const roomPeer = this.room.peers.get(peerAddr);
		if (roomPeer?.masterPub) {
			return `master:${roomPeer.masterPub}`;
		}
		for (const sess of this.chat.sessions.values()) {
			if (sess.isDM && (sess.peerAddr === peerAddr || sess.id === peerAddr) && sess.peerMasterPub) {
				return `master:${sess.peerMasterPub}`;
			}
		}
		try {
			const unified = this.unifiedPeers();
			for (const u of unified) {
				if (u.id === peerAddr || u.transportPub === peerAddr || u.sessions.includes(peerAddr)) {
					if (u.masterPub) return `master:${u.masterPub}`;
					if (u.sessions[0]) return `peer:${u.sessions[0]}`;
				}
			}
		} catch {}
		return `peer:${peerAddr}`;
	}

	getPeerGain(peerAddr: string, masterPubHint?: string | null): number {
		void this.account.profilesVersion;
		return this.calls.getPeerGain(peerAddr, masterPubHint);
	}

	setPeerGain(peerAddr: string, gain: number, masterPubHint?: string | null) {
		this.calls.setPeerGain(peerAddr, gain, masterPubHint);
	}

	togglePeerMute(peerAddr: string, masterPubHint?: string | null) {
		this.calls.togglePeerMute(peerAddr, masterPubHint);
	}

	resetPeerGain(peerAddr: string, masterPubHint?: string | null) {
		this.calls.resetPeerGain(peerAddr, masterPubHint);
	}

	resetAllCallPeerGains() {
		for (const p of this.calls.callParticipants.values()) {
			if (!p.isLocal) {
				this.calls.resetPeerGain(p.peerAddr, p.masterPub);
			}
		}
	}

	async requestMicPermissionAndRefresh(): Promise<boolean> {
		const res = await this.calls.repromptBrowserMic(
			this.client,
			this.room.me,
			this.devices.getAudioConstraintsOptions('')
		);
		await this.devices.refreshDevices();
		return res.ok;
	}

	async requestBrowserMicRePrompt(): Promise<{ ok: boolean; lockedSingleDevice?: boolean }> {
		const prevDeviceId = this.devices.activeAudioInputDeviceId;
		this.devices.setSelectedAudioInput('');
		const res = await this.calls.repromptBrowserMic(
			this.client,
			this.room.me,
			this.devices.getAudioConstraintsOptions('')
		);
		const list = await this.devices.refreshDevices();
		const lockedSingleDevice = Boolean(
			res.ok &&
				prevDeviceId &&
				res.activeDeviceId === prevDeviceId &&
				list.audioInputs.filter((d) => d.deviceId && d.deviceId !== 'default').length <= 1
		);
		return { ok: res.ok, lockedSingleDevice };
	}

	getDebugAudioState() {
		const peerGainsObj: Record<string, number> = {};
		for (const [k, v] of this.calls.peerGains.entries()) {
			peerGainsObj[k] = v;
		}
		return {
			micEnabled: this.calls.micEnabled,
			micGain: this.devices.micGain,
			localRmsLevel: this.calls.getLocalRmsLevel(),
			selectedAudioInputId: this.devices.selectedAudioInputId,
			effectiveAudioInputId: this.devices.effectiveAudioInputId,
			selectedAudioOutputId: this.devices.selectedAudioOutputId,
			effectiveAudioOutputId: this.devices.effectiveAudioOutputId,
			activeAudioInputLabel: this.devices.activeAudioInputLabel,
			activeRawTrackId: this.calls.getActiveRawAudioTrack()?.id || null,
			peerGains: peerGainsObj
		};
	}

	// ---- Messaging & Attachments ----

	sendMessage(text: string): boolean {
		const trimmed = text.trim();
		if (!trimmed || !this.client) return false;

		if (this.chat.activeSessionId === 'main') {
			if (this.room.isEvicted) {
				notifications.notifyError('You have been evicted from this burner room.');
				return false;
			}
			try {
				const env = this.client.sendMessage(trimmed);
				const msgId = env?.msg_id || `mine-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
				const msg: ChatMessage = {
					id: msgId,
					type: 'text',
					author: this.room.me?.address || 'You',
					shortAuthor: 'You',
					text: trimmed,
					ts: env?.timestamp || Date.now(),
					mine: true,
					scopeID: 'main'
				};
				this.chat.appendChatMessage(msg);
				return true;
			} catch (err: unknown) {
				notifications.notifyError(`Failed to send message: ${formatError(err)}`);
				return false;
			}
		}

		// Isolated 1:1 DM session
		const sess = this.chat.sessions.get(this.chat.activeSessionId);
		if (sess?.peerAddr && sess.roomID && sess.roomKey) {
			try {
				const env = this.client.sendDMMessage(sess.peerAddr, sess.roomID, sess.roomKey, trimmed);
				const msgId = env?.msg_id || `dm-mine-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
				this.chat.appendChatMessage({
					id: msgId,
					type: 'text',
					author: this.room.me?.address || 'You',
					shortAuthor: 'You',
					text: trimmed,
					ts: env?.timestamp || Date.now(),
					mine: true,
					scopeID: sess.id
				});
				return true;
			} catch (err: unknown) {
				notifications.notifyError(`Failed to send DM: ${formatError(err)}`);
				return false;
			}
		}
		notifications.notifyError('DM session credentials are incomplete.');
		return false;
	}

	editMessage(scopeID: string, targetMsgID: string, newText: string): boolean {
		const trimmed = newText.trim();
		if (!trimmed || !targetMsgID || !this.client) return false;
		const scope = scopeID || 'main';

		if (scope === 'main') {
			if (this.room.isEvicted) {
				notifications.notifyError('You have been evicted from this burner room.');
				return false;
			}
			try {
				const env = this.client.editMessage(targetMsgID, trimmed);
				return this.chat.applyMessageEdit('main', targetMsgID, trimmed, env?.timestamp || Date.now());
			} catch (err: unknown) {
				notifications.notifyError(`Failed to edit message: ${formatError(err)}`);
				return false;
			}
		}

		const sess = this.chat.sessions.get(scope);
		if (sess?.peerAddr && sess.roomID) {
			try {
				const env = this.client.editDMMessage(sess.peerAddr, sess.roomID, targetMsgID, trimmed);
				return this.chat.applyMessageEdit(scope, targetMsgID, trimmed, env?.timestamp || Date.now());
			} catch (err: unknown) {
				notifications.notifyError(`Failed to edit DM: ${formatError(err)}`);
				return false;
			}
		}
		return false;
	}

	deleteMessage(scopeID: string, targetMsgID: string): boolean {
		if (!targetMsgID || !this.client) return false;
		const scope = scopeID || 'main';

		if (scope === 'main') {
			if (this.room.isEvicted) {
				notifications.notifyError('You have been evicted from this burner room.');
				return false;
			}
			try {
				this.client.deleteMessage(targetMsgID);
				return this.chat.applyMessageDelete('main', targetMsgID);
			} catch (err: unknown) {
				notifications.notifyError(`Failed to delete message: ${formatError(err)}`);
				return false;
			}
		}

		const sess = this.chat.sessions.get(scope);
		if (sess?.peerAddr && sess.roomID) {
			try {
				this.client.deleteDMMessage(sess.peerAddr, sess.roomID, targetMsgID);
				return this.chat.applyMessageDelete(scope, targetMsgID);
			} catch (err: unknown) {
				notifications.notifyError(`Failed to delete DM: ${formatError(err)}`);
				return false;
			}
		}
		return false;
	}

	async copyMessageText(text: string): Promise<boolean> {
		const ok = await copyTextToClipboard(text);
		if (ok) {
			notifications.notifySuccess('Copied to clipboard');
		} else {
			notifications.notifyError('Unable to copy to clipboard');
		}
		return ok;
	}

	startDownloadAttachment(fileID: string) {
		if (!this.client) return;
		this.chat.updateAttachmentItem(fileID, (item) => ({ ...item, isOffer: false }));
		try {
			this.client.downloadAttachment(fileID);
		} catch (err: unknown) {
			notifications.notifyError(`Failed to download attachment: ${formatError(err)}`);
		}
	}

	async sendAttachment(file: {
		name: string;
		type: string;
		size: number;
		arrayBuffer: () => Promise<ArrayBuffer>;
	}): Promise<boolean> {
		if (!this.client) {
			notifications.notifyError('Cannot send attachment: client is not ready.');
			return false;
		}
		if (this.chat.activeSessionId !== 'main') {
			notifications.notifyError('File attachments are only supported in the Group Room.');
			return false;
		}
		if (this.room.isEvicted) {
			notifications.notifyError('You have been evicted from this burner room.');
			return false;
		}

		try {
			const buffer = await file.arrayBuffer();
			const data = new Uint8Array(buffer);
			const meta = this.client.shareAttachment(file.name, file.type || 'application/octet-stream', data);
			if (meta) {
				this.chat.appendAttachmentOffer(meta, true, this.room.me?.address);
				this.chat.handleAttachmentCompleted(meta, data);
				const fileID = meta.file_id || meta.FileID || meta.fileID;
				if (fileID) {
					this.chat.updateAttachmentProgress(fileID, 1, 1);
				}
			}
			return true;
		} catch (err: unknown) {
			notifications.notifyError(`Failed to send attachment: ${formatError(err)}`);
			return false;
		}
	}

	// ---- Direct Messaging ----

	private persistSavedDM(peerAddr: string, peerMasterPub: string | undefined, roomID: string, roomKey: string, title?: string) {
		if (!this.account.isClaimed || !roomID || !roomKey) return;
		const rec = {
			scope_id: roomID,
			room_key: roomKey,
			peer_master_pub: peerMasterPub || undefined,
			peer_addr: peerAddr || undefined,
			title: title || undefined,
			joined_at: Date.now()
		};
		try {
			this.wasm?.saveSyncedDM?.(JSON.stringify(rec));
		} catch {}
		if (this.account.activeAccount) {
			if (!this.account.activeAccount.saved_dms) {
				this.account.activeAccount.saved_dms = {};
			}
			this.account.activeAccount.saved_dms[roomID] = rec;
			void this.account.upsertStoredAccount(this.account.activeAccount, true);
		}
	}

	startDM(peer: string, masterPub?: string) {
		const roomID = this.room.roomID || '';
		const resolvedTransport =
			(roomID && this.wasm?.resolvePeerTransport?.(roomID, peer)) ||
			(masterPub && roomID && this.wasm?.resolvePeerTransport?.(roomID, masterPub)) ||
			peer;
		if (this.chat.sessions.has(resolvedTransport)) {
			this.chat.switchSession(resolvedTransport);
			return;
		}
		if (masterPub) {
			for (const existing of this.chat.sessions.values()) {
				if (existing.isDM && existing.peerMasterPub === masterPub) {
					if (existing.peerAddr !== resolvedTransport && existing.roomID && existing.roomKey) {
						this.chat.sessions.set(existing.id, { ...existing, peerAddr: resolvedTransport });
						try {
							this.client?.registerDMSession?.(existing.roomID, existing.roomKey, resolvedTransport, masterPub);
						} catch {}
					}
					this.chat.switchSession(existing.id);
					return;
				}
			}
		}
		try {
			const res = this.client?.sendDirectInvite(resolvedTransport, 'dm', 'Private Chat');
			if (res?.status === 'ok' && res.payload) {
				this.client?.registerDMSession?.(res.payload.room_id, res.payload.room_key, resolvedTransport, masterPub || '');
				this.chat.ensureDMSession(resolvedTransport, res.payload.room_id, res.payload.room_key, masterPub);
				this.persistSavedDM(resolvedTransport, masterPub, res.payload.room_id, res.payload.room_key, 'Private Chat');
				this.chat.switchSession(resolvedTransport);
				const label = this.resolvePeerProfile(resolvedTransport, masterPub).displayName;
				this.chat.appendSystemMessage(resolvedTransport, `Direct invite sent to ${label}. Waiting for response...`);
			} else {
				notifications.notifyError(`Failed to send direct invite: ${res?.error || 'Unknown error'}`);
			}
		} catch (err: unknown) {
			notifications.notifyError(`startDM error: ${formatError(err)}`);
		}
	}

	respondDM(accept: boolean) {
		if (!this.chat.pendingDMInvite || !this.client) return;
		try {
			const { raw, inv, pay } = this.chat.pendingDMInvite;
			this.client.respondDirectInvite(raw, accept);
			if (accept && pay?.room_id && pay.room_key && inv?.from_sign_pub) {
				const peerMaster = pay.sender_master_pub || '';
				this.client.registerDMSession(pay.room_id, pay.room_key, inv.from_sign_pub, peerMaster);
				this.chat.ensureDMSession(inv.from_sign_pub, pay.room_id, pay.room_key, peerMaster || undefined);
				this.persistSavedDM(inv.from_sign_pub, peerMaster || undefined, pay.room_id, pay.room_key, pay.title);
				this.chat.switchSession(inv.from_sign_pub);
			}
		} catch (err: unknown) {
			notifications.notifyError(`respondDM error: ${formatError(err)}`);
		} finally {
			this.chat.pendingDMInvite = null;
		}
	}

	switchSession(id: string) {
		this.chat.switchSession(id);
	}

	closeSession(id: string) {
		const closing = this.chat.sessions.get(id);
		if (closing?.roomID && this.calls.callJoined && this.calls.callScopeID === closing.roomID) {
			this.leaveVoiceCall();
		}
		if (closing?.isDM && closing.roomID) {
			try {
				this.wasm?.removeSyncedDM?.(closing.roomID);
			} catch {}
			if (this.account.activeAccount?.saved_dms?.[closing.roomID]) {
				this.account.activeAccount.saved_dms[closing.roomID].removed_at = Date.now();
				void this.account.upsertStoredAccount(this.account.activeAccount, true);
			}
		}
		this.chat.closeSession(id);
	}

	// ---- Calls & Media ----

	currentCallTarget(): CallTarget {
		if (this.chat.activeSessionId !== 'main') {
			const sess = this.chat.sessions.get(this.chat.activeSessionId);
			if (sess?.roomID) {
				return { scopeID: sess.roomID, isDM: true, peerAddr: sess.peerAddr };
			}
		}
		return { scopeID: this.room.roomID || '', isDM: false };
	}

	async joinVoiceCall(targetOverride?: CallTarget, opts?: JoinCallOptions) {
		const target = targetOverride || this.currentCallTarget();
		if (!target.isDM && this.room.isEvicted) {
			notifications.notifyError('You have been evicted from the group channel.');
			return;
		}
		await this.calls.joinCall(this.client, this.room.me, target, {
			autoEnableMic: opts?.autoEnableMic ?? true,
			audioOpts: opts?.audioOpts ?? this.devices.getAudioConstraintsOptions()
		});
		if (this.calls.callJoined) {
			ui.showCallStage = true;
		}
	}

	async joinGroupCall(opts?: JoinCallOptions) {
		if (this.room.isEvicted) {
			notifications.notifyError('You have been evicted from the group channel.');
			return;
		}
		this.chat.switchSession('main');
		if (!this.calls.callJoined || this.calls.callIsDM) {
			await this.calls.joinCall(
				this.client,
				this.room.me,
				{
					scopeID: this.room.roomID || '',
					isDM: false
				},
				{
					autoEnableMic: opts?.autoEnableMic ?? true,
					audioOpts: opts?.audioOpts ?? this.devices.getAudioConstraintsOptions()
				}
			);
		}
		if (this.calls.callJoined) {
			ui.showCallStage = true;
		}
	}

	async joinDMCall(peerAddr?: string, opts?: JoinCallOptions) {
		const sess = peerAddr
			? this.chat.sessions.get(peerAddr)
			: this.chat.sessions.get(this.chat.activeSessionId);
		if (!sess?.isDM || !sess.roomID) {
			notifications.notifyError('No active DM session for call.');
			return;
		}
		if (sess.roomKey) {
			try {
				this.client?.registerDMSession?.(
					sess.roomID,
					sess.roomKey,
					sess.peerAddr || sess.id,
					sess.peerMasterPub || ''
				);
			} catch {}
		}
		this.chat.switchSession(sess.id);
		await this.calls.joinCall(
			this.client,
			this.room.me,
			{
				scopeID: sess.roomID,
				isDM: true,
				peerAddr: sess.peerAddr || sess.id
			},
			{
				autoEnableMic: opts?.autoEnableMic ?? true,
				audioOpts: opts?.audioOpts ?? this.devices.getAudioConstraintsOptions()
			}
		);
		if (this.calls.callJoined) {
			ui.showCallStage = true;
		}
	}

	leaveVoiceCall() {
		const scopeID = this.calls.callScopeID;
		this.calls.leaveCall(this.client);
		ui.clearTransientCallLayout(scopeID);
		ui.showCallStage = false;
		ui.exitFullscreen();
	}

	async toggleMic() {
		await this.calls.toggleMic(
			this.client,
			this.room.me,
			this.currentCallTarget(),
			this.devices.getAudioConstraintsOptions()
		);
	}

	async toggleCam() {
		await this.calls.toggleCam(
			this.client,
			this.room.me,
			this.currentCallTarget(),
			this.devices.getCameraConstraintsOptions()
		);
	}

	async toggleScreenShare() {
		await this.calls.toggleScreenShare(
			this.client,
			this.room.me,
			this.currentCallTarget(),
			this.devices.getScreenConstraintsOptions()
		);
	}

	async stopScreenShare() {
		await this.calls.stopScreenShare(this.client, this.room.me);
	}

	// Exposed for PeerInfo backward access cleanly
	peerList(): PeerInfo[] {
		return Array.from(this.room.peers.values());
	}

	// ---- Master Keys, Accounts, Properties & Unified Multi-Device Roster ----

	private get wasm(): any {
		return this.client?._wasm?.() || (globalThis as any).cotilla || null;
	}

	get activeRoomProps() {
		return this.account.getGroupProps(this.room.roomID);
	}

	get activeRoomName(): string {
		return this.activeRoomProps?.name || (this.room.roomID ? `Room #${short(this.room.roomID)}` : '');
	}

	get activeRoomDescription(): string {
		return this.activeRoomProps?.description || '';
	}

	get isGroupCreator(): boolean {
		const gp = this.activeRoomProps;
		if (!gp) return this.room.isCreator;
		if (gp.creator_master_pub) {
			return this.account.activeAccount?.master_pub === gp.creator_master_pub;
		}
		const mySess = this.room.roomID ? this.wasm?.channelSessionAddress?.(this.room.roomID) : '';
		return !!gp.creator_session_pub && (gp.creator_session_pub === mySess || gp.creator_session_pub === this.room.me?.address);
	}

	get myDisplayName(): string {
		return (
			this.account.localDisplayName ||
			this.account.activeAccount?.profile?.display_name ||
			(this.room.me?.address ? short(this.room.me.address) : 'Anonymous')
		);
	}

	get myAvatarUrl(): string | null {
		const hash = this.account.activeAccount?.profile?.avatar_hash;
		return hash ? this.account.getAvatarUrl(hash) || null : null;
	}

	resolvePeerProfile(addr?: string, masterPub?: string, scopeID?: string): {
		displayName: string;
		avatarUrl?: string;
		avatarHash?: string;
		isClaimed: boolean;
		status?: string;
	} {
		void this.account.profilesVersion;
		const prof =
			(masterPub ? this.account.getProfile(masterPub) : undefined) ||
			(addr ? this.account.getProfile(addr) : undefined);
		const avatarHash = prof?.avatar_hash;
		let avatarUrl = avatarHash ? this.account.getAvatarUrl(avatarHash) : undefined;
		if (avatarHash && !avatarUrl && scopeID) {
			void this.account.ensureAvatarLoaded(scopeID, avatarHash);
		}
		return {
			displayName: prof?.display_name || short(masterPub || addr || ''),
			avatarUrl,
			avatarHash,
			isClaimed: Boolean(masterPub || prof?.master_pub),
			status: prof?.status
		};
	}

	unifiedPeers(): UnifiedPeer[] {
		// Establish reactive dependencies on membership and profile mutations.
		void this.room.membershipVersion;
		void this.account.profilesVersion;
		const rawPeers = this.peerList();
		const rawByAddr = new Map(rawPeers.map((p) => [p.address, p]));
		const roomID = this.room.roomID;
		const selfTransport = this.room.me?.address || '';
		const selfSession = roomID ? this.wasm?.channelSessionAddress?.(roomID) || '' : '';

		let members: Array<{
			session_pub: string;
			master_pub?: string;
			transport_pub?: string;
			fingerprint?: string;
			is_claimed?: boolean;
			is_direct?: boolean;
		}> = [];
		if (roomID && this.wasm?.channelMembers) {
			try {
				const parsed = JSON.parse(this.wasm.channelMembers(roomID));
				if (Array.isArray(parsed)) {
					members = parsed;
				}
			} catch {}
		}

		const grouped = new Map<string, UnifiedPeer>();

		const mergeEntry = (
			sessionPub: string,
			transportPub: string,
			masterPub: string,
			fingerprint: string | undefined,
			isClaimed: boolean,
			isDirect: boolean
		) => {
			if (!sessionPub) return;
			if ((selfSession && sessionPub === selfSession) || (selfTransport && (sessionPub === selfTransport || transportPub === selfTransport))) {
				return;
			}
			const rawPeer = rawByAddr.get(transportPub) || rawByAddr.get(sessionPub);
			const canonicalId = masterPub || sessionPub;
			const prof =
				(masterPub ? this.account.getProfile(masterPub) : undefined) ||
				this.account.getProfile(sessionPub) ||
				(transportPub ? this.account.getProfile(transportPub) : undefined);
			const existing = grouped.get(canonicalId);
			if (!existing) {
				grouped.set(canonicalId, {
					id: canonicalId,
					isClaimed: Boolean(masterPub || isClaimed),
					masterPub: masterPub || undefined,
					transportPub: transportPub || undefined,
					fingerprint: fingerprint || (masterPub ? this.wasm?.masterFingerprint?.(masterPub) : undefined),
					displayName: prof?.display_name || rawPeer?.displayName || short(canonicalId),
					shortAddress: short(canonicalId),
					status: masterPub ? prof?.status : undefined,
					avatarHash: masterPub ? prof?.avatar_hash : undefined,
					avatarUrl: masterPub ? this.account.getAvatarUrl(prof?.avatar_hash) : undefined,
					sessions: [sessionPub],
					deviceCount: 1,
					isDirect: Boolean(isDirect || rawPeer?.isDirect),
					isSpeaking: Boolean(rawPeer?.isSpeaking),
					hasAudio: Boolean(rawPeer?.hasAudio),
					hasVideo: Boolean(rawPeer?.hasVideo),
					invitedBy: rawPeer?.invitedBy,
					latencyMs: rawPeer?.latencyMs
				});
			} else {
				if (!existing.sessions.includes(sessionPub)) {
					existing.sessions.push(sessionPub);
					existing.deviceCount = existing.sessions.length;
				}
				if (!existing.transportPub && transportPub) {
					existing.transportPub = transportPub;
				}
				existing.isDirect = existing.isDirect || Boolean(isDirect || rawPeer?.isDirect);
				existing.isSpeaking = existing.isSpeaking || Boolean(rawPeer?.isSpeaking);
				existing.hasAudio = existing.hasAudio || Boolean(rawPeer?.hasAudio);
				existing.hasVideo = existing.hasVideo || Boolean(rawPeer?.hasVideo);
			}
		};

		if (members.length > 0) {
			for (const m of members) {
				mergeEntry(
					m.session_pub,
					m.transport_pub || '',
					m.master_pub || '',
					m.fingerprint,
					Boolean(m.is_claimed),
					Boolean(m.is_direct)
				);
			}
		} else {
			for (const p of rawPeers) {
				mergeEntry(p.address, p.address, p.masterPub || '', p.fingerprint, Boolean(p.isClaimed), p.isDirect);
			}
		}
		return Array.from(grouped.values());
	}

	async initAccountVault() {
		this.account.bindWasmCallbacks();
		this.account.setOnPairingComplete(() => {
			this.autoRejoinSavedRooms();
			notifications.notifySuccess('Device paired and synced!');
		});
		this.account.setOnAccountSyncUpdate(() => {
			this.restoreSavedDMs();
		});
		const acct = await this.account.initVault();
		if (acct && this.wasm?.loadAccount) {
			this.wasm.loadAccount(JSON.stringify(acct));
			this.account.syncStatus = 'connecting';
			this.connectOverlay();
			this.autoRejoinSavedRooms();
		}
	}

	async unlockAccountVault(passphrase?: string) {
		this.account.bindWasmCallbacks();
		const acct = await this.account.unlockVault(passphrase);
		if (acct && this.wasm?.loadAccount) {
			this.wasm.loadAccount(JSON.stringify(acct));
			this.account.syncStatus = 'connecting';
			this.connectOverlay();
			this.autoRejoinSavedRooms();
		}
	}

	async switchAccount(masterPubOrEphemeral: string) {
		if (this.calls.callJoined) {
			this.leaveVoiceCall();
		}
		if (this.room.inRoom) {
			this.leaveRoom(false);
		}
		this.client?.disconnectSignaling?.();
		this.wasm?.unloadAccount?.();
		this.wasm?.shutdown?.();
		this.room.resetForLeave();
		this.chat.resetForLeave();
		this.account.resetOnSwitch();
		const target = await this.account.setActiveAccountId(masterPubOrEphemeral);
		// Re-initialize fresh random overlay identity
		if (this.wasm?.init) {
			try {
				const initRes = JSON.parse(this.wasm.init());
				if (initRes?.address && this.room.me) {
					this.room.me = { ...this.room.me, address: initRes.address };
				}
			} catch {}
		}
		this.account.rebindWasmCallbacks();
		if (target && this.wasm?.loadAccount) {
			const res = JSON.parse(this.wasm.loadAccount(JSON.stringify(target)));
			if (res?.error) throw new Error(res.error);
			this.account.syncStatus = 'connecting';
			this.connectOverlay();
			this.autoRejoinSavedRooms();
			notifications.notifySuccess(`Switched to ${target.profile?.display_name || target.device_label}`);
		} else {
			notifications.notifyInfo('Switched to Ephemeral Session');
		}
	}

	async removeLocalAccount(masterPub: string) {
		const wasActive = this.account.activeAccount?.master_pub === masterPub;
		await this.account.removeAccount(masterPub);
		if (wasActive) {
			await this.switchAccount('');
		}
		notifications.notifyInfo('Local account removed from this device.');
	}

	async claimCurrentSession(deviceLabel: string, displayName: string): Promise<{ mnemonic: string; account: StoredAccount }> {
		this.account.bindWasmCallbacks();
		if (!this.wasm?.claimCurrentSession) throw new Error('WASM account API unavailable');
		const res = JSON.parse(this.wasm.claimCurrentSession(deviceLabel || 'Web Browser', displayName || ''));
		if (res?.error) throw new Error(res.error);
		const acct = JSON.parse(res.accountJson) as StoredAccount;
		await this.account.upsertStoredAccount(acct, true);
		this.account.syncStatus = 'synced';
		return { mnemonic: res.mnemonic, account: acct };
	}

	async generateNewAccount(deviceLabel: string): Promise<{ mnemonic: string; account: StoredAccount }> {
		if (!this.wasm?.generateMasterAccount) throw new Error('WASM account API unavailable');
		const res = JSON.parse(this.wasm.generateMasterAccount(deviceLabel || 'Web Browser'));
		if (res?.error) throw new Error(res.error);
		const acct = JSON.parse(res.accountJson) as StoredAccount;
		await this.account.upsertStoredAccount(acct, true);
		await this.switchAccount(acct.master_pub);
		return { mnemonic: res.mnemonic, account: acct };
	}

	async restoreAccountFromMnemonic(mnemonic: string, deviceLabel: string): Promise<StoredAccount> {
		if (!this.wasm?.restoreMasterAccount) throw new Error('WASM account API unavailable');
		const res = JSON.parse(this.wasm.restoreMasterAccount(mnemonic, deviceLabel || 'Web Browser'));
		if (res?.error) throw new Error(res.error);
		const acct = JSON.parse(res.accountJson) as StoredAccount;
		await this.account.upsertStoredAccount(acct, true);
		await this.switchAccount(acct.master_pub);
		return acct;
	}

	exportAccountBackup(passphrase: string): Uint8Array {
		if (!this.account.activeAccount) throw new Error('No active claimed account');
		if (!this.wasm?.exportAccountBackup) throw new Error('WASM backup API unavailable');
		const out = this.wasm.exportAccountBackup(JSON.stringify(this.account.activeAccount), passphrase);
		if (typeof out === 'string') {
			const parsed = JSON.parse(out);
			if (parsed?.error) throw new Error(parsed.error);
		}
		return out as Uint8Array;
	}

	async importAccountBackup(blob: Uint8Array, passphrase: string): Promise<StoredAccount> {
		if (!this.wasm?.importAccountBackup) throw new Error('WASM backup API unavailable');
		const res = JSON.parse(this.wasm.importAccountBackup(blob, passphrase));
		if (res?.error) throw new Error(res.error);
		const acct = JSON.parse(res.accountJson) as StoredAccount;
		await this.account.upsertStoredAccount(acct, true);
		await this.switchAccount(acct.master_pub);
		return acct;
	}

	createPairingInvite(): { uri: string; qrPayload: string; expiresAt: number; token: string } {
		if (!this.wasm?.createPairingInvite) throw new Error('WASM pairing API unavailable');
		const res = JSON.parse(this.wasm.createPairingInvite());
		if (res?.error) throw new Error(res.error);
		return res;
	}

	joinWithPairingInvite(uriOrPayload: string, deviceLabel: string): { sasCode: string; masterPub: string; expiresAt: number } {
		this.account.bindWasmCallbacks();
		if (!this.wasm?.joinWithPairingInvite) throw new Error('WASM pairing API unavailable');
		const res = JSON.parse(this.wasm.joinWithPairingInvite(uriOrPayload, deviceLabel || 'Web Browser'));
		if (res?.error) throw new Error(res.error);
		this.connectOverlay();
		return res;
	}

	approvePairingRequest(token: string) {
		if (!this.wasm?.approvePairingRequest) throw new Error('WASM pairing API unavailable');
		const res = JSON.parse(this.wasm.approvePairingRequest(token));
		if (res?.error) throw new Error(res.error);
		this.account.pendingPairingRequest = null;
		notifications.notifySuccess('New device approved and paired.');
	}

	rejectPairingRequest(token: string) {
		this.wasm?.rejectPairingRequest?.(token);
		this.account.pendingPairingRequest = null;
		notifications.notifyInfo('Pairing request rejected.');
	}

	revokeDevice(deviceSignPub: string, reason = 'revoked by user') {
		if (!this.wasm?.revokeDevice) throw new Error('WASM device API unavailable');
		const res = JSON.parse(this.wasm.revokeDevice(deviceSignPub, reason));
		if (res?.error) throw new Error(res.error);
		notifications.notifySuccess('Device revoked and sync group rotated.');
	}

	async updateUserProfile(displayName: string, status: string) {
		if (!this.wasm?.setUserProfile) throw new Error('WASM profile API unavailable');
		const res = JSON.parse(this.wasm.setUserProfile(displayName, status));
		if (res?.error) throw new Error(res.error);
		this.account.localDisplayName = displayName;
		this.account.localStatus = this.account.isClaimed ? status : '';
		if (this.account.activeAccount) {
			this.account.activeAccount.profile = res;
			await this.account.upsertStoredAccount(this.account.activeAccount, true);
		}
		notifications.notifySuccess('Profile updated.');
	}

	async updateUserAvatar(mime: string, bytes: Uint8Array | null) {
		if (!this.wasm?.setUserAvatar) throw new Error('WASM avatar API unavailable');
		const res = JSON.parse(this.wasm.setUserAvatar(mime, bytes));
		if (res?.error) throw new Error(res.error);
		if (res.avatar_hash && bytes && bytes.byteLength > 0) {
			this.account.installAvatarObjectUrl(res.avatar_hash, mime, bytes);
		}
		if (this.account.activeAccount) {
			this.account.activeAccount.profile = res;
			if (bytes && bytes.byteLength > 0) {
				let bin = '';
				for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
				this.account.activeAccount.avatar_bytes = btoa(bin);
			} else {
				this.account.activeAccount.avatar_bytes = undefined;
			}
			await this.account.upsertStoredAccount(this.account.activeAccount, true);
		}
		notifications.notifySuccess(bytes ? 'Avatar updated.' : 'Avatar removed.');
	}

	updateGroupProperties(name: string, description: string) {
		const roomID = this.room.roomID;
		if (!roomID || !this.wasm?.updateGroupProperties) throw new Error('Not in a room');
		const res = JSON.parse(this.wasm.updateGroupProperties(roomID, name, description));
		if (res?.error) throw new Error(res.error);
		this.account.groupPropsByRoom.set(roomID, res);
		notifications.notifySuccess('Room details updated.');
	}

	async forgetSavedRoom(roomID: string) {
		this.wasm?.removeSyncedRoom?.(roomID);
		if (this.account.activeAccount?.saved_rooms?.[roomID]) {
			this.account.activeAccount.saved_rooms[roomID].removed_at = Date.now();
			await this.account.upsertStoredAccount(this.account.activeAccount, true);
		}
		notifications.notifyInfo('Removed saved room.');
	}

	async setVaultLockMode(mode: VaultLockMode, passphrase?: string) {
		await this.account.setVaultLock(mode, passphrase);
		notifications.notifySuccess(`Vault lock set to ${mode}.`);
	}
}

export const cotilla = new CotillaStore();
