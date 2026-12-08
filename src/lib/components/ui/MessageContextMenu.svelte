<script lang="ts">
	import { cotilla, ui } from '#lib';
	import Icon from './Icon.svelte';

	let target = $derived(ui.messageContextMenu);

	let menuPos = $derived.by(() => {
		if (!target || typeof window === 'undefined') return { top: 0, left: 0 };
		const menuWidth = 176;
		const menuHeight = target.canMutate ? 148 : 56;
		const top = Math.max(8, Math.min(target.y, window.innerHeight - menuHeight - 12));
		const left = Math.max(8, Math.min(target.x, window.innerWidth - menuWidth - 12));
		return { top, left };
	});

	async function handleCopy(e: MouseEvent) {
		e.stopPropagation();
		if (!target) return;
		const text = target.text;
		ui.closeMessageContextMenu();
		await cotilla.copyMessageText(text);
	}

	function handleEdit(e: MouseEvent) {
		e.stopPropagation();
		if (!target || !target.canMutate) return;
		ui.startEditingMessage({
			msgId: target.msgId,
			scopeID: target.scopeID,
			text: target.text
		});
	}

	function handleDelete(e: MouseEvent) {
		e.stopPropagation();
		if (!target || !target.canMutate) return;
		const { msgId, scopeID } = target;
		ui.closeMessageContextMenu();
		ui.openDeleteMessageDialog({ msgId, scopeID });
	}

	function handleBackdrop(e: MouseEvent) {
		e.stopPropagation();
		ui.closeMessageContextMenu();
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape' && target) {
			e.preventDefault();
			ui.closeMessageContextMenu();
		}
	}}
/>

{#if target}
	<div
		class="fixed inset-0 z-50 bg-black/20 backdrop-blur-xs select-none"
		onclick={handleBackdrop}
		onkeydown={(e) => {
			if (e.key === 'Escape') ui.closeMessageContextMenu();
		}}
		oncontextmenu={(e) => {
			e.preventDefault();
			ui.closeMessageContextMenu();
		}}
		role="presentation"
	>
		<div
			class="fixed w-44 rounded-2xl bg-surface-container-highest/95 border border-white/10 shadow-2xl p-1.5 z-50 flex flex-col gap-0.5 backdrop-blur-xl animate-fade-in text-on-surface select-none"
			style="top: {menuPos.top}px; left: {menuPos.left}px;"
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => {
				if (e.key === 'Escape') ui.closeMessageContextMenu();
			}}
			oncontextmenu={(e) => e.preventDefault()}
			role="menu"
			tabindex="-1"
			aria-label="Message actions"
		>
			<button
				type="button"
				role="menuitem"
				class="flex items-center gap-2 px-2.5 py-1.5 text-xs font-headline text-left text-on-surface hover:bg-surface-bright rounded-lg transition-colors cursor-pointer"
				onclick={handleCopy}
			>
				<Icon name="content_copy" class="text-[16px] text-primary" />
				<span>Copy</span>
			</button>

			{#if target.canMutate}
				<button
					type="button"
					role="menuitem"
					class="flex items-center gap-2 px-2.5 py-1.5 text-xs font-headline text-left text-on-surface hover:bg-surface-bright rounded-lg transition-colors cursor-pointer"
					onclick={handleEdit}
				>
					<Icon name="edit" class="text-[16px] text-secondary" />
					<span>Edit</span>
				</button>

				<div class="h-px bg-white/5 my-0.5"></div>

				<button
					type="button"
					role="menuitem"
					class="flex items-center gap-2 px-2.5 py-1.5 text-xs font-headline text-left text-error hover:bg-error-container/20 rounded-lg transition-colors cursor-pointer"
					onclick={handleDelete}
				>
					<Icon name="delete" class="text-[16px]" />
					<span>Delete</span>
				</button>
			{/if}
		</div>
	</div>
{/if}
