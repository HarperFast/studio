/**
 * @vitest-environment jsdom
 */
import { Form } from '@/components/ui/form/Form';
import { UpsertClusterSchema } from '@/features/clusters/upsert/upsertClusterSchema';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ClusterHostName } from './ClusterHostName';
import { ClusterName } from './ClusterName';

function ClusterNameField() {
	const form = useForm<z.infer<typeof UpsertClusterSchema>>({ defaultValues: { clusterName: '' } });
	return (
		<Form {...form}>
			<ClusterName className="" form={form} />
		</Form>
	);
}

afterEach(cleanup);

describe('ClusterName', () => {
	it('stops the cluster name at the 255 characters the form accepts, and says so there', () => {
		render(<ClusterNameField />);
		const name = screen.getByLabelText('Cluster Name') as HTMLInputElement;
		expect(name.maxLength).toBe(255);

		fireEvent.change(name, { target: { value: 'c'.repeat(255) } });
		expect(screen.getByText('Maximum 255 characters reached.')).toBeTruthy();
	});
});

describe('ClusterHostName', () => {
	it('says a new cluster is given its host name when it is created, and offers nothing to type', () => {
		const { container } = render(<ClusterHostName creating hostName={undefined} />);
		expect(screen.getByText('Assigned when the cluster is created.')).toBeTruthy();
		expect(container.querySelector('input')).toBeNull();
	});

	it.each([
		['the organization-subdomain shape', 'prod.acme.harperfabric.com'],
		['a single generated label', 'brave-otter.harperfabric.com'],
	])('shows an existing cluster’s host name as central manager has it, in %s', (_, hostName) => {
		render(<ClusterHostName creating={false} hostName={hostName} />);
		expect(screen.getByRole('region', { name: 'Host Name' }).textContent).toBe(hostName);
	});

	it('shows nothing for an existing cluster without a host name', () => {
		const { container } = render(<ClusterHostName creating={false} hostName={undefined} />);
		expect(container.innerHTML).toBe('');
	});
});
