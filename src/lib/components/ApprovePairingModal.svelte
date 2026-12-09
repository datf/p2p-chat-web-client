<script lang="ts">
	import { cotilla } from '#lib';
	import Modal from './ui/Modal.svelte';

	const req = $derived(cotilla.account.pendingPairingRequest);
</script>

<Modal
	open={req !== null}
	maxWidth="max-w-md"
	onclose={() => req && cotilla.rejectPairingRequest(req.token)}
>
	{#if req}
		<div class="flex flex-col gap-4">
			<h2 class="font-headline text-lg font-bold text-on-surface">Approve New Device?</h2>
			<p class="font-body text-sm text-on-surface-variant">
				<strong class="text-on-surface">{req.new_device_label}</strong> wants to pair with your Cotilla account.
				Confirm the 6-digit verification code matches on both devices:
			</p>
			<div class="p-4 rounded-2xl bg-surface-container-low border border-primary/30 text-center font-code text-2xl font-bold tracking-widest text-primary">
				{req.sasCode}
			</div>
			<div class="flex items-center justify-end gap-2">
				<button
					type="button"
					class="px-4 py-2 rounded-xl bg-surface-container-high text-xs font-headline font-semibold text-on-surface cursor-pointer"
					onclick={() => cotilla.rejectPairingRequest(req.token)}
				>
					Reject
				</button>
				<button
					type="button"
					class="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-headline font-semibold cursor-pointer"
					onclick={() => cotilla.approvePairingRequest(req.token)}
				>
					Approve Device
				</button>
			</div>
		</div>
	{/if}
</Modal>
