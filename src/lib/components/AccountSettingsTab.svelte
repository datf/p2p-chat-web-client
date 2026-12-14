<script lang="ts">
	import {
		cotilla,
		notifications,
		copyTextToClipboard,
		processAvatarFile,
		renderQRCodeSVG,
		scanQRCodeFromVideo,
		supportsCameraQRScan,
		formatError,
		type VaultLockMode
	} from '#lib';
	import Icon from './ui/Icon.svelte';

	let displayName = $state(cotilla.account.localDisplayName || '');
	let statusText = $state(cotilla.account.localStatus || '');
	let deviceLabel = $state(cotilla.account.activeAccount?.device_label || 'Web Browser');

	// Claim / Create / Restore state
	let generatedMnemonic = $state('');
	let showRestoreForm = $state(false);
	let restoreMnemonicInput = $state('');

	// Pairing host (QR) & join state
	let pairingInvite = $state<{ uri: string; svg: string; expiresAt: number } | null>(null);
	let joinPairUri = $state('');
	let joinSasCode = $state('');

	// Backup & Vault Lock state
	let backupPassphrase = $state('');
	let vaultPassphrase = $state('');
	let busy = $state(false);

	$effect(() => {
		displayName = cotilla.account.localDisplayName || cotilla.account.activeAccount?.profile?.display_name || '';
		statusText = cotilla.account.localStatus || cotilla.account.activeAccount?.profile?.status || '';
		if (cotilla.account.activeAccount?.device_label) {
			deviceLabel = cotilla.account.activeAccount.device_label;
		}
	});

	async function handleSaveProfile() {
		try {
			busy = true;
			await cotilla.updateUserProfile(displayName.trim(), cotilla.account.isClaimed ? statusText.trim() : '');
		} catch (err) {
			notifications.notifyError(formatError(err));
		} finally {
			busy = false;
		}
	}

	async function handleAvatarUpload(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		try {
			busy = true;
			const processed = await processAvatarFile(file);
			await cotilla.updateUserAvatar(processed.mime, processed.bytes);
		} catch (err) {
			notifications.notifyError(formatError(err));
		} finally {
			busy = false;
			input.value = '';
		}
	}

	async function handleRemoveAvatar() {
		try {
			busy = true;
			await cotilla.updateUserAvatar('', null);
		} catch (err) {
			notifications.notifyError(formatError(err));
		} finally {
			busy = false;
		}
	}

	async function handleClaimAccount() {
		try {
			busy = true;
			const res = await cotilla.claimCurrentSession(deviceLabel.trim() || 'Web Browser', displayName.trim());
			generatedMnemonic = res.mnemonic;
			notifications.notifySuccess('Account claimed! Save your 24-word recovery phrase.');
		} catch (err) {
			notifications.notifyError(formatError(err));
		} finally {
			busy = false;
		}
	}

	async function handleCreateNewAccount() {
		try {
			busy = true;
			const res = await cotilla.generateNewAccount(deviceLabel.trim() || 'Web Browser');
			generatedMnemonic = res.mnemonic;
			notifications.notifySuccess('New account created! Save your 24-word recovery phrase.');
		} catch (err) {
			notifications.notifyError(formatError(err));
		} finally {
			busy = false;
		}
	}

	async function handleRestoreMnemonic() {
		if (!restoreMnemonicInput.trim()) return;
		try {
			busy = true;
			await cotilla.restoreAccountFromMnemonic(restoreMnemonicInput.trim(), deviceLabel.trim() || 'Web Browser');
			restoreMnemonicInput = '';
			showRestoreForm = false;
			notifications.notifySuccess('Account restored from 24-word phrase.');
		} catch (err) {
			notifications.notifyError(formatError(err));
		} finally {
			busy = false;
		}
	}

	function handleShowPairingQR() {
		try {
			const inv = cotilla.createPairingInvite();
			pairingInvite = {
				uri: inv.uri,
				svg: renderQRCodeSVG(inv.uri),
				expiresAt: inv.expiresAt
			};
		} catch (err) {
			notifications.notifyError(formatError(err));
		}
	}

	function handleJoinPairing() {
		if (!joinPairUri.trim()) return;
		try {
			const res = cotilla.joinWithPairingInvite(joinPairUri.trim(), deviceLabel.trim() || 'Web Browser');
			joinSasCode = res.sasCode;
			notifications.notifyInfo(`Confirm SAS code ${res.sasCode} on your existing device.`);
		} catch (err) {
			notifications.notifyError(formatError(err));
		}
	}

	function handleExportBackup() {
		if (!backupPassphrase) {
			notifications.notifyError('Enter a backup passphrase first.');
			return;
		}
		try {
			const blobBytes = cotilla.exportAccountBackup(backupPassphrase);
			const url = URL.createObjectURL(new Blob([blobBytes as BlobPart], { type: 'application/octet-stream' }));
			const a = document.createElement('a');
			a.href = url;
			a.download = `cotilla-account-${cotilla.account.activeAccount?.master_pub.slice(0, 8) || 'backup'}.cotilla-backup`;
			a.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
			backupPassphrase = '';
			notifications.notifySuccess('Encrypted account backup exported.');
		} catch (err) {
			notifications.notifyError(formatError(err));
		}
	}

	async function handleImportBackup(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		if (!backupPassphrase) {
			notifications.notifyError('Enter the backup passphrase before selecting a file.');
			input.value = '';
			return;
		}
		try {
			busy = true;
			const bytes = new Uint8Array(await file.arrayBuffer());
			await cotilla.importAccountBackup(bytes, backupPassphrase);
			backupPassphrase = '';
			notifications.notifySuccess('Account imported from encrypted backup.');
		} catch (err) {
			notifications.notifyError(formatError(err));
		} finally {
			busy = false;
			input.value = '';
		}
	}

	async function handleLockModeChange(mode: VaultLockMode) {
		try {
			busy = true;
			await cotilla.setVaultLockMode(mode, mode === 'passphrase' ? vaultPassphrase : undefined);
			vaultPassphrase = '';
		} catch (err) {
			notifications.notifyError(formatError(err));
		} finally {
			busy = false;
		}
	}

	let openDeviceMenuPub = $state<string | null>(null);
	let confirmRevokePub = $state<string | null>(null);
	let confirmRemoveAccountPub = $state<string | null>(null);
	let scanningCamera = $state(false);
	let scanVideoEl: HTMLVideoElement | null = $state(null);
	let scanCancel: (() => void) | null = null;
	const cameraScanSupported = supportsCameraQRScan();

	async function startCameraScan() {
		if (!cameraScanSupported) return;
		scanningCamera = true;
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
			await new Promise((r) => requestAnimationFrame(r));
			if (scanVideoEl) {
				scanVideoEl.srcObject = stream;
				await scanVideoEl.play();
				const ac = new AbortController();
				scanCancel = () => {
					ac.abort();
					stream.getTracks().forEach((t) => t.stop());
					scanningCamera = false;
				};
				const code = await scanQRCodeFromVideo(scanVideoEl, { signal: ac.signal, intervalMs: 150 });
				stream.getTracks().forEach((t) => t.stop());
				scanningCamera = false;
				if (!ac.signal.aborted && code) {
					joinPairUri = code;
					notifications.notifySuccess('QR code scanned.');
				}
			} else {
				stream.getTracks().forEach((t) => t.stop());
				scanningCamera = false;
			}
		} catch (err) {
			scanningCamera = false;
			notifications.notifyError(formatError(err));
		}
	}

	const knownDevices = $derived(
		Object.values(cotilla.account.activeAccount?.known_devices || {})
	);
	const currentDevicePub = $derived(
		cotilla.account.activeAccount?.device_cert?.device_sign_pub || ''
	);
	const activeAvatarUrl = $derived(
		cotilla.account.getAvatarUrl(cotilla.account.activeAccount?.profile?.avatar_hash)
	);
</script>

<div class="flex flex-col gap-5">
	<!-- Active Identity & Profile Card -->
	<section class="p-4 rounded-2xl bg-surface-container-low border border-white/5 flex flex-col gap-4">
		<div class="flex items-center justify-between gap-3 flex-wrap">
			<div class="flex items-center gap-3">
				{#if activeAvatarUrl}
					<img src={activeAvatarUrl} alt="Avatar" class="w-12 h-12 rounded-full object-cover border border-white/10" />
				{:else}
					<div class="w-12 h-12 rounded-full bg-surface-container-high flex items-center justify-center text-primary font-headline font-bold">
						{(displayName || (cotilla.account.isClaimed ? 'C' : 'E')).slice(0, 2).toUpperCase()}
					</div>
				{/if}
				<div class="flex flex-col">
					<div class="flex items-center gap-2">
						<span class="font-headline text-sm font-bold text-on-surface">
							{displayName || (cotilla.account.isClaimed ? 'Claimed Account' : 'Ephemeral Session')}
						</span>
						<span
							class="px-2 py-0.5 rounded-md text-[10px] font-code {cotilla.account.isClaimed
								? 'bg-emerald-500/15 text-emerald-300'
								: 'bg-surface-container-high text-on-surface-variant'}"
						>
							{cotilla.account.isClaimed ? 'Claimed' : 'Ephemeral'}
						</span>
					</div>
					{#if cotilla.account.isClaimed}
						<button
							type="button"
							class="text-left font-code text-[11px] text-primary hover:underline cursor-pointer"
							onclick={() => copyTextToClipboard(cotilla.account.activeFingerprint)}
							title="Copy Master Key fingerprint"
						>
							{cotilla.account.activeFingerprint}
						</button>
					{:else}
						<span class="font-body text-xs text-on-surface-variant">
							Temporary session key — claim an account to sync devices, rooms, status &amp; avatar.
						</span>
					{/if}
				</div>
			</div>

			{#if !cotilla.account.isClaimed}
				<button
					type="button"
					disabled={busy}
					class="px-4 py-2 rounded-lg bg-primary text-on-primary hover:bg-primary-fixed text-xs font-headline font-semibold cursor-pointer disabled:opacity-50"
					onclick={handleClaimAccount}
				>
					Claim Account
				</button>
			{/if}
		</div>

		{#if generatedMnemonic}
			<div class="p-3 rounded-xl bg-amber-500/10 border border-amber-400/30 flex flex-col gap-2">
				<div class="flex items-center justify-between">
					<span class="font-headline text-xs font-bold text-amber-200 uppercase">24-Word Recovery Phrase — Save Securely</span>
					<button
						type="button"
						class="px-2.5 py-1 rounded-lg bg-surface-container-high text-xs font-code text-on-surface cursor-pointer"
						onclick={() => copyTextToClipboard(generatedMnemonic)}
					>
						Copy Phrase
					</button>
				</div>
				<p class="font-code text-xs text-on-surface break-words select-all leading-relaxed">{generatedMnemonic}</p>
				<button
					type="button"
					class="self-end text-[11px] text-on-surface-variant hover:text-on-surface cursor-pointer"
					onclick={() => (generatedMnemonic = '')}
				>
					I have saved it
				</button>
			</div>
		{/if}

		<!-- Profile Fields -->
		<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
			<div class="flex flex-col gap-1">
				<label for="acct-display-name" class="font-headline text-xs font-semibold text-outline uppercase">Display Name</label>
				<input
					id="acct-display-name"
					type="text"
					maxlength={64}
					bind:value={displayName}
					placeholder="Your display name"
					class="bg-surface-container-lowest border border-white/10 rounded-xl px-3 py-2 text-sm text-on-surface focus:outline-none focus:border-primary"
				/>
			</div>
			<div class="flex flex-col gap-1">
				<label for="acct-status" class="font-headline text-xs font-semibold text-outline uppercase">
					Status {!cotilla.account.isClaimed ? '(Claimed Only)' : ''}
				</label>
				<input
					id="acct-status"
					type="text"
					maxlength={160}
					disabled={!cotilla.account.isClaimed}
					bind:value={statusText}
					placeholder={cotilla.account.isClaimed ? 'What are you working on?' : 'Claim account to set status'}
					class="bg-surface-container-lowest border border-white/10 rounded-xl px-3 py-2 text-sm text-on-surface focus:outline-none focus:border-primary disabled:opacity-50"
				/>
			</div>
		</div>

		<div class="flex items-center justify-between gap-2 flex-wrap">
			<div class="flex items-center gap-2">
				{#if cotilla.account.isClaimed}
					<label class="px-3 py-1.5 rounded-xl bg-surface-container-high hover:bg-surface-bright text-xs font-headline font-semibold text-on-surface cursor-pointer">
						Upload Avatar (≤64KB)
						<input type="file" accept="image/*" class="hidden" onchange={handleAvatarUpload} />
					</label>
					{#if activeAvatarUrl}
						<button
							type="button"
							class="px-3 py-1.5 rounded-xl bg-surface-container-high text-xs font-headline text-error cursor-pointer"
							onclick={handleRemoveAvatar}
						>
							Remove
						</button>
					{/if}
				{/if}
			</div>
			<button
				type="button"
				disabled={busy}
				class="px-4 py-1.5 rounded-xl bg-primary text-on-primary text-xs font-headline font-semibold cursor-pointer disabled:opacity-50"
				onclick={handleSaveProfile}
			>
				Save Profile
			</button>
		</div>
	</section>

	<!-- Paired Devices & Sync -->
	<section class="p-4 rounded-2xl bg-surface-container-low border border-white/5 flex flex-col gap-3">
		<div class="flex items-center justify-between flex-wrap gap-2">
			<div class="flex items-center gap-2">
				<span class="font-headline text-sm font-semibold text-on-surface">Multi-Device Sync &amp; Pairing</span>
				{#if cotilla.account.isClaimed}
					<span class="px-2 py-0.5 rounded-md text-[10px] font-code bg-primary/15 text-primary">
						{cotilla.account.syncStatus}
					</span>
				{/if}
			</div>
			<div class="flex items-center gap-2">
				{#if cotilla.account.isClaimed}
					<button
						type="button"
						class="px-3 py-1.5 rounded-xl bg-primary text-on-primary text-xs font-headline font-semibold cursor-pointer"
						onclick={handleShowPairingQR}
					>
						Pair New Device
					</button>
				{/if}
			</div>
		</div>

		{#if pairingInvite}
			<div class="p-3 rounded-xl bg-surface-container-lowest border border-white/10 flex flex-col sm:flex-row items-center gap-4">
				<div class="w-40 h-40 rounded-lg overflow-hidden bg-white p-1 shrink-0">
					{@html pairingInvite.svg}
				</div>
				<div class="flex flex-col gap-2 min-w-0 flex-1">
					<span class="font-headline text-xs font-semibold text-on-surface">Scan QR or copy single-use pairing code (5 min)</span>
					<input
						type="text"
						readonly
						value={pairingInvite.uri}
						class="w-full bg-surface-container-low border border-white/10 rounded-lg px-2.5 py-1.5 font-code text-[11px] text-primary select-all"
					/>
					<div class="flex gap-2">
						<button
							type="button"
							class="px-3 py-1.5 rounded-lg bg-surface-container-high text-xs font-headline text-on-surface cursor-pointer"
							onclick={() => copyTextToClipboard(pairingInvite!.uri)}
						>
							Copy Code
						</button>
						<button
							type="button"
							class="px-3 py-1.5 rounded-lg text-xs text-on-surface-variant cursor-pointer"
							onclick={() => (pairingInvite = null)}
						>
							Dismiss
						</button>
					</div>
				</div>
			</div>
		{/if}

		{#if cotilla.account.isClaimed && knownDevices.length > 0}
			<div class="flex flex-col gap-1.5">
				{#each knownDevices as dev (dev.device_sign_pub)}
					<div class="flex items-center justify-between px-3 py-2 rounded-xl bg-surface-container-lowest border border-white/5">
						<div class="flex flex-col">
							<span class="font-headline text-xs font-semibold text-on-surface">
								{dev.label || dev.device_id.slice(0, 8)}
								{#if dev.device_sign_pub === currentDevicePub}
									<span class="ml-1 text-[10px] font-code text-primary">(This device)</span>
								{/if}
							</span>
							<span class="font-code text-[10px] text-outline">{dev.device_sign_pub.slice(0, 16)}…</span>
						</div>
						{#if dev.device_sign_pub !== currentDevicePub}
							<div class="relative flex items-center gap-1">
								{#if confirmRevokePub === dev.device_sign_pub}
									<button
										type="button"
										class="px-2.5 py-1 rounded-lg bg-error text-on-error text-xs font-headline font-semibold cursor-pointer"
										onclick={() => {
											cotilla.revokeDevice(dev.device_sign_pub);
											confirmRevokePub = null;
											openDeviceMenuPub = null;
										}}
									>
										Confirm Revoke
									</button>
									<button
										type="button"
										class="px-2 py-1 rounded-lg text-xs text-on-surface-variant cursor-pointer"
										onclick={() => {
											confirmRevokePub = null;
											openDeviceMenuPub = null;
										}}
									>
										Cancel
									</button>
								{:else}
									<button
										type="button"
										class="w-7 h-7 rounded-full flex items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high cursor-pointer"
										onclick={() => (openDeviceMenuPub = openDeviceMenuPub === dev.device_sign_pub ? null : dev.device_sign_pub)}
										title="Device actions"
									>
										⋮
									</button>
									{#if openDeviceMenuPub === dev.device_sign_pub}
										<div class="absolute right-0 top-8 z-30 min-w-32 rounded-xl bg-surface-container-highest border border-white/10 shadow-xl p-1">
											<button
												type="button"
												class="w-full text-left px-3 py-1.5 rounded-lg text-xs font-headline text-error hover:bg-error/15 cursor-pointer"
												onclick={() => (confirmRevokePub = dev.device_sign_pub)}
											>
												Revoke Device…
											</button>
										</div>
									{/if}
								{/if}
							</div>
						{/if}
					</div>
				{/each}
			</div>
		{/if}

		<!-- Link to existing account via pairing code -->
		<div class="flex items-center gap-2">
			<input
				type="text"
				bind:value={joinPairUri}
				placeholder="Paste cotilla-pair://v1/... code to link this device"
				class="flex-1 bg-surface-container-lowest border border-white/10 rounded-xl px-3 py-2 font-code text-xs text-on-surface focus:outline-none focus:border-primary"
			/>
			{#if cameraScanSupported}
				<button
					type="button"
					class="px-3 py-2 rounded-xl bg-surface-container-high hover:bg-surface-bright text-xs font-headline text-on-surface cursor-pointer"
					onclick={() => (scanningCamera ? scanCancel?.() : void startCameraScan())}
				>
					{scanningCamera ? 'Stop Scan' : 'Scan QR'}
				</button>
			{/if}
			<button
				type="button"
				class="px-3 py-2 rounded-xl bg-surface-container-high hover:bg-surface-bright text-xs font-headline font-semibold text-on-surface cursor-pointer"
				onclick={handleJoinPairing}
			>
				Link Device
			</button>
		</div>
		{#if scanningCamera}
			<video bind:this={scanVideoEl} class="w-full max-w-xs rounded-xl border border-white/10" muted playsinline></video>
		{/if}
		{#if joinSasCode}
			<div class="p-2.5 rounded-xl bg-primary/10 border border-primary/30 text-xs font-code text-primary">
				Verify SAS code on your existing device: <strong class="text-sm">{joinSasCode}</strong>
			</div>
		{/if}
	</section>

	<!-- Account Switcher & Recovery -->
	<section class="p-4 rounded-2xl bg-surface-container-low border border-white/5 flex flex-col gap-3">
		<div class="flex items-center justify-between flex-wrap gap-2">
			<span class="font-headline text-sm font-semibold text-on-surface">Accounts &amp; Recovery</span>
			<div class="flex items-center gap-2">
				<button
					type="button"
					disabled={busy}
					class="px-3 py-1.5 rounded-xl bg-surface-container-high text-xs font-headline text-on-surface cursor-pointer"
					onclick={handleCreateNewAccount}
				>
					New Account
				</button>
				<button
					type="button"
					class="px-3 py-1.5 rounded-xl bg-surface-container-high text-xs font-headline text-on-surface cursor-pointer"
					onclick={() => (showRestoreForm = !showRestoreForm)}
				>
					Restore 24-Word Phrase
				</button>
			</div>
		</div>

		{#if showRestoreForm}
			<div class="flex flex-col gap-2 p-3 rounded-xl bg-surface-container-lowest border border-white/10">
				<textarea
					rows={2}
					bind:value={restoreMnemonicInput}
					placeholder="Enter your 24-word BIP-39 recovery phrase..."
					class="w-full bg-surface-container-low border border-white/10 rounded-lg p-2 font-code text-xs text-on-surface"
				></textarea>
				<button
					type="button"
					disabled={busy}
					class="self-end px-3 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-headline font-semibold cursor-pointer"
					onclick={handleRestoreMnemonic}
				>
					Restore Account
				</button>
			</div>
		{/if}

		<!-- Account List + Ephemeral -->
		<div class="flex flex-col gap-1.5">
			<div class="flex items-center justify-between px-3 py-2 rounded-xl bg-surface-container-lowest border border-white/5">
				<span class="font-headline text-xs font-semibold text-on-surface">Ephemeral Session</span>
				{#if !cotilla.account.isClaimed}
					<span class="text-[11px] font-code text-primary">Active</span>
				{:else}
					<button
						type="button"
						class="px-3 py-1 rounded-lg bg-surface-container-high text-xs font-headline text-on-surface cursor-pointer"
						onclick={() => cotilla.switchAccount('')}
					>
						Switch
					</button>
				{/if}
			</div>
			{#each cotilla.account.accounts as acct (acct.masterPub)}
				<div class="flex items-center justify-between px-3 py-2 rounded-xl bg-surface-container-lowest border border-white/5">
					<div class="flex flex-col">
						<span class="font-headline text-xs font-semibold text-on-surface">{acct.displayName}</span>
						<span class="font-code text-[10px] text-outline">{acct.fingerprint} • {acct.deviceCount} device(s)</span>
					</div>
					<div class="flex items-center gap-2">
						{#if cotilla.account.activeAccount?.master_pub === acct.masterPub}
							<span class="text-[11px] font-code text-primary">Active</span>
						{:else}
							<button
								type="button"
								class="px-3 py-1 rounded-lg bg-surface-container-high text-xs font-headline text-on-surface cursor-pointer"
								onclick={() => cotilla.switchAccount(acct.masterPub)}
							>
								Switch
							</button>
						{/if}
						{#if confirmRemoveAccountPub === acct.masterPub}
							<button
								type="button"
								class="px-2 py-1 rounded-lg bg-error text-on-error text-xs font-headline cursor-pointer"
								onclick={() => {
									void cotilla.removeLocalAccount(acct.masterPub);
									confirmRemoveAccountPub = null;
								}}
							>
								Confirm Remove
							</button>
							<button
								type="button"
								class="px-2 py-1 rounded-lg text-xs text-on-surface-variant cursor-pointer"
								onclick={() => (confirmRemoveAccountPub = null)}
							>
								Cancel
							</button>
						{:else}
							<button
								type="button"
								class="w-7 h-7 rounded-full flex items-center justify-center text-outline hover:text-error hover:bg-surface-container-high cursor-pointer"
								onclick={() => (confirmRemoveAccountPub = acct.masterPub)}
								title="Remove local account"
							>
								⋮
							</button>
						{/if}
					</div>
				</div>
			{/each}
		</div>

		<!-- Encrypted Backup Export / Import -->
		<form
			class="flex items-center gap-2 flex-wrap pt-2 border-t border-white/5"
			onsubmit={(e) => {
				e.preventDefault();
				if (cotilla.account.isClaimed) void handleExportBackup();
			}}
		>
			<input
				id="backup-passphrase"
				name="backup-passphrase"
				type="password"
				autocomplete="new-password"
				bind:value={backupPassphrase}
				placeholder="Backup passphrase"
				class="flex-1 min-w-40 bg-surface-container-lowest border border-white/10 rounded-lg px-3 py-1.5 text-xs text-on-surface"
			/>
			{#if cotilla.account.isClaimed}
				<button
					type="submit"
					class="px-3 py-1.5 rounded-lg bg-surface-container-high text-xs font-headline text-on-surface cursor-pointer"
				>
					Export Backup
				</button>
			{/if}
			<label class="px-3 py-1.5 rounded-lg bg-surface-container-high text-xs font-headline text-on-surface cursor-pointer">
				Import Backup
				<input type="file" class="hidden" onchange={handleImportBackup} />
			</label>
		</form>

		<!-- Vault Lock -->
		<div class="flex flex-col gap-2 pt-2 border-t border-white/5">
			<div class="flex items-center justify-between">
				<span class="font-headline text-xs font-semibold text-outline uppercase">Vault Lock (Current: {cotilla.account.lockMode})</span>
			</div>
			<form
				class="flex items-center gap-2 flex-wrap"
				onsubmit={(e) => {
					e.preventDefault();
					if (!busy && vaultPassphrase) void handleLockModeChange('passphrase');
				}}
			>
				<input
					id="vault-lock-passphrase"
					name="vault-lock-passphrase"
					type="password"
					autocomplete="new-password"
					bind:value={vaultPassphrase}
					placeholder="Passphrase for Argon2id vault lock"
					class="flex-1 min-w-40 bg-surface-container-lowest border border-white/10 rounded-lg px-3 py-1.5 text-xs text-on-surface"
				/>
				<button
					type="submit"
					disabled={busy || !vaultPassphrase}
					class="px-3 py-1.5 rounded-lg bg-primary text-on-primary text-xs font-headline font-semibold cursor-pointer disabled:opacity-50"
				>
					Lock with Passphrase
				</button>
				{#if cotilla.account.passkeySupported}
					<button
						type="button"
						disabled={busy}
						class="px-3 py-1.5 rounded-lg bg-surface-container-high text-xs font-headline text-on-surface cursor-pointer"
						onclick={() => handleLockModeChange('passkey_prf')}
					>
						Lock with Passkey
					</button>
				{/if}
				{#if cotilla.account.lockMode !== 'none'}
					<button
						type="button"
						disabled={busy}
						class="px-3 py-1.5 rounded-lg text-xs text-error cursor-pointer"
						onclick={() => handleLockModeChange('none')}
					>
						Disable Lock
					</button>
				{/if}
			</form>
		</div>
	</section>
</div>
