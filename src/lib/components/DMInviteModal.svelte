<script lang="ts">
	import { cotilla, short } from '#lib';
	import Modal from './ui/Modal.svelte';
	import Button from './ui/Button.svelte';

	let senderLabel = $derived.by(() => {
		const inv = cotilla.pendingDMInvite;
		if (!inv) return '';
		const pay = inv.pay as { sender_profile?: { display_name?: string }; sender_master_pub?: string } | undefined;
		if (pay?.sender_profile?.display_name) {
			return pay.sender_profile.display_name;
		}
		const prof = cotilla.resolvePeerProfile(inv.from, pay?.sender_master_pub);
		return prof.displayName || short(inv.from);
	});
</script>

<Modal
	open={!!cotilla.pendingDMInvite}
	title="1:1 Direct Message Invite"
	icon="forum"
	onclose={() => cotilla.respondDM(false)}
>
	<div class="flex flex-col gap-2 py-2">
		<p class="font-body text-xs text-on-surface-variant leading-relaxed">
			Peer <strong class="text-on-surface font-semibold">{senderLabel}</strong> invited you to an isolated, 2-peer encrypted session.
		</p>
	</div>

	{#snippet footer()}
		<Button variant="ghost" size="sm" onclick={() => cotilla.respondDM(false)}>
			Decline
		</Button>
		<Button variant="primary" size="sm" onclick={() => cotilla.respondDM(true)}>
			Accept &amp; Join
		</Button>
	{/snippet}
</Modal>
