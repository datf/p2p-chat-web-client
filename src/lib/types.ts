export type LayoutMode = 'stage' | 'split';

export interface PeerInfo {
	address: string;
	shortAddress: string;
	isDirect: boolean;
	isSpeaking: boolean;
	hasAudio: boolean;
	hasVideo: boolean;
	invitedBy?: string;
	latencyMs?: number;
	masterPub?: string;
	fingerprint?: string;
	isClaimed?: boolean;
	displayName?: string;
	status?: string;
	avatarHash?: string;
	deviceCount?: number;
	sessions?: string[];
}

export interface UnifiedPeer {
	id: string; // masterPub || sessionPub
	isClaimed: boolean;
	masterPub?: string;
	transportPub?: string;
	fingerprint?: string;
	displayName: string;
	shortAddress: string;
	status?: string;
	avatarHash?: string;
	avatarUrl?: string;
	sessions: string[];
	deviceCount: number;
	isDirect: boolean;
	isSpeaking: boolean;
	hasAudio: boolean;
	hasVideo: boolean;
	invitedBy?: string;
	latencyMs?: number;
}

export interface ChatMessage {
	id: string;
	type: 'text';
	author: string;
	shortAuthor: string;
	text: string;
	ts: number;
	mine: boolean;
	scopeID: string;
	isSystem?: boolean;
	edited?: boolean;
	editedAt?: number;
	deleted?: boolean;
}

export interface AttachmentItem {
	id: string;
	type: 'attachment';
	fileID: string;
	name: string;
	size: number;
	formattedSize: string;
	mimeType: string;
	author: string;
	shortAuthor: string;
	ts: number;
	mine: boolean;
	isOffer: boolean;
	blobUrl?: string;
	progress: number;
	receivedChunks: number;
	totalChunks: number;
	scopeID: string;
}

export type TimelineItem = ChatMessage | AttachmentItem;

export interface CallParticipant {
	peerAddr: string;
	shortAddr: string;
	masterPub?: string;
	displayName?: string;
	avatarUrl?: string;
	isLocal: boolean;
	hasAudio: boolean;
	hasVideo: boolean;
	isScreen?: boolean;
	isSpeaking: boolean;
	videoKind?: 'cam' | 'screen';
	audioStream?: MediaStream;
	camStream?: MediaStream;
	screenStream?: MediaStream;
	videoStream?: MediaStream;
	screenStartedAt?: number;
}

export interface CallView {
	id: string; // "cam:<peerAddr>" or "screen:<peerAddr>"
	peerAddr: string;
	masterPub?: string;
	title: string;
	avatarUrl?: string;
	kind: 'participant' | 'screen';
	isLocal: boolean;
	hasAudio: boolean;
	hasVideo: boolean;
	isSpeaking: boolean;
	stream?: MediaStream;
	screenStartedAt?: number;
}

export interface ConversationLayoutState {
	manualModeOverride: LayoutMode | null;
	pinnedViewId: string | null;
	autoFocusedScreenId: string | null;
	seenScreenIds: string[];
}

export interface SessionTab {
	id: string; // "main" or peer address
	name: string;
	isDM: boolean;
	peerAddr?: string;
	peerMasterPub?: string;
	roomID?: string;
	roomKey?: string;
	unreadCount: number;
}

export interface RecentRoom {
	roomID: string;
	roomKey: string;
	name: string;
	link: string;
	joinedAt: number;
}

export interface DMInvitePayload {
	from: string;
	title: string;
	raw: unknown;
	inv?: {
		from_sign_pub?: string;
		[key: string]: any;
	};
	pay?: {
		from?: string;
		room_id?: string;
		room_key?: string;
		title?: string;
		[key: string]: any;
	};
}

export type ToastKind = 'info' | 'error' | 'success';

export interface ToastItem {
	id: string;
	kind: ToastKind;
	message: string;
	title?: string;
}

export type NoiseSuppressionMode = 'off' | 'builtin';
export type EchoCancellationMode = 'off' | 'builtin';

export type AudioProcessorStatusState = 'idle' | 'initializing' | 'active' | 'fallback' | 'error';

export interface AudioProcessorStatus {
	state: AudioProcessorStatusState;
	message?: string;
	overloadWarning?: boolean;
}

export interface AudioProcessingPrefs {
	schemaVersion?: number;
	noiseSuppressionMode: NoiseSuppressionMode;
	echoCancellationMode: EchoCancellationMode;
	autoGainControl: boolean;
	voiceIsolation: boolean;
	micGain: number;
}

export interface DeviceSelectionPrefs {
	schemaVersion: 1;
	audioInputId: string;
	audioInputLabel: string;
	audioOutputId: string;
	audioOutputLabel: string;
	videoInputId: string;
	videoInputLabel: string;
}

export interface PeerVolumeEntry {
	gain: number;
	updatedAt: number;
}

export type WebcamResolutionPreset = '360p' | '480p' | '720p' | '1080p';
export type ScreenResolutionPreset = '720p' | '1080p' | '1440p' | 'native';
export type VideoFitMode = 'contain' | 'cover';

export interface VideoCapturePrefs {
	camResolution: WebcamResolutionPreset;
	camFps: number;
	screenMaxResolution: ScreenResolutionPreset;
	screenMaxFps: number;
}
