<script lang="ts">
	import { tick } from 'svelte';
	import {
		cotilla,
		decideChatScrollAction,
		extractDroppedFiles,
		formatTime,
		isFileDrag,
		isNearBottom,
		notifications,
		ui,
		type ChatMessage
	} from '#lib';
	import Icon from './ui/Icon.svelte';
	import SidebarToggleButton from './ui/SidebarToggleButton.svelte';

	let textInput = $state('');
	let fileInputElement = $state<HTMLInputElement | null>(null);
	let textareaElement = $state<HTMLTextAreaElement | null>(null);
	let messagesContainer = $state<HTMLDivElement | null>(null);

	// Sticky-bottom scroll state
	let pinnedToBottom = $state(true);
	let unreadBelowCount = $state(0);
	let prevSessionId: string | null = null;
	let prevCount = 0;
	let prevLastId: string | null = null;
	let scrollFrameId: number | null = null;

	// Drag & drop state
	let dragDepth = $state(0);

	// Inline edit state
	let editingText = $state('');
	let editTextareaEl = $state<HTMLTextAreaElement | null>(null);
	let lastEditingMsgId: string | null = null;

	// Movement-safe mobile long-press state
	let longPressTimer: ReturnType<typeof setTimeout> | null = null;
	let longPressStartX = 0;
	let longPressStartY = 0;

	let activeSession = $derived(
		cotilla.sessions.get(cotilla.activeSessionId) || {
			id: 'main',
			name: 'Group Room',
			isDM: false,
			unreadCount: 0
		}
	);

	let activeDMProfile = $derived(
		activeSession.isDM
			? cotilla.resolvePeerProfile(activeSession.peerAddr, activeSession.peerMasterPub, activeSession.roomID)
			: null
	);

	let messageList = $derived(cotilla.messages.get(cotilla.activeSessionId) || []);
	let composerLocked = $derived(cotilla.isEvicted && !activeSession.isDM);
	let canAttachFiles = $derived(!activeSession.isDM && !composerLocked);
	let isActiveDMCall = $derived(
		cotilla.callJoined &&
			cotilla.callIsDM &&
			!!activeSession.roomID &&
			cotilla.callScopeID === activeSession.roomID
	);
	let isActiveGroupCall = $derived(cotilla.callJoined && !cotilla.callIsDM && !activeSession.isDM);

	function scrollToBottomNow() {
		if (!messagesContainer) return;
		messagesContainer.scrollTop = messagesContainer.scrollHeight;
		pinnedToBottom = true;
		unreadBelowCount = 0;
	}

	function scheduleScrollToBottom() {
		if (scrollFrameId !== null && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(scrollFrameId);
			scrollFrameId = null;
		}
		void tick().then(() => {
			if (typeof requestAnimationFrame === 'function') {
				scrollFrameId = requestAnimationFrame(() => {
					scrollFrameId = null;
					scrollToBottomNow();
				});
			} else {
				scrollToBottomNow();
			}
		});
	}

	function cancelLongPress() {
		if (longPressTimer) {
			clearTimeout(longPressTimer);
			longPressTimer = null;
		}
	}

	let scrollCheckRaf: number | null = null;
	let resizeRaf: number | null = null;

	$effect(() => {
		return () => {
			if (scrollCheckRaf !== null && typeof cancelAnimationFrame === 'function') {
				cancelAnimationFrame(scrollCheckRaf);
				scrollCheckRaf = null;
			}
			if (scrollFrameId !== null && typeof cancelAnimationFrame === 'function') {
				cancelAnimationFrame(scrollFrameId);
				scrollFrameId = null;
			}
			if (resizeRaf !== null && typeof cancelAnimationFrame === 'function') {
				cancelAnimationFrame(resizeRaf);
				resizeRaf = null;
			}
			cancelLongPress();
		};
	});

	function handleMessagesScroll() {
		cancelLongPress();
		if (!messagesContainer || scrollCheckRaf !== null) return;
		if (typeof requestAnimationFrame === 'function') {
			scrollCheckRaf = requestAnimationFrame(() => {
				scrollCheckRaf = null;
				if (!messagesContainer) return;
				const near = isNearBottom(messagesContainer);
				pinnedToBottom = near;
				if (near && unreadBelowCount > 0) {
					unreadBelowCount = 0;
				}
			});
		} else {
			const near = isNearBottom(messagesContainer);
			pinnedToBottom = near;
			if (near && unreadBelowCount > 0) {
				unreadBelowCount = 0;
			}
		}
	}

	// Sticky-bottom scroll controller: never steals scroll when user is reading history.
	$effect(() => {
		const sessId = cotilla.activeSessionId;
		const list = messageList;
		const container = messagesContainer;
		if (!container) return;

		const nextCount = list.length;
		const last = nextCount > 0 ? list[nextCount - 1] : null;
		const nextLastId = last ? last.id : null;
		const sessionChanged = prevSessionId !== sessId;
		const delta = Math.max(1, nextCount - prevCount);

		const action = decideChatScrollAction({
			sessionChanged,
			prevCount,
			prevLastId,
			nextCount,
			nextLastId,
			nextLastIsMine: !!last?.mine,
			pinnedToBottom
		});

		prevSessionId = sessId;
		prevCount = nextCount;
		prevLastId = nextLastId;

		if (action === 'scroll-bottom') {
			pinnedToBottom = true;
			unreadBelowCount = 0;
			scheduleScrollToBottom();
		} else if (action === 'mark-unread') {
			unreadBelowCount += delta;
		}
	});

	// Sync inline editor when ui.editingMessage starts, or auto-cancel on session switch / eviction.
	$effect(() => {
		const target = ui.editingMessage;
		const sessId = cotilla.activeSessionId;
		const locked = composerLocked;
		if (!target) {
			lastEditingMsgId = null;
			return;
		}
		if (target.scopeID !== sessId || (locked && target.scopeID === 'main')) {
			ui.clearEditingMessage();
			lastEditingMsgId = null;
			return;
		}
		if (target.msgId !== lastEditingMsgId) {
			lastEditingMsgId = target.msgId;
			editingText = target.text;
			void tick().then(() => {
				if (editTextareaEl) {
					editTextareaEl.focus();
					const len = editTextareaEl.value.length;
					editTextareaEl.setSelectionRange(len, len);
					resizeEditTextarea();
				}
			});
		}
	});

	function resizeTextarea(el: HTMLTextAreaElement | null, maxPx: number) {
		if (!el) return;
		if (typeof CSS !== 'undefined' && CSS.supports && CSS.supports('field-sizing', 'content')) {
			return;
		}
		const run = () => {
			resizeRaf = null;
			el.style.height = 'auto';
			el.style.height = `${Math.min(el.scrollHeight, maxPx)}px`;
		};
		if (typeof requestAnimationFrame === 'function') {
			if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
			resizeRaf = requestAnimationFrame(run);
		} else {
			run();
		}
	}

	function resizeComposer() {
		resizeTextarea(textareaElement, 128);
	}

	function resizeEditTextarea() {
		resizeTextarea(editTextareaEl, 160);
	}

	function handleSend(e?: SubmitEvent) {
		if (e) e.preventDefault();
		if (composerLocked || !textInput.trim()) return;
		const ok = cotilla.sendMessage(textInput);
		if (ok) {
			textInput = '';
			if (textareaElement) {
				textareaElement.style.height = '';
			}
		}
	}

	function handleComposerKeydown(e: KeyboardEvent) {
		if (e.key !== 'Enter') return;
		if (e.shiftKey) return;
		e.preventDefault();
		if (e.isComposing || e.keyCode === 229) return;
		if (!e.ctrlKey && !e.metaKey && !e.altKey) {
			handleSend();
		}
	}

	function cancelEdit() {
		ui.clearEditingMessage();
		lastEditingMsgId = null;
		editingText = '';
	}

	function saveEdit(item: ChatMessage) {
		const trimmed = editingText.trim();
		if (!trimmed) return;
		if (trimmed === item.text) {
			cancelEdit();
			return;
		}
		if (cotilla.editMessage(item.scopeID || activeSession.id, item.id, trimmed)) {
			cancelEdit();
		}
	}

	function handleEditKeydown(e: KeyboardEvent, item: ChatMessage) {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			cancelEdit();
			return;
		}
		if (e.key !== 'Enter') return;
		if (e.shiftKey) return;
		e.preventDefault();
		if (e.isComposing || e.keyCode === 229) return;
		if (!e.ctrlKey && !e.metaKey && !e.altKey) {
			saveEdit(item);
		}
	}

	async function sendFilesSequentially(files: File[]) {
		for (const file of files) {
			await cotilla.sendAttachment(file);
		}
	}

	function handleFileSelect(e: Event) {
		const target = e.target as HTMLInputElement;
		if (target.files && target.files.length > 0) {
			const files = Array.from(target.files);
			target.value = '';
			void sendFilesSequentially(files);
		}
	}

	function handleDragEnter(e: DragEvent) {
		if (!isFileDrag(e)) return;
		e.preventDefault();
		dragDepth += 1;
	}

	function handleDragOver(e: DragEvent) {
		if (!isFileDrag(e)) return;
		e.preventDefault();
		if (e.dataTransfer) {
			e.dataTransfer.dropEffect = canAttachFiles ? 'copy' : 'none';
		}
	}

	function handleDragLeave(e: DragEvent) {
		if (!isFileDrag(e)) return;
		dragDepth = Math.max(0, dragDepth - 1);
	}

	function handleDrop(e: DragEvent) {
		if (!isFileDrag(e)) return;
		e.preventDefault();
		e.stopPropagation();
		dragDepth = 0;

		if (!canAttachFiles) {
			notifications.notifyError(
				activeSession.isDM
					? 'File attachments are only supported in the Group Room.'
					: 'You have been evicted from this burner room.'
			);
			return;
		}
		const { files, skippedDirectories } = extractDroppedFiles(e.dataTransfer);
		if (skippedDirectories > 0) {
			notifications.notifyInfo('Folders cannot be attached directly. Drop individual files instead.');
		}
		if (files.length > 0) {
			void sendFilesSequentially(files);
		}
	}

	function isMessageActionable(item: ChatMessage): boolean {
		return !item.isSystem && !item.deleted && item.author !== 'system';
	}

	function openMessageMenuAt(item: ChatMessage, x: number, y: number) {
		if (!isMessageActionable(item)) return;
		const scopeID = item.scopeID || activeSession.id;
		ui.openMessageContextMenu({
			msgId: item.id,
			scopeID,
			text: item.text,
			mine: item.mine,
			canMutate: item.mine && !item.deleted && !(cotilla.isEvicted && scopeID === 'main'),
			x,
			y
		});
	}

	function openMessageMenu(item: ChatMessage, e: MouseEvent) {
		if (!isMessageActionable(item)) return;
		e.preventDefault();
		e.stopPropagation();
		openMessageMenuAt(item, e.clientX, e.clientY);
	}

	function openMessageMenuFromButton(item: ChatMessage, e: MouseEvent) {
		e.stopPropagation();
		e.preventDefault();
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		openMessageMenuAt(item, rect.right, rect.bottom + 4);
	}

	function handleBubblePointerDown(item: ChatMessage, e: PointerEvent) {
		if (!isMessageActionable(item)) return;
		if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
		cancelLongPress();
		longPressStartX = e.clientX;
		longPressStartY = e.clientY;
		longPressTimer = setTimeout(() => {
			longPressTimer = null;
			try {
				navigator.vibrate?.(10);
			} catch {}
			openMessageMenuAt(item, longPressStartX, longPressStartY);
		}, 450);
	}

	function handleBubblePointerMove(e: PointerEvent) {
		if (!longPressTimer) return;
		if (Math.hypot(e.clientX - longPressStartX, e.clientY - longPressStartY) > 10) {
			cancelLongPress();
		}
	}
</script>

<svelte:window
	ondragend={() => (dragDepth = 0)}
	onblur={() => {
		dragDepth = 0;
		cancelLongPress();
	}}
/>

<div
	class="flex flex-col w-full h-full min-h-0 min-w-0 bg-surface overflow-hidden relative"
	role="region"
	aria-label="Conversation"
	ondragenter={handleDragEnter}
	ondragover={handleDragOver}
	ondragleave={handleDragLeave}
	ondrop={handleDrop}
>
	<!-- Sub-Header / Channel Context & Call Controls -->
	<div class="flex-none bg-surface-container-low px-3 sm:px-4 py-2 sm:py-2.5 border-b border-white/5 shadow-sm z-20">
		<div class="flex items-center justify-between gap-2 sm:gap-3">
			<div class="flex items-center gap-2 sm:gap-3 min-w-0">
				<SidebarToggleButton />
				<div class="flex items-center gap-1.5 text-on-surface min-w-0">
					{#if activeSession.isDM && activeDMProfile?.avatarUrl}
						<img src={activeDMProfile.avatarUrl} alt={activeDMProfile.displayName} class="w-5 h-5 rounded-full object-cover shrink-0" />
					{:else}
						<span class="font-headline text-lg text-primary font-bold shrink-0">
							{activeSession.isDM ? '@' : '#'}
						</span>
					{/if}
					<span class="font-headline text-base font-semibold tracking-tight truncate">
						{activeSession.isDM
							? activeDMProfile?.displayName || activeSession.name
							: cotilla.activeRoomProps?.name || activeSession.name}
					</span>
				</div>
				<div class="h-4 w-px bg-surface-variant hidden md:block"></div>
				<span class="font-body text-xs text-on-surface-variant truncate max-w-xs hidden sm:inline">
					{activeSession.isDM
						? 'Zero-knowledge 1:1 direct channel with forward secrecy'
						: cotilla.activeRoomDescription || 'Ephemeral WebRTC burner room • No persistence'}
				</span>
			</div>

			<div class="flex items-center gap-2 flex-shrink-0">
				{#if isActiveDMCall || isActiveGroupCall}
					<button
						type="button"
						class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/15 text-primary border border-primary/30 hover:bg-primary/25 transition-all font-headline text-xs font-semibold cursor-pointer active:scale-95"
						onclick={() => (ui.showCallStage = true)}
					>
						<Icon name="graphic_eq" class="text-[16px] animate-pulse" />
						<span class="hidden xs:inline">Return to Call</span>
					</button>
				{:else if activeSession.isDM}
					<button
						type="button"
						class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-on-primary hover:bg-primary-fixed transition-all font-headline text-xs font-semibold shadow-sm cursor-pointer active:scale-95"
						onclick={() => cotilla.joinDMCall(activeSession.id)}
					>
						<Icon name="call" class="text-[16px]" />
						<span>{cotilla.callJoined ? 'Switch to DM Call' : 'Call'}</span>
					</button>
				{/if}
			</div>
		</div>
	</div>

	{#if composerLocked}
		<div class="flex-none px-4 py-2 bg-error-container/40 border-b border-error/20 flex items-center justify-between gap-2 text-xs text-on-error-container">
			<div class="flex items-center gap-2">
				<Icon name="block" class="text-[16px] text-error" />
				<span>You have been evicted from the group channel. Group input is locked; 1:1 DMs remain isolated.</span>
			</div>
		</div>
	{/if}

	<!-- Messages Scroll Area -->
	<div
		bind:this={messagesContainer}
		onscroll={handleMessagesScroll}
		class="flex-1 min-h-0 overflow-y-auto overscroll-y-contain [overflow-anchor:none] [contain:content] px-3 sm:px-4 py-2.5 sm:py-3 flex flex-col gap-3 relative"
	>
		<!-- Ephemeral End-to-End Encryption Notice (first message in chat) -->
		<div class="flex flex-col items-start gap-1 max-w-full shrink-0">
			<div class="flex items-center gap-2 px-1 text-xs text-on-surface-variant">
				<Icon name="lock" class="text-primary text-[14px]" />
				<span class="font-headline font-semibold text-primary">System</span>
				<span class="font-code text-[10px] text-outline">E2EE</span>
			</div>
			<div class="px-3.5 sm:px-4 py-2.5 rounded-2xl w-full max-w-[96%] sm:max-w-[85%] md:max-w-[75%] rounded-tl-sm bg-surface-container-low border border-primary/20 text-xs text-on-surface-variant leading-relaxed shadow-sm">
				<span class="font-headline font-semibold text-primary block mb-0.5">Ephemeral End-to-End Encryption</span>
				Messages and media are end-to-end encrypted with ephemeral forward-secret keys. Zero persistence, zero server logs.
			</div>
		</div>

		{#each messageList as item (item.id)}
			{@const resolvedAuthor = item.mine
				? null
				: cotilla.resolvePeerProfile(
						item.author,
						activeSession.isDM ? activeSession.peerMasterPub : undefined,
						activeSession.roomID || cotilla.roomID || undefined
					)}
			{@const authorAvatar = item.mine ? cotilla.myAvatarUrl || undefined : resolvedAuthor?.avatarUrl}
			{@const authorName = item.mine ? cotilla.myDisplayName || 'You' : resolvedAuthor?.displayName || item.shortAuthor}
			{@const authorClaimed = item.mine ? cotilla.account.isClaimed : Boolean(resolvedAuthor?.isClaimed)}
			<div
				data-msg-id={item.id}
				data-msg-author={item.author}
				data-author-name={authorName}
				class="group flex flex-col items-start gap-1 w-full max-w-full shrink-0"
			>
				<div class="flex items-center gap-2 px-1 text-xs text-on-surface-variant">
					{#if authorAvatar}
						<img src={authorAvatar} alt={authorName} class="w-4 h-4 rounded-full object-cover" />
					{/if}
					<span class="font-headline font-semibold {item.mine ? 'text-primary' : 'text-on-surface'}">
						{authorName}
					</span>
					{#if authorClaimed}
						<span class="px-1.5 py-0.2 rounded-md text-[9px] font-code bg-emerald-500/15 text-emerald-300">Claimed</span>
					{/if}
					{#if item.type === 'attachment'}
						<span class="px-2 py-0.5 rounded-md text-[10px] font-code {item.isOffer ? 'bg-surface-container-highest text-secondary' : 'bg-primary/10 text-primary border border-primary/20'}">
							{item.isOffer ? 'Available' : 'SHA-256 Verified'}
						</span>
					{/if}
					<span class="font-code text-[10px] text-outline">{formatTime(item.ts)}</span>
					{#if item.type === 'text' && item.edited && !item.deleted}
						<span class="font-code text-[10px] text-outline/80">(edited)</span>
					{/if}
				</div>

				{#if item.type === 'text'}
					{#if item.deleted}
						<div class="px-3.5 sm:px-4 py-2 rounded-2xl rounded-tl-sm w-fit max-w-[96%] sm:max-w-[80%] md:max-w-[70%] bg-surface-container-low/60 border border-white/5 text-xs italic text-on-surface-variant/60 flex items-center gap-1.5 select-none">
							<Icon name="block" class="text-[14px] text-outline/60" />
							<span>Message deleted</span>
						</div>
					{:else if ui.editingMessage?.msgId === item.id}
						<div class="w-full max-w-[96%] sm:max-w-[80%] md:max-w-[70%] rounded-2xl rounded-tl-sm bg-surface-container-high border border-primary/50 p-2.5 flex flex-col gap-2 shadow-md">
							<textarea
								bind:this={editTextareaEl}
								bind:value={editingText}
								rows={1}
								onkeydown={(e) => handleEditKeydown(e, item)}
								oninput={resizeEditTextarea}
								aria-label="Edit message"
								class="w-full min-h-9 max-h-40 px-3 py-2 rounded-xl bg-surface-container text-sm font-body text-on-surface border border-white/10 focus:outline-none focus:border-primary/70 resize-none overflow-y-auto leading-relaxed [field-sizing:content]"
							></textarea>
							<div class="flex items-center justify-between gap-2">
								<span class="font-code text-[10px] text-outline hidden sm:inline">
									Enter to save &bull; Shift+Enter newline &bull; Esc cancel
								</span>
								<div class="flex items-center gap-1.5 ml-auto">
									<button
										type="button"
										class="px-2.5 py-1 rounded-lg text-xs font-headline text-on-surface-variant hover:bg-surface-container cursor-pointer"
										onclick={cancelEdit}
									>
										Cancel
									</button>
									<button
										type="button"
										disabled={!editingText.trim()}
										class="px-3 py-1 rounded-lg text-xs font-headline font-semibold bg-primary text-on-primary hover:bg-primary-fixed disabled:opacity-40 cursor-pointer"
										onclick={() => saveEdit(item)}
									>
										Save
									</button>
								</div>
							</div>
						</div>
					{:else}
						<div class="flex items-start gap-1.5 w-full max-w-full">
							<!-- svelte-ignore a11y_no_static_element_interactions -->
							<div
								oncontextmenu={(e) => openMessageMenu(item, e)}
								onpointerdown={(e) => handleBubblePointerDown(item, e)}
								onpointermove={handleBubblePointerMove}
								onpointerup={cancelLongPress}
								onpointercancel={cancelLongPress}
								onpointerleave={cancelLongPress}
								class="px-3.5 sm:px-4 py-2 sm:py-2.5 rounded-2xl rounded-tl-sm w-fit max-w-[90%] sm:max-w-[80%] md:max-w-[72%] break-words whitespace-pre-wrap text-sm leading-relaxed shadow-sm [-webkit-touch-callout:none] {item.mine
									? 'bg-surface-container-high text-on-surface border-t border-r border-b border-white/5 border-l-4 border-l-primary'
									: 'bg-surface-container-low text-on-surface border border-white/5'}"
							>
								{item.text}
							</div>

							{#if isMessageActionable(item)}
								<button
									type="button"
									class="hidden [@media(hover:hover)]:flex w-7 h-7 mt-1 rounded-full items-center justify-center text-outline hover:text-on-surface hover:bg-surface-container-high transition-opacity opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer shrink-0"
									onclick={(e) => openMessageMenuFromButton(item, e)}
									aria-label="Message actions"
									title="Message actions"
								>
									<Icon name="more_vert" class="text-[17px]" />
								</button>
							{/if}
						</div>
					{/if}
				{:else}
					<div
						class="p-3 sm:p-3.5 rounded-2xl rounded-tl-sm bg-surface-container-low flex flex-col gap-2.5 w-full max-w-[96%] sm:w-auto sm:min-w-[260px] sm:max-w-sm shadow-md {item.mine
							? 'border-t border-r border-b border-white/10 border-l-4 border-l-primary'
							: 'border border-white/10'}"
					>
						<div class="flex items-center gap-3">
							<div class="w-10 h-10 rounded-xl bg-surface-container-highest flex items-center justify-center text-primary shrink-0">
								<Icon name="draft" class="text-2xl" />
							</div>
							<div class="flex flex-col min-w-0 flex-1">
								<span class="font-headline text-xs font-semibold text-on-surface truncate" title={item.name}>
									{item.name}
								</span>
								<span class="font-code text-[11px] text-on-surface-variant mt-0.5">
									{item.formattedSize}
								</span>
							</div>
						</div>

						{#if item.progress > 0 && item.progress < 100}
							<div class="flex flex-col gap-1 w-full">
								<div class="w-full bg-surface-container-highest h-1.5 rounded-full overflow-hidden">
									<div class="bg-primary h-full transition-all duration-200" style="width: {item.progress}%"></div>
								</div>
								<div class="flex justify-between text-[10px] font-code text-on-surface-variant">
									<span>Downloading chunks...</span>
									<span>{item.progress}% ({item.receivedChunks}/{item.totalChunks})</span>
								</div>
							</div>
						{/if}

						<div class="pt-1 flex justify-end">
							{#if item.isOffer && !item.mine && item.progress === 0}
								<button
									type="button"
									class="px-3.5 py-1.5 rounded-lg bg-primary hover:bg-primary-fixed text-on-primary font-headline text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all active:scale-95 cursor-pointer"
									onclick={() => cotilla.startDownloadAttachment(item.fileID)}
								>
									<Icon name="download" class="text-[16px]" />
									<span>Download</span>
								</button>
							{:else if item.blobUrl}
								<a
									href={item.blobUrl}
									download={item.name}
									class="px-3.5 py-1.5 rounded-lg bg-surface-container-highest hover:bg-surface-bright text-primary font-headline text-xs font-semibold flex items-center gap-1.5 border border-primary/30 transition-all active:scale-95"
								>
									<Icon name="save_alt" class="text-[16px]" />
									<span>Save File</span>
								</a>
							{/if}
						</div>
					</div>
				{/if}
			</div>
		{/each}
	</div>

	{#if !pinnedToBottom && unreadBelowCount > 0}
		<button
			type="button"
			class="absolute bottom-20 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-on-primary font-headline text-xs font-semibold shadow-lg hover:bg-primary-fixed transition-all cursor-pointer active:scale-95"
			onclick={scrollToBottomNow}
		>
			<Icon name="arrow_downward" class="text-[15px]" />
			<span>{unreadBelowCount === 1 ? '1 new message' : `${unreadBelowCount} new messages`}</span>
		</button>
	{/if}

	{#if dragDepth > 0}
		<div
			class="absolute inset-0 z-30 pointer-events-none flex items-center justify-center p-6 bg-surface/85 backdrop-blur-sm animate-fade-in"
			aria-live="polite"
		>
			<div
				class="w-full max-w-md rounded-3xl border-2 border-dashed p-8 flex flex-col items-center gap-3 text-center shadow-2xl {canAttachFiles
					? 'border-primary bg-surface-container-low/95 text-on-surface'
					: 'border-error/60 bg-error-container/20 text-on-error-container'}"
			>
				<div class="w-14 h-14 rounded-2xl flex items-center justify-center {canAttachFiles ? 'bg-primary/15 text-primary' : 'bg-error/15 text-error'}">
					<Icon name={canAttachFiles ? 'upload_file' : 'block'} class="text-3xl" />
				</div>
				<p class="font-headline text-sm font-semibold">
					{canAttachFiles
						? 'Drop files to share in Group Room'
						: activeSession.isDM
							? 'File sharing is only supported in the Group Room'
							: 'Evicted — cannot share files'}
				</p>
				{#if canAttachFiles}
					<p class="font-body text-xs text-on-surface-variant">
						End-to-end encrypted &bull; Streamed on-demand to peers
					</p>
				{/if}
			</div>
		</div>
	{/if}

	<!-- Message Composer -->
	<div class="flex-none p-2.5 sm:p-3 bg-surface-container-low border-t border-white/5 z-20">
		<form onsubmit={handleSend} class="flex items-end gap-2">
			<input
				type="file"
				multiple
				bind:this={fileInputElement}
				onchange={handleFileSelect}
				disabled={activeSession.isDM || composerLocked}
				class="hidden"
			/>

			<button
				type="button"
				disabled={activeSession.isDM || composerLocked}
				class="w-10 h-10 rounded-xl flex items-center justify-center transition-colors shrink-0 {activeSession.isDM || composerLocked
					? 'text-outline/40 cursor-not-allowed'
					: 'text-outline hover:text-primary hover:bg-surface-container-high cursor-pointer'}"
				onclick={() => fileInputElement?.click()}
				title={activeSession.isDM
					? 'File sharing is only supported in the Group Room'
					: 'Share File (Streamed On-Demand)'}
			>
				<Icon name="attach_file" class="text-xl" />
			</button>

			<label for="chat-composer-input" class="sr-only">Message</label>
			<textarea
				id="chat-composer-input"
				bind:this={textareaElement}
				bind:value={textInput}
				rows={1}
				disabled={composerLocked}
				onkeydown={handleComposerKeydown}
				oninput={resizeComposer}
				placeholder={composerLocked
					? '🚫 Evicted from group channel'
					: activeSession.isDM
						? `Send private message to @${activeDMProfile?.displayName || activeSession.name.replace('DM: ', '')}...`
						: 'Type an encrypted message... (Shift+Enter for new line)'}
				class="flex-1 min-w-0 h-auto min-h-10 max-h-32 px-4 py-2.5 rounded-xl bg-surface-container text-xs font-body text-on-surface placeholder:text-outline border border-white/5 focus:outline-none focus:border-primary/60 focus:ring-1 focus:ring-primary/60 transition-all disabled:opacity-50 resize-none overflow-y-auto leading-relaxed [field-sizing:content]"
			></textarea>

			<button
				type="submit"
				disabled={composerLocked || !textInput.trim()}
				class="w-10 h-10 rounded-xl bg-primary text-on-primary flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed hover:bg-primary-fixed transition-all shrink-0 cursor-pointer shadow-sm active:scale-95"
				title="Send message"
			>
				<Icon name="send" class="text-lg" />
			</button>
		</form>
	</div>
</div>
