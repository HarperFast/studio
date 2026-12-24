/**
 * Domains the test browser can't reach, so runs against a deployed site don't count as visitors:
 * Datadog RUM, and the two scripts that load every ad and analytics tag.
 */
export const blockedDomains = ['browser-intake-datadoghq.com', 'googletagmanager.com', 'reo.dev'];
