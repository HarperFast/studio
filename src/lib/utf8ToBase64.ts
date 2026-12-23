/** `btoa` for any text: alone, it throws on anything outside Latin-1, such as a password with an emoji. */
export function utf8ToBase64(value: string): string {
	let binary = '';
	for (const byte of new TextEncoder().encode(value)) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary);
}
