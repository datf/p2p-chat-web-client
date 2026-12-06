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
	loadVideoCapturePrefs,
	saveAudioProcessingPrefs,
	saveVideoCapturePrefs
} from '../platform/storage';

/** Manages audio/video hardware enumeration, active device selections, and DSP/video prefs. */
export class DeviceStore {
	private initialPrefs = loadAudioProcessingPrefs();
	private initialVideoPrefs = loadVideoCapturePrefs();

	selectedAudioInputId = $state('');
	selectedAudioOutputId = $state('');
	selectedVideoInputId = $state('');

	availableAudioInputs = $state<MediaDeviceInfo[]>([]);
	availableAudioOutputs = $state<MediaDeviceInfo[]>([]);
	availableVideoInputs = $state<MediaDeviceInfo[]>([]);

	noiseSuppressionMode = $state<NoiseSuppressionMode>(this.initialPrefs.noiseSuppressionMode);
	echoCancellationMode = $state<EchoCancellationMode>(this.initialPrefs.echoCancellationMode);
	autoGainControl = $state(this.initialPrefs.autoGainControl);
	voiceIsolation = $state(this.initialPrefs.voiceIsolation);

	camResolution = $state<WebcamResolutionPreset>(this.initialVideoPrefs.camResolution);
	camFps = $state<number>(this.initialVideoPrefs.camFps);
	screenMaxResolution = $state<ScreenResolutionPreset>(this.initialVideoPrefs.screenMaxResolution);
	screenMaxFps = $state<number>(this.initialVideoPrefs.screenMaxFps);

	audioProcessorStatus = $state<AudioProcessorStatus>({ state: 'idle' });

	private deviceChangeListener: (() => void) | null = null;

	getAudioConstraintsOptions(deviceIdOverride?: string): AudioConstraintsOptions {
		const deviceId =
			deviceIdOverride !== undefined
				? deviceIdOverride || undefined
				: this.selectedAudioInputId || undefined;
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
			noiseSuppressionMode: this.noiseSuppressionMode,
			echoCancellationMode: this.echoCancellationMode,
			autoGainControl: this.autoGainControl,
			voiceIsolation: this.voiceIsolation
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
				? deviceIdOverride || undefined
				: this.selectedVideoInputId || undefined;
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

	async refreshDevices(): Promise<DeviceList> {
		const list = await enumerateDevices();
		this.availableAudioInputs = list.audioInputs;
		this.availableAudioOutputs = list.audioOutputs;
		this.availableVideoInputs = list.videoInputs;

		if (
			this.selectedAudioInputId &&
			list.audioInputs.length > 0 &&
			!list.audioInputs.some((d) => d.deviceId === this.selectedAudioInputId)
		) {
			this.selectedAudioInputId = list.audioInputs[0].deviceId;
		}
		if (
			this.selectedAudioOutputId &&
			list.audioOutputs.length > 0 &&
			!list.audioOutputs.some((d) => d.deviceId === this.selectedAudioOutputId)
		) {
			this.selectedAudioOutputId = list.audioOutputs[0].deviceId;
		}
		if (
			this.selectedVideoInputId &&
			list.videoInputs.length > 0 &&
			!list.videoInputs.some((d) => d.deviceId === this.selectedVideoInputId)
		) {
			this.selectedVideoInputId = list.videoInputs[0].deviceId;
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
