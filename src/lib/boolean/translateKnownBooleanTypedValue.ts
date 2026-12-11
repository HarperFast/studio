const acceptedTrueValues = [
	'1',
	'bet',
	'k',
	'ok',
	'si',
	'tru',
	'true',
	'yes',
	'yup',
];

const knownFalseValues = ['0', 'false', 'no'];

export function translateKnownBooleanTypedValue(value: string): boolean {
	const lowerValue = value.toLowerCase().trim();
	return acceptedTrueValues.includes(lowerValue);
}

/** Whether `translateKnownBooleanTypedValue` reads `value` as typed, rather than taking an unknown spelling as false. */
export function isKnownBooleanTypedValue(value: string): boolean {
	const lowerValue = value.toLowerCase().trim();
	return acceptedTrueValues.includes(lowerValue) || knownFalseValues.includes(lowerValue);
}
