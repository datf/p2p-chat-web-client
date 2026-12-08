export interface ExtractedDropFiles {
	files: File[];
	skippedDirectories: number;
}

/** Returns true when the DragEvent carries OS files rather than selected text. */
export function isFileDrag(e: DragEvent | { dataTransfer?: { types?: Iterable<string> | ArrayLike<string> } | null }): boolean {
	const types = e?.dataTransfer?.types;
	if (!types) return false;
	return Array.from(types).includes('Files');
}

/** Extracts regular File entries from a DataTransfer while counting and skipping directories. */
export function extractDroppedFiles(dt: DataTransfer | null | undefined): ExtractedDropFiles {
	if (!dt) return { files: [], skippedDirectories: 0 };
	const files: File[] = [];
	let skippedDirectories = 0;

	if (dt.items && dt.items.length > 0) {
		for (const item of Array.from(dt.items)) {
			if (item.kind !== 'file') continue;
			const entry = (item as any).webkitGetAsEntry?.();
			if (entry?.isDirectory) {
				skippedDirectories++;
				continue;
			}
			const f = item.getAsFile();
			if (f) files.push(f);
		}
	} else if (dt.files && dt.files.length > 0) {
		for (const f of Array.from(dt.files)) {
			files.push(f);
		}
	}
	return { files, skippedDirectories };
}
