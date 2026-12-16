import type {
	AudioProcessingPrefs,
	DeviceSelectionPrefs,
	EchoCancellationMode,
	NoiseSuppressionMode,
	PeerVolumeEntry,
	RecentRoom,
	ScreenResolutionPreset,
	VideoCapturePrefs,
	WebcamResolutionPreset
} from '../types';

const RECENT_ROOMS_KEY = 'cotilla_recent_rooms';
const SIGNALING_URL_KEY = 'cotilla_signaling_url';
const ICE_SERVERS_KEY = 'cotilla_ice_servers';
const AUDIO_PROCESSING_KEY = 'cotilla_audio_processing';
const DEVICE_SELECTIONS_KEY = 'cotilla.devices.v1';
const VIDEO_CAPTURE_PREFS_KEY = 'cotilla.video.capturePrefs';
const PEER_VOLUMES_KEY = 'cotilla.peerVolumes.v1';
const MAX_PEER_VOLUME_ENTRIES = 200;

export interface IceServerPrefs {
	urls: string;
	username: string;
	credential: string;
}

export interface IceServerEntry {
	urls: string[];
	username?: string;
	credential?: string;
}

export const EMPTY_ICE_SERVER_PREFS: IceServerPrefs = {
	urls: '',
	username: '',
	credential: ''
};

const VALID_NS_MODES = new Set<NoiseSuppressionMode>(['off', 'builtin']);
const VALID_EC_MODES = new Set<EchoCancellationMode>(['off', 'builtin']);

export const DEFAULT_AUDIO_PROCESSING_PREFS: AudioProcessingPrefs = {
	schemaVersion: 2,
	noiseSuppressionMode: 'builtin',
	echoCancellationMode: 'builtin',
	autoGainControl: false,
	voiceIsolation: true,
	micGain: 1.0
};

export const DEFAULT_DEVICE_SELECTION_PREFS: DeviceSelectionPrefs = {
	schemaVersion: 1,
	audioInputId: '',
	audioInputLabel: '',
	audioOutputId: '',
	audioOutputLabel: '',
	videoInputId: '',
	videoInputLabel: ''
};

function clampGain(val: unknown, fallback = 1.0): number {
	const n = Number(val);
	if (!Number.isFinite(n)) return fallback;
	return Math.max(0, Math.min(2, Math.round(n * 100) / 100));
}

function normalizeDeviceId(val: unknown): string {
	if (typeof val !== 'string') return '';
	const trimmed = val.trim();
	return trimmed === 'default' ? '' : trimmed;
}

function getSessionStorage(): Storage | null {
	if (typeof window === 'undefined') return null;
	try {
		return window.sessionStorage || null;
	} catch {
		return null;
	}
}

function getLocalStorage(): Storage | null {
	if (typeof window === 'undefined') return null;
	try {
		return window.localStorage || null;
	} catch {
		return null;
	}
}

export function loadRecentRooms(): RecentRoom[] {
	const storage = getSessionStorage();
	if (!storage) return [];
	try {
		const raw = storage.getItem(RECENT_ROOMS_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		if (Array.isArray(parsed)) {
			return parsed.filter(
				(item) => item && typeof item.roomID === 'string' && typeof item.roomKey === 'string'
			);
		}
	} catch (e) {
		console.warn('Failed to load recent rooms from sessionStorage', e);
	}
	return [];
}

export function saveRecentRooms(rooms: RecentRoom[]): void {
	const storage = getSessionStorage();
	if (!storage) return;
	try {
		storage.setItem(RECENT_ROOMS_KEY, JSON.stringify(rooms.slice(0, 8)));
	} catch (e) {
		console.warn('Failed to save recent rooms to sessionStorage', e);
	}
}

export function clearRecentRoomsStorage(): void {
	const storage = getSessionStorage();
	if (!storage) return;
	try {
		storage.removeItem(RECENT_ROOMS_KEY);
	} catch (e) {
		console.warn('Failed to clear recent rooms from sessionStorage', e);
	}
}

export function getDefaultSignalingUrl(): string {
	if (typeof window !== 'undefined') {
		const bootSig = (window as any).__COTILLA_BOOTSTRAP__?.signalingUrl;
		if (bootSig && typeof bootSig === 'string') return bootSig;
		if (window.location?.host) {
			const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
			return `${proto}//${window.location.host}/ws`;
		}
	}
	return 'ws://localhost:8080/ws';
}

export function resolveSignalingUrl(): string {
	if (typeof window !== 'undefined') {
		try {
			const params = new URLSearchParams(window.location.search || '');
			const querySig = params.get('signaling');
			if (querySig && querySig.trim()) return querySig.trim();

			const storage = getLocalStorage();
			if (storage) {
				const saved = storage.getItem(SIGNALING_URL_KEY);
				if (saved && saved.trim()) return saved.trim();
			}

			return getDefaultSignalingUrl();
		} catch (e) {
			console.warn('Failed to resolve signaling URL from window location', e);
		}
	}
	return 'ws://localhost:8080/ws';
}

export function saveSignalingUrl(url: string): void {
	const storage = getLocalStorage();
	if (!storage) return;
	try {
		if (url && url.trim()) {
			storage.setItem(SIGNALING_URL_KEY, url.trim());
		} else {
			storage.removeItem(SIGNALING_URL_KEY);
		}
	} catch (e) {
		console.warn('Failed to save signaling URL to localStorage', e);
	}
}

export function loadIceServerPrefs(): IceServerPrefs {
	const storage = getLocalStorage();
	if (!storage) return { ...EMPTY_ICE_SERVER_PREFS };
	try {
		const raw = storage.getItem(ICE_SERVERS_KEY);
		if (!raw) return { ...EMPTY_ICE_SERVER_PREFS };
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object') return { ...EMPTY_ICE_SERVER_PREFS };
		return {
			urls: typeof parsed.urls === 'string' ? parsed.urls : '',
			username: typeof parsed.username === 'string' ? parsed.username : '',
			credential: typeof parsed.credential === 'string' ? parsed.credential : ''
		};
	} catch (e) {
		console.warn('Failed to load ICE server preferences', e);
		return { ...EMPTY_ICE_SERVER_PREFS };
	}
}

export function saveIceServerPrefs(prefs: IceServerPrefs): void {
	const storage = getLocalStorage();
	if (!storage) return;
	try {
		const cleaned: IceServerPrefs = {
			urls: (prefs.urls || '').trim(),
			username: (prefs.username || '').trim(),
			credential: (prefs.credential || '').trim()
		};
		if (!cleaned.urls) {
			storage.removeItem(ICE_SERVERS_KEY);
		} else {
			storage.setItem(ICE_SERVERS_KEY, JSON.stringify(cleaned));
		}
	} catch (e) {
		console.warn('Failed to save ICE server preferences', e);
	}
}

export function resolveIceServers(): IceServerEntry[] | undefined {
	const prefs = loadIceServerPrefs();
	if (!prefs.urls) return undefined;
	const parts = prefs.urls
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	if (parts.length === 0) return undefined;

	const stunUrls: string[] = [];
	const turnUrls: string[] = [];
	for (const u of parts) {
		const lower = u.toLowerCase();
		if (lower.startsWith('turn:') || lower.startsWith('turns:')) {
			turnUrls.push(u);
		} else {
			stunUrls.push(u);
		}
	}
	const out: IceServerEntry[] = [];
	if (stunUrls.length > 0) {
		out.push({ urls: stunUrls });
	}
	if (turnUrls.length > 0) {
		const entry: IceServerEntry = { urls: turnUrls };
		if (prefs.username) entry.username = prefs.username;
		if (prefs.credential) entry.credential = prefs.credential;
		out.push(entry);
	}
	return out.length > 0 ? out : undefined;
}

export function loadDeviceSelectionPrefs(): DeviceSelectionPrefs {
	const storage = getLocalStorage();
	if (!storage) return { ...DEFAULT_DEVICE_SELECTION_PREFS };
	try {
		const raw = storage.getItem(DEVICE_SELECTIONS_KEY);
		if (!raw) return { ...DEFAULT_DEVICE_SELECTION_PREFS };
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_DEVICE_SELECTION_PREFS };

		return {
			schemaVersion: 1,
			audioInputId: normalizeDeviceId(parsed.audioInputId),
			audioInputLabel: typeof parsed.audioInputLabel === 'string' ? parsed.audioInputLabel : '',
			audioOutputId: normalizeDeviceId(parsed.audioOutputId),
			audioOutputLabel: typeof parsed.audioOutputLabel === 'string' ? parsed.audioOutputLabel : '',
			videoInputId: normalizeDeviceId(parsed.videoInputId),
			videoInputLabel: typeof parsed.videoInputLabel === 'string' ? parsed.videoInputLabel : ''
		};
	} catch (e) {
		console.warn('Failed to load device selection preferences', e);
		return { ...DEFAULT_DEVICE_SELECTION_PREFS };
	}
}

export function saveDeviceSelectionPrefs(prefs: DeviceSelectionPrefs): void {
	const storage = getLocalStorage();
	if (!storage) return;
	try {
		const normalized: DeviceSelectionPrefs = {
			schemaVersion: 1,
			audioInputId: normalizeDeviceId(prefs.audioInputId),
			audioInputLabel: typeof prefs.audioInputLabel === 'string' ? prefs.audioInputLabel : '',
			audioOutputId: normalizeDeviceId(prefs.audioOutputId),
			audioOutputLabel: typeof prefs.audioOutputLabel === 'string' ? prefs.audioOutputLabel : '',
			videoInputId: normalizeDeviceId(prefs.videoInputId),
			videoInputLabel: typeof prefs.videoInputLabel === 'string' ? prefs.videoInputLabel : ''
		};
		storage.setItem(DEVICE_SELECTIONS_KEY, JSON.stringify(normalized));
	} catch (e) {
		console.warn('Failed to save device selection preferences', e);
	}
}

export function loadAudioProcessingPrefs(): AudioProcessingPrefs {
	const storage = getLocalStorage();
	if (!storage) return { ...DEFAULT_AUDIO_PROCESSING_PREFS };
	try {
		const raw = storage.getItem(AUDIO_PROCESSING_KEY);
		if (!raw) return { ...DEFAULT_AUDIO_PROCESSING_PREFS };
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_AUDIO_PROCESSING_PREFS };

		const ns = VALID_NS_MODES.has(parsed.noiseSuppressionMode)
			? (parsed.noiseSuppressionMode as NoiseSuppressionMode)
			: DEFAULT_AUDIO_PROCESSING_PREFS.noiseSuppressionMode;
		const ec = VALID_EC_MODES.has(parsed.echoCancellationMode)
			? (parsed.echoCancellationMode as EchoCancellationMode)
			: DEFAULT_AUDIO_PROCESSING_PREFS.echoCancellationMode;
		const vi =
			typeof parsed.voiceIsolation === 'boolean'
				? parsed.voiceIsolation
				: DEFAULT_AUDIO_PROCESSING_PREFS.voiceIsolation;

		// v1 -> v2 migration: reset autoGainControl to false once and initialize micGain = 1.0
		if (parsed.schemaVersion !== 2) {
			const migrated: AudioProcessingPrefs = {
				schemaVersion: 2,
				noiseSuppressionMode: ns,
				echoCancellationMode: ec,
				autoGainControl: false,
				voiceIsolation: vi,
				micGain: 1.0
			};
			try {
				storage.setItem(AUDIO_PROCESSING_KEY, JSON.stringify(migrated));
			} catch {}
			return migrated;
		}

		return {
			schemaVersion: 2,
			noiseSuppressionMode: ns,
			echoCancellationMode: ec,
			autoGainControl:
				typeof parsed.autoGainControl === 'boolean'
					? parsed.autoGainControl
					: DEFAULT_AUDIO_PROCESSING_PREFS.autoGainControl,
			voiceIsolation: vi,
			micGain: clampGain(parsed.micGain, DEFAULT_AUDIO_PROCESSING_PREFS.micGain)
		};
	} catch (e) {
		console.warn('Failed to load audio processing preferences', e);
		return { ...DEFAULT_AUDIO_PROCESSING_PREFS };
	}
}

export function saveAudioProcessingPrefs(prefs: AudioProcessingPrefs): void {
	const storage = getLocalStorage();
	if (!storage) return;
	try {
		const normalized: AudioProcessingPrefs = {
			schemaVersion: 2,
			noiseSuppressionMode: prefs.noiseSuppressionMode,
			echoCancellationMode: prefs.echoCancellationMode,
			autoGainControl: Boolean(prefs.autoGainControl),
			voiceIsolation: Boolean(prefs.voiceIsolation),
			micGain: clampGain(prefs.micGain, 1.0)
		};
		storage.setItem(AUDIO_PROCESSING_KEY, JSON.stringify(normalized));
	} catch (e) {
		console.warn('Failed to save audio processing preferences', e);
	}
}

export function loadPeerVolumePrefs(): Record<string, PeerVolumeEntry> {
	const storage = getLocalStorage();
	if (!storage) return {};
	try {
		const raw = storage.getItem(PEER_VOLUMES_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object') return {};
		const out: Record<string, PeerVolumeEntry> = {};
		for (const [key, val] of Object.entries(parsed)) {
			if (!key.startsWith('master:') || !val || typeof val !== 'object') continue;
			const entry = val as any;
			const gain = clampGain(entry.gain, 1.0);
			const updatedAt = Number.isFinite(Number(entry.updatedAt)) ? Number(entry.updatedAt) : Date.now();
			out[key] = { gain, updatedAt };
		}
		return out;
	} catch (e) {
		console.warn('Failed to load peer volume preferences', e);
		return {};
	}
}

export function savePeerVolumePrefs(entries: Record<string, PeerVolumeEntry>): void {
	const storage = getLocalStorage();
	if (!storage) return;
	try {
		const valid = Object.entries(entries)
			.filter(([key, val]) => key.startsWith('master:') && val && typeof val === 'object')
			.map(([key, val]) => [
				key,
				{
					gain: clampGain(val.gain, 1.0),
					updatedAt: Number.isFinite(Number(val.updatedAt)) ? Number(val.updatedAt) : Date.now()
				}
			] as [string, PeerVolumeEntry]);

		// LRU-cap at MAX_PEER_VOLUME_ENTRIES by updatedAt descending
		valid.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
		const capped = Object.fromEntries(valid.slice(0, MAX_PEER_VOLUME_ENTRIES));
		storage.setItem(PEER_VOLUMES_KEY, JSON.stringify(capped));
	} catch (e) {
		console.warn('Failed to save peer volume preferences', e);
	}
}

const VALID_CAM_RES = new Set<WebcamResolutionPreset>(['360p', '480p', '720p', '1080p']);
const VALID_SCREEN_RES = new Set<ScreenResolutionPreset>(['720p', '1080p', '1440p', 'native']);
const VALID_CAM_FPS = new Set<number>([10, 15, 24, 30]);
const VALID_SCREEN_FPS = new Set<number>([5, 10, 15, 24, 30]);

export const DEFAULT_VIDEO_CAPTURE_PREFS: VideoCapturePrefs = {
	camResolution: '720p',
	camFps: 30,
	screenMaxResolution: '1080p',
	screenMaxFps: 15
};

export function loadVideoCapturePrefs(): VideoCapturePrefs {
	const storage = getLocalStorage();
	if (!storage) return { ...DEFAULT_VIDEO_CAPTURE_PREFS };
	try {
		const raw = storage.getItem(VIDEO_CAPTURE_PREFS_KEY);
		if (!raw) return { ...DEFAULT_VIDEO_CAPTURE_PREFS };
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_VIDEO_CAPTURE_PREFS };

		const camResolution = VALID_CAM_RES.has(parsed.camResolution)
			? (parsed.camResolution as WebcamResolutionPreset)
			: DEFAULT_VIDEO_CAPTURE_PREFS.camResolution;
		const camFps = VALID_CAM_FPS.has(Number(parsed.camFps))
			? Number(parsed.camFps)
			: DEFAULT_VIDEO_CAPTURE_PREFS.camFps;
		const screenMaxResolution = VALID_SCREEN_RES.has(parsed.screenMaxResolution)
			? (parsed.screenMaxResolution as ScreenResolutionPreset)
			: DEFAULT_VIDEO_CAPTURE_PREFS.screenMaxResolution;
		const screenMaxFps = VALID_SCREEN_FPS.has(Number(parsed.screenMaxFps))
			? Number(parsed.screenMaxFps)
			: DEFAULT_VIDEO_CAPTURE_PREFS.screenMaxFps;

		return { camResolution, camFps, screenMaxResolution, screenMaxFps };
	} catch (e) {
		console.warn('Failed to load video capture preferences', e);
		return { ...DEFAULT_VIDEO_CAPTURE_PREFS };
	}
}

export function saveVideoCapturePrefs(prefs: VideoCapturePrefs): void {
	const storage = getLocalStorage();
	if (!storage) return;
	try {
		storage.setItem(VIDEO_CAPTURE_PREFS_KEY, JSON.stringify(prefs));
	} catch (e) {
		console.warn('Failed to save video capture preferences', e);
	}
}
