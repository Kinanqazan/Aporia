async function imageAsPng(src: string): Promise<Blob> {
	const image = new Image();
	image.crossOrigin = 'anonymous';
	image.src = src;
	await image.decode();

	const canvas = document.createElement('canvas');
	canvas.width = image.naturalWidth;
	canvas.height = image.naturalHeight;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('Image rendering is unavailable');
	context.drawImage(image, 0, 0);

	return new Promise((resolve, reject) => {
		canvas.toBlob((blob) => {
			if (blob) resolve(blob);
			else reject(new Error('Could not encode the image'));
		}, 'image/png');
	});
}

export async function writeImageToClipboard(src: string, html?: string): Promise<void> {
	// Start the write within the copy gesture, before decoding the image.
	const data: Record<string, Promise<Blob> | Blob> = { 'image/png': imageAsPng(src) };
	if (html) data['text/html'] = new Blob([html], { type: 'text/html' });
	await navigator.clipboard.write([new ClipboardItem(data)]);
}
