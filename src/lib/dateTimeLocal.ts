/** `date` in local time as an `<input type="datetime-local">` holds it, to the second. */
export function toDateTimeLocalValue(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${
		pad(date.getMinutes())
	}:${pad(date.getSeconds())}`;
}
