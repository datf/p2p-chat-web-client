import type { CallParticipant, CallView, ConversationLayoutState, LayoutMode } from './types';

export function buildCallViews(
	participants: CallParticipant[],
	localCamStream?: MediaStream | null,
	localScreenStream?: MediaStream | null
): CallView[] {
	const views: CallView[] = [];

	for (const p of participants) {
		if (p.isLocal) {
			views.push({
				id: `cam:${p.peerAddr}`,
				peerAddr: p.peerAddr,
				masterPub: p.masterPub,
				title: p.displayName || 'You',
				avatarUrl: p.avatarUrl,
				kind: 'participant',
				isLocal: true,
				hasAudio: p.hasAudio,
				hasVideo: !!(localCamStream && localCamStream.getVideoTracks().length > 0 && p.hasVideo),
				isSpeaking: p.isSpeaking,
				stream: localCamStream || undefined
			});

			if (localScreenStream && localScreenStream.getVideoTracks().length > 0) {
				views.push({
					id: `screen:${p.peerAddr}`,
					peerAddr: p.peerAddr,
					masterPub: p.masterPub,
					title: 'Your Screen',
					kind: 'screen',
					isLocal: true,
					hasAudio: false,
					hasVideo: true,
					isSpeaking: false,
					stream: localScreenStream,
					screenStartedAt: p.screenStartedAt || 0
				});
			}
		} else {
			const isSharingScreen = Boolean(p.isScreen);
			const camStream = p.camStream;
			const screenStream = p.screenStream;
			const camHasVideo = Boolean(p.hasVideo && camStream);
			const displayTitle = p.displayName || p.shortAddr;

			views.push({
				id: `cam:${p.peerAddr}`,
				peerAddr: p.peerAddr,
				masterPub: p.masterPub,
				title: displayTitle,
				avatarUrl: p.avatarUrl,
				kind: 'participant',
				isLocal: false,
				hasAudio: p.hasAudio,
				hasVideo: camHasVideo,
				isSpeaking: p.isSpeaking,
				stream: camHasVideo ? camStream : undefined
			});

			if (isSharingScreen) {
				views.push({
					id: `screen:${p.peerAddr}`,
					peerAddr: p.peerAddr,
					masterPub: p.masterPub,
					title: `${displayTitle}'s Screen`,
					kind: 'screen',
					isLocal: false,
					hasAudio: false,
					hasVideo: !!screenStream,
					isSpeaking: false,
					stream: screenStream,
					screenStartedAt: p.screenStartedAt || 0
				});
			}
		}
	}

	return views;
}

function asciiCompare(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

/**
 * Deterministic spatial ordering:
 * - Sorted strictly by canonical participant ID ascending (masterPub || peerAddr, tie-broken by peerAddr).
 * - Each participant's shared screen tile is placed immediately after their participant tile.
 * - Independent of isSpeaking and mutable display names so tiles NEVER jump during conversation.
 */
export function sortCallViews(views: CallView[]): CallView[] {
	return [...views].sort((a, b) => {
		const canonA = (a.masterPub || a.peerAddr).toLowerCase();
		const canonB = (b.masterPub || b.peerAddr).toLowerCase();
		const canonCmp = asciiCompare(canonA, canonB);
		if (canonCmp !== 0) return canonCmp;

		const addrCmp = asciiCompare(a.peerAddr.toLowerCase(), b.peerAddr.toLowerCase());
		if (addrCmp !== 0) return addrCmp;

		// Same participant: cam/participant tile first, shared screen immediately adjacent
		const kindA = a.kind === 'screen' ? 1 : 0;
		const kindB = b.kind === 'screen' ? 1 : 0;
		return kindA - kindB;
	});
}

export interface StageLayoutResult {
	isSinglePane: boolean;
	stageView: CallView | null;
	carouselViews: CallView[];
	pinnedViewId: string | null;
}

export interface StageSelectionOptions {
	isOneToOne?: boolean;
	autoFocusedScreenId?: string | null;
	dominantSpeakerId?: string | null;
}

export function computeStageLayout(
	sortedViews: CallView[],
	pinnedViewId: string | null,
	opts: StageSelectionOptions = {}
): StageLayoutResult {
	if (sortedViews.length === 0) {
		return {
			isSinglePane: false,
			stageView: null,
			carouselViews: [],
			pinnedViewId: null
		};
	}

	if (sortedViews.length === 1) {
		return {
			isSinglePane: true,
			stageView: sortedViews[0],
			carouselViews: [],
			pinnedViewId: null
		};
	}

	let validPinnedId = pinnedViewId;
	if (validPinnedId && !sortedViews.some((v) => v.id === validPinnedId)) {
		validPinnedId = null;
	}

	let stageView: CallView | undefined;
	if (validPinnedId) {
		stageView = sortedViews.find((v) => v.id === validPinnedId);
	} else if (opts.isOneToOne) {
		// 1:1 Priority: remote screen -> remote cam -> local screen -> local cam
		stageView =
			sortedViews.find((v) => !v.isLocal && v.kind === 'screen') ||
			sortedViews.find((v) => !v.isLocal && v.kind === 'participant') ||
			sortedViews.find((v) => v.isLocal && v.kind === 'screen') ||
			sortedViews[0];
	} else {
		// Multi-person Priority: autoFocusedScreen -> remote screen -> local screen -> dominant speaker -> first remote -> first
		stageView =
			(opts.autoFocusedScreenId
				? sortedViews.find((v) => v.id === opts.autoFocusedScreenId)
				: undefined) ||
			sortedViews.find((v) => !v.isLocal && v.kind === 'screen') ||
			sortedViews.find((v) => v.kind === 'screen') ||
			(opts.dominantSpeakerId
				? sortedViews.find((v) => !v.isLocal && v.id === opts.dominantSpeakerId)
				: undefined) ||
			sortedViews.find((v) => !v.isLocal) ||
			sortedViews[0];
	}

	const chosen = stageView || sortedViews[0];
	// Zero duplicate tiles: carousel strictly excludes the tile shown on the main stage
	const carouselViews = sortedViews.filter((v) => v.id !== chosen.id);

	return {
		isSinglePane: false,
		stageView: chosen,
		carouselViews,
		pinnedViewId: validPinnedId
	};
}

export function createEmptyConversationLayoutState(): ConversationLayoutState {
	return {
		manualModeOverride: null,
		pinnedViewId: null,
		autoFocusedScreenId: null,
		seenScreenIds: []
	};
}

export interface ResolveCallLayoutParams {
	sortedViews: CallView[];
	participantCount: number;
	callIsDM: boolean;
	convState: ConversationLayoutState;
	dominantSpeakerId?: string | null;
}

export interface ResolvedCallLayout extends StageLayoutResult {
	effectiveMode: LayoutMode;
	nextConvState: ConversationLayoutState;
}

export function resolveCallLayoutPolicy(params: ResolveCallLayoutParams): ResolvedCallLayout {
	const { sortedViews, participantCount, callIsDM, convState, dominantSpeakerId } = params;

	const next: ConversationLayoutState = {
		manualModeOverride: convState.manualModeOverride,
		pinnedViewId: convState.pinnedViewId,
		autoFocusedScreenId: convState.autoFocusedScreenId,
		seenScreenIds: [...convState.seenScreenIds]
	};

	const activeScreens = sortedViews.filter((v) => v.kind === 'screen');
	const activeScreenIds = activeScreens.map((v) => v.id);
	const prevSeenSet = new Set(convState.seenScreenIds);
	const newScreens = activeScreens.filter((v) => !prevSeenSet.has(v.id));

	if (newScreens.length > 0) {
		// Prefer remote newly started screen, or latest screenStartedAt
		const sortedNew = [...newScreens].sort((a, b) => {
			if (a.isLocal !== b.isLocal) return a.isLocal ? 1 : -1;
			return (b.screenStartedAt || 0) - (a.screenStartedAt || 0);
		});
		const newest = sortedNew[0];
		next.autoFocusedScreenId = newest.id;
		if (next.pinnedViewId === null) {
			// Auto-present newly started screen share when unpinned
			if (next.manualModeOverride === 'split') {
				next.manualModeOverride = null;
			}
		}
	} else if (activeScreenIds.length === 0) {
		const hadScreens = convState.seenScreenIds.length > 0 || convState.autoFocusedScreenId !== null;
		next.autoFocusedScreenId = null;
		if (hadScreens && next.manualModeOverride === 'split') {
			// User switched to Grid during a screen share; return to automatic policy now that screens ended
			next.manualModeOverride = null;
		}
	} else if (next.autoFocusedScreenId && !activeScreenIds.includes(next.autoFocusedScreenId)) {
		next.autoFocusedScreenId = activeScreenIds[0] || null;
	}

	next.seenScreenIds = activeScreenIds;

	if (next.pinnedViewId && !sortedViews.some((v) => v.id === next.pinnedViewId)) {
		next.pinnedViewId = null;
	}

	const isOneToOne = callIsDM || participantCount <= 2;
	let effectiveMode: LayoutMode;
	if (sortedViews.length <= 1) {
		effectiveMode = 'stage';
	} else if (next.manualModeOverride !== null) {
		effectiveMode = next.manualModeOverride;
	} else if (isOneToOne) {
		effectiveMode = 'stage';
	} else if (activeScreenIds.length > 0) {
		effectiveMode = 'stage';
	} else {
		effectiveMode = 'split';
	}

	const stage = computeStageLayout(sortedViews, next.pinnedViewId, {
		isOneToOne,
		autoFocusedScreenId: next.autoFocusedScreenId,
		dominantSpeakerId
	});

	return {
		...stage,
		effectiveMode,
		nextConvState: next
	};
}

/**
 * Pure click-to-toggle Grid <-> Presenter state transition.
 */
export function handleTileClick(
	convState: ConversationLayoutState,
	clickedViewId: string,
	effectiveMode: LayoutMode,
	stageViewId: string | null,
	totalTileCount: number
): ConversationLayoutState {
	if (totalTileCount <= 1) {
		return convState;
	}
	if (effectiveMode === 'split') {
		return {
			...convState,
			manualModeOverride: 'stage',
			pinnedViewId: clickedViewId
		};
	}
	// Currently in Presenter ('stage') mode
	if (clickedViewId === stageViewId) {
		return {
			...convState,
			manualModeOverride: 'split',
			pinnedViewId: null
		};
	}
	return {
		...convState,
		manualModeOverride: 'stage',
		pinnedViewId: clickedViewId
	};
}

/**
 * Tracks a debounced dominant remote speaker for unpinned multi-person Presenter mode:
 * - Candidate must speak continuously for >= promoteDelayMs (1500ms) before promotion.
 * - Once promoted, holds stage for >= holdDwellMs (3000ms) before another speaker replaces it.
 */
export class DominantSpeakerTracker {
	private currentId: string | null = null;
	private promotedAtMs = 0;
	private candidateId: string | null = null;
	private candidateSinceMs = 0;
	private readonly promoteDelayMs: number;
	private readonly holdDwellMs: number;

	constructor(promoteDelayMs = 1500, holdDwellMs = 3000) {
		this.promoteDelayMs = promoteDelayMs;
		this.holdDwellMs = holdDwellMs;
	}

	update(views: CallView[], nowMs: number = Date.now()): string | null {
		const remoteParticipantViews = views.filter((v) => !v.isLocal && v.kind === 'participant');
		if (this.currentId && !remoteParticipantViews.some((v) => v.id === this.currentId)) {
			this.currentId = null;
			this.promotedAtMs = 0;
		}

		const speakingRemotes = remoteParticipantViews.filter((v) => v.isSpeaking);
		if (speakingRemotes.length === 0) {
			this.candidateId = null;
			this.candidateSinceMs = 0;
			return this.currentId;
		}

		// If current dominant speaker is still speaking, keep them
		if (this.currentId && speakingRemotes.some((v) => v.id === this.currentId)) {
			this.candidateId = null;
			this.candidateSinceMs = 0;
			return this.currentId;
		}

		// Respect minimum dwell time before switching away from current dominant speaker
		if (this.currentId && nowMs - this.promotedAtMs < this.holdDwellMs) {
			return this.currentId;
		}

		const nextCand = speakingRemotes[0].id;
		if (this.candidateId !== nextCand) {
			this.candidateId = nextCand;
			this.candidateSinceMs = nowMs;
			return this.currentId;
		}

		if (nowMs - this.candidateSinceMs >= this.promoteDelayMs) {
			this.currentId = nextCand;
			this.promotedAtMs = nowMs;
			this.candidateId = null;
			this.candidateSinceMs = 0;
		}
		return this.currentId;
	}

	reset() {
		this.currentId = null;
		this.promotedAtMs = 0;
		this.candidateId = null;
		this.candidateSinceMs = 0;
	}
}
