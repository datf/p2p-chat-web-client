<script lang="ts">
	import { cotilla, notifications, formatError } from '#lib';
	import Modal from './ui/Modal.svelte';

	let { open = $bindable(false) }: { open: boolean } = $props();

	let name = $state('');
	let description = $state('');

	$effect(() => {
		if (open) {
			name = cotilla.activeRoomProps?.name || '';
			description = cotilla.activeRoomProps?.description || '';
		}
	});

	function handleSave() {
		try {
			cotilla.updateGroupProperties(name.trim(), description.trim());
			open = false;
		} catch (err) {
			notifications.notifyError(formatError(err));
		}
	}
</script>

<Modal {open} maxWidth="max-w-md" onclose={() => (open = false)}>
	<div class="flex flex-col gap-4">
		<h2 class="font-headline text-lg font-bold text-on-surface">Edit Room Details</h2>
		<div class="flex flex-col gap-1">
			<label for="group-edit-name" class="font-headline text-xs font-semibold text-outline uppercase">Room Name (max 80)</label>
			<input
				id="group-edit-name"
				type="text"
				maxlength={80}
				bind:value={name}
				class="bg-surface-container-low border border-white/10 rounded-xl px-3 py-2 text-sm text-on-surface focus:outline-none focus:border-primary"
			/>
		</div>
		<div class="flex flex-col gap-1">
			<label for="group-edit-desc" class="font-headline text-xs font-semibold text-outline uppercase">Description (max 512)</label>
			<textarea
				id="group-edit-desc"
				rows={3}
				maxlength={512}
				bind:value={description}
				class="bg-surface-container-low border border-white/10 rounded-xl px-3 py-2 text-sm text-on-surface focus:outline-none focus:border-primary"
			></textarea>
		</div>
		<div class="flex items-center justify-end gap-2">
			<button
				type="button"
				class="px-4 py-2 rounded-xl bg-surface-container-high text-xs font-headline text-on-surface cursor-pointer"
				onclick={() => (open = false)}
			>
				Cancel
			</button>
			<button
				type="button"
				class="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-headline font-semibold cursor-pointer"
				onclick={handleSave}
			>
				Save Changes
			</button>
		</div>
	</div>
</Modal>
