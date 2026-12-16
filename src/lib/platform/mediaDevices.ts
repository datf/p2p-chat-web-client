import type { EchoCancellationMode, NoiseSuppressionMode } from '../types';

export interface DeviceList {
	audioInputs: MediaDeviceInfo[];
	audioOutputs: MediaDeviceInfo[];
	videoInputs: MediaDeviceInfo[];
}

export async function enumerateDevices(): Promise<DeviceList> {
	if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
		return { audioInputs: [], audioOutputs: [], videoInputs: [] };
	}

	try {
		const devices = await navigator.mediaDevices.enumerateDevices();
		return {
			audioInputs: devices.filter((d) => d.kind === 'audioinput'),
			audioOutputs: devices.filter((d) => d.kind === 'audiooutput'),
			videoInputs: devices.filter((d) => d.kind === 'videoinput')
		};
	} catch (e) {
		console.warn('Failed to enumerate media devices', e);
		return { audioInputs: [], audioOutputs: [], videoInputs: [] };
	}
}

export interface AudioConstraintsOptions {
	deviceId?: string;
	noiseSuppressionMode?: NoiseSuppressionMode;
	echoCancellationMode?: EchoCancellationMode;
	autoGainControl?: boolean;
	voiceIsolation?: boolean;
}

export function audioHardwareConstraintKey(
	optionsOrDeviceId?: string | AudioConstraintsOptions
): string {
	const opts: AudioConstraintsOptions =
		typeof optionsOrDeviceId === 'string'
			? { deviceId: optionsOrDeviceId }
			: optionsOrDeviceId || {};
	const c = buildAudioTrackConstraints(opts);
	return JSON.stringify({
		deviceId: opts.deviceId || '',
		ec: c.echoCancellation,
		ns: c.noiseSuppression,
		agc: c.autoGainControl,
		vi: (c as any).voiceIsolation,
		ch: c.channelCount
	});
}

export function buildAudioTrackConstraints(
	optionsOrDeviceId?: string | AudioConstraintsOptions
): MediaTrackConstraints {
	const opts: AudioConstraintsOptions =
		typeof optionsOrDeviceId === 'string'
			? { deviceId: optionsOrDeviceId }
			: optionsOrDeviceId || {};

	const nsMode: NoiseSuppressionMode = opts.noiseSuppressionMode ?? 'builtin';
	const ecMode: EchoCancellationMode = opts.echoCancellationMode ?? 'builtin';

	const useBrowserNS = nsMode === 'builtin';
	const useBrowserEC = ecMode === 'builtin';
	const useBrowserIsolation = useBrowserNS && (opts.voiceIsolation ?? true);
	const useBrowserAGC = opts.autoGainControl ?? false;
	const constraints: Record<string, any> = {
		echoCancellation: useBrowserEC,
		noiseSuppression: useBrowserNS,
		autoGainControl: useBrowserAGC,
		voiceIsolation: useBrowserIsolation,
		// Explicit booleans so live track.applyConstraints() and getUserMedia take clear flags
		googEchoCancellation: useBrowserEC,
		googNoiseSuppression: useBrowserNS,
		googHighpassFilter: useBrowserNS,
		googTypingNoiseDetection: useBrowserIsolation,
		googAutoGainControl: useBrowserAGC
	};

	if (opts.deviceId) {
		constraints.deviceId = { exact: opts.deviceId };
	}

	return constraints as MediaTrackConstraints;
}

export async function acquireAudioStream(
	optionsOrDeviceId?: string | AudioConstraintsOptions
): Promise<MediaStream> {
	if (typeof window !== 'undefined' && window.isSecureContext === false) {
		throw new Error('Microphone access requires HTTPS or localhost (blocked on insecure HTTP origins).');
	}
	if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
		throw new Error('Microphone access is not supported in this browser.');
	}

	const constraints = buildAudioTrackConstraints(optionsOrDeviceId);

	return navigator.mediaDevices.getUserMedia({ audio: constraints });
}

export interface AcquireAudioResult {
	stream: MediaStream;
	fallbackUsed: boolean;
}

export async function acquireAudioStreamWithFallback(
	optionsOrDeviceId?: string | AudioConstraintsOptions
): Promise<AcquireAudioResult> {
	const opts: AudioConstraintsOptions =
		typeof optionsOrDeviceId === 'string'
			? { deviceId: optionsOrDeviceId }
			: { ...(optionsOrDeviceId || {}) };

	try {
		const stream = await acquireAudioStream(opts);
		return { stream, fallbackUsed: false };
	} catch (err: unknown) {
		const name = (err as any)?.name || '';
		if (opts.deviceId && (name === 'OverconstrainedError' || name === 'NotFoundError')) {
			const fallbackOpts: AudioConstraintsOptions = { ...opts, deviceId: undefined };
			const stream = await acquireAudioStream(fallbackOpts);
			return { stream, fallbackUsed: true };
		}
		throw err;
	}
}

export const VIDEO_RESOLUTION_MAP: Record<string, { width: number; height: number } | null> = {
	'360p': { width: 640, height: 360 },
	'480p': { width: 640, height: 480 },
	'720p': { width: 1280, height: 720 },
	'1080p': { width: 1920, height: 1080 },
	'1440p': { width: 2560, height: 1440 },
	native: null
};

export interface VideoConstraintsOptions {
	deviceId?: string;
	width?: number;
	height?: number;
	frameRate?: number;
}

export function buildCameraTrackConstraints(opts: VideoConstraintsOptions = {}): MediaTrackConstraints {
	const width = opts.width ?? 1280;
	const height = opts.height ?? 720;
	const fps = opts.frameRate ?? 30;
	const c: MediaTrackConstraints = {
		width: { ideal: width },
		height: { ideal: height },
		frameRate: { ideal: fps, max: fps }
	};
	if (opts.deviceId) {
		c.deviceId = { exact: opts.deviceId };
	}
	return c;
}

export async function acquireVideoStream(
	optionsOrDeviceId?: string | VideoConstraintsOptions
): Promise<MediaStream> {
	if (typeof window !== 'undefined' && window.isSecureContext === false) {
		throw new Error('Camera access requires HTTPS or localhost (blocked on insecure HTTP origins).');
	}
	if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
		throw new Error('Camera access is not supported in this browser.');
	}

	const opts: VideoConstraintsOptions =
		typeof optionsOrDeviceId === 'string'
			? { deviceId: optionsOrDeviceId }
			: optionsOrDeviceId || {};
	const constraints = buildCameraTrackConstraints(opts);

	const stream = await navigator.mediaDevices.getUserMedia({ video: constraints });
	const track = stream.getVideoTracks()[0];
	if (track && 'contentHint' in track) {
		try {
			(track as any).contentHint = 'motion';
		} catch {}
	}
	return stream;
}

export interface ScreenConstraintsOptions {
	maxWidth?: number;
	maxHeight?: number;
	frameRate?: number;
}

export function buildScreenTrackConstraints(opts: ScreenConstraintsOptions = {}): MediaTrackConstraints {
	const fps = opts.frameRate ?? 15;
	const c: Record<string, any> = {
		cursor: 'always',
		displaySurface: 'monitor',
		frameRate: { ideal: fps, max: fps }
	};
	if (opts.maxWidth && opts.maxHeight) {
		c.width = { max: opts.maxWidth };
		c.height = { max: opts.maxHeight };
	}
	return c as MediaTrackConstraints;
}

export async function acquireScreenStream(opts: ScreenConstraintsOptions = {}): Promise<MediaStream> {
	if (typeof window !== 'undefined' && window.isSecureContext === false) {
		throw new Error('Screen sharing requires HTTPS or localhost (blocked on insecure HTTP origins).');
	}
	if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
		throw new Error('Screen sharing is not supported in this browser.');
	}

	const videoConstraints = buildScreenTrackConstraints(opts);
	const applyContentHint = (stream: MediaStream) => {
		const track = stream.getVideoTracks()[0];
		if (track && 'contentHint' in track) {
			try {
				(track as any).contentHint = 'detail';
			} catch {}
		}
		return stream;
	};

	try {
		return applyContentHint(
			await navigator.mediaDevices.getDisplayMedia({
				video: videoConstraints as any,
				audio: {
					echoCancellation: false,
					noiseSuppression: false,
					autoGainControl: false,
					systemAudio: 'include'
				} as any
			})
		);
	} catch (err: unknown) {
		// Some browsers fail if audio is requested but unavailable; fallback to video-only
		if (err instanceof Error && err.name !== 'NotAllowedError') {
			try {
				return applyContentHint(
					await navigator.mediaDevices.getDisplayMedia({
						video: videoConstraints as any,
						audio: false
					})
				);
			} catch {}
		}
		throw err;
	}
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
	if (!stream) return;
	try {
		for (const track of stream.getTracks()) {
			track.stop();
		}
	} catch (e) {
		console.warn('Error stopping media tracks', e);
	}
}
