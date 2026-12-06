import type {
	AudioProcessingPrefs,
	EchoCancellationMode,
	NoiseSuppressionMode,
	RecentRoom,
	ScreenResolutionPreset,
	VideoCapturePrefs,
	WebcamResolutionPreset
} from '../types';

const RECENT_ROOMS_KEY = 'cotilla_recent_rooms';
const SIGNALING_URL_KEY = 'cotilla_signaling_url';
const ICE_SERVERS_KEY = 'cotilla_ice_servers';
const AUDIO_PROCESSING_KEY = 'cotilla_audio_processing';
const VIDEO_CAPTURE_PREFS_KEY = 'cotilla.video.capturePrefs';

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
	noiseSuppressionMode: 'builtin',
	echoCancellationMode: 'builtin',
	autoGainControl: true,
	voiceIsolation: true
};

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

		return {
			noiseSuppressionMode: ns,
			echoCancellationMode: ec,
			autoGainControl:
				typeof parsed.autoGainControl === 'boolean'
					? parsed.autoGainControl
					: DEFAULT_AUDIO_PROCESSING_PREFS.autoGainControl,
			voiceIsolation:
				typeof parsed.voiceIsolation === 'boolean'
					? parsed.voiceIsolation
					: DEFAULT_AUDIO_PROCESSING_PREFS.voiceIsolation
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
		storage.setItem(AUDIO_PROCESSING_KEY, JSON.stringify(prefs));
	} catch (e) {
		console.warn('Failed to save audio processing preferences', e);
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
