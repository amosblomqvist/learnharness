"use strict";

const tls = require("node:tls");

function enableSystemCAs() {
	// setDefaultCACertificates replaces the list. Keep Node's existing
	// roots, including any supplied through NODE_EXTRA_CA_CERTS.
	tls.setDefaultCACertificates([
		...tls.getCACertificates("default"),
		...tls.getCACertificates("system"),
	]);
}

module.exports = { enableSystemCAs };
