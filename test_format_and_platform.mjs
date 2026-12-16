import { createServer } from 'vite';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

async function main() {
	const server = await createServer({ server: { middlewareMode: true } });
	try {
		console.log('Testing utils, platform, and store modules...');
		const {
			short,
			formatBytes,
			formatTime,
			formatDuration,
			formatError,
			normalizeAttachmentMeta,
			parseInviteInput
		} = await server.ssrLoadModule('./src/lib/utils/format.ts');
		const { createRmsAudioMeter, SpeakingHysteresis } = await server.ssrLoadModule('./src/lib/platform/audioAnalyser.ts');
		const { createCallGainMixer, combineLocalAudioStreams } = await server.ssrLoadModule('./src/lib/platform/audioGain.ts');
		const {
			loadRecentRooms,
			saveRecentRooms,
			clearRecentRoomsStorage,
			getDefaultSignalingUrl,
			loadAudioProcessingPrefs,
			saveAudioProcessingPrefs,
			loadDeviceSelectionPrefs,
			saveDeviceSelectionPrefs,
			loadPeerVolumePrefs,
			savePeerVolumePrefs,
			loadVideoCapturePrefs,
			saveVideoCapturePrefs
		} = await server.ssrLoadModule('./src/lib/platform/storage.ts');
		const { mediaStream } = await server.ssrLoadModule('./src/lib/platform/attachments.ts');
		const {
			buildAudioTrackConstraints,
			audioHardwareConstraintKey,
			buildCameraTrackConstraints,
			buildScreenTrackConstraints
		} = await server.ssrLoadModule('./src/lib/platform/mediaDevices.ts');
		const {
			createAudioProcessingPipeline,
			requiresNeuralAudioPipeline,
			describeActiveAudioModes
		} = await server.ssrLoadModule('./src/lib/platform/audioProcessing.ts');
		const { notifications } = await server.ssrLoadModule('./src/lib/stores/notifications.svelte.ts');
		const { ui } = await server.ssrLoadModule('./src/lib/stores/ui.svelte.ts');
		const { ChatStore } = await server.ssrLoadModule('./src/lib/stores/chat.svelte.ts');
		const { isNearBottom, decideChatScrollAction } = await server.ssrLoadModule('./src/lib/utils/scroll.ts');
		const { extractDroppedFiles, isFileDrag } = await server.ssrLoadModule('./src/lib/utils/dropFiles.ts');
		const { UI_VERSION } = await server.ssrLoadModule('./src/lib/version.ts');

		// 1. Format utilities
		{
			assert.equal(short('0123456789abcdef'), '01234567');
			assert.equal(short('abc'), 'abc');
			assert.equal(short(null), '...');

			assert.equal(formatBytes(0), '0 B');
			assert.equal(formatBytes(1024), '1 KB');
			assert.equal(formatBytes(1024 * 1024 * 2.5), '2.5 MB');

			assert.equal(formatDuration(0), '00:00');
			assert.equal(formatDuration(65), '01:05');
			assert.equal(formatDuration(3600), '60:00');

			assert.equal(formatError('Direct string error'), 'Direct string error');
			assert.equal(formatError(new Error('Object error message')), 'Object error message');
			assert.equal(formatError(null), 'An unexpected error occurred');
			console.log('  ✓ Format utils verified');
		}

		// 2. Attachment normalization
		{
			const rawA = {
				file_id: 'fid-123',
				name: 'doc.pdf',
				size: 5000,
				mime: 'application/pdf',
				author_pub_key: 'author-alice',
				timestamp: 1700000000,
				total_chunks: 5
			};
			const normA = normalizeAttachmentMeta(rawA);
			assert.ok(normA);
			assert.equal(normA.fileID, 'fid-123');
			assert.equal(normA.name, 'doc.pdf');
			assert.equal(normA.size, 5000);
			assert.equal(normA.mimeType, 'application/pdf');
			assert.equal(normA.author, 'author-alice');
			assert.equal(normA.totalChunks, 5);

			const rawB = {
				FileID: 'fid-456',
				Name: 'video.mp4',
				Size: '120000',
				MIME: 'video/mp4',
				Author: 'author-bob',
				chunk_count: 12
			};
			const normB = normalizeAttachmentMeta(rawB);
			assert.ok(normB);
			assert.equal(normB.fileID, 'fid-456');
			assert.equal(normB.totalChunks, 12);
			assert.equal(normB.size, 120000);

			assert.equal(normalizeAttachmentMeta(null), null);
			assert.equal(normalizeAttachmentMeta({}), null);
			console.log('  ✓ normalizeAttachmentMeta verified');
		}

		// 3. Invite token parsing
		{
			const parsedHash = parseInviteInput('#room=rm-789&key=k-abc&inviter=inv-1&epoch=2&exp=999999&sig=sig-xyz');
			assert.equal(parsedHash.room, 'rm-789');
			assert.equal(parsedHash.key, 'k-abc');
			assert.equal(parsedHash.inviter, 'inv-1');
			assert.equal(parsedHash.epoch, 2);
			assert.equal(parsedHash.exp, 999999);
			assert.equal(parsedHash.sig, 'sig-xyz');

			const parsedUrl = parseInviteInput('https://example.com/room/private#room=rm-101&key=k-202');
			assert.equal(parsedUrl.room, 'rm-101');
			assert.equal(parsedUrl.key, 'k-202');

			// Preserve Base64 '+' and '=' characters verbatim instead of converting '+' to space
			const parsedPlus = parseInviteInput(
				'https://chat.cotilla.example/app/#room=rm+plus&key=abc+def/ghi==&inviter=peer+1&epoch=3&exp=123456&sig=sig+val/123=='
			);
			assert.equal(parsedPlus.room, 'rm+plus');
			assert.equal(parsedPlus.key, 'abc+def/ghi==');
			assert.equal(parsedPlus.inviter, 'peer+1');
			assert.equal(parsedPlus.epoch, 3);
			assert.equal(parsedPlus.sig, 'sig+val/123==');

			assert.throws(() => parseInviteInput(''), /Please enter an invite link/);
			assert.throws(() => parseInviteInput('#somethingelse'), /A room ID and decryption key are required/);
			console.log('  ✓ parseInviteInput verified');
		}

		// 4. Notifications store
		{
			notifications.clear();
			assert.equal(notifications.toasts.length, 0);

			const id1 = notifications.notifyInfo('Info message');
			const id2 = notifications.notifyError(new Error('Fatal error'), 'Title Error');
			assert.equal(notifications.toasts.length, 2);
			assert.equal(notifications.toasts[0].id, id1);
			assert.equal(notifications.toasts[0].kind, 'info');
			assert.equal(notifications.toasts[1].id, id2);
			assert.equal(notifications.toasts[1].kind, 'error');
			assert.equal(notifications.toasts[1].message, 'Fatal error');

			notifications.dismiss(id1);
			assert.equal(notifications.toasts.length, 1);
			assert.equal(notifications.toasts[0].id, id2);

			notifications.clear();
			assert.equal(notifications.toasts.length, 0);
			console.log('  ✓ NotificationStore verified');
		}

		// 5. UI store
		{
			ui.openSettings();
			assert.equal(ui.settingsOpen, true);
			ui.closeSettings();
			assert.equal(ui.settingsOpen, false);

			ui.openEvictDialog('peer-bob', 'Bob');
			assert.deepEqual(ui.evictTarget, { peer: 'peer-bob', shortAddr: 'Bob' });
			ui.closeEvictDialog();
			assert.equal(ui.evictTarget, null);

			ui.togglePin('cam:peer-1');
			assert.equal(ui.pinnedViewId, 'cam:peer-1');
			ui.togglePin('cam:peer-1');
			assert.equal(ui.pinnedViewId, null);

			// Mobile sidebar drawer
			assert.equal(ui.mobileSidebarOpen, false);
			ui.openMobileSidebar();
			assert.equal(ui.mobileSidebarOpen, true);
			ui.toggleMobileSidebar();
			assert.equal(ui.mobileSidebarOpen, false);
			ui.toggleMobileSidebar();
			assert.equal(ui.mobileSidebarOpen, true);
			ui.closeMobileSidebar();
			assert.equal(ui.mobileSidebarOpen, false);

			// Fullscreen state
			assert.equal(ui.isFullscreen, false);
			ui.setFullscreen(true);
			assert.equal(ui.isFullscreen, true);
			ui.setFullscreen(false);
			assert.equal(ui.isFullscreen, false);

			// Peer Context Menu
			assert.equal(ui.peerContextMenu, null);
			ui.openPeerContextMenu({
				peerAddr: 'peer-alice',
				shortAddr: 'Alice',
				x: 150,
				y: 200
			});
			assert.ok(ui.peerContextMenu);
			assert.equal(ui.peerContextMenu.peerAddr, 'peer-alice');
			assert.equal(ui.peerContextMenu.x, 150);
			ui.closePeerContextMenu();
			assert.equal(ui.peerContextMenu, null);

			// UI version
			assert.equal(typeof UI_VERSION, 'string');
			assert.ok(UI_VERSION.length > 0);

			console.log('  ✓ UIStore (mobile drawer, context menu, fullscreen) & UI_VERSION verified');
		}

		// 6. createRmsAudioMeter AudioContext cleanup
		{
			let closed = false;
			let disconnected = false;
			class MockAudioContext {
				state = 'running';
				createAnalyser() {
					return {
						fftSize: 256,
						frequencyBinCount: 128,
						getByteTimeDomainData(arr) {
							arr.fill(128);
						},
						disconnect() {
							disconnected = true;
						}
					};
				}
				createMediaStreamSource() {
					return {
						connect() {},
						disconnect() {
							disconnected = true;
						}
					};
				}
				async close() {
					closed = true;
					this.state = 'closed';
				}
			}

			globalThis.window = globalThis.window || {};
			globalThis.window.AudioContext = MockAudioContext;

			const mockStream = { getTracks: () => [] };
			const meter = createRmsAudioMeter(mockStream, () => {});
			meter.stop();

			assert.equal(closed, true, 'AudioContext must be closed when RMS meter stops');
			assert.equal(disconnected, true, 'Source and analyser must be disconnected');
			console.log('  ✓ createRmsAudioMeter disposal & AudioContext cleanup verified');
		}

		// 7. Platform storage & signaling URL defaults
		{
			const memSession = new Map();
			const memLocal = new Map();
			const createMockStorage = (map) => ({
				getItem: (k) => (map.has(k) ? map.get(k) : null),
				setItem: (k, v) => map.set(k, String(v)),
				removeItem: (k) => map.delete(k)
			});

			globalThis.window = {
				sessionStorage: createMockStorage(memSession),
				localStorage: createMockStorage(memLocal),
				location: { protocol: 'https:', host: 'chat.cotilla.test:8443', search: '', pathname: '/', hash: '' }
			};

			assert.equal(getDefaultSignalingUrl(), 'wss://chat.cotilla.test:8443/ws');
			globalThis.window.location.protocol = 'http:';
			globalThis.window.location.host = '127.0.0.1:8080';
			assert.equal(getDefaultSignalingUrl(), 'ws://127.0.0.1:8080/ws');

			saveRecentRooms([{ roomID: 'r1', roomKey: 'k1', createdAt: 100 }]);
			assert.equal(memLocal.size, 0, 'Recent rooms MUST NOT be persisted to localStorage');
			assert.equal(loadRecentRooms().length, 1);
			assert.equal(loadRecentRooms()[0].roomID, 'r1');

			clearRecentRoomsStorage();
			assert.equal(loadRecentRooms().length, 0);

			delete globalThis.window;
			assert.equal(getDefaultSignalingUrl(), 'ws://localhost:8080/ws');
			console.log('  ✓ sessionStorage recent rooms & getDefaultSignalingUrl verified');
		}

		// 8. CallGainMixer & combineLocalAudioStreams
		{
			const mixer = createCallGainMixer();
			assert.ok(mixer);
			const dummyStream = { getAudioTracks: () => [] };
			assert.equal(mixer.attachStream('peer-1', dummyStream, 1.5), dummyStream);
			mixer.setGain('peer-1', 1.8);
			mixer.detachStream('peer-1');
			mixer.destroy();

			assert.equal(combineLocalAudioStreams(null, null), null);
			const dummyTrack = { id: 't1' };
			const singleStream = { getAudioTracks: () => [dummyTrack] };
			const combined = combineLocalAudioStreams(singleStream, null);
			assert.equal(combined.track, dummyTrack);
			combined.destroy();

			console.log('  ✓ createCallGainMixer & combineLocalAudioStreams verified');
		}

		// 9. Audio processing constraints, storage persistence & pipeline fallback
		{
			const offConstraints = buildAudioTrackConstraints({
				noiseSuppressionMode: 'off',
				echoCancellationMode: 'off',
				autoGainControl: false,
				voiceIsolation: false
			});
			assert.equal(offConstraints.noiseSuppression, false);
			assert.equal(offConstraints.echoCancellation, false);
			assert.equal(offConstraints.autoGainControl, false);
			assert.equal(offConstraints.voiceIsolation, false);

			const builtinConstraints = buildAudioTrackConstraints({
				deviceId: 'usb-mic-1',
				noiseSuppressionMode: 'builtin',
				echoCancellationMode: 'builtin',
				autoGainControl: true,
				voiceIsolation: true
			});
			assert.deepEqual(builtinConstraints.deviceId, { exact: 'usb-mic-1' });
			assert.equal(builtinConstraints.noiseSuppression, true);
			assert.equal(builtinConstraints.echoCancellation, true);
			assert.equal(builtinConstraints.autoGainControl, true);
			assert.equal(builtinConstraints.voiceIsolation, true);

			assert.notEqual(
				audioHardwareConstraintKey({ noiseSuppressionMode: 'builtin' }),
				audioHardwareConstraintKey({ noiseSuppressionMode: 'off' })
			);

			const origWindow = globalThis.window;
			const origStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
			const backing = new Map();
			const mockStorage = {
				getItem: (k) => (backing.has(k) ? backing.get(k) : null),
				setItem: (k, v) => backing.set(k, String(v)),
				removeItem: (k) => backing.delete(k)
			};
			globalThis.window = { localStorage: mockStorage };
			Object.defineProperty(globalThis, 'localStorage', {
				value: mockStorage,
				writable: true,
				configurable: true,
				enumerable: true
			});
			try {
				assert.deepEqual(loadAudioProcessingPrefs(), {
					schemaVersion: 2,
					noiseSuppressionMode: 'builtin',
					echoCancellationMode: 'builtin',
					autoGainControl: false,
					voiceIsolation: true,
					micGain: 1.0
				});

				// Legacy v1 -> v2 migration preserves NS/EC while resetting AGC to false
				mockStorage.setItem(
					'cotilla_audio_processing',
					JSON.stringify({
						noiseSuppressionMode: 'off',
						echoCancellationMode: 'builtin',
						autoGainControl: true,
						voiceIsolation: true
					})
				);
				assert.deepEqual(loadAudioProcessingPrefs(), {
					schemaVersion: 2,
					noiseSuppressionMode: 'off',
					echoCancellationMode: 'builtin',
					autoGainControl: false,
					voiceIsolation: true,
					micGain: 1.0
				});

				// Explicit v2 opt-in (autoGainControl: true, micGain: 1.45) persists intact
				saveAudioProcessingPrefs({
					schemaVersion: 2,
					noiseSuppressionMode: 'builtin',
					echoCancellationMode: 'builtin',
					autoGainControl: true,
					voiceIsolation: true,
					micGain: 1.45
				});
				assert.deepEqual(loadAudioProcessingPrefs(), {
					schemaVersion: 2,
					noiseSuppressionMode: 'builtin',
					echoCancellationMode: 'builtin',
					autoGainControl: true,
					voiceIsolation: true,
					micGain: 1.45
				});

				mockStorage.setItem('cotilla_audio_processing', '{bad json');
				const origWarn = console.warn;
				const warnCalls = [];
				console.warn = (...args) => warnCalls.push(args);
				try {
					assert.equal(loadAudioProcessingPrefs().noiseSuppressionMode, 'builtin');
				} finally {
					console.warn = origWarn;
				}
				assert.equal(warnCalls.length, 1, 'Corrupt audio prefs JSON should log a warning');

				saveAudioProcessingPrefs({
					noiseSuppressionMode: 'off',
					echoCancellationMode: 'off',
					autoGainControl: false,
					voiceIsolation: false,
					micGain: 1.0
				});
				assert.deepEqual(loadAudioProcessingPrefs(), {
					schemaVersion: 2,
					noiseSuppressionMode: 'off',
					echoCancellationMode: 'off',
					autoGainControl: false,
					voiceIsolation: false,
					micGain: 1.0
				});
			} finally {
				globalThis.window = origWindow;
				if (origStorageDesc) {
					Object.defineProperty(globalThis, 'localStorage', origStorageDesc);
				} else {
					delete globalThis.localStorage;
				}
			}

			assert.equal(requiresNeuralAudioPipeline('builtin', 'builtin'), false);
			assert.equal(requiresNeuralAudioPipeline('off', 'off'), false);
			assert.ok(describeActiveAudioModes('builtin', 'builtin').includes('Built-in NS'));

			const statuses = [];
			const mockRaw = { getAudioTracks: () => [{ id: 't-raw' }] };
			const pass = await createAudioProcessingPipeline(mockRaw, {
				noiseSuppressionMode: 'builtin',
				echoCancellationMode: 'builtin',
				onStatusChange: (s) => statuses.push(s)
			});
			assert.equal(pass.stream, mockRaw);
			assert.equal(pass.isNeural, false);
			assert.equal(statuses.at(-1)?.state, 'active');
			pass.destroy();

			console.log('  ✓ Audio processing constraints, storage persistence & pipeline verified');
		}

		// 10. Video capture prefs, track constraints, UI Fit/Crop, and Layer 2 sender parameters
		{
			// UIStore Fit/Crop defaults to 'contain', toggles to 'cover', and clears on room leave
			assert.equal(ui.getTileFitMode('cam:peer-a'), 'contain');
			ui.setTileFitMode('cam:peer-a', 'cover');
			assert.equal(ui.getTileFitMode('cam:peer-a'), 'cover');
			ui.resetForRoomLeave();
			assert.equal(ui.getTileFitMode('cam:peer-a'), 'contain');

			// Video capture prefs storage persistence & validation
			const memLocal = new Map();
			const mockStorage = {
				getItem: (k) => (memLocal.has(k) ? memLocal.get(k) : null),
				setItem: (k, v) => memLocal.set(k, String(v)),
				removeItem: (k) => memLocal.delete(k)
			};
			const origWindow = globalThis.window;
			globalThis.window = { localStorage: mockStorage };
			try {
				assert.deepEqual(loadVideoCapturePrefs(), {
					camResolution: '720p',
					camFps: 30,
					screenMaxResolution: '1080p',
					screenMaxFps: 15
				});
				saveVideoCapturePrefs({
					camResolution: '480p',
					camFps: 24,
					screenMaxResolution: '720p',
					screenMaxFps: 10
				});
				assert.deepEqual(loadVideoCapturePrefs(), {
					camResolution: '480p',
					camFps: 24,
					screenMaxResolution: '720p',
					screenMaxFps: 10
				});
				// Invalid values fall back to safe defaults
				mockStorage.setItem(
					'cotilla.video.capturePrefs',
					JSON.stringify({ camResolution: '999p', camFps: 999, screenMaxResolution: 'bad', screenMaxFps: -5 })
				);
				assert.deepEqual(loadVideoCapturePrefs(), {
					camResolution: '720p',
					camFps: 30,
					screenMaxResolution: '1080p',
					screenMaxFps: 15
				});
			} finally {
				globalThis.window = origWindow;
			}

			// Camera & screen constraint builders
			const camC = buildCameraTrackConstraints({ deviceId: 'cam-1', width: 640, height: 480, frameRate: 24 });
			assert.deepEqual(camC.width, { ideal: 640 });
			assert.deepEqual(camC.height, { ideal: 480 });
			assert.deepEqual(camC.frameRate, { ideal: 24, max: 24 });
			assert.deepEqual(camC.deviceId, { exact: 'cam-1' });

			const scrC = buildScreenTrackConstraints({ maxWidth: 1280, maxHeight: 720, frameRate: 15 });
			assert.deepEqual(scrC.width, { max: 1280 });
			assert.deepEqual(scrC.height, { max: 720 });
			assert.deepEqual(scrC.frameRate, { ideal: 15, max: 15 });

			const nativeScrC = buildScreenTrackConstraints({ frameRate: 30 });
			assert.equal(nativeScrC.width, undefined);
			assert.equal(nativeScrC.height, undefined);
			assert.deepEqual(nativeScrC.frameRate, { ideal: 30, max: 30 });

			// CotillaClient._applyVideoSenderParameters Layer 2 enforcement
			const cotillaMod = require('./static/cotilla.js');
			const CotillaClient = cotillaMod?.CotillaClient || globalThis.CotillaClient;
			assert.ok(CotillaClient, 'CotillaClient must be available');
			const client = new CotillaClient();
			let storedParams = { encodings: [{}] };
			let setCalls = 0;
			const mockSender = {
				getParameters: () => ({ encodings: storedParams.encodings.map((e) => ({ ...e })) }),
				setParameters: async (p) => {
					setCalls += 1;
					storedParams = { encodings: p.encodings.map((e) => ({ ...e })) };
				}
			};
			// 4K screen capped to 1080p @ 15fps -> scaleResolutionDownBy = 2.0, maxFramerate = 15
			const track4k = { getSettings: () => ({ width: 3840, height: 2160 }) };
			await client._applyVideoSenderParameters(mockSender, track4k, {
				maxWidth: 1920,
				maxHeight: 1080,
				maxFramerate: 15
			});
			assert.equal(setCalls, 1);
			assert.equal(storedParams.encodings[0].maxFramerate, 15);
			assert.equal(storedParams.encodings[0].scaleResolutionDownBy, 2);

			// Smaller 720p source with 1080p cap -> never upscales (scaleResolutionDownBy = 1.0)
			const track720 = { getSettings: () => ({ width: 1280, height: 720 }) };
			await client._applyVideoSenderParameters(mockSender, track720, {
				maxWidth: 1920,
				maxHeight: 1080,
				maxFramerate: 15
			});
			assert.equal(setCalls, 2);
			assert.equal(storedParams.encodings[0].scaleResolutionDownBy, 1);

			console.log('  ✓ Video capture prefs, track constraints, UI Fit/Crop & Layer 2 sender params verified');
		}

		// 11. Scroll controller, drag & drop file extraction, and ChatStore edit/delete transitions
		{
			assert.equal(isNearBottom({ scrollTop: 500, scrollHeight: 1000, clientHeight: 460 }), true);
			assert.equal(isNearBottom({ scrollTop: 400, scrollHeight: 1000, clientHeight: 460 }), false);

			assert.equal(
				decideChatScrollAction({
					sessionChanged: true,
					prevCount: 5,
					prevLastId: 'm5',
					nextCount: 5,
					nextLastId: 'm5',
					nextLastIsMine: false,
					pinnedToBottom: false
				}),
				'scroll-bottom'
			);
			// In-place edit/delete/progress (count unchanged) -> never steal scroll!
			assert.equal(
				decideChatScrollAction({
					sessionChanged: false,
					prevCount: 5,
					prevLastId: 'm5',
					nextCount: 5,
					nextLastId: 'm5',
					nextLastIsMine: false,
					pinnedToBottom: false
				}),
				'none'
			);
			// Peer message appended while scrolled up -> mark-unread
			assert.equal(
				decideChatScrollAction({
					sessionChanged: false,
					prevCount: 5,
					prevLastId: 'm5',
					nextCount: 6,
					nextLastId: 'm6',
					nextLastIsMine: false,
					pinnedToBottom: false
				}),
				'mark-unread'
			);
			// Own message appended while scrolled up -> scroll-bottom
			assert.equal(
				decideChatScrollAction({
					sessionChanged: false,
					prevCount: 5,
					prevLastId: 'm5',
					nextCount: 6,
					nextLastId: 'm6',
					nextLastIsMine: true,
					pinnedToBottom: false
				}),
				'scroll-bottom'
			);

			// Drag & drop filtering
			assert.equal(isFileDrag({ dataTransfer: { types: ['Files'] } }), true);
			assert.equal(isFileDrag({ dataTransfer: { types: ['text/plain'] } }), false);
			const fakeFile = { name: 'doc.txt', size: 12 };
			const extracted = extractDroppedFiles({
				items: [
					{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }), getAsFile: () => null },
					{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }), getAsFile: () => fakeFile }
				]
			});
			assert.equal(extracted.skippedDirectories, 1);
			assert.equal(extracted.files.length, 1);
			assert.equal(extracted.files[0], fakeFile);

			// ChatStore canonical msg_id dedup, edit, and delete tombstone
			const chat = new ChatStore();
			chat.appendChatMessage({
				id: 'canon-1',
				type: 'text',
				author: 'peer-a',
				shortAuthor: 'peer-a',
				text: 'hello',
				ts: 1000,
				mine: true,
				scopeID: 'main'
			});
			// Duplicate canonical id ignored
			chat.appendChatMessage({
				id: 'canon-1',
				type: 'text',
				author: 'peer-a',
				shortAuthor: 'peer-a',
				text: 'hello',
				ts: 1000,
				mine: true,
				scopeID: 'main'
			});
			assert.equal(chat.messages.get('main').length, 1);
			assert.equal(chat.applyMessageEdit('main', 'canon-1', 'hello edited', 2000), true);
			const edited = chat.messages.get('main')[0];
			assert.equal(edited.text, 'hello edited');
			assert.equal(edited.edited, true);
			assert.equal(edited.editedAt, 2000);

			assert.equal(chat.applyMessageDelete('main', 'canon-1'), true);
			const deleted = chat.messages.get('main')[0];
			assert.equal(deleted.deleted, true);
			assert.equal(deleted.text, '');
			assert.equal(deleted.edited, false);
			// Cannot edit a deleted message
			assert.equal(chat.applyMessageEdit('main', 'canon-1', 'resurrect', 3000), false);

			console.log('  ✓ Scroll controller, drag-drop filtering & ChatStore edit/delete verified');
		}

		// 12. DeviceSelectionPrefs, PeerVolumePrefs, mediaStream setSinkId idempotency & SpeakingHysteresis
		{
			const mem = new Map();
			const mockStorage = {
				getItem: (k) => (mem.has(k) ? mem.get(k) : null),
				setItem: (k, v) => mem.set(k, String(v)),
				removeItem: (k) => mem.delete(k)
			};
			const origWindow = globalThis.window;
			globalThis.window = { localStorage: mockStorage };
			try {
				assert.deepEqual(loadDeviceSelectionPrefs(), {
					schemaVersion: 1,
					audioInputId: '',
					audioInputLabel: '',
					audioOutputId: '',
					audioOutputLabel: '',
					videoInputId: '',
					videoInputLabel: ''
				});
				saveDeviceSelectionPrefs({
					schemaVersion: 1,
					audioInputId: 'mic-usb',
					audioInputLabel: 'USB Studio Mic',
					audioOutputId: 'default',
					audioOutputLabel: '',
					videoInputId: 'cam-usb',
					videoInputLabel: 'USB Cam'
				});
				const loadedDev = loadDeviceSelectionPrefs();
				assert.equal(loadedDev.audioInputId, 'mic-usb');
				assert.equal(loadedDev.audioInputLabel, 'USB Studio Mic');
				assert.equal(loadedDev.audioOutputId, '', '"default" must normalize to ""');
				assert.equal(loadedDev.videoInputId, 'cam-usb');

				// PeerVolumePrefs only persists master:* keys and caps LRU at 200
				const many = {};
				for (let i = 0; i < 210; i++) {
					many[`master:pub-${i}`] = { gain: 0.75, updatedAt: 1000 + i };
				}
				many['peer:ephemeral-1'] = { gain: 0.5, updatedAt: 99999 };
				savePeerVolumePrefs(many);
				const loadedVols = loadPeerVolumePrefs();
				assert.equal(Object.keys(loadedVols).length, 200, 'Peer volumes must be LRU-capped at 200');
				assert.equal(loadedVols['peer:ephemeral-1'], undefined, 'Ephemeral peer:* keys must not persist');
				assert.equal(loadedVols['master:pub-209']?.gain, 0.75, 'Most recent master key must be retained');
				assert.equal(loadedVols['master:pub-0'], undefined, 'Oldest master key must be evicted');
			} finally {
				globalThis.window = origWindow;
			}

			// mediaStream action setSinkId idempotency and reset to ""
			const sinkCalls = [];
			const fakeEl = {
				srcObject: null,
				volume: 1,
				sinkId: '',
				play: () => Promise.resolve(),
				pause: () => {},
				setSinkId: (id) => {
					sinkCalls.push(id);
					fakeEl.sinkId = id;
					return Promise.resolve();
				}
			};
			const action = mediaStream(fakeEl, { sinkId: '' });
			assert.equal(sinkCalls.length, 0, 'Mount with sinkId="" must make 0 setSinkId calls');
			action.update({ sinkId: '' });
			assert.equal(sinkCalls.length, 0, 'Update with sinkId="" must make 0 setSinkId calls');
			action.update({ sinkId: 'out-headset' });
			assert.deepEqual(sinkCalls, ['out-headset']);
			action.update({ sinkId: 'out-headset', volume: 0.8 });
			assert.deepEqual(sinkCalls, ['out-headset'], 'Repeated identical sinkId must be idempotent');
			action.update({ sinkId: '' });
			assert.deepEqual(sinkCalls, ['out-headset', ''], 'Switching back to "" must call setSinkId("")');
			action.destroy();

			// SpeakingHysteresis attack & release hold
			const h = new SpeakingHysteresis();
			assert.equal(h.update(0, 0), false);
			assert.equal(h.update(10, 100), false, 'Single moderate sample does not trigger immediately');
			assert.equal(h.update(10, 220), true, 'Sustained >=120ms triggers speaking');
			assert.equal(h.update(2, 500), true, 'Short pause (<650ms) holds speaking');
			assert.equal(h.update(2, 1200), false, 'Silence >=650ms releases speaking');

			console.log('  ✓ DeviceSelectionPrefs, PeerVolumePrefs, mediaStream setSinkId & SpeakingHysteresis verified');
		}

		console.log('\n>>> ALL UTILS AND PLATFORM TESTS PASSED! <<<\n');
	} finally {
		await server.close();
	}
}

main().catch((err) => {
	console.error('Test execution failed:', err);
	process.exit(1);
});
