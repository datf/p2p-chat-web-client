export const AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 48;

export interface ScrollMetrics {
	scrollTop: number;
	scrollHeight: number;
	clientHeight: number;
}

/** Returns true when the scroll container is at or within thresholdPx of the bottom. */
export function isNearBottom(
	metrics: ScrollMetrics,
	thresholdPx = AUTO_SCROLL_BOTTOM_THRESHOLD_PX
): boolean {
	return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= thresholdPx;
}

export interface ScrollDecisionInput {
	sessionChanged: boolean;
	prevCount: number;
	prevLastId: string | null;
	nextCount: number;
	nextLastId: string | null;
	nextLastIsMine: boolean;
	pinnedToBottom: boolean;
}

export type ScrollAction = 'scroll-bottom' | 'mark-unread' | 'none';

/**
 * Pure decision function governing chat auto-scroll:
 * - Session switch -> always scroll to bottom.
 * - New item appended at tail -> scroll if own message or pinned to bottom; else show unread pill.
 * - In-place mutation (edit, delete, attachment progress) -> never disturb scroll position.
 */
export function decideChatScrollAction(input: ScrollDecisionInput): ScrollAction {
	if (input.sessionChanged) {
		return 'scroll-bottom';
	}
	const appended =
		input.nextCount > input.prevCount &&
		input.nextLastId !== null &&
		input.nextLastId !== input.prevLastId;
	if (!appended) {
		return 'none';
	}
	if (input.nextLastIsMine || input.pinnedToBottom) {
		return 'scroll-bottom';
	}
	return 'mark-unread';
}
