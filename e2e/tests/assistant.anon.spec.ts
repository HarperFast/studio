import { expect, test } from '@playwright/test';
import { applicationsOnDisk, treeRow } from './mockApplications';
import { account, currentUser } from './mockCentralManager';
import { clusterPath, connectToCluster, mockSignedInStudio, organization } from './mockStudio';
import { chunkLoads } from './monaco';

/** One turn of the assistant, as central manager streams it: what it says, and the file it asks to write. */
function turn(text: string, write?: { toolCallId: string; input: object }) {
	const tool = { toolCallId: write?.toolCallId, toolName: 'setComponentFile' };
	const parts: object[] = [
		{ type: 'start', messageId: 'answer' },
		{ type: 'start-step' },
		{ type: 'text-start', id: '0' },
		{ type: 'text-delta', id: '0', delta: text },
		{ type: 'text-end', id: '0' },
		...(write
			? [{ type: 'tool-input-start', ...tool }, { type: 'tool-input-available', ...tool, input: write.input }]
			: []),
		{ type: 'finish-step' },
		{ type: 'finish', finishReason: write ? 'tool-calls' : 'stop' },
	];
	return `${parts.map(part => `data: ${JSON.stringify(part)}\n\n`).join('')}data: [DONE]\n\n`;
}

test.beforeEach(({ page }) => mockSignedInStudio(page));

test('the assistant writes a file only once it is approved, and is told when it is denied', async ({ page }) => {
	const operations = await connectToCluster(
		page,
		applicationsOnDisk({ 'shop/resources.js': 'export const version = 1;\n' }).answers,
	);
	const writes = () => operations.filter(({ operation }) => operation === 'set_component_file');
	const turns = [
		turn('I will add greeting.js.', {
			toolCallId: 'call-1',
			input: { path: 'shop/greeting.js', payload: "export const greeting = 'hi';\n", encoding: 'utf8' },
		}),
		turn('I will only write it down.', {
			toolCallId: 'call-2',
			input: { path: 'shop/notes.md', payload: '# Greetings\n', encoding: 'utf8' },
		}),
		turn('It is written down.'),
	];
	const sent: { messages: { parts: object[] }[] }[] = [];
	const toldAfter = (index: number) => sent[index].messages.at(-1)!.parts.at(-1);
	// Only an organization's admin gets the assistant.
	await page.route('**/User/current', route => route.fulfill(currentUser(account)));
	// Left to the fixture's 404, this would put an error toast over the assistant.
	await page.route(`**/Chat/Usage/${organization.id}`, route =>
		route.fulfill({
			json: { orgId: organization.id, yearMonth: '2026-12', usageUSD: 5, monthlyLimitUSD: 25, usageBarPercent: 20 },
		}));
	await page.route('**/Chat/Messages/', async route => {
		if (route.request().method() === 'GET') {
			return route.fulfill({ json: [] });
		}
		sent.push(route.request().postDataJSON());
		await route.fulfill({ contentType: 'text/event-stream', body: turns[sent.length - 1] });
	});
	// The bubble that opens the assistant has no name to find it by, so it starts out open, as after a reload.
	await page.addInitScript(() => sessionStorage.setItem('ApplicationChatOpen', 'true'));

	await page.goto(`${clusterPath}/apps?open=shop/resources.js`);
	const message = page.getByPlaceholder('Type a message...');
	await message.fill('Add a greeting', chunkLoads);
	await message.press('Enter');
	await expect(page.getByText('Awaiting Approval...')).toBeVisible();
	await expect(page.getByText('shop/greeting.js')).toBeVisible();
	expect(sent[0]).toMatchObject({
		orgId: organization.id,
		messages: [{ role: 'user', parts: [{ type: 'text', text: 'Add a greeting' }] }],
	});
	await page.getByRole('button', { name: 'Deny' }).click();

	await expect(page.getByText('shop/notes.md')).toBeVisible();
	expect(toldAfter(1)).toMatchObject({ toolCallId: 'call-1', output: { error: 'User denied the tool execution.' } });
	expect(writes()).toEqual([]);
	await page.getByRole('button', { name: 'Approve', exact: true }).click();

	await expect(page.getByText('It is written down.')).toBeVisible();
	expect(toldAfter(2)).toMatchObject({ toolCallId: 'call-2', output: { success: true } });
	expect(writes()).toEqual([{
		operation: 'set_component_file',
		project: 'shop',
		file: 'notes.md',
		payload: '# Greetings\n',
		encoding: 'utf8',
		replicated: true,
	}]);
	await expect(treeRow(page, 'notes.md')).toBeVisible();
});
