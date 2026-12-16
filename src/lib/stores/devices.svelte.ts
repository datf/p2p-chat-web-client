import type {
	AudioProcessorStatus,
	EchoCancellationMode,
	NoiseSuppressionMode,
	ScreenResolutionPreset,
	WebcamResolutionPreset
} from '../types';
import {
	enumerateDevices,
	VIDEO_RESOLUTION_MAP,
	type AudioConstraintsOptions,
	type DeviceList,
	type ScreenConstraintsOptions,
	type VideoConstraintsOptions
} from '../platform/mediaDevices';
import {
	loadAudioProcessingPrefs,
	loadDeviceSelectionPrefs,
	loadVideoCapturePrefs,
	saveAudioProcessingPrefs,
	saveDeviceSelectionPrefs,
	saveVideoCapturePrefs
} from '../platform/storage';

function normalizeDeviceId(id: string | null | undefined): string {
	const trimmed = (id || '').trim();
	return trimmed === 'default' ? '' : trimmed;
}

function hasUnlockedDevices(list: MediaDeviceInfo[]): boolean {
	return list.some((d) => d.deviceId !== '' && d.label !== '');
}

/** Manages audio/video hardware enumeration, active device selections, and DSP/video prefs. */
export class DeviceStore {
	private initialPrefs = loadAudioProcessingPrefs();
	private initialVideoPrefs = loadVideoCapturePrefs();
	private initialDevicePrefs = loadDeviceSelectionPrefs();

	selectedAudioInputId = $state(this.initialDevicePrefs.audioInputId);
	selectedAudioInputLabel = $state(this.initialDevicePrefs.audioInputLabel);
	selectedAudioOutputId = $state(this.initialDevicePrefs.audioOutputId);
	selectedAudioOutputLabel = $state(this.initialDevicePrefs.audioOutputLabel);
	selectedVideoInputId = $state(this.initialDevicePrefs.videoInputId);
	selectedVideoInputLabel = $state(this.initialDevicePrefs.videoInputLabel);

	availableAudioInputs = $state<MediaDeviceInfo[]>([]);
	availableAudioOutputs = $state<MediaDeviceInfo[]>([]);
	availableVideoInputs = $state<MediaDeviceInfo[]>([]);

	activeAudioInputLabel = $state('');
	activeAudioInputDeviceId = $state('');

	noiseSuppressionMode = $state<NoiseSuppressionMode>(this.initialPrefs.noiseSuppressionMode);
	echoCancellationMode = $state<EchoCancellationMode>(this.initialPrefs.echoCancellationMode);
	autoGainControl = $state(this.initialPrefs.autoGainControl);
	voiceIsolation = $state(this.initialPrefs.voiceIsolation);
	micGain = $state<number>(this.initialPrefs.micGain);

	camResolution = $state<WebcamResolutionPreset>(this.initialVideoPrefs.camResolution);
	camFps = $state<number>(this.initialVideoPrefs.camFps);
	screenMaxResolution = $state<ScreenResolutionPreset>(this.initialVideoPrefs.screenMaxResolution);
	screenMaxFps = $state<number>(this.initialVideoPrefs.screenMaxFps);

	audioProcessorStatus = $state<AudioProcessorStatus>({ state: 'idle' });

	private deviceChangeListener: (() => void) | null = null;

	hasDeviceLabels = $derived(this.availableAudioInputs.some((d) => Boolean(d.label)));

	private resolveEffectiveId(selectedId: string, list: MediaDeviceInfo[]): string {
		const norm = normalizeDeviceId(selectedId);
		if (!norm) return '';
		if (!hasUnlockedDevices(list)) {
			// Pre-permission: preserve saved preference without clobbering
			return norm;
		}
		if (list.some((d) => d.deviceId === norm)) {
			return norm;
		}
		// Unplugged/missing while unlocked: fall back to System Default ("") rather than list[0]
		return '';
	}

	effectiveAudioInputId = $derived(
		this.resolveEffectiveId(this.selectedAudioInputId, this.availableAudioInputs)
	);
	effectiveAudioOutputId = $derived(
		this.resolveEffectiveId(this.selectedAudioOutputId, this.availableAudioOutputs)
	);
	effectiveVideoInputId = $derived(
		this.resolveEffectiveId(this.selectedVideoInputId, this.availableVideoInputs)
	);

	isAudioInputDisconnected = $derived(
		Boolean(this.selectedAudioInputId) &&
			hasUnlockedDevices(this.availableAudioInputs) &&
			!this.availableAudioInputs.some((d) => d.deviceId === this.selectedAudioInputId)
	);
	isAudioOutputDisconnected = $derived(
		Boolean(this.selectedAudioOutputId) &&
			hasUnlockedDevices(this.availableAudioOutputs) &&
			!this.availableAudioOutputs.some((d) => d.deviceId === this.selectedAudioOutputId)
	);
	isVideoInputDisconnected = $derived(
		Boolean(this.selectedVideoInputId) &&
			hasUnlockedDevices(this.availableVideoInputs) &&
			!this.availableVideoInputs.some((d) => d.deviceId === this.selectedVideoInputId)
	);

	persistDeviceSelections() {
		saveDeviceSelectionPrefs({
			schemaVersion: 1,
			audioInputId: this.selectedAudioInputId,
			audioInputLabel: this.selectedAudioInputLabel,
			audioOutputId: this.selectedAudioOutputId,
			audioOutputLabel: this.selectedAudioOutputLabel,
			videoInputId: this.selectedVideoInputId,
			videoInputLabel: this.selectedVideoInputLabel
		});
	}

	setSelectedAudioInput(id: string) {
		const norm = normalizeDeviceId(id);
		this.selectedAudioInputId = norm;
		if (!norm) {
			this.selectedAudioInputLabel = '';
		} else {
			const match = this.availableAudioInputs.find((d) => d.deviceId === norm);
			if (match?.label) this.selectedAudioInputLabel = match.label;
		}
		this.persistDeviceSelections();
	}

	setSelectedAudioOutput(id: string) {
		const norm = normalizeDeviceId(id);
		this.selectedAudioOutputId = norm;
		if (!norm) {
			this.selectedAudioOutputLabel = '';
		} else {
			const match = this.availableAudioOutputs.find((d) => d.deviceId === norm);
			if (match?.label) this.selectedAudioOutputLabel = match.label;
		}
		this.persistDeviceSelections();
	}

	setSelectedVideoInput(id: string) {
		const norm = normalizeDeviceId(id);
		this.selectedVideoInputId = norm;
		if (!norm) {
			this.selectedVideoInputLabel = '';
		} else {
			const match = this.availableVideoInputs.find((d) => d.deviceId === norm);
			if (match?.label) this.selectedVideoInputLabel = match.label;
		}
		this.persistDeviceSelections();
	}

	setActiveAudioInputTrack(track: MediaStreamTrack | null | undefined) {
		if (!track) {
			this.activeAudioInputLabel = '';
			this.activeAudioInputDeviceId = '';
			return;
		}
		this.activeAudioInputLabel = track.label || '';
		this.activeAudioInputDeviceId = track.getSettings?.().deviceId || '';
	}

	getAudioConstraintsOptions(deviceIdOverride?: string): AudioConstraintsOptions {
		const deviceId =
			deviceIdOverride !== undefined
				? normalizeDeviceId(deviceIdOverride) || undefined
				: this.effectiveAudioInputId || undefined;
		return {
			deviceId,
			noiseSuppressionMode: this.noiseSuppressionMode,
			echoCancellationMode: this.echoCancellationMode,
			autoGainControl: this.autoGainControl,
			voiceIsolation: this.voiceIsolation
		};
	}

	persistAudioPrefs() {
		saveAudioProcessingPrefs({
			schemaVersion: 2,
			noiseSuppressionMode: this.noiseSuppressionMode,
			echoCancellationMode: this.echoCancellationMode,
			autoGainControl: this.autoGainControl,
			voiceIsolation: this.voiceIsolation,
			micGain: this.micGain
		});
	}

	persistVideoPrefs() {
		saveVideoCapturePrefs({
			camResolution: this.camResolution,
			camFps: this.camFps,
			screenMaxResolution: this.screenMaxResolution,
			screenMaxFps: this.screenMaxFps
		});
	}

	getCameraConstraintsOptions(deviceIdOverride?: string): VideoConstraintsOptions {
		const deviceId =
			deviceIdOverride !== undefined
				? normalizeDeviceId(deviceIdOverride) || undefined
				: this.effectiveVideoInputId || undefined;
		const dims = VIDEO_RESOLUTION_MAP[this.camResolution] ?? { width: 1280, height: 720 };
		return {
			deviceId,
			width: dims.width,
			height: dims.height,
			frameRate: this.camFps
		};
	}

	getScreenConstraintsOptions(): ScreenConstraintsOptions {
		const dims = VIDEO_RESOLUTION_MAP[this.screenMaxResolution];
		return {
			maxWidth: dims?.width,
			maxHeight: dims?.height,
			frameRate: this.screenMaxFps
		};
	}

	getVideoSenderParams(kind: 'cam' | 'screen'): {
		maxFramerate: number;
		maxWidth?: number;
		maxHeight?: number;
	} {
		if (kind === 'screen') {
			const dims = VIDEO_RESOLUTION_MAP[this.screenMaxResolution];
			return {
				maxFramerate: this.screenMaxFps,
				maxWidth: dims?.width,
				maxHeight: dims?.height
			};
		}
		const dims = VIDEO_RESOLUTION_MAP[this.camResolution] ?? { width: 1280, height: 720 };
		return {
			maxFramerate: this.camFps,
			maxWidth: dims.width,
			maxHeight: dims.height
		};
	}

	private reconcileSelection(
		selectedId: string,
		selectedLabel: string,
		list: MediaDeviceInfo[]
	): { id: string; label: string; changed: boolean } {
		const norm = normalizeDeviceId(selectedId);
		if (!norm || !hasUnlockedDevices(list)) {
			return { id: norm, label: selectedLabel, changed: false };
		}

		// Exact deviceId match: update label hint if it changed
		const byId = list.find((d) => d.deviceId === norm);
		if (byId) {
			if (byId.label && byId.label !== selectedLabel) {
				return { id: norm, label: byId.label, changed: true };
			}
			return { id: norm, label: selectedLabel, changed: false };
		}

		// Label-hint recovery across browser deviceId rotation
		if (selectedLabel) {
			const targetLabel = selectedLabel.trim().toLowerCase();
			const byLabel = list.find(
				(d) =>
					d.deviceId !== '' &&
					d.deviceId !== 'default' &&
					(d.label || '').trim().toLowerCase() === targetLabel
			);
			if (byLabel) {
				return { id: byLabel.deviceId, label: byLabel.label, changed: true };
			}
		}

		// Device genuinely absent/unplugged: preserve persisted preference without clobbering
		return { id: norm, label: selectedLabel, changed: false };
	}

	async refreshDevices(): Promise<DeviceList> {
		const list = await enumerateDevices();
		this.availableAudioInputs = list.audioInputs;
		this.availableAudioOutputs = list.audioOutputs;
		this.availableVideoInputs = list.videoInputs;

		const inRec = this.reconcileSelection(
			this.selectedAudioInputId,
			this.selectedAudioInputLabel,
			list.audioInputs
		);
		const outRec = this.reconcileSelection(
			this.selectedAudioOutputId,
			this.selectedAudioOutputLabel,
			list.audioOutputs
		);
		const vidRec = this.reconcileSelection(
			this.selectedVideoInputId,
			this.selectedVideoInputLabel,
			list.videoInputs
		);

		let changed = false;
		if (inRec.changed) {
			this.selectedAudioInputId = inRec.id;
			this.selectedAudioInputLabel = inRec.label;
			changed = true;
		}
		if (outRec.changed) {
			this.selectedAudioOutputId = outRec.id;
			this.selectedAudioOutputLabel = outRec.label;
			changed = true;
		}
		if (vidRec.changed) {
			this.selectedVideoInputId = vidRec.id;
			this.selectedVideoInputLabel = vidRec.label;
			changed = true;
		}
		if (changed) {
			this.persistDeviceSelections();
		}

		return list;
	}

	startListening() {
		if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) return;
		if (this.deviceChangeListener) return;
		this.deviceChangeListener = () => {
			void this.refreshDevices();
		};
		navigator.mediaDevices.addEventListener('devicechange', this.deviceChangeListener);
	}

	stopListening() {
		if (
			typeof navigator !== 'undefined' &&
			navigator.mediaDevices?.removeEventListener &&
			this.deviceChangeListener
		) {
			navigator.mediaDevices.removeEventListener('devicechange', this.deviceChangeListener);
		}
		this.deviceChangeListener = null;
	}
}
