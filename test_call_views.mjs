import assert from 'node:assert/strict';
import {
	buildCallViews,
	sortCallViews,
	computeStageLayout,
	createEmptyConversationLayoutState,
	resolveCallLayoutPolicy,
	handleTileClick,
	DominantSpeakerTracker
} from './src/lib/callViews.ts';

console.log('Testing callViews.ts...');

// 1. Single person test -> 1x1 full pane
{
	const participants = [
		{
			peerAddr: 'alice123',
			shortAddr: 'Alice',
			isLocal: true,
			hasAudio: true,
			hasVideo: true,
			isSpeaking: false,
			videoKind: 'cam'
		}
	];
	const views = buildCallViews(participants);
	assert.equal(views.length, 1);
	const sorted = sortCallViews(views);
	const layout = computeStageLayout(sorted, null);
	assert.equal(layout.isSinglePane, true);
	assert.equal(layout.stageView.id, 'cam:alice123');
	assert.equal(layout.carouselViews.length, 0);
	console.log('  ✓ 1 person -> 1x1 single pane verified');
}

// 2. Two people (1:1) -> Presenter default with remote cam on stage, remote screen overrides, local pin overrides
{
	const participants = [
		{
			peerAddr: 'alice123',
			shortAddr: 'Alice',
			isLocal: true,
			hasAudio: true,
			hasVideo: true,
			isSpeaking: true,
			videoKind: 'cam'
		},
		{
			peerAddr: 'bob456',
			shortAddr: 'Bob',
			isLocal: false,
			hasAudio: true,
			hasVideo: true,
			isSpeaking: false,
			videoKind: 'cam'
		}
	];
	const sorted = sortCallViews(buildCallViews(participants));
	let conv = createEmptyConversationLayoutState();
	let resolved = resolveCallLayoutPolicy({
		sortedViews: sorted,
		participantCount: participants.length,
		callIsDM: true,
		convState: conv
	});
	assert.equal(resolved.effectiveMode, 'stage', '1:1 defaults to Presenter');
	assert.equal(resolved.stageView.id, 'cam:bob456', 'Remote peer Bob should be stage view in 1:1 call');
	assert.deepEqual(resolved.carouselViews.map((v) => v.id), ['cam:alice123']);

	// Remote Bob starts screen share -> stage becomes screen:bob456, carousel has cam:alice123 & cam:bob456
	const withScreen = [
		participants[0],
		{ ...participants[1], isScreen: true, screenStartedAt: 1000, screenStream: { id: 'bob-scr' } }
	];
	const sortedScreen = sortCallViews(buildCallViews(withScreen));
	resolved = resolveCallLayoutPolicy({
		sortedViews: sortedScreen,
		participantCount: withScreen.length,
		callIsDM: true,
		convState: resolved.nextConvState
	});
	assert.equal(resolved.effectiveMode, 'stage');
	assert.equal(resolved.stageView.id, 'screen:bob456', '1:1 remote screen share should take main stage');
	assert.deepEqual(resolved.carouselViews.map((v) => v.id), ['cam:alice123', 'cam:bob456']);

	// Remote stops screen share -> returns to cam:bob456
	resolved = resolveCallLayoutPolicy({
		sortedViews: sorted,
		participantCount: participants.length,
		callIsDM: true,
		convState: resolved.nextConvState
	});
	assert.equal(resolved.effectiveMode, 'stage');
	assert.equal(resolved.stageView.id, 'cam:bob456');

	// Local user clicks own tile in carousel -> pins cam:alice123 on stage
	const pinnedSelf = handleTileClick(
		resolved.nextConvState,
		'cam:alice123',
		resolved.effectiveMode,
		resolved.stageView.id,
		sorted.length
	);
	resolved = resolveCallLayoutPolicy({
		sortedViews: sorted,
		participantCount: participants.length,
		callIsDM: true,
		convState: pinnedSelf
	});
	assert.equal(resolved.stageView.id, 'cam:alice123');
	assert.equal(resolved.pinnedViewId, 'cam:alice123');
	assert.deepEqual(resolved.carouselViews.map((v) => v.id), ['cam:bob456']);

	console.log('  ✓ 1:1 defaults (remote cam, remote screen, local pin) verified');
}

// 3. Deterministic ID ASC + Adjacent Screen Invariant + Speaking/Rename Invariance (4 peers)
{
	const makeParticipants = (speakingFlags, danName = 'Dan') => [
		{
			peerAddr: 'addr_dan',
			shortAddr: danName,
			displayName: danName,
			isLocal: false,
			hasAudio: true,
			hasVideo: false,
			isSpeaking: speakingFlags.dan
		},
		{
			peerAddr: 'addr_alice',
			shortAddr: 'Alice',
			displayName: 'Alice',
			isLocal: true,
			hasAudio: true,
			hasVideo: false,
			isSpeaking: speakingFlags.alice
		},
		{
			peerAddr: 'addr_charlie',
			shortAddr: 'Charlie',
			displayName: 'Charlie',
			isLocal: false,
			hasAudio: true,
			hasVideo: false,
			isScreen: true,
			isSpeaking: speakingFlags.charlie,
			screenStartedAt: 1000,
			screenStream: { id: 'charlie-screen' }
		},
		{
			peerAddr: 'addr_bob',
			shortAddr: 'Bob',
			displayName: 'Bob',
			isLocal: false,
			hasAudio: true,
			hasVideo: true,
			isScreen: true,
			isSpeaking: speakingFlags.bob,
			screenStartedAt: 2000,
			camStream: { id: 'bob-cam' },
			screenStream: { id: 'bob-screen' }
		}
	];

	const expectedOrder = [
		'cam:addr_alice',
		'cam:addr_bob',
		'screen:addr_bob',
		'cam:addr_charlie',
		'screen:addr_charlie',
		'cam:addr_dan'
	];

	const baseSorted = sortCallViews(buildCallViews(makeParticipants({ alice: false, bob: false, charlie: true, dan: false })));
	assert.deepEqual(baseSorted.map((v) => v.id), expectedOrder);

	// Dual cam + screen stream preservation
	assert.equal(baseSorted.find((v) => v.id === 'cam:addr_bob').stream.id, 'bob-cam');
	assert.equal(baseSorted.find((v) => v.id === 'screen:addr_bob').stream.id, 'bob-screen');
	assert.equal(baseSorted.find((v) => v.id === 'cam:addr_charlie').stream, undefined);
	assert.equal(baseSorted.find((v) => v.id === 'screen:addr_charlie').stream.id, 'charlie-screen');

	// Speaking invariance across permutations
	for (const flags of [
		{ alice: false, bob: false, charlie: false, dan: true },
		{ alice: true, bob: true, charlie: false, dan: false },
		{ alice: false, bob: false, charlie: false, dan: false }
	]) {
		const permSorted = sortCallViews(buildCallViews(makeParticipants(flags)));
		assert.deepEqual(permSorted.map((v) => v.id), expectedOrder, 'Speaking must NEVER reorder tiles');
	}

	// Rename invariance (Dan -> Aaron must NOT move tile)
	const renamedSorted = sortCallViews(buildCallViews(makeParticipants({ alice: false, bob: false, charlie: false, dan: false }, 'Aaron')));
	assert.deepEqual(renamedSorted.map((v) => v.id), expectedOrder, 'Display name rename must NEVER reorder tiles');

	console.log('  ✓ 4-peer deterministic ID ASC + adjacent screen + speaking/rename invariance verified');
}

// 4. Multi-person (3+ peers) Grid Default, Screen-Share Auto-Presenter, User Grid Override & Click-Toggle
{
	const base3 = [
		{ peerAddr: 'alice', shortAddr: 'Alice', isLocal: true, hasAudio: true, hasVideo: false, isSpeaking: false },
		{ peerAddr: 'bob', shortAddr: 'Bob', isLocal: false, hasAudio: true, hasVideo: false, isSpeaking: false },
		{ peerAddr: 'charlie', shortAddr: 'Charlie', isLocal: false, hasAudio: true, hasVideo: false, isSpeaking: false }
	];
	const views3 = sortCallViews(buildCallViews(base3));

	// 3 peers default to Grid ('split')
	let resolved = resolveCallLayoutPolicy({
		sortedViews: views3,
		participantCount: 3,
		callIsDM: false,
		convState: createEmptyConversationLayoutState()
	});
	assert.equal(resolved.effectiveMode, 'split', '3+ peers default to Grid View');

	// Click Bob in Grid -> Presenter focused on cam:bob, zero duplicate in carousel
	let conv = handleTileClick(resolved.nextConvState, 'cam:bob', resolved.effectiveMode, resolved.stageView.id, views3.length);
	resolved = resolveCallLayoutPolicy({
		sortedViews: views3,
		participantCount: 3,
		callIsDM: false,
		convState: conv
	});
	assert.equal(resolved.effectiveMode, 'stage');
	assert.equal(resolved.stageView.id, 'cam:bob');
	assert.equal(resolved.pinnedViewId, 'cam:bob');
	assert.deepEqual(resolved.carouselViews.map((v) => v.id), ['cam:alice', 'cam:charlie']);

	// Click Charlie in carousel -> stays Presenter, switches to cam:charlie
	conv = handleTileClick(resolved.nextConvState, 'cam:charlie', resolved.effectiveMode, resolved.stageView.id, views3.length);
	resolved = resolveCallLayoutPolicy({
		sortedViews: views3,
		participantCount: 3,
		callIsDM: false,
		convState: conv
	});
	assert.equal(resolved.effectiveMode, 'stage');
	assert.equal(resolved.stageView.id, 'cam:charlie');

	// Click main stage tile cam:charlie -> returns to Grid View & clears pin
	conv = handleTileClick(resolved.nextConvState, 'cam:charlie', resolved.effectiveMode, resolved.stageView.id, views3.length);
	resolved = resolveCallLayoutPolicy({
		sortedViews: views3,
		participantCount: 3,
		callIsDM: false,
		convState: conv
	});
	assert.equal(resolved.effectiveMode, 'split');
	assert.equal(resolved.pinnedViewId, null);

	// Bob starts screen share -> auto-switches to Presenter with screen:bob
	const withBobScreen = [
		base3[0],
		{ ...base3[1], isScreen: true, screenStartedAt: 1000, screenStream: { id: 'bob-scr' } },
		base3[2]
	];
	const viewsBobScreen = sortCallViews(buildCallViews(withBobScreen));
	resolved = resolveCallLayoutPolicy({
		sortedViews: viewsBobScreen,
		participantCount: 3,
		callIsDM: false,
		convState: resolved.nextConvState
	});
	assert.equal(resolved.effectiveMode, 'stage', 'New screen share auto-switches to Presenter');
	assert.equal(resolved.stageView.id, 'screen:bob');

	// User clicks stage to return to Grid while Bob's screen share continues -> stays in Grid!
	conv = handleTileClick(resolved.nextConvState, 'screen:bob', resolved.effectiveMode, resolved.stageView.id, viewsBobScreen.length);
	resolved = resolveCallLayoutPolicy({
		sortedViews: viewsBobScreen,
		participantCount: 3,
		callIsDM: false,
		convState: conv
	});
	assert.equal(resolved.effectiveMode, 'split', 'User override back to Grid respected during ongoing screen share');

	// Subsequent re-evaluation while Bob's screen share continues still stays Grid
	resolved = resolveCallLayoutPolicy({
		sortedViews: viewsBobScreen,
		participantCount: 3,
		callIsDM: false,
		convState: resolved.nextConvState
	});
	assert.equal(resolved.effectiveMode, 'split');

	// Bob stops screen share -> Charlie starts new screen share -> auto-switches to Presenter on screen:charlie
	resolved = resolveCallLayoutPolicy({
		sortedViews: views3,
		participantCount: 3,
		callIsDM: false,
		convState: resolved.nextConvState
	});
	assert.equal(resolved.effectiveMode, 'split');

	const withCharlieScreen = [
		base3[0],
		base3[1],
		{ ...base3[2], isScreen: true, screenStartedAt: 2000, screenStream: { id: 'charlie-scr' } }
	];
	resolved = resolveCallLayoutPolicy({
		sortedViews: sortCallViews(buildCallViews(withCharlieScreen)),
		participantCount: 3,
		callIsDM: false,
		convState: resolved.nextConvState
	});
	assert.equal(resolved.effectiveMode, 'stage');
	assert.equal(resolved.stageView.id, 'screen:charlie');

	// Charlie stops screen share -> returns to Grid automatically
	resolved = resolveCallLayoutPolicy({
		sortedViews: views3,
		participantCount: 3,
		callIsDM: false,
		convState: resolved.nextConvState
	});
	assert.equal(resolved.effectiveMode, 'split');

	console.log('  ✓ Multi-person Grid default, screen-share auto-Presenter, user override & click-toggle verified');
}

// 5. DominantSpeakerTracker dwell timing (1.5s promote / 3.0s hold)
{
	const tracker = new DominantSpeakerTracker(1500, 3000);
	const viewsBobSpeaking = [
		{ id: 'cam:alice', peerAddr: 'alice', title: 'You', kind: 'participant', isLocal: true, isSpeaking: true },
		{ id: 'cam:bob', peerAddr: 'bob', title: 'Bob', kind: 'participant', isLocal: false, isSpeaking: true },
		{ id: 'cam:charlie', peerAddr: 'charlie', title: 'Charlie', kind: 'participant', isLocal: false, isSpeaking: false }
	];
	assert.equal(tracker.update(viewsBobSpeaking, 1000), null, 'Does not promote immediately at t=1000');
	assert.equal(tracker.update(viewsBobSpeaking, 2000), null, 'Does not promote before 1500ms');
	assert.equal(tracker.update(viewsBobSpeaking, 2600), 'cam:bob', 'Promotes Bob after >= 1500ms continuous speech');

	// Charlie speaks immediately at t=3000 -> held on Bob during 3000ms dwell
	const viewsCharlieSpeaking = [
		viewsBobSpeaking[0],
		{ ...viewsBobSpeaking[1], isSpeaking: false },
		{ ...viewsBobSpeaking[2], isSpeaking: true }
	];
	assert.equal(tracker.update(viewsCharlieSpeaking, 4000), 'cam:bob', 'Holds Bob during 3000ms dwell');
	assert.equal(tracker.update(viewsCharlieSpeaking, 5700), 'cam:bob', 'Starts Charlie candidate after dwell');
	assert.equal(tracker.update(viewsCharlieSpeaking, 7300), 'cam:charlie', 'Promotes Charlie after dwell + 1500ms');
	console.log('  ✓ DominantSpeakerTracker dwell timing verified');
}

console.log('All callViews tests passed successfully!');
