<script lang="ts">
	import { untrack } from 'svelte';
	import {
		cotilla,
		short,
		formatDuration,
		ui,
		buildCallViews,
		sortCallViews,
		resolveCallLayoutPolicy,
		handleTileClick,
		DominantSpeakerTracker,
		type CallView
	} from '#lib';
	import VideoTile from './VideoTile.svelte';
	import SignalStrengthBadge from './ui/SignalStrengthBadge.svelte';
	import Icon from './ui/Icon.svelte';
	import SidebarToggleButton from './ui/SidebarToggleButton.svelte';

	let unifiedPeers = $derived(cotilla.unifiedPeers());
	let participants = $derived(
		Array.from(cotilla.callParticipants.values()).map((p) => {
			if (p.isLocal) {
				return {
					...p,
					masterPub: cotilla.account.activeAccount?.master_pub || p.masterPub,
					displayName: cotilla.myDisplayName || 'You',
					avatarUrl: cotilla.myAvatarUrl || undefined
				};
			}
			const matched = unifiedPeers.find(
				(u) =>
					u.id === p.peerAddr ||
					u.transportPub === p.peerAddr ||
					u.sessions.includes(p.peerAddr)
			);
			const prof = cotilla.resolvePeerProfile(
				p.peerAddr,
				matched?.masterPub,
				cotilla.callScopeID || cotilla.roomID || undefined
			);
			return {
				...p,
				masterPub: matched?.masterPub || p.masterPub,
				displayName: prof.displayName || p.shortAddr,
				avatarUrl: prof.avatarUrl
			};
		})
	);

	let allViews = $derived(
		sortCallViews(buildCallViews(participants, cotilla.camStream, cotilla.screenStream))
	);

	// Stable Canonical ID ASC list of remote participants for the Call Audio Mixer
	let remoteParticipantViews = $derived(
		allViews.filter((v) => !v.isLocal && v.kind === 'participant')
	);

	let hasModifiedPeerGain = $derived(
		remoteParticipantViews.some((v) => cotilla.getPeerGain(v.peerAddr, v.masterPub) !== 1)
	);

	const speakerTracker = new DominantSpeakerTracker(1500, 3000);
	let dominantSpeakerId = $state<string | null>(null);

	$effect(() => {
		// Re-evaluate dominant speaker on speaking changes and on a 500ms dwell tick
		const viewsSnapshot = allViews;
		dominantSpeakerId = speakerTracker.update(viewsSnapshot, Date.now());
		const hasAnySpeakingRemote = viewsSnapshot.some(
			(v) => !v.isLocal && v.kind === 'participant' && v.isSpeaking
		);
		if (!hasAnySpeakingRemote) return;
		const tick = setInterval(() => {
			dominantSpeakerId = speakerTracker.update(allViews, Date.now());
		}, 500);
		return () => clearInterval(tick);
	});

	let convState = $derived(ui.getConversationLayout(cotilla.callScopeID));
	let layout = $derived(
		resolveCallLayoutPolicy({
			sortedViews: allViews,
			participantCount: participants.length,
			callIsDM: cotilla.callIsDM,
			convState,
			dominantSpeakerId
		})
	);

	// Persist automatic screen-share transitions / pruned pins into per-conversation state
	$effect(() => {
		const scopeID = cotilla.callScopeID;
		const nextState = layout.nextConvState;
		const effectiveMode = layout.effectiveMode;
		untrack(() => {
			ui.setConversationLayout(scopeID, nextState);
			if (ui.layoutMode !== effectiveMode) {
				ui.layoutMode = effectiveMode;
			}
		});
	});

	let callTitle = $derived.by(() => {
		if (cotilla.callIsDM) {
			if (!cotilla.callPeerAddr) return '1:1 Private Call';
			const dmSess = cotilla.sessions.get(cotilla.callPeerAddr);
			const prof = cotilla.resolvePeerProfile(
				cotilla.callPeerAddr,
				dmSess?.peerMasterPub,
				cotilla.callScopeID || undefined
			);
			return `1:1 Private Call (@${prof.displayName || short(cotilla.callPeerAddr)})`;
		}
		return `Room: ${cotilla.activeRoomName || (cotilla.roomID ? `#${cotilla.roomID.slice(0, 8)}` : 'Active Call')}`;
	});

	let securityBadgeLabel = $derived.by(() => {
		if (import.meta.env.DEV) {
			return cotilla.callIsDM
				? `Encrypted DM (Epoch ${cotilla.callEpoch ?? 0})`
				: `Encrypted (Epoch ${cotilla.callEpoch ?? cotilla.activeEpoch})`;
		}
		return 'Encrypted E2E';
	});

	let controlsVisible = $state(true);
	let dockHovered = $state(false);
	let inactivityTimer: ReturnType<typeof setTimeout> | null = null;

	// Non-blocking Call Dock & Tile Popovers
	let audioMenuOpen = $state(false);
	let mixerOpen = $state(false);
	let tileVolumePopover = $state<{
		peerAddr: string;
		masterPub?: string;
		title: string;
		x: number;
		y: number;
	} | null>(null);
	let lockedSingleDeviceHint = $state(false);

	let explicitAudioInputs = $derived(
		cotilla.availableAudioInputs.filter((d) => d.deviceId !== '' && d.deviceId !== 'default')
	);
	let explicitAudioOutputs = $derived(
		cotilla.availableAudioOutputs.filter((d) => d.deviceId !== '' && d.deviceId !== 'default')
	);

	function closeAllPopovers() {
		audioMenuOpen = false;
		mixerOpen = false;
		tileVolumePopover = null;
	}

	function toggleAudioMenu(e: MouseEvent) {
		e.stopPropagation();
		const next = !audioMenuOpen;
		closeAllPopovers();
		audioMenuOpen = next;
		if (next) {
			lockedSingleDeviceHint = false;
			void cotilla.refreshDevices();
		}
	}

	function toggleMixer(e: MouseEvent) {
		e.stopPropagation();
		const next = !mixerOpen;
		closeAllPopovers();
		mixerOpen = next;
	}

	function openTileVolumePopover(view: CallView, coords: { x: number; y: number }) {
		audioMenuOpen = false;
		mixerOpen = false;
		tileVolumePopover = {
			peerAddr: view.peerAddr,
			masterPub: view.masterPub,
			title: view.title,
			x: coords.x,
			y: coords.y
		};
	}

	async function handleDockRepromptMic() {
		const res = await cotilla.requestBrowserMicRePrompt();
		lockedSingleDeviceHint = Boolean(res.lockedSingleDevice);
	}

	function clearInactivityTimer() {
		if (inactivityTimer) {
			clearTimeout(inactivityTimer);
			inactivityTimer = null;
		}
	}

	function resetInactivityTimer() {
		clearInactivityTimer();
		controlsVisible = true;
		if (ui.isFullscreen) {
			inactivityTimer = setTimeout(() => {
				if (!dockHovered && !ui.peerContextMenu && !audioMenuOpen && !mixerOpen && !tileVolumePopover) {
					controlsVisible = false;
				}
			}, 1500);
		}
	}

	function handleActivity() {
		resetInactivityTimer();
	}

	function handleWindowClick(e: MouseEvent) {
		const target = e.target instanceof Element ? e.target : null;
		if (!target) return;
		if (
			target.closest('[data-popover]') ||
			target.closest('[data-popover-trigger]') ||
			target.closest('[data-tile-volume-badge]')
		) {
			return;
		}
		if (audioMenuOpen || mixerOpen || tileVolumePopover) {
			closeAllPopovers();
		}
	}

	function handleWindowKeyDown(e: KeyboardEvent) {
		handleActivity();
		if (e.key === 'Escape' && (audioMenuOpen || mixerOpen || tileVolumePopover)) {
			e.preventDefault();
			closeAllPopovers();
		}
	}

	$effect(() => {
		function onFullscreenChange() {
			if (typeof document === 'undefined') return;
			const isFull = !!document.fullscreenElement;
			ui.setFullscreen(isFull);
			if (!isFull) {
				controlsVisible = true;
				clearInactivityTimer();
			} else {
				resetInactivityTimer();
			}
		}

		if (typeof document !== 'undefined') {
			document.addEventListener('fullscreenchange', onFullscreenChange);
		}
		return () => {
			if (typeof document !== 'undefined') {
				document.removeEventListener('fullscreenchange', onFullscreenChange);
			}
			clearInactivityTimer();
		};
	});

	function handleViewClick(viewId: string) {
		const next = handleTileClick(
			ui.getConversationLayout(cotilla.callScopeID),
			viewId,
			layout.effectiveMode,
			layout.stageView?.id || null,
			allViews.length
		);
		ui.setConversationLayout(cotilla.callScopeID, next);
	}

	function setMode(mode: 'stage' | 'split') {
		ui.setConversationLayoutMode(cotilla.callScopeID, mode);
	}

	function openTileMenu(view: CallView, coords: { x: number; y: number }) {
		closeAllPopovers();
		const matched = unifiedPeers.find(
			(u) =>
				u.id === view.peerAddr ||
				u.transportPub === view.peerAddr ||
				u.sessions.includes(view.peerAddr)
		);
		const peer = cotilla.peers.get(matched?.transportPub || view.peerAddr);
		ui.openPeerContextMenu({
			peerAddr: view.peerAddr,
			transportPub: matched?.transportPub || peer?.address || view.peerAddr,
			masterPub: matched?.masterPub || view.masterPub || peer?.masterPub,
			shortAddr: matched?.displayName || peer?.shortAddress || view.title,
			isLocal: view.isLocal,
			isCallParticipant: true,
			isDirect: matched?.isDirect ?? peer?.isDirect,
			invitedBy: matched?.invitedBy ?? peer?.invitedBy,
			latencyMs: matched?.latencyMs ?? peer?.latencyMs,
			isScreen: view.kind === 'screen',
			hasVideo: view.hasVideo,
			viewId: view.id,
			title: view.title,
			x: coords.x,
			y: coords.y
		});
	}

	function canOpenTileMenu(view: CallView): boolean {
		return !view.isLocal || view.hasVideo || layout.effectiveMode === 'stage';
	}

	function toggleFullscreen() {
		ui.toggleFullscreen();
	}
</script>

<svelte:window
	onpointermove={handleActivity}
	onkeydown={handleWindowKeyDown}
	onclick={handleWindowClick}
/>

<div
	data-layout-mode={layout.effectiveMode}
	data-stage-tile-id={layout.stageView?.id || ''}
	data-call-scope-id={cotilla.callScopeID || ''}
	class="relative flex flex-col w-full h-full min-w-0 bg-surface select-none overflow-hidden {ui.isFullscreen && !controlsVisible ? 'cursor-none' : ''}"
>
	<!-- Stage Sub-Header Bar (Hidden in Fullscreen for immersive video-only experience) -->
	{#if !ui.isFullscreen}
		<div class="flex items-center justify-between px-3 sm:px-4 py-2 sm:py-2.5 rounded-2xl bg-surface-container-low/80 backdrop-blur-md border border-white/5 shadow-sm m-2 sm:m-3 mb-0">
			<div class="flex items-center gap-2 sm:gap-3 min-w-0">
				<SidebarToggleButton title="Channels & Peers" />
				<div class="flex items-center gap-2 min-w-0">
					<span class="relative flex h-2.5 w-2.5 shrink-0">
						<span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-75"></span>
						<span class="relative inline-flex rounded-full h-2.5 w-2.5 bg-primary"></span>
					</span>
					<span class="font-headline text-sm font-semibold text-on-surface truncate">
						{callTitle}
					</span>
					<span class="px-2 py-0.5 rounded-md bg-surface-container-highest text-primary font-code text-[11px] uppercase tracking-wide shrink-0">
						LIVE
					</span>
				</div>
				<div class="h-4 w-px bg-surface-variant hidden md:block"></div>
				<div class="flex items-center gap-1.5 text-on-surface-variant font-code text-xs shrink-0">
					<Icon name="schedule" class="text-[15px] text-primary" />
					<span class="font-medium text-on-surface">{formatDuration(cotilla.callDurationSec)}</span>
				</div>
			</div>

			<div class="flex items-center gap-1.5 sm:gap-2">
				<SignalStrengthBadge latencyMs={cotilla.latencyMs} />

				<!-- View Layout Selector: Presenter (Stage) View vs Split Grid View -->
				<div class="flex items-center p-0.5 rounded-full bg-surface-container-low border border-white/5">
					<button
						type="button"
						aria-label="Stage view"
						class="p-1.5 rounded-full transition-colors cursor-pointer {layout.effectiveMode === 'stage'
							? 'bg-surface-container-high text-primary shadow-sm'
							: 'text-on-surface-variant hover:text-on-surface'}"
						onclick={() => setMode('stage')}
						title="Presenter View (Main stage on top, carousel at bottom)"
					>
						<Icon name="view_carousel" class="text-[18px]" />
					</button>
					<button
						type="button"
						aria-label="Split view"
						class="p-1.5 rounded-full transition-colors cursor-pointer {layout.effectiveMode === 'split'
							? 'bg-surface-container-high text-primary shadow-sm'
							: 'text-on-surface-variant hover:text-on-surface'}"
						onclick={() => setMode('split')}
						title="Grid View (All cameras and shared screens)"
					>
						<Icon name="grid_view" class="text-[18px]" />
					</button>
				</div>

				<button
					type="button"
					aria-label="Toggle Fullscreen"
					class="w-8 h-8 rounded-full flex items-center justify-center text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface transition-colors cursor-pointer"
					onclick={toggleFullscreen}
					title="Enter Fullscreen"
				>
					<Icon name="fullscreen" class="text-[18px]" />
				</button>
			</div>
		</div>
	{/if}

	<!-- Central Stage Viewport -->
	<div class="flex-1 min-h-0 {ui.isFullscreen ? 'p-0' : 'p-2 sm:p-3'} flex flex-col gap-2 sm:gap-3 relative overflow-hidden">
		{#if allViews.length === 0}
			<div class="flex-1 rounded-2xl bg-surface-container-low border border-dashed border-white/10 flex flex-col items-center justify-center gap-2 text-on-surface-variant">
				<Icon name="sensors" class="text-4xl text-primary/40 animate-pulse" />
				<p class="font-headline text-sm font-medium">Connecting to encrypted media stream...</p>
			</div>
		{:else if layout.isSinglePane && layout.stageView}
			<!-- 1 Person Layout: 1x1 full pane -->
			<div class="flex-1 min-h-0 w-full h-full">
				<VideoTile
					view={layout.stageView}
					gain={cotilla.getPeerGain(layout.stageView.peerAddr, layout.stageView.masterPub)}
					fitMode={ui.getTileFitMode(layout.stageView.id)}
					onopenmenu={canOpenTileMenu(layout.stageView) ? (coords) => openTileMenu(layout.stageView!, coords) : undefined}
				/>
			</div>
		{:else if layout.effectiveMode === 'split'}
			<!-- Grid View: All cameras/avatars and shared screens in deterministic ID-ASC order -->
			<div class="grid grid-cols-1 {allViews.length === 2 ? 'sm:grid-cols-2' : allViews.length <= 4 ? 'sm:grid-cols-2' : 'sm:grid-cols-2 lg:grid-cols-3'} gap-2 sm:gap-3 flex-1 min-h-0 auto-rows-fr overflow-y-auto">
				{#each allViews as v (v.id)}
					<VideoTile
						view={v}
						gain={cotilla.getPeerGain(v.peerAddr, v.masterPub)}
						fitMode={ui.getTileFitMode(v.id)}
						clickLabel="Click to focus in Presenter View"
						onclick={() => handleViewClick(v.id)}
						onopenmenu={canOpenTileMenu(v) ? (coords) => openTileMenu(v, coords) : undefined}
						onopenvolumepopover={!v.isLocal ? (coords) => openTileVolumePopover(v, coords) : undefined}
					/>
				{/each}
			</div>
		{:else}
			<!-- Presenter (Stage) View: Primary large view on top; Carousel at bottom (no duplicate pinned tile) -->
			{#if layout.stageView}
				<div class="flex-1 min-h-0 w-full relative">
					<VideoTile
						view={layout.stageView}
						pinned={layout.pinnedViewId === layout.stageView.id}
						gain={cotilla.getPeerGain(layout.stageView.peerAddr, layout.stageView.masterPub)}
						fitMode={ui.getTileFitMode(layout.stageView.id)}
						clickLabel="Click to return to Grid View"
						onclick={() => handleViewClick(layout.stageView!.id)}
						onopenmenu={canOpenTileMenu(layout.stageView) ? (coords) => openTileMenu(layout.stageView!, coords) : undefined}
						onopenvolumepopover={!layout.stageView.isLocal ? (coords) => openTileVolumePopover(layout.stageView!, coords) : undefined}
					/>
				</div>
			{/if}

			{#if layout.carouselViews.length > 0}
				<div
					data-carousel-strip
					class="flex items-center gap-2 sm:gap-3 overflow-x-auto pb-1 shrink-0 h-24 sm:h-28 px-1"
				>
					{#each layout.carouselViews as v (v.id)}
						<div class="w-36 sm:w-44 h-full shrink-0">
							<VideoTile
								view={v}
								compact={true}
								pinned={layout.pinnedViewId === v.id}
								gain={cotilla.getPeerGain(v.peerAddr, v.masterPub)}
								fitMode={ui.getTileFitMode(v.id)}
								clickLabel="Click to present on main stage"
								onclick={() => handleViewClick(v.id)}
								onopenmenu={canOpenTileMenu(v) ? (coords) => openTileMenu(v, coords) : undefined}
								onopenvolumepopover={!v.isLocal ? (coords) => openTileVolumePopover(v, coords) : undefined}
							/>
						</div>
					{/each}
				</div>
			{/if}
		{/if}
	</div>

	<!-- Non-Blocking Quick Volume Popover (anchored near clicked tile volume badge) -->
	{#if tileVolumePopover}
		{@const tv = tileVolumePopover}
		{@const tvGain = cotilla.getPeerGain(tv.peerAddr, tv.masterPub)}
		{@const tvPct = Math.round(tvGain * 100)}
		<div
			data-popover="tile-volume"
			style="top: {Math.max(12, Math.min(tv.y, (typeof window !== 'undefined' ? window.innerHeight : 700) - 130))}px; left: {Math.max(12, Math.min(tv.x, (typeof window !== 'undefined' ? window.innerWidth : 1000) - 250))}px;"
			class="fixed z-50 w-60 rounded-2xl bg-surface-container-high/95 backdrop-blur-xl border border-white/10 shadow-2xl p-3 flex flex-col gap-2"
		>
			<div class="flex items-center justify-between gap-2">
				<span class="font-headline text-xs font-semibold text-on-surface truncate">{tv.title}</span>
				<span class="font-code text-xs tabular-nums text-primary font-semibold">
					{tvPct === 0 ? 'Muted' : `${tvPct}%`}
				</span>
			</div>
			<div class="flex items-center gap-2">
				<button
					type="button"
					onclick={() => cotilla.togglePeerMute(tv.peerAddr, tv.masterPub)}
					class="w-7 h-7 rounded-full flex items-center justify-center bg-surface-container-highest text-on-surface hover:text-primary cursor-pointer shrink-0"
					title={tvPct === 0 ? 'Unmute' : 'Mute'}
				>
					<Icon name={tvPct === 0 ? 'volume_off' : 'volume_up'} class="text-[16px]" />
				</button>
				<input
					type="range"
					min="0"
					max="200"
					step="1"
					value={tvPct}
					oninput={(e) => cotilla.setPeerGain(tv.peerAddr, Number(e.currentTarget.value) / 100, tv.masterPub)}
					class="flex-1 accent-primary cursor-pointer"
				/>
				{#if tvPct !== 100}
					<button
						type="button"
						onclick={() => cotilla.resetPeerGain(tv.peerAddr, tv.masterPub)}
						class="px-2 py-0.5 rounded text-[10px] font-headline font-semibold bg-surface-container-highest text-on-surface-variant hover:text-on-surface cursor-pointer"
					>
						100%
					</button>
				{/if}
			</div>
		</div>
	{/if}

	<!-- Floating HUD Controller Dock (Auto-hides after 1.5s in Fullscreen) -->
	<div
		role="toolbar"
		aria-label="Call controls"
		data-mic-enabled={cotilla.micEnabled ? 'true' : 'false'}
		data-mic-device-label={cotilla.activeAudioInputLabel}
		tabindex="-1"
		class="{ui.isFullscreen
			? 'absolute bottom-4 left-1/2 -translate-x-1/2'
			: 'p-3 pt-0 flex justify-center relative'} z-40 transition-all duration-300 {ui.isFullscreen && !controlsVisible
			? 'opacity-0 translate-y-3 pointer-events-none'
			: 'opacity-100 translate-y-0 pointer-events-auto'}"
		onmouseenter={() => {
			dockHovered = true;
			controlsVisible = true;
			clearInactivityTimer();
		}}
		onmouseleave={() => {
			dockHovered = false;
			resetInactivityTimer();
		}}
		onfocusin={() => {
			dockHovered = true;
			controlsVisible = true;
			clearInactivityTimer();
		}}
		onfocusout={() => {
			dockHovered = false;
			resetInactivityTimer();
		}}
	>
		<!-- Quick Audio Device Switcher Popover (anchored above Dock) -->
		{#if audioMenuOpen}
			<div
				data-popover="audio-devices"
				class="absolute bottom-full mb-3 left-1/2 -translate-x-1/2 w-80 max-w-[92vw] rounded-2xl bg-surface-container-high/95 backdrop-blur-xl border border-white/10 shadow-2xl p-3.5 flex flex-col gap-3 text-left"
			>
				<div class="flex items-center justify-between gap-2">
					<span class="font-headline text-xs font-semibold uppercase tracking-wider text-outline">Audio Devices</span>
					<button
						type="button"
						onclick={() => (audioMenuOpen = false)}
						class="w-6 h-6 rounded-full flex items-center justify-center text-on-surface-variant hover:text-on-surface cursor-pointer"
						aria-label="Close audio devices menu"
					>
						<Icon name="close" class="text-[16px]" />
					</button>
				</div>

				{#if cotilla.activeAudioInputLabel}
					<div class="px-2.5 py-1.5 rounded-xl bg-primary/10 border border-primary/20 text-[11px] font-code text-primary truncate">
						Currently using: {cotilla.activeAudioInputLabel}
					</div>
				{/if}

				<!-- Microphones -->
				<div class="flex flex-col gap-1">
					<span class="font-headline text-[11px] font-semibold text-on-surface-variant">Microphone</span>
					<div class="flex flex-col gap-0.5 max-h-32 overflow-y-auto">
						<button
							type="button"
							data-audio-input-option=""
							onclick={() => cotilla.setSelectedAudioInput('')}
							class="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors {cotilla.selectedAudioInputId === ''
								? 'bg-primary/15 text-primary font-semibold'
								: 'text-on-surface hover:bg-surface-container-highest'}"
						>
							<span class="truncate">System Default</span>
							{#if cotilla.selectedAudioInputId === ''}
								<Icon name="check" class="text-[15px] shrink-0" />
							{/if}
						</button>
						{#each explicitAudioInputs as dev (dev.deviceId)}
							<button
								type="button"
								data-audio-input-option={dev.deviceId}
								onclick={() => cotilla.setSelectedAudioInput(dev.deviceId)}
								class="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors {cotilla.selectedAudioInputId === dev.deviceId
									? 'bg-primary/15 text-primary font-semibold'
									: 'text-on-surface hover:bg-surface-container-highest'}"
							>
								<span class="truncate">{dev.label || `Microphone ${dev.deviceId.slice(0, 5)}`}</span>
								{#if cotilla.selectedAudioInputId === dev.deviceId}
									<Icon name="check" class="text-[15px] shrink-0" />
								{/if}
							</button>
						{/each}
					</div>
				</div>

				<!-- Speakers / Output -->
				<div class="flex flex-col gap-1">
					<span class="font-headline text-[11px] font-semibold text-on-surface-variant">Speaker / Output</span>
					<div class="flex flex-col gap-0.5 max-h-28 overflow-y-auto">
						<button
							type="button"
							data-audio-output-option=""
							onclick={() => cotilla.setSelectedAudioOutput('')}
							class="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors {cotilla.selectedAudioOutputId === ''
								? 'bg-primary/15 text-primary font-semibold'
								: 'text-on-surface hover:bg-surface-container-highest'}"
						>
							<span class="truncate">System Default</span>
							{#if cotilla.selectedAudioOutputId === ''}
								<Icon name="check" class="text-[15px] shrink-0" />
							{/if}
						</button>
						{#each explicitAudioOutputs as dev (dev.deviceId)}
							<button
								type="button"
								data-audio-output-option={dev.deviceId}
								onclick={() => cotilla.setSelectedAudioOutput(dev.deviceId)}
								class="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors {cotilla.selectedAudioOutputId === dev.deviceId
									? 'bg-primary/15 text-primary font-semibold'
									: 'text-on-surface hover:bg-surface-container-highest'}"
							>
								<span class="truncate">{dev.label || `Speaker ${dev.deviceId.slice(0, 5)}`}</span>
								{#if cotilla.selectedAudioOutputId === dev.deviceId}
									<Icon name="check" class="text-[15px] shrink-0" />
								{/if}
							</button>
						{/each}
					</div>
				</div>

				<!-- Compact Mic Gain Slider -->
				<div class="flex flex-col gap-1 pt-1 border-t border-white/10">
					<div class="flex items-center justify-between text-xs">
						<span class="font-headline text-[11px] font-semibold text-on-surface-variant">Mic Level</span>
						<span class="font-code text-[11px] tabular-nums text-primary">
							{cotilla.micGain === 0 ? 'Muted' : `${Math.round(cotilla.micGain * 100)}%`}
						</span>
					</div>
					<input
						type="range"
						min="0"
						max="200"
						step="1"
						value={Math.round(cotilla.micGain * 100)}
						oninput={(e) => (cotilla.micGain = Number(e.currentTarget.value) / 100)}
						class="w-full accent-primary cursor-pointer"
					/>
				</div>

				{#if lockedSingleDeviceHint}
					<p class="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-1.5">
						Browser remembered a single mic. Click the address bar mic/padlock icon to allow another device.
					</p>
				{/if}

				<div class="flex items-center justify-between gap-2 pt-1 border-t border-white/10">
					<button
						type="button"
						onclick={handleDockRepromptMic}
						class="text-[11px] font-headline font-semibold text-primary hover:underline cursor-pointer"
					>
						Re-prompt Browser Mic
					</button>
					<button
						type="button"
						onclick={() => {
							audioMenuOpen = false;
							ui.openSettings();
						}}
						class="text-[11px] font-headline font-semibold text-on-surface-variant hover:text-on-surface cursor-pointer"
					>
						Audio Settings
					</button>
				</div>
			</div>
		{/if}

		<!-- Non-Blocking Call Audio Mixer Popover (anchored above Dock) -->
		{#if mixerOpen}
			<div
				data-popover="call-mixer"
				class="absolute bottom-full mb-3 left-1/2 -translate-x-1/2 w-80 max-w-[92vw] rounded-2xl bg-surface-container-high/95 backdrop-blur-xl border border-white/10 shadow-2xl p-3.5 flex flex-col gap-3 text-left"
			>
				<div class="flex items-center justify-between gap-2">
					<span class="font-headline text-xs font-semibold uppercase tracking-wider text-outline">Call Audio Mixer</span>
					<div class="flex items-center gap-2">
						{#if hasModifiedPeerGain}
							<button
								type="button"
								data-action="mixer-reset-all"
								onclick={() => cotilla.resetAllCallPeerGains()}
								class="px-2 py-0.5 rounded-md text-[11px] font-headline font-semibold bg-surface-container-highest text-primary hover:bg-primary/15 cursor-pointer"
							>
								Reset All
							</button>
						{/if}
						<button
							type="button"
							onclick={() => (mixerOpen = false)}
							class="w-6 h-6 rounded-full flex items-center justify-center text-on-surface-variant hover:text-on-surface cursor-pointer"
							aria-label="Close call audio mixer"
						>
							<Icon name="close" class="text-[16px]" />
						</button>
					</div>
				</div>

				{#if remoteParticipantViews.length === 0}
					<p class="text-xs text-on-surface-variant py-2 text-center">No remote participants in call yet.</p>
				{:else}
					<div class="flex flex-col gap-2.5 max-h-60 overflow-y-auto pr-0.5">
						{#each remoteParticipantViews as rv (rv.id)}
							{@const g = cotilla.getPeerGain(rv.peerAddr, rv.masterPub)}
							{@const pct = Math.round(g * 100)}
							<div data-mixer-row={rv.peerAddr} class="flex flex-col gap-1.5 p-2 rounded-xl bg-surface-container-low/80 border border-white/5">
								<div class="flex items-center justify-between gap-2">
									<div class="flex items-center gap-2 min-w-0">
										<span class="w-2 h-2 rounded-full shrink-0 {rv.isSpeaking ? 'bg-primary animate-pulse' : 'bg-outline/50'}"></span>
										<span class="font-headline text-xs font-semibold text-on-surface truncate">{rv.title}</span>
									</div>
									<div class="flex items-center gap-1.5 shrink-0">
										<span data-mixer-value={rv.peerAddr} class="font-code text-[11px] tabular-nums {pct === 0 ? 'text-error' : 'text-primary'} font-semibold">
											{pct === 0 ? 'Muted' : `${pct}%`}
										</span>
										{#if pct !== 100}
											<button
												type="button"
												onclick={() => cotilla.resetPeerGain(rv.peerAddr, rv.masterPub)}
												class="px-1.5 py-0.5 rounded text-[10px] font-headline font-semibold bg-surface-container-highest text-on-surface-variant hover:text-on-surface cursor-pointer"
												title="Reset to 100%"
											>
												Reset
											</button>
										{/if}
									</div>
								</div>
								<div class="flex items-center gap-2">
									<button
										type="button"
										onclick={() => cotilla.togglePeerMute(rv.peerAddr, rv.masterPub)}
										class="w-7 h-7 rounded-full flex items-center justify-center bg-surface-container-highest text-on-surface hover:text-primary cursor-pointer shrink-0"
										title={pct === 0 ? 'Unmute participant' : 'Mute participant'}
									>
										<Icon name={pct === 0 ? 'volume_off' : pct > 100 ? 'volume_up' : 'volume_down'} class="text-[16px]" />
									</button>
									<input
										type="range"
										min="0"
										max="200"
										step="1"
										data-mixer-slider={rv.peerAddr}
										value={pct}
										oninput={(e) => cotilla.setPeerGain(rv.peerAddr, Number(e.currentTarget.value) / 100, rv.masterPub)}
										class="flex-1 accent-primary cursor-pointer"
									/>
								</div>
							</div>
						{/each}
					</div>
				{/if}
			</div>
		{/if}

		<div class="glass-dock px-3 sm:px-4 py-2 rounded-full flex items-center gap-2 sm:gap-3 shadow-2xl">
			<!-- Mic Toggle + Quick Audio Device Chevron -->
			<div class="flex items-center rounded-full bg-surface-container-highest/50">
				<button
					type="button"
					class="w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all duration-200 cursor-pointer {cotilla.micEnabled
						? 'bg-primary text-on-primary glow-primary'
						: 'bg-surface-container-highest/80 text-on-surface hover:bg-surface-bright'}"
					onclick={() => cotilla.toggleMic()}
					title={cotilla.micEnabled ? 'Mute Microphone' : 'Enable Microphone'}
				>
					<Icon name={cotilla.micEnabled ? 'mic' : 'mic_off'} class="text-[20px]" />
				</button>
				<button
					type="button"
					data-popover-trigger="audio-devices"
					class="w-7 h-10 sm:h-11 rounded-r-full flex items-center justify-center text-on-surface-variant hover:text-on-surface transition-colors cursor-pointer"
					onclick={toggleAudioMenu}
					title="Select Microphone & Speaker"
					aria-label="Select Microphone & Speaker"
					aria-expanded={audioMenuOpen}
				>
					<Icon name={audioMenuOpen ? 'expand_more' : 'expand_less'} class="text-[18px]" />
				</button>
			</div>

			<!-- Cam Toggle -->
			<button
				type="button"
				class="w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all duration-200 cursor-pointer {cotilla.camEnabled
					? 'bg-primary text-on-primary glow-primary'
					: 'bg-surface-container-highest/80 text-on-surface hover:bg-surface-bright'}"
				onclick={() => cotilla.toggleCam()}
				title={cotilla.camEnabled ? 'Turn Off Camera' : 'Turn On Camera'}
			>
				<Icon name={cotilla.camEnabled ? 'videocam' : 'videocam_off'} class="text-[20px]" />
			</button>

			<!-- Screen Share Toggle -->
			<button
				type="button"
				class="w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all duration-200 cursor-pointer {cotilla.screenSharing
					? 'bg-secondary text-on-secondary shadow-md'
					: 'bg-surface-container-highest/80 text-on-surface hover:bg-surface-bright'}"
				onclick={() => cotilla.toggleScreenShare()}
				title={cotilla.screenSharing ? 'Stop Screen Share' : 'Share Screen'}
			>
				<Icon name={cotilla.screenSharing ? 'cancel_presentation' : 'present_to_all'} class="text-[20px]" />
			</button>

			<!-- Call Audio Mixer Button -->
			<button
				type="button"
				data-popover-trigger="call-mixer"
				data-action="open-call-mixer"
				class="relative w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all cursor-pointer {mixerOpen
					? 'bg-primary text-on-primary'
					: 'bg-surface-container-highest/80 text-on-surface hover:bg-surface-bright'}"
				onclick={toggleMixer}
				title="Call Audio Mixer"
				aria-label="Call Audio Mixer"
				aria-expanded={mixerOpen}
			>
				<Icon name="volume_up" class="text-[20px]" />
				{#if hasModifiedPeerGain}
					<span class="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-primary ring-2 ring-surface"></span>
				{/if}
			</button>

			<!-- Fullscreen extra controls: Layout Mode Switch -->
			{#if ui.isFullscreen}
				<button
					type="button"
					class="w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center bg-surface-container-highest/80 text-on-surface hover:bg-surface-bright transition-all cursor-pointer"
					onclick={() => setMode(layout.effectiveMode === 'stage' ? 'split' : 'stage')}
					title={layout.effectiveMode === 'stage' ? 'Switch to Grid View' : 'Switch to Presenter View'}
				>
					<Icon name={layout.effectiveMode === 'stage' ? 'grid_view' : 'view_carousel'} class="text-[20px]" />
				</button>
			{/if}

			<div class="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-container-lowest/80 text-primary border border-primary/20 text-xs font-code">
				<Icon name="lock" class="text-[15px]" />
				<span>{securityBadgeLabel}</span>
			</div>

			<button
				type="button"
				class="w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center bg-surface-container-highest/80 text-on-surface hover:bg-surface-bright transition-all cursor-pointer"
				onclick={() => ui.openSettings()}
				title="Device & Audio Settings"
			>
				<Icon name="tune" class="text-[20px]" />
			</button>

			<!-- Fullscreen extra controls: Exit Fullscreen Button -->
			{#if ui.isFullscreen}
				<button
					type="button"
					class="w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center bg-surface-container-highest/80 text-on-surface hover:bg-surface-bright transition-all cursor-pointer"
					onclick={() => ui.exitFullscreen()}
					title="Exit Fullscreen"
				>
					<Icon name="fullscreen_exit" class="text-[20px]" />
				</button>
			{/if}

			<div class="h-6 w-px bg-white/10 mx-0.5 sm:mx-1"></div>

			<!-- Disconnect Button -->
			<button
				type="button"
				class="h-10 sm:h-11 px-3 sm:px-4 rounded-full flex items-center gap-1.5 bg-error-container text-on-error-container hover:bg-error hover:text-on-error font-headline text-xs font-semibold tracking-wide uppercase transition-all active:scale-95 cursor-pointer shadow-md"
				onclick={() => cotilla.leaveVoiceCall()}
				title="Disconnect from Call"
			>
				<Icon name="call_end" class="text-[18px]" />
				<span class="hidden sm:inline">Leave</span>
			</button>
		</div>
	</div>
</div>
