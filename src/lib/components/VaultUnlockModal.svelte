<script lang="ts">
	import { cotilla, notifications, formatError } from '#lib';
	import Modal from './ui/Modal.svelte';

	let passphrase = $state('');
	let unlocking = $state(false);

	async function handleUnlock() {
		try {
			unlocking = true;
			await cotilla.unlockAccountVault(cotilla.account.lockMode === 'passphrase' ? passphrase : undefined);
			passphrase = '';
			notifications.notifySuccess('Vault unlocked.');
		} catch (err) {
			notifications.notifyError(formatError(err));
		} finally {
			unlocking = false;
		}
	}

	function handleSkipEphemeral() {
		cotilla.account.vaultLocked = false;
	}
</script>

<Modal open={cotilla.account.vaultLocked} maxWidth="max-w-sm" onclose={handleSkipEphemeral}>
	<form
		class="flex flex-col gap-4"
		onsubmit={(e) => {
			e.preventDefault();
			if (!unlocking && (cotilla.account.lockMode !== 'passphrase' || passphrase)) {
				void handleUnlock();
			}
		}}
	>
		<h2 class="font-headline text-lg font-bold text-on-surface">Unlock Account Vault</h2>
		{#if cotilla.account.lockMode === 'passkey_prf'}
			<p class="font-body text-sm text-on-surface-variant">
				Authenticate with your Passkey to unlock your saved Cotilla accounts.
			</p>
		{:else}
			<p class="font-body text-sm text-on-surface-variant">
				Enter your vault passphrase to decrypt your saved accounts.
			</p>
			<input
				id="vault-unlock-passphrase"
				name="vault-unlock-passphrase"
				type="password"
				autocomplete="current-password"
				bind:value={passphrase}
				placeholder="Vault passphrase"
				class="w-full bg-surface-container-low border border-white/10 rounded-lg px-3 py-2 text-sm text-on-surface focus:outline-none focus:border-primary"
			/>
		{/if}
		<div class="flex items-center justify-between gap-2">
			<button
				type="button"
				class="text-xs text-on-surface-variant hover:text-on-surface cursor-pointer"
				onclick={handleSkipEphemeral}
			>
				Use Ephemeral Instead
			</button>
			<button
				type="submit"
				disabled={unlocking || (cotilla.account.lockMode === 'passphrase' && !passphrase)}
				class="px-4 py-2 rounded-lg bg-primary text-on-primary text-xs font-headline font-semibold cursor-pointer disabled:opacity-50"
			>
				{unlocking ? 'Unlocking…' : 'Unlock'}
			</button>
		</div>
	</form>
</Modal>
