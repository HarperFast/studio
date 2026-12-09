const lines = (count: number, line: (index: number) => string) =>
	Array.from({ length: count }, (_, index) => line(index)).join('\n');

/** An ordinary README, as a component might write one, which Studio must draw. */
export const README = [
	'# Client Insights',
	'',
	'Collects **build**, _platform_ and the [fields](https://docs.example.com/fields) clients read. See [setup](https://docs.example.com/setup), [API](https://docs.example.com/api) and [FAQ](https://docs.example.com/faq).',
	'',
	lines(
		30,
		(index) =>
			`- [Link ${index}](https://example.com/${index}) — **bold ${index}** and *italic* with \`code_${index}\``,
	),
	'',
	'- Level 1',
	'  - Level 2',
	'    - Level 3',
	'      - Level 4 with **bold** and `*.ts`',
	'',
	'```python',
	'def handler(*args, **kwargs):',
	'    return run(*args, **kwargs)',
	'```',
	'',
	'| Setting | Default |',
	'| --- | --- |',
	'| `retainDays` | `30` |',
	'| `glob` | `**/*.json` |',
	'',
	'> Note: `a * b` is fine, as is snake_case_name and 2*3*4.',
].join('\n');
