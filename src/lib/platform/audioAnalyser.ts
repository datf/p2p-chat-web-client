export interface RmsMeterHandle {
	stop: () => void;
}

export interface SpeakingHysteresisOptions {
	attackThreshold?: number;
	instantAttackThreshold?: number;
	attackHoldMs?: number;
	releaseThreshold?: number;
	releaseHoldMs?: number;
}

/**
 * Pure voice-activity hysteresis filter so speaking indicators stay steady
 * through normal speech pauses and ignore 1-frame transient clicks.
 */
export class SpeakingHysteresis {
	private speaking = false;
	private aboveSinceMs: number | null = null;
	private belowSinceMs: number | null = null;
	private readonly attackThreshold: number;
	private readonly instantAttackThreshold: number;
	private readonly attackHoldMs: number;
	private readonly releaseThreshold: number;
	private readonly releaseHoldMs: number;

	constructor(opts: SpeakingHysteresisOptions = {}) {
		this.attackThreshold = opts.attackThreshold ?? 8;
		this.instantAttackThreshold = opts.instantAttackThreshold ?? 14;
		this.attackHoldMs = opts.attackHoldMs ?? 120;
		this.releaseThreshold = opts.releaseThreshold ?? 4;
		this.releaseHoldMs = opts.releaseHoldMs ?? 650;
	}

	update(level: number, nowMs: number = Date.now()): boolean {
		if (!this.speaking) {
			this.belowSinceMs = null;
			if (level >= this.instantAttackThreshold) {
				this.speaking = true;
				this.aboveSinceMs = null;
			} else if (level >= this.attackThreshold) {
				if (this.aboveSinceMs === null) {
					this.aboveSinceMs = nowMs;
				} else if (nowMs - this.aboveSinceMs >= this.attackHoldMs) {
					this.speaking = true;
					this.aboveSinceMs = null;
				}
			} else {
				this.aboveSinceMs = null;
			}
			return this.speaking;
		}

		// Currently speaking: stay speaking until level < releaseThreshold for >= releaseHoldMs
		this.aboveSinceMs = null;
		if (level < this.releaseThreshold) {
			if (this.belowSinceMs === null) {
				this.belowSinceMs = nowMs;
			} else if (nowMs - this.belowSinceMs >= this.releaseHoldMs) {
				this.speaking = false;
				this.belowSinceMs = null;
			}
		} else {
			this.belowSinceMs = null;
		}
		return this.speaking;
	}

	reset(): void {
		this.speaking = false;
		this.aboveSinceMs = null;
		this.belowSinceMs = null;
	}

	get isSpeaking(): boolean {
		return this.speaking;
	}
}

let sharedMeterCtx: AudioContext | null = null;
let sharedMeterRefCount = 0;

export function createRmsAudioMeter(
	stream: MediaStream,
	onSample: (level: number) => void,
	intervalMs = 120
): RmsMeterHandle {
	if (typeof window === 'undefined') {
		return { stop: () => {} };
	}

	const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
	if (!AudioContextClass) {
		return { stop: () => {} };
	}

	let audioCtx: AudioContext | null = null;
	let source: MediaStreamAudioSourceNode | null = null;
	let analyser: AnalyserNode | null = null;
	let timer: ReturnType<typeof setInterval> | null = null;
	let stopped = false;

	try {
		if (!sharedMeterCtx || sharedMeterCtx.state === 'closed') {
			sharedMeterCtx = new AudioContextClass();
			sharedMeterRefCount = 0;
		}
		audioCtx = sharedMeterCtx;
		sharedMeterRefCount++;
		if (audioCtx.state === 'suspended') {
			audioCtx.resume().catch(() => {});
		}
		analyser = audioCtx.createAnalyser();
		analyser.fftSize = 256;
		source = audioCtx.createMediaStreamSource(stream);
		source.connect(analyser);

		const bufferLength = analyser.frequencyBinCount;
		const data = new Uint8Array(bufferLength);

		timer = setInterval(() => {
			if (stopped || !analyser) return;
			try {
				analyser.getByteTimeDomainData(data);
				let sum = 0;
				for (let i = 0; i < bufferLength; i++) {
					const norm = (data[i] - 128) / 128;
					sum += norm * norm;
				}
				const rms = Math.sqrt(sum / bufferLength);
				const level = Math.min(100, Math.round(rms * 350));
				onSample(level);
			} catch (err) {
				console.warn('RMS metering sampling error', err);
			}
		}, intervalMs);
	} catch (e) {
		console.warn('Failed to initialize AudioContext analyser', e);
	}

	return {
		stop: () => {
			if (stopped) return;
			stopped = true;
			if (timer !== null) {
				clearInterval(timer);
				timer = null;
			}
			if (source) {
				try {
					source.disconnect();
				} catch {}
				source = null;
			}
			if (analyser) {
				try {
					analyser.disconnect();
				} catch {}
				analyser = null;
			}
			if (audioCtx) {
				sharedMeterRefCount = Math.max(0, sharedMeterRefCount - 1);
				if (sharedMeterRefCount === 0 && sharedMeterCtx === audioCtx) {
					if (audioCtx.state !== 'closed') {
						audioCtx.close().catch(() => {});
					}
					sharedMeterCtx = null;
				}
				audioCtx = null;
			}
		}
	};
}
