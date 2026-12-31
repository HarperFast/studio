import React, { useState } from 'react';
import { Card, CardBody, Col, Row } from 'reactstrap';
import { useStoreState } from 'pullstate';
import { useParams } from 'react-router-dom';
import { ErrorBoundary } from 'react-error-boundary';
import useAsyncEffect from 'use-async-effect';

import instanceState from '../../../functions/state/instanceState';
import appState from '../../../functions/state/appState';

import Remove from './Remove';
import Restart from './Restart';
import Details from './Details';
import Loader from '../../shared/Loader';
import ContactSupport from '../../shared/ContactSupport';
import ErrorFallback from '../../shared/ErrorFallback';
import addError from '../../../functions/api/lms/addError';
import InstanceConfig from './InstanceConfig';
import getConfiguration from '../../../functions/api/instance/getConfiguration';
import ConfigLoader from './ConfigLoader';

function ConfigIndex() {
	const { customer_id, compute_stack_id } = useParams();
	const theme = useStoreState(appState, (s) => s.theme);
	const instanceAuth = useStoreState(instanceState, (s) => s.auth, [compute_stack_id]);
	const url = useStoreState(instanceState, (s) => s.url, [compute_stack_id]);
	const is_local = useStoreState(instanceState, (s) => s.is_local, [compute_stack_id]);
	const clusterEngine = useStoreState(
		instanceState,
		(s) => (parseFloat(s.registration?.version) >= 4 ? 'nats' : 'socketcluster'),
		[compute_stack_id]
	);
	const isOrgUser = useStoreState(
		appState,
		(s) => s.auth?.orgs?.find((o) => o.customer_id?.toString() === customer_id),
		[customer_id]
	);
	const isOrgOwner = isOrgUser?.status === 'owner';
	const [instanceAction, setInstanceAction] = useState(false);
	const [instanceConfig, setInstanceConfig] = useState(false);
	const [clusterNodeName, setClusterNodeName] = useState('');

	useAsyncEffect(async () => {
		if (instanceAuth && url) {
			setClusterNodeName('...');
			setInstanceConfig(false);
			const result = await getConfiguration({ auth: instanceAuth, url });
			if (!result.error) {
				const nodeName = clusterEngine === 'nats' ? result.clustering?.nodeName : result.NODE_NAME;
				setClusterNodeName(nodeName);
				setInstanceConfig(result);
			}
		}
	}, [instanceAuth]);

	return instanceAction && instanceAction !== 'Restarting' ? (
		<Loader header={`${instanceAction} Instance`} spinner />
	) : (
		<Row id="config">
			<Col xs="12">
				<ErrorBoundary
					onError={(error, componentStack) => addError({ error: { message: error.message, componentStack } })}
					FallbackComponent={ErrorFallback}
				>
					<Details clusterNodeName={clusterNodeName} instanceConfig={instanceConfig} />
				</ErrorBoundary>
			</Col>
			{isOrgOwner && theme !== 'akamai' && (
				<Col lg="3" sm="6" xs="12">
					<span className="floating-card-header">update ram</span>
					<Card className="my-3">
						<CardBody>
							<ContactSupport to="change this instance's RAM" />
						</CardBody>
					</Card>
				</Col>
			)}
			{isOrgOwner && !is_local && theme !== 'akamai' && (
				<Col lg="3" sm="6" xs="12">
					<span className="floating-card-header">update storage</span>
					<Card className="my-3">
						<CardBody>
							<ContactSupport to="change this instance's storage" />
						</CardBody>
					</Card>
				</Col>
			)}
			{isOrgOwner && (
				<Col lg="3" sm="6" xs="12">
					<span className="floating-card-header">remove instance</span>
					<Card className="my-3">
						<CardBody>
							<ErrorBoundary
								onError={(error, componentStack) => addError({ error: { message: error.message, componentStack } })}
								FallbackComponent={ErrorFallback}
							>
								<Remove setInstanceAction={setInstanceAction} instanceAction={instanceAction} />
							</ErrorBoundary>
						</CardBody>
					</Card>
				</Col>
			)}
			<Col lg="3" sm="6" xs="12">
				<span className="floating-card-header">restart instance</span>
				<Card className="my-3">
					<CardBody>
						<ErrorBoundary
							onError={(error, componentStack) => addError({ error: { message: error.message, componentStack } })}
							FallbackComponent={ErrorFallback}
						>
							<Restart setInstanceAction={setInstanceAction} instanceAction={instanceAction} />
						</ErrorBoundary>
					</CardBody>
				</Card>
			</Col>
			<Col xs="12">
				<span className="floating-card-header">instance config (read only)</span>
				<Card className="mt-3 mb-4">
					<CardBody className="p-0">
						<ErrorBoundary
							onError={(error, componentStack) => addError({ error: { message: error.message, componentStack } })}
							FallbackComponent={ErrorFallback}
						>
							{instanceConfig ? <InstanceConfig instanceConfig={instanceConfig} /> : <ConfigLoader />}
						</ErrorBoundary>
					</CardBody>
				</Card>
			</Col>
		</Row>
	);
}

export default ConfigIndex;
