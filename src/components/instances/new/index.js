import React, { useEffect } from 'react';
import Loader from '../../shared/Loader';

function NewInstanceIndex() {
	useEffect(() => {
		window.location.replace('https://fabric.harper.fast/');
	}, []);

	return <Loader spinner relative />;
}

export default NewInstanceIndex;
