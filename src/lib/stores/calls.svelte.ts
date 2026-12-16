import { SvelteMap } from 'svelte/reactivity';
import type { AudioProcessorStatus, CallParticipant, PeerVolumeEntry } from '../types';
import { formatError, short } from '../utils/format';
import {
	createRmsAudioMeter,
	SpeakingHysteresis,
	type RmsMeterHandle
} from '../platform/audioAnalyser';
import {
	combineLocalAudioStreams,
	createLocalAudioChain,
	type LocalAudioChain,
	type LocalAudioMixerHandle
} from '../platform/audioGain';
import {
	createAudioProcessingPipeline,
	requiresNeuralAudioPipeline,
	type AudioProcessingPipeline
} from '../platform/audioProcessing';
import {
	acquireAudioStream,
	acquireAudioStreamWithFallback,
	acquireScreenStream,
	acquireVideoStream,
	audioHardwareConstraintKey,
	buildAudioTrackConstraints,
	buildCameraTrackConstraints,
	buildScreenTrackConstraints,
	stopMediaStream,
	type AudioConstraintsOptions,
	type ScreenConstraintsOptions,
	type VideoConstraintsOptions
} from '../platform/mediaDevices';
import { loadPeerVolumePrefs, savePeerVolumePrefs } from '../platform/storage';
import { notifications } from './notifications.svelte';

export interface CallTarget {
	scopeID: string;
	isDM: boolean;
	peerAddr?: string;
}

export interface JoinCallOptions {
	autoEnableMic?: boolean;
	audioOpts?: AudioConstraintsOptions;
}

export interface SwitchAudioResult {
	ok: boolean;
	activeTrackLabel?: string;
	activeDeviceId?: string;
	fallbackUsed?: boolean;
}

export function resolveCanonicalVolumeKey(peerAddr: string, masterPub?: string | null): string {
	if (masterPub) return `master:${masterPub}`;
	return `peer:${peerAddr}`;
}

/** Owns secondary WebRTC call state, local/remote tracks, SFrame call epoch, and speaking meters. */
export class CallStore {
	callJoined = $state(false);
	callScopeID = $state<string | null>(null);
	callIsDM = $state(false);
	callPeerAddr = $state<string | null>(null);
	callEpoch = $state<number | null>(null);
	micEnabled = $state(false);
	camEnabled = $state(false);
	screenSharing = $state(false);
	callDurationSec = $state(0);
	activeSpeakerAddr = $state<string | null>(null);
	callParticipants = new SvelteMap<string, CallParticipant>();

	localStream = $state<MediaStream | null>(null);
	camStream = $state<MediaStream | null>(null);
	screenStream = $state<MediaStream | null>(null);

	peerGains = new SvelteMap<string, number>();
	private peerGainTimestamps = new Map<string, number>();
	private lastNonZeroGains = new Map<string, number>();
	private peerKeyResolver: ((peerAddr: string, masterPubHint?: string | null) => string) | null = null;

	private localAudioChain: LocalAudioChain | null = null;
	private localAudioMixer: LocalAudioMixerHandle | null = null;
	private rawLocalStream: MediaStream | null = null;
	private rawAudioHardwareKey: string | null = null;
	private audioPipeline: AudioProcessingPipeline | null = null;
	private remoteLoopbackStream: MediaStream | null = null;
	private audioPipelineEpoch = 0;
	private callJoinGeneration = 0;
	private micUserToggledDuringJoin = false;
	private micGain = 1.0;
	private lastLocalRmsLevel = 0;
	private localPeerAddr: string | null = null;

	private statusCallback: ((status: AudioProcessorStatus) => void) | null = null;
	private trackAcquiredCallback: ((track: MediaStreamTrack | null) => void) | null = null;
	private localScreenStartedAt = 0;
	private camVideoParams: { maxFramerate?: number; maxWidth?: number; maxHeight?: number } | null = null;
	private screenVideoParams: { maxFramerate?: number; maxWidth?: number; maxHeight?: number } | null = null;
	private callTimerInterval: ReturnType<typeof setInterval> | null = null;
	private audioAnalysers = new Map<string, RmsMeterHandle>();
	private remoteCallPresence = new Map<string, any>();

	constructor() {
		const saved = loadPeerVolumePrefs();
		for (const [key, entry] of Object.entries(saved)) {
			this.peerGains.set(key, entry.gain);
			this.peerGainTimestamps.set(key, entry.updatedAt);
			if (entry.gain > 0) {
				this.lastNonZeroGains.set(key, entry.gain);
			}
		}
	}

	setStatusCallback(cb: ((status: AudioProcessorStatus) => void) | null) {
		this.statusCallback = cb;
	}

	setTrackAcquiredCallback(cb: ((track: MediaStreamTrack | null) => void) | null) {
		this.trackAcquiredCallback = cb;
	}

	setPeerKeyResolver(fn: ((peerAddr: string, masterPubHint?: string | null) => string) | null) {
		this.peerKeyResolver = fn;
	}

	private activeClient: any = null;
	private activeMe: { address: string } | null = null;

	setLocalMicGain(gain: number) {
		const clamped = Math.max(0, Math.min(2, Math.round(gain * 100) / 100));
		this.micGain = clamped;
		if (this.localAudioChain) {
			this.localAudioChain.setMicGain(clamped);
			return;
		}
		// Lazily insert LocalAudioChain when user moves gain off unity (1.0) during an active call
		if (clamped !== 1.0 && this.callJoined && this.rawLocalStream) {
			const baseStream = this.audioPipeline ? this.audioPipeline.stream : this.rawLocalStream;
			const chain = createLocalAudioChain(baseStream, clamped, this.screenStream);
			if (chain) {
				this.localAudioChain = chain;
				this.localStream = chain.stream;
				chain.setMicEnabled(this.micEnabled);
				void this.syncAudioTrackToClient(this.activeClient);
				if (this.activeMe?.address && this.micEnabled) {
					this.setupSpeakingMeter(this.activeMe.address, chain.stream);
				}
				this.syncLocalCallParticipant(this.activeMe);
			}
		}
	}

	getLocalMicGain(): number {
		return this.micGain;
	}

	getLocalRmsLevel(): number {
		return this.lastLocalRmsLevel;
	}

	getActiveRawAudioTrack(): MediaStreamTrack | null {
		return this.rawLocalStream?.getAudioTracks()[0] || null;
	}

	setRemoteLoopbackStream(stream: MediaStream | null) {
		this.remoteLoopbackStream = stream;
		this.audioPipeline?.updateLoopbackStream(stream);
	}

	resolveVolumeKey(peerAddr: string, masterPubHint?: string | null): string {
		if (peerAddr.startsWith('master:') || peerAddr.startsWith('peer:')) {
			return peerAddr;
		}
		if (this.peerKeyResolver) {
			return this.peerKeyResolver(peerAddr, masterPubHint);
		}
		return resolveCanonicalVolumeKey(peerAddr, masterPubHint);
	}

	private persistMasterPeerVolumes() {
		const out: Record<string, PeerVolumeEntry> = {};
		for (const [key, gain] of this.peerGains.entries()) {
			if (!key.startsWith('master:')) continue;
			out[key] = {
				gain,
				updatedAt: this.peerGainTimestamps.get(key) ?? Date.now()
			};
		}
		savePeerVolumePrefs(out);
	}

	getPeerGain(peerAddr: string, masterPubHint?: string | null): number {
		const key = this.resolveVolumeKey(peerAddr, masterPubHint);
		const direct = this.peerGains.get(key);
		if (direct !== undefined) return direct;
		if (key.startsWith('master:')) {
			const fallback = this.peerGains.get(`peer:${peerAddr}`);
			if (fallback !== undefined) return fallback;
		}
		return 1.0;
	}

	setPeerGain(peerAddr: string, gain: number, masterPubHint?: string | null) {
		const key = this.resolveVolumeKey(peerAddr, masterPubHint);
		const clamped = Math.max(0, Math.min(2, Math.round(gain * 100) / 100));
		this.peerGains.set(key, clamped);
		this.peerGainTimestamps.set(key, Date.now());
		if (clamped > 0) {
			this.lastNonZeroGains.set(key, clamped);
		}
		if (key.startsWith('master:')) {
			// Remove any stale ephemeral alias for this peerAddr
			this.peerGains.delete(`peer:${peerAddr}`);
			this.persistMasterPeerVolumes();
		}
	}

	migratePeerGainToMaster(ephemeralAddrs: string[], masterPub: string) {
		if (!masterPub) return;
		const masterKey = `master:${masterPub}`;
		const hasExistingMaster = this.peerGains.has(masterKey);
		let migrated = false;

		for (const addr of ephemeralAddrs) {
			if (!addr) continue;
			const ephKey = `peer:${addr}`;
			const ephGain = this.peerGains.get(ephKey);
			if (ephGain !== undefined) {
				if (!hasExistingMaster && !migrated) {
					this.peerGains.set(masterKey, ephGain);
					this.peerGainTimestamps.set(masterKey, Date.now());
					if (ephGain > 0) {
						this.lastNonZeroGains.set(masterKey, ephGain);
					}
					migrated = true;
				}
				this.peerGains.delete(ephKey);
				this.peerGainTimestamps.delete(ephKey);
			}
		}

		if (migrated) {
			this.persistMasterPeerVolumes();
		}
	}

	togglePeerMute(peerAddr: string, masterPubHint?: string | null) {
		const key = this.resolveVolumeKey(peerAddr, masterPubHint);
		const current = this.getPeerGain(peerAddr, masterPubHint);
		if (current === 0) {
			const restore = this.lastNonZeroGains.get(key) ?? 1.0;
			this.setPeerGain(peerAddr, restore, masterPubHint);
		} else {
			this.setPeerGain(peerAddr, 0, masterPubHint);
		}
	}

	resetPeerGain(peerAddr: string, masterPubHint?: string | null) {
		this.setPeerGain(peerAddr, 1.0, masterPubHint);
	}

	clearEphemeralPeerGains() {
		for (const key of Array.from(this.peerGains.keys())) {
			if (!key.startsWith('master:')) {
				this.peerGains.delete(key);
				this.peerGainTimestamps.delete(key);
				this.lastNonZeroGains.delete(key);
			}
		}
	}

	clearPeerGains() {
		this.clearEphemeralPeerGains();
	}

	currentCallOptions() {
		const sending = !!this.micEnabled || !!this.camEnabled || !!this.screenStream;
		return {
			listenOnly: !sending,
			audio: !!this.micEnabled,
			video: !!this.camEnabled,
			screen: !!this.screenStream
		};
	}

	private peerPresence(client: any, scopeID: string, peerAddr: string): any {
		const cached = this.remoteCallPresence.get(`${scopeID}::${peerAddr}`);
		if (cached) return cached;
		const call = client?.activeCalls?.get?.(scopeID);
		const p = call?.peers?.get?.(peerAddr);
		if (p) {
			this.remoteCallPresence.set(`${scopeID}::${peerAddr}`, p);
			return p;
		}
		return null;
	}

	async joinCall(
		client: any,
		me: { address: string } | null,
		target: CallTarget,
		joinOpts?: JoinCallOptions
	) {
		if (!target.scopeID) {
			notifications.notifyError('No active room to join call.');
			return;
		}
		if (!client) return;

		if (this.callJoined && this.callScopeID === target.scopeID) {
			return;
		}
		if (this.callJoined && this.callScopeID && this.callScopeID !== target.scopeID) {
			this.leaveCall(client);
		}

		const gen = ++this.callJoinGeneration;
		this.micUserToggledDuringJoin = false;
		this.localPeerAddr = me?.address || null;

		try {
			this.callJoined = true;
			this.callScopeID = target.scopeID;
			this.callIsDM = target.isDM;
			this.callPeerAddr = target.peerAddr || null;
			this.activeClient = client;
			this.activeMe = me;

			// Acquire microphone BEFORE client.joinCall so the initial PortCallCtrl and secondary PCs
			// start directly with audio enabled (avoiding mid-handshake replaceTrack / double PortCallCtrl).
			if (joinOpts?.autoEnableMic) {
				await this.acquireInitialMicForJoin(client, me, target.scopeID, gen, joinOpts.audioOpts);
				if (gen !== this.callJoinGeneration || !this.callJoined || this.callScopeID !== target.scopeID) {
					return;
				}
			}

			const res = await client.joinCall(target.scopeID, target.isDM, this.currentCallOptions());
			if (gen !== this.callJoinGeneration || !this.callJoined || this.callScopeID !== target.scopeID) {
				return;
			}

			this.callEpoch = res?.bundle?.epoch ?? (target.isDM ? 0 : null);
			this.syncLocalCallParticipant(me);

			// Hydrate already-joined peers returned by CotillaClient.joinCall -> activeCalls.peers
			const activeCall = client?.activeCalls?.get?.(target.scopeID);
			if (activeCall?.peers && typeof activeCall.peers.entries === 'function') {
				for (const [peerAddr, p] of activeCall.peers.entries()) {
					if (!peerAddr || (me && peerAddr === me.address)) continue;
					this.remoteCallPresence.set(`${target.scopeID}::${peerAddr}`, p);
					const existing = this.callParticipants.get(peerAddr);
					const screenStartedAt = p?.screen ? existing?.screenStartedAt || Date.now() : undefined;
					this.callParticipants.set(peerAddr, {
						peerAddr,
						shortAddr: short(peerAddr),
						isLocal: false,
						hasAudio: !!p?.audio,
						hasVideo: !!p?.video,
						isScreen: !!p?.screen,
						isSpeaking: existing?.isSpeaking ?? false,
						videoKind: p?.screen ? 'screen' : 'cam',
						audioStream: existing?.audioStream,
						camStream: existing?.camStream,
						screenStream: existing?.screenStream,
						videoStream: existing?.camStream || existing?.videoStream,
						screenStartedAt
					});
				}
			}

			this.callDurationSec = 0;
			if (this.callTimerInterval) clearInterval(this.callTimerInterval);
			this.callTimerInterval = setInterval(() => {
				this.callDurationSec++;
			}, 1000);

			if (me?.address && this.micEnabled && this.localStream) {
				this.setupSpeakingMeter(me.address, this.localStream);
			}
		} catch (err: unknown) {
			this.leaveCallUIOnly(client);
			notifications.notifyError(`Failed to join call: ${formatError(err)}`);
		}
	}

	private async acquireInitialMicForJoin(
		client: any,
		me: { address: string } | null,
		scopeID: string,
		gen: number,
		audioOpts?: AudioConstraintsOptions
	) {
		const resolvedOpts: AudioConstraintsOptions = audioOpts || {};
		try {
			const { stream, fallbackUsed } = await acquireAudioStreamWithFallback(resolvedOpts);
			if (
				gen !== this.callJoinGeneration ||
				!this.callJoined ||
				this.callScopeID !== scopeID
			) {
				stopMediaStream(stream);
				return;
			}

			this.rawLocalStream = stream;
			this.rawAudioHardwareKey = audioHardwareConstraintKey(
				fallbackUsed ? { ...resolvedOpts, deviceId: undefined } : resolvedOpts
			);
			const wantEnabled = !this.micUserToggledDuringJoin;
			this.micEnabled = wantEnabled;

			const audioTrack = stream.getAudioTracks()[0] || null;
			if (audioTrack) {
				audioTrack.enabled = wantEnabled;
				audioTrack.onended = () => {
					void this.handleLocalAudioEnded(client, me);
				};
			}

			if (fallbackUsed) {
				notifications.notifyInfo('Selected microphone unavailable; switched to system default.');
			}

			// Prepare outbound track & attach to client BEFORE client.joinCall() opens secondary PCs
			const needsGainChain = this.micGain !== 1.0 || Boolean(this.screenStream?.getAudioTracks().length);
			const nextChain = needsGainChain ? createLocalAudioChain(stream, this.micGain, this.screenStream) : null;
			this.localAudioChain = nextChain;
			this.localStream = nextChain ? nextChain.stream : stream;
			this.setMicTracksEnabled(wantEnabled);
			const outboundTrack = wantEnabled ? (nextChain ? nextChain.track : audioTrack) : null;
			if (client) {
				await client.setLocalMediaTracks({ audioTrack: outboundTrack });
			}
			await createAudioProcessingPipeline(stream, {
				noiseSuppressionMode: resolvedOpts.noiseSuppressionMode ?? 'builtin',
				echoCancellationMode: resolvedOpts.echoCancellationMode ?? 'builtin',
				onStatusChange: (s) => this.statusCallback?.(s)
			});
			this.trackAcquiredCallback?.(audioTrack);
		} catch (err: unknown) {
			if (gen !== this.callJoinGeneration || !this.callJoined || this.callScopeID !== scopeID) {
				return;
			}
			this.micEnabled = false;
			notifications.notifyInfo(
				`Joined call muted (microphone unavailable: ${formatError(err)})`
			);
		}
	}

	leaveCall(client: any) {
		if (this.callScopeID && client) {
			try {
				client.leaveCall(this.callScopeID);
			} catch {}
		}
		this.leaveCallUIOnly(client);
	}

	leaveCallUIOnly(client?: any) {
		this.callJoinGeneration++;
		this.micUserToggledDuringJoin = false;
		this.callJoined = false;
		this.callScopeID = null;
		this.callIsDM = false;
		this.callPeerAddr = null;
		this.callEpoch = null;
		this.micEnabled = false;
		this.camEnabled = false;
		this.screenSharing = false;
		this.localScreenStartedAt = 0;
		this.lastLocalRmsLevel = 0;

		if (this.callTimerInterval) {
			clearInterval(this.callTimerInterval);
			this.callTimerInterval = null;
		}
		this.callDurationSec = 0;

		this.teardownLocalMicStream();

		this.clearTrackEndHandler(this.camStream);
		stopMediaStream(this.camStream);
		this.camStream = null;

		this.clearTrackEndHandler(this.screenStream);
		stopMediaStream(this.screenStream);
		this.screenStream = null;

		if (this.localAudioMixer) {
			this.localAudioMixer.destroy();
			this.localAudioMixer = null;
		}

		if (client) {
			try {
				client.setLocalMediaTracks({
					audioTrack: null,
					camTrack: null,
					screenTrack: null,
					videoTrack: null,
					videoKind: null
				});
			} catch {}
		}

		for (const meter of this.audioAnalysers.values()) {
			meter.stop();
		}
		this.audioAnalysers.clear();
		this.callParticipants.clear();
		this.remoteCallPresence.clear();
		this.activeSpeakerAddr = null;
		this.trackAcquiredCallback?.(null);
	}

	private clearTrackEndHandler(stream: MediaStream | null) {
		if (!stream) return;
		try {
			for (const t of stream.getTracks()) {
				t.onended = null;
			}
		} catch {}
	}

	syncLocalCallParticipant(me: { address: string } | null) {
		if (!me) return;
		this.localPeerAddr = me.address;
		const existing = this.callParticipants.get(me.address);
		this.callParticipants.set(me.address, {
			peerAddr: me.address,
			shortAddr: 'You',
			isLocal: true,
			hasAudio: this.micEnabled,
			hasVideo: this.camEnabled,
			isScreen: this.screenSharing,
			isSpeaking: this.micEnabled ? (existing?.isSpeaking ?? false) : false,
			videoKind: this.screenSharing ? 'screen' : 'cam',
			audioStream: this.localStream || undefined,
			camStream: this.camStream || undefined,
			screenStream: this.screenStream || undefined,
			videoStream: this.camStream || this.screenStream || undefined,
			screenStartedAt: this.screenSharing ? this.localScreenStartedAt : undefined
		});
	}

	private async syncAudioTrackToClient(client: any) {
		const hasScreenAudio = Boolean(this.screenStream?.getAudioTracks().length);
		let audioTrack: MediaStreamTrack | null = null;

		if (this.localAudioChain) {
			this.localAudioChain.setMicEnabled(this.micEnabled);
			this.localAudioChain.setScreenStream(this.screenStream);
			if (this.micEnabled || hasScreenAudio) {
				audioTrack = this.localAudioChain.track;
			}
			if (this.localAudioMixer) {
				this.localAudioMixer.destroy();
				this.localAudioMixer = null;
			}
		} else {
			if (this.localAudioMixer) {
				this.localAudioMixer.destroy();
				this.localAudioMixer = null;
			}
			const micStream = this.micEnabled ? this.localStream : null;
			const combined = combineLocalAudioStreams(micStream, this.screenStream);
			this.localAudioMixer = combined;
			audioTrack = combined?.track || null;
		}

		if (client) {
			await client.setLocalMediaTracks({ audioTrack });
		}
		if (this.callScopeID && client) {
			await client.updateCallOptions(this.callScopeID, this.currentCallOptions());
		}
	}

	private async syncVideoTrackToClient(client: any) {
		if (!client) return;
		const camTrack = this.camEnabled && this.camStream ? this.camStream.getVideoTracks()[0] || null : null;
		const screenTrack = this.screenSharing && this.screenStream ? this.screenStream.getVideoTracks()[0] || null : null;
		await client.setLocalMediaTracks({
			camTrack,
			screenTrack,
			camParams: this.camVideoParams,
			screenParams: this.screenVideoParams
		});
		if (this.callScopeID) {
			await client.updateCallOptions(this.callScopeID, this.currentCallOptions());
		}
	}

	async applyVideoCapturePrefs(
		client: any,
		camOpts: VideoConstraintsOptions,
		screenOpts: ScreenConstraintsOptions
	) {
		this.camVideoParams = {
			maxFramerate: camOpts.frameRate,
			maxWidth: camOpts.width,
			maxHeight: camOpts.height
		};
		this.screenVideoParams = {
			maxFramerate: screenOpts.frameRate,
			maxWidth: screenOpts.maxWidth,
			maxHeight: screenOpts.maxHeight
		};

		const camTrack = this.camStream?.getVideoTracks()[0];
		if (camTrack && typeof camTrack.applyConstraints === 'function') {
			try {
				await camTrack.applyConstraints(buildCameraTrackConstraints(camOpts));
			} catch {}
		}
		const scrTrack = this.screenStream?.getVideoTracks()[0];
		if (scrTrack && typeof scrTrack.applyConstraints === 'function') {
			try {
				await scrTrack.applyConstraints(buildScreenTrackConstraints(screenOpts));
			} catch {}
		}

		if (client && typeof client.updateVideoSenderParameters === 'function') {
			if (this.camEnabled && this.camStream) {
				await client.updateVideoSenderParameters(this.camVideoParams, 'video');
			}
			if (this.screenSharing && this.screenStream) {
				await client.updateVideoSenderParameters(this.screenVideoParams, 'screen');
			}
		}
	}

	private teardownLocalMicStream() {
		this.audioPipelineEpoch++;
		this.rawAudioHardwareKey = null;
		if (this.localAudioChain) {
			this.localAudioChain.destroy();
			this.localAudioChain = null;
		}
		if (this.audioPipeline) {
			this.audioPipeline.destroy();
			this.audioPipeline = null;
		}
		if (this.localStream && this.localStream !== this.rawLocalStream) {
			stopMediaStream(this.localStream);
		}
		this.clearTrackEndHandler(this.rawLocalStream);
		stopMediaStream(this.rawLocalStream);
		this.rawLocalStream = null;
		this.localStream = null;
		this.statusCallback?.({ state: 'idle' });
	}

	private setMicTracksEnabled(enabled: boolean) {
		try {
			this.rawLocalStream?.getAudioTracks().forEach((t) => (t.enabled = enabled));
		} catch {}
		this.localAudioChain?.setMicEnabled(enabled);
		if (
			this.localStream &&
			this.localStream !== this.rawLocalStream &&
			this.localStream !== this.localAudioChain?.stream
		) {
			try {
				this.localStream.getAudioTracks().forEach((t) => (t.enabled = enabled));
			} catch {}
		}
	}

	private async applyConstraintsToRawTrack(options: AudioConstraintsOptions) {
		const rawTrack = this.rawLocalStream?.getAudioTracks()[0];
		if (!rawTrack || typeof rawTrack.applyConstraints !== 'function') return;
		try {
			const constraints = buildAudioTrackConstraints(options);
			await rawTrack.applyConstraints(constraints);
		} catch (e) {
			console.warn('Failed to apply live audio processing constraints to track', e);
		}
	}

	private async activateAudioPipeline(
		client: any,
		me: { address: string } | null,
		options: AudioConstraintsOptions
	) {
		const epoch = ++this.audioPipelineEpoch;
		const raw = this.rawLocalStream;
		if (!raw) return;
		this.activeClient = client;
		this.activeMe = me;

		const nsMode = options.noiseSuppressionMode ?? 'builtin';
		const ecMode = options.echoCancellationMode ?? 'builtin';
		const needsNeural = requiresNeuralAudioPipeline(nsMode, ecMode);
		const needsGainChain = this.micGain !== 1.0 || Boolean(this.screenStream?.getAudioTracks().length);

		if (!needsNeural) {
			if (this.audioPipeline) {
				this.audioPipeline.destroy();
				this.audioPipeline = null;
			}
			const oldChain = this.localAudioChain;
			const nextChain = needsGainChain ? createLocalAudioChain(raw, this.micGain, this.screenStream) : null;
			this.localAudioChain = nextChain;
			this.localStream = nextChain ? nextChain.stream : raw;
			this.setMicTracksEnabled(this.micEnabled);
			await this.syncAudioTrackToClient(client);
			if (oldChain && oldChain !== nextChain) {
				oldChain.destroy();
			}
			if (me?.address) {
				if (this.micEnabled && this.localStream) {
					this.setupSpeakingMeter(me.address, this.localStream);
				} else {
					this.stopSpeakingMeter(me.address);
				}
			}
			this.syncLocalCallParticipant(me);

			await createAudioProcessingPipeline(raw, {
				noiseSuppressionMode: nsMode,
				echoCancellationMode: ecMode,
				onStatusChange: (s) => this.statusCallback?.(s)
			});
			return;
		}

		// Neural pipeline requested: compile/load without premature track swap to avoid audio dropouts
		const pipeline = await createAudioProcessingPipeline(raw, {
			noiseSuppressionMode: nsMode,
			echoCancellationMode: ecMode,
			getLoopbackStream: () => this.remoteLoopbackStream,
			onStatusChange: (s) => {
				if (epoch === this.audioPipelineEpoch) {
					this.statusCallback?.(s);
				}
			},
			onOverload: () => {
				notifications.notifyInfo(
					'DeepFilterNet3 is using high CPU. Switch to DTLN in Audio Settings for lower CPU load.',
					'High Audio CPU Load'
				);
			}
		});

		if (epoch !== this.audioPipelineEpoch || this.rawLocalStream !== raw || !this.callJoined) {
			pipeline.destroy();
			return;
		}

		if (this.audioPipeline) {
			this.audioPipeline.destroy();
		}
		this.audioPipeline = pipeline;

		const oldChain = this.localAudioChain;
		const nextChain = createLocalAudioChain(pipeline.stream, this.micGain, this.screenStream);
		this.localAudioChain = nextChain;
		this.localStream = nextChain ? nextChain.stream : pipeline.stream;
		this.setMicTracksEnabled(this.micEnabled);
		await this.syncAudioTrackToClient(client);
		if (oldChain && oldChain !== nextChain) {
			oldChain.destroy();
		}
		if (me?.address) {
			if (this.micEnabled && this.localStream) {
				this.setupSpeakingMeter(me.address, this.localStream);
			} else {
				this.stopSpeakingMeter(me.address);
			}
		}
		this.syncLocalCallParticipant(me);
	}

	async applyAudioProcessing(
		client: any,
		me: { address: string } | null,
		options: AudioConstraintsOptions
	) {
		if (!this.rawLocalStream) {
			this.statusCallback?.({ state: 'idle' });
			return;
		}

		const nextKey = audioHardwareConstraintKey(options);
		const hardwareChanged = this.rawAudioHardwareKey !== nextKey;

		if (hardwareChanged) {
			try {
				const { stream: newRawStream } = await acquireAudioStreamWithFallback(options);
				const oldRawStream = this.rawLocalStream;
				this.rawLocalStream = newRawStream;
				this.rawAudioHardwareKey = nextKey;
				const newTrack = newRawStream.getAudioTracks()[0] || null;
				if (newTrack) {
					newTrack.enabled = this.micEnabled;
					newTrack.onended = () => {
						void this.handleLocalAudioEnded(client, me);
					};
				}
				this.clearTrackEndHandler(oldRawStream);
				await this.activateAudioPipeline(client, me, options);
				stopMediaStream(oldRawStream);
				this.trackAcquiredCallback?.(newTrack);
			} catch (err: unknown) {
				console.warn('Failed to re-acquire microphone for updated audio constraints', err);
				await this.applyConstraintsToRawTrack(options);
				await this.activateAudioPipeline(client, me, options);
			}
		} else {
			await this.applyConstraintsToRawTrack(options);
			await this.activateAudioPipeline(client, me, options);
		}
	}

	async toggleMic(
		client: any,
		me: { address: string } | null,
		target: CallTarget,
		audioOpts?: string | AudioConstraintsOptions
	) {
		this.micUserToggledDuringJoin = true;
		if (!this.callJoined) {
			await this.joinCall(client, me, target);
			if (!this.callJoined) return;
		}

		if (!this.rawLocalStream) {
			try {
				const resolvedOpts: AudioConstraintsOptions =
					typeof audioOpts === 'string' ? { deviceId: audioOpts } : audioOpts || {};
				const { stream, fallbackUsed } = await acquireAudioStreamWithFallback(resolvedOpts);
				this.rawLocalStream = stream;
				this.rawAudioHardwareKey = audioHardwareConstraintKey(
					fallbackUsed ? { ...resolvedOpts, deviceId: undefined } : resolvedOpts
				);
				this.micEnabled = true;
				const audioTrack = stream.getAudioTracks()[0] || null;
				if (audioTrack) {
					audioTrack.onended = () => {
						void this.handleLocalAudioEnded(client, me);
					};
				}
				if (fallbackUsed) {
					notifications.notifyInfo('Selected microphone unavailable; switched to system default.');
				}
				await this.activateAudioPipeline(client, me, resolvedOpts);
				this.trackAcquiredCallback?.(audioTrack);
			} catch (err: unknown) {
				this.micEnabled = false;
				this.teardownLocalMicStream();
				notifications.notifyError(`Microphone access error: ${formatError(err)}`);
			}
		} else {
			this.micEnabled = !this.micEnabled;
			this.setMicTracksEnabled(this.micEnabled);
			await this.syncAudioTrackToClient(client);
			if (me?.address) {
				if (this.micEnabled && this.localStream) {
					this.setupSpeakingMeter(me.address, this.localStream);
				} else {
					this.stopSpeakingMeter(me.address);
				}
			}
			this.syncLocalCallParticipant(me);
		}
	}

	private async handleLocalAudioEnded(client: any, me: { address: string } | null) {
		this.teardownLocalMicStream();
		this.micEnabled = false;
		if (me?.address) this.stopSpeakingMeter(me.address);
		await this.syncAudioTrackToClient(client);
		this.syncLocalCallParticipant(me);
		this.trackAcquiredCallback?.(null);
	}

	/**
	 * Atomic acquire-before-teardown audio input swap with rollback on failure.
	 * Preserves active micEnabled state, manual micGain, screen audio mixing, and SFrame workers.
	 */
	async switchAudioInput(
		client: any,
		me: { address: string } | null,
		audioOpts: string | AudioConstraintsOptions
	): Promise<SwitchAudioResult> {
		if (!this.callJoined || !this.rawLocalStream) {
			return { ok: true };
		}

		// If muted, release old raw stream so next unmute acquires the newly chosen device without unmuting now
		if (!this.micEnabled) {
			this.teardownLocalMicStream();
			if (me?.address) this.stopSpeakingMeter(me.address);
			await this.syncAudioTrackToClient(client);
			this.syncLocalCallParticipant(me);
			this.trackAcquiredCallback?.(null);
			return { ok: true };
		}

		const resolvedOpts: AudioConstraintsOptions =
			typeof audioOpts === 'string' ? { deviceId: audioOpts } : audioOpts || {};

		let newRawStream: MediaStream;
		let fallbackUsed = false;
		try {
			const res = await acquireAudioStreamWithFallback(resolvedOpts);
			newRawStream = res.stream;
			fallbackUsed = res.fallbackUsed;
		} catch (err: unknown) {
			// Rollback: leave existing working microphone stream completely untouched!
			notifications.notifyError(`Could not switch microphone: ${formatError(err)}`);
			return { ok: false };
		}

		const oldRawStream = this.rawLocalStream;
		const newTrack = newRawStream.getAudioTracks()[0] || null;
		if (newTrack) {
			newTrack.enabled = this.micEnabled;
			newTrack.onended = () => {
				void this.handleLocalAudioEnded(client, me);
			};
		}

		this.rawLocalStream = newRawStream;
		this.rawAudioHardwareKey = audioHardwareConstraintKey(
			fallbackUsed ? { ...resolvedOpts, deviceId: undefined } : resolvedOpts
		);

		try {
			await this.activateAudioPipeline(client, me, resolvedOpts);
		} catch (err: unknown) {
			// Restore previous raw stream if pipeline activation failed
			this.rawLocalStream = oldRawStream;
			stopMediaStream(newRawStream);
			notifications.notifyError(`Microphone pipeline error: ${formatError(err)}`);
			return { ok: false };
		}

		this.clearTrackEndHandler(oldRawStream);
		stopMediaStream(oldRawStream);

		if (fallbackUsed) {
			notifications.notifyInfo('Selected microphone unavailable; switched to system default.');
		}

		this.trackAcquiredCallback?.(newTrack);
		return {
			ok: true,
			activeTrackLabel: newTrack?.label || '',
			activeDeviceId: newTrack?.getSettings?.().deviceId || '',
			fallbackUsed
		};
	}

	/**
	 * Stops the active mic track (required on Firefox to re-open the browser chooser) and requests
	 * a fresh unconstrained microphone stream without a deviceId constraint.
	 */
	async repromptBrowserMic(
		client: any,
		me: { address: string } | null,
		audioOpts: AudioConstraintsOptions
	): Promise<SwitchAudioResult> {
		const unconstrainedOpts: AudioConstraintsOptions = {
			...audioOpts,
			deviceId: undefined
		};

		if (this.callJoined && this.rawLocalStream) {
			const wasEnabled = this.micEnabled;
			this.teardownLocalMicStream();
			if (me?.address) this.stopSpeakingMeter(me.address);

			try {
				const stream = await acquireAudioStream(unconstrainedOpts);
				this.rawLocalStream = stream;
				this.rawAudioHardwareKey = audioHardwareConstraintKey(unconstrainedOpts);
				this.micEnabled = wasEnabled;
				const newTrack = stream.getAudioTracks()[0] || null;
				if (newTrack) {
					newTrack.enabled = wasEnabled;
					newTrack.onended = () => {
						void this.handleLocalAudioEnded(client, me);
					};
				}
				await this.activateAudioPipeline(client, me, unconstrainedOpts);
				this.trackAcquiredCallback?.(newTrack);
				return {
					ok: true,
					activeTrackLabel: newTrack?.label || '',
					activeDeviceId: newTrack?.getSettings?.().deviceId || ''
				};
			} catch (err: unknown) {
				this.micEnabled = false;
				await this.syncAudioTrackToClient(client);
				this.syncLocalCallParticipant(me);
				notifications.notifyError(`Microphone re-prompt failed: ${formatError(err)}`);
				return { ok: false };
			}
		}

		// Not in a live call (or no active mic track): probe once to unlock labels / re-prompt
		try {
			const probe = await acquireAudioStream(unconstrainedOpts);
			const track = probe.getAudioTracks()[0] || null;
			const label = track?.label || '';
			const deviceId = track?.getSettings?.().deviceId || '';
			stopMediaStream(probe);
			return { ok: true, activeTrackLabel: label, activeDeviceId: deviceId };
		} catch (err: unknown) {
			notifications.notifyError(`Microphone permission error: ${formatError(err)}`);
			return { ok: false };
		}
	}

	async toggleCam(
		client: any,
		me: { address: string } | null,
		target: CallTarget,
		videoOpts?: string | VideoConstraintsOptions
	) {
		if (!this.callJoined) {
			await this.joinCall(client, me, target);
			if (!this.callJoined) return;
		}

		if (!this.camEnabled) {
			try {
				const resolved: VideoConstraintsOptions =
					typeof videoOpts === 'string' ? { deviceId: videoOpts } : videoOpts || {};
				this.camVideoParams = {
					maxFramerate: resolved.frameRate,
					maxWidth: resolved.width,
					maxHeight: resolved.height
				};
				const stream = await acquireVideoStream(resolved);
				this.camStream = stream;
				this.camEnabled = true;
				const videoTrack = stream.getVideoTracks()[0] || null;
				if (videoTrack) {
					videoTrack.onended = () => {
						void this.disableCam(client, me);
					};
				}
				await this.syncVideoTrackToClient(client);
				this.syncLocalCallParticipant(me);
			} catch (err: unknown) {
				this.camEnabled = false;
				notifications.notifyError(`Camera access error: ${formatError(err)}`);
			}
		} else {
			await this.disableCam(client, me);
		}
	}

	private async disableCam(client: any, me: { address: string } | null) {
		this.clearTrackEndHandler(this.camStream);
		stopMediaStream(this.camStream);
		this.camStream = null;
		this.camEnabled = false;
		await this.syncVideoTrackToClient(client);
		this.syncLocalCallParticipant(me);
	}

	async switchVideoInput(
		client: any,
		me: { address: string } | null,
		videoOpts: string | VideoConstraintsOptions
	) {
		if (!this.callJoined || !this.camEnabled) return;
		await this.disableCam(client, me);
		await this.toggleCam(
			client,
			me,
			{ scopeID: this.callScopeID || '', isDM: this.callIsDM },
			videoOpts
		);
	}

	async toggleScreenShare(
		client: any,
		me: { address: string } | null,
		target: CallTarget,
		screenOpts?: ScreenConstraintsOptions
	) {
		if (!this.callJoined) {
			await this.joinCall(client, me, target);
			if (!this.callJoined) return;
		}

		if (!this.screenSharing) {
			try {
				const resolved = screenOpts || {};
				this.screenVideoParams = {
					maxFramerate: resolved.frameRate,
					maxWidth: resolved.maxWidth,
					maxHeight: resolved.maxHeight
				};
				const stream = await acquireScreenStream(resolved);
				this.screenStream = stream;
				this.screenSharing = true;
				this.localScreenStartedAt = Date.now();
				const videoTrack = stream.getVideoTracks()[0] || null;
				if (videoTrack) {
					videoTrack.onended = () => {
						void this.stopScreenShare(client, me);
					};
				}
				await this.syncAudioTrackToClient(client);
				await this.syncVideoTrackToClient(client);
				this.syncLocalCallParticipant(me);
			} catch (err: unknown) {
				console.warn('screenshare error', err);
			}
		} else {
			await this.stopScreenShare(client, me);
		}
	}

	async stopScreenShare(client: any, me: { address: string } | null) {
		this.clearTrackEndHandler(this.screenStream);
		stopMediaStream(this.screenStream);
		this.screenStream = null;
		this.screenSharing = false;
		this.localScreenStartedAt = 0;
		await this.syncAudioTrackToClient(client);
		await this.syncVideoTrackToClient(client);
		this.syncLocalCallParticipant(me);
	}

	handleRemotePresence(meAddr: string | undefined, scopeID: string, peerAddr: string, payload: any) {
		if (!scopeID || !peerAddr || !payload || (meAddr && peerAddr === meAddr)) return;
		const key = `${scopeID}::${peerAddr}`;
		if (payload.action === 'leave') {
			this.remoteCallPresence.delete(key);
			if (this.callScopeID === scopeID) {
				this.removePeerMedia(peerAddr);
			}
			return;
		}

		const prev = this.remoteCallPresence.get(key);
		this.remoteCallPresence.set(key, payload);
		if (!this.callJoined || this.callScopeID !== scopeID) return;

		const existing = this.callParticipants.get(peerAddr);
		let screenStartedAt = existing?.screenStartedAt;
		if (payload.screen && (!prev?.screen || !screenStartedAt)) {
			screenStartedAt = Date.now();
		} else if (!payload.screen) {
			screenStartedAt = undefined;
		}

		this.callParticipants.set(peerAddr, {
			peerAddr,
			shortAddr: existing?.shortAddr || short(peerAddr),
			isLocal: false,
			hasAudio: !!payload.audio,
			hasVideo: !!payload.video,
			isScreen: !!payload.screen,
			isSpeaking: payload.audio ? (existing?.isSpeaking ?? false) : false,
			videoKind: payload.screen ? 'screen' : 'cam',
			audioStream: existing?.audioStream,
			camStream: existing?.camStream,
			screenStream: existing?.screenStream,
			videoStream: existing?.camStream || existing?.videoStream,
			screenStartedAt
		});
	}

	handleRemoteTrack(
		client: any,
		scopeID: string,
		peerAddr: string,
		mediaKind: string,
		track: MediaStreamTrack,
		stream?: MediaStream
	) {
		if (!this.callJoined || !this.callScopeID || this.callScopeID !== scopeID) return;
		if (!peerAddr || !track) return;

		const presence = this.peerPresence(client, scopeID, peerAddr);
		const existing = this.callParticipants.get(peerAddr);

		const isScreenTrack = mediaKind === 'screen';
		const isCamTrack = mediaKind === 'video';
		const isAudioTrack = !isCamTrack && !isScreenTrack;

		// Reuse existing MediaStream when the exact same track.id fires again (prevents pipeline teardown!)
		let trackMediaStream: MediaStream | undefined;
		if (isAudioTrack && existing?.audioStream?.getAudioTracks()[0]?.id === track.id) {
			trackMediaStream = existing.audioStream;
		} else if (isCamTrack && existing?.camStream?.getVideoTracks()[0]?.id === track.id) {
			trackMediaStream = existing.camStream;
		} else if (isScreenTrack && existing?.screenStream?.getVideoTracks()[0]?.id === track.id) {
			trackMediaStream = existing.screenStream;
		} else {
			trackMediaStream =
				typeof window !== 'undefined' && typeof window.MediaStream === 'function'
					? new window.MediaStream([track])
					: stream;
		}

		const audioStream = isAudioTrack ? trackMediaStream || existing?.audioStream : existing?.audioStream;
		const camStream = isCamTrack ? trackMediaStream || existing?.camStream : existing?.camStream;
		const screenStream = isScreenTrack ? trackMediaStream || existing?.screenStream : existing?.screenStream;

		const hasAudio = presence ? !!presence.audio : (isAudioTrack ? !track.muted : existing?.hasAudio ?? false);
		const hasVideo = presence ? !!presence.video : (isCamTrack ? !track.muted : existing?.hasVideo ?? false);
		const isScreen = presence ? !!presence.screen : (isScreenTrack ? !track.muted : existing?.isScreen ?? false);

		const screenStartedAt = isScreen ? (existing?.screenStartedAt || Date.now()) : undefined;

		this.callParticipants.set(peerAddr, {
			peerAddr,
			shortAddr: existing?.shortAddr || short(peerAddr),
			isLocal: false,
			hasAudio,
			hasVideo,
			isScreen,
			isSpeaking: existing?.isSpeaking ?? false,
			videoKind: isScreen ? 'screen' : 'cam',
			audioStream,
			camStream,
			screenStream,
			videoStream: camStream || screenStream,
			screenStartedAt
		});

		if (isAudioTrack && audioStream && audioStream !== existing?.audioStream) {
			this.setupSpeakingMeter(peerAddr, audioStream);
		}
	}

	handlePeerLeft(scopeID: string | undefined, peerAddr: string | undefined) {
		if (!peerAddr) return;
		if (scopeID) {
			this.remoteCallPresence.delete(`${scopeID}::${peerAddr}`);
		}
		if (!scopeID || scopeID === this.callScopeID) {
			this.removePeerMedia(peerAddr);
		}
	}

	handlePeerClosed(client: any, scopeID: string | undefined, peerAddr: string | undefined) {
		if (!scopeID) return;
		if (!peerAddr) {
			if (this.callJoined && this.callScopeID === scopeID) {
				this.leaveCallUIOnly(client);
			}
			return;
		}
		this.handlePeerLeft(scopeID, peerAddr);
	}

	setSFrameEpoch(scopeID: string | undefined, epoch: number | undefined) {
		if (typeof epoch !== 'number') return;
		if (!scopeID || scopeID === this.callScopeID) {
			this.callEpoch = epoch;
		}
	}

	private stopSpeakingMeter(peerAddr: string) {
		const meter = this.audioAnalysers.get(peerAddr);
		if (meter) {
			meter.stop();
			this.audioAnalysers.delete(peerAddr);
		}
		const p = this.callParticipants.get(peerAddr);
		if (p?.isSpeaking) {
			this.callParticipants.set(peerAddr, { ...p, isSpeaking: false });
		}
		if (this.activeSpeakerAddr === peerAddr) {
			this.activeSpeakerAddr = null;
		}
		if (peerAddr === this.localPeerAddr) {
			this.lastLocalRmsLevel = 0;
		}
	}

	private setupSpeakingMeter(peerAddr: string, stream: MediaStream) {
		this.stopSpeakingMeter(peerAddr);
		const hysteresis = new SpeakingHysteresis();

		const meter = createRmsAudioMeter(stream, (level) => {
			if (!this.callJoined || !this.callParticipants.has(peerAddr)) {
				meter.stop();
				this.audioAnalysers.delete(peerAddr);
				return;
			}
			if (peerAddr === this.localPeerAddr) {
				this.lastLocalRmsLevel = level;
			}
			const isSpeaking = hysteresis.update(level, Date.now());
			const p = this.callParticipants.get(peerAddr);
			if (p && p.isSpeaking !== isSpeaking) {
				this.callParticipants.set(peerAddr, { ...p, isSpeaking });
				if (isSpeaking) {
					this.activeSpeakerAddr = peerAddr;
				} else if (this.activeSpeakerAddr === peerAddr) {
					this.activeSpeakerAddr = null;
				}
			}
		});

		this.audioAnalysers.set(peerAddr, meter);
	}

	removePeerMedia(peerAddr: string) {
		if (!peerAddr) return;
		this.stopSpeakingMeter(peerAddr);
		this.callParticipants.delete(peerAddr);
	}
}
