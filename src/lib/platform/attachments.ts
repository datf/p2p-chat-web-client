export interface MediaStreamActionOptions {
	stream?: MediaStream | null;
	sinkId?: string | null;
	volume?: number;
}

export function mediaStream(
	node: HTMLMediaElement,
	options: MediaStreamActionOptions = {}
) {
	let appliedSinkId: string = typeof (node as any).sinkId === 'string' ? (node as any).sinkId : '';

	function apply(opts: MediaStreamActionOptions) {
		const targetStream = opts.stream || null;
		if (node.srcObject !== targetStream) {
			node.srcObject = targetStream;
			if (targetStream) {
				node.play().catch(() => {});
			}
		}

		if (typeof opts.volume === 'number' && !Number.isNaN(opts.volume)) {
			try {
				node.volume = Math.max(0, Math.min(1, opts.volume));
			} catch {}
		}

		if (opts.sinkId !== undefined && typeof (node as any).setSinkId === 'function') {
			const desiredSinkId = opts.sinkId ?? '';
			const currentSinkId =
				typeof (node as any).sinkId === 'string' ? (node as any).sinkId : appliedSinkId;
			if (desiredSinkId !== currentSinkId && desiredSinkId !== appliedSinkId) {
				appliedSinkId = desiredSinkId;
				(node as any).setSinkId(desiredSinkId).catch((err: unknown) => {
					appliedSinkId = typeof (node as any).sinkId === 'string' ? (node as any).sinkId : '';
					console.warn('Failed to set sinkId on media element', err);
				});
			}
		}
	}

	apply(options);

	return {
		update(nextOpts: MediaStreamActionOptions) {
			apply(nextOpts);
		},
		destroy() {
			try {
				node.pause();
				node.srcObject = null;
			} catch {}
		}
	};
}
