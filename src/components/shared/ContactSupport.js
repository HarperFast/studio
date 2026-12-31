import React from 'react';

function ContactSupport({ to }) {
	return (
		<div className="text-small">
			To {to}, email <a href="mailto:support@harperdb.io">support@harperdb.io</a>.
		</div>
	);
}

export default ContactSupport;
