import type { Activity, ActivityEvent } from '@/lib/activity/activityStore';
import { announcementFor } from '@/lib/activity/activityText';
import { expect, it } from 'vitest';

const activity: Activity = {
	id: 'a',
	title: 'Restarting Production',
	state: 'running',
	startedAt: 1,
	page: '/org/clu',
};

it.each<[string, Exclude<ActivityEvent, { type: 'cleared' }>, string, boolean]>([
	['a start', { type: 'started', activity }, 'Restarting Production: In progress.', false],
	[
		'a step',
		{ type: 'progressed', activity: { ...activity, detail: 'Restarting instance 2 of 3.' } },
		'Restarting Production: Restarting instance 2 of 3.',
		false,
	],
	[
		'a Cancel that is not done yet',
		{ type: 'cancelRequested', activity: { ...activity, cancel: 'requested', detail: 'Restarting instance 2 of 3.' } },
		'Restarting Production: Cancelling.',
		false,
	],
	[
		'a success',
		{ type: 'ended', activity: { ...activity, state: 'succeeded', detail: '3 instances restarted.' } },
		'Restarting Production: Done. 3 instances restarted.',
		false,
	],
	[
		'a failure',
		{ type: 'ended', activity: { ...activity, state: 'failed', serverMessage: 'Not allowed' } },
		'Restarting Production: Failed. Not allowed.',
		true,
	],
	[
		'an unknown outcome',
		{ type: 'ended', activity: { ...activity, state: 'unknown', label: 'Not back yet', detail: 'Check its status.' } },
		'Restarting Production: Not back yet. Check its status.',
		true,
	],
])('says %s', (_, event, text, urgent) => {
	expect(announcementFor(event)).toEqual({ text, urgent });
});

it('reads out only the beginning of a long server message', () => {
	const { text } = announcementFor({
		type: 'ended',
		activity: { ...activity, state: 'failed', serverMessage: 'at frame\n'.repeat(500) },
	});
	expect(text.length).toBeLessThan(400);
});
