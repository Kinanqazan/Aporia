import { env } from '$env/dynamic/private';

const INTERVAL = 24 * 60 * 60 * 1000;
const REPOSITORY = 'kinanqazan/aporia';
const REGISTRY = `https://ghcr.io/v2/${REPOSITORY}`;
const MANIFEST_TYPES = [
	'application/vnd.oci.image.index.v1+json',
	'application/vnd.docker.distribution.manifest.list.v2+json',
	'application/vnd.oci.image.manifest.v1+json',
	'application/vnd.docker.distribution.manifest.v2+json'
].join(', ');
const revisionPattern = /^[a-f0-9]{40}$/;

type UpdateStatus = {
	currentVersion: string;
	latestVersion: string | null;
	releaseUrl: string | null;
	checkedAt: string | null;
	status: 'checking' | 'up-to-date' | 'available' | 'no-release' | 'error';
};

const currentRevision = env.APORIA_BUILD_REVISION?.toLowerCase() ?? '';
let state: UpdateStatus = {
	currentVersion: revisionPattern.test(currentRevision) ? currentRevision.slice(0, 7) : 'Unknown',
	latestVersion: null,
	releaseUrl: null,
	checkedAt: null,
	status: 'checking'
};
let inFlight: Promise<UpdateStatus> | undefined;
let started = false;

async function latestRevision(): Promise<string | null> {
	const tokenResponse = await fetch(
		`https://ghcr.io/token?scope=repository:${REPOSITORY}:pull`,
		{ signal: AbortSignal.timeout(10000) }
	);
	if (!tokenResponse.ok) throw new Error('Registry authentication failed');
	const tokenData = await tokenResponse.json();
	if (typeof tokenData.token !== 'string') throw new Error('Invalid registry token');
	const headers = { Authorization: `Bearer ${tokenData.token}`, Accept: MANIFEST_TYPES };
	const getJson = async (path: string) => {
		const response = await fetch(`${REGISTRY}/${path}`, { headers, signal: AbortSignal.timeout(10000) });
		if (!response.ok) throw new Error('Registry request failed');
		return response.json();
	};
	let manifest = await getJson('manifests/latest');
	if (Array.isArray(manifest.manifests)) {
		const architecture = process.arch === 'x64' ? 'amd64' : process.arch;
		const platform = manifest.manifests.find((item: { platform?: { os?: string; architecture?: string } }) =>
			item.platform?.os === 'linux' && item.platform?.architecture === architecture
		);
		if (!platform || !/^sha256:[a-f0-9]{64}$/.test(platform.digest)) throw new Error('Unsupported image platform');
		manifest = await getJson(`manifests/${platform.digest}`);
	}
	if (!/^sha256:[a-f0-9]{64}$/.test(manifest.config?.digest ?? '')) throw new Error('Invalid image manifest');
	const config = await getJson(`blobs/${manifest.config.digest}`);
	const variables: unknown = config.config?.Env;
	if (!Array.isArray(variables)) throw new Error('Invalid image configuration');
	const value = variables.find((item: unknown) => typeof item === 'string' && item.startsWith('APORIA_BUILD_REVISION='));
	const revision = typeof value === 'string' ? value.slice('APORIA_BUILD_REVISION='.length).toLowerCase() : '';
	return revisionPattern.test(revision) ? revision : null;
}

export function checkForUpdates(): Promise<UpdateStatus> {
	if (inFlight) return inFlight;
	inFlight = (async () => {
		try {
			const latest = await latestRevision();
			const known = revisionPattern.test(currentRevision) && latest !== null;
			state = {
				...state,
				latestVersion: latest?.slice(0, 7) ?? null,
				releaseUrl: known && currentRevision !== latest
					? `https://github.com/${REPOSITORY}/compare/${currentRevision}...${latest}`
					: null,
				checkedAt: new Date().toISOString(),
				status: !known ? 'no-release' : currentRevision === latest ? 'up-to-date' : 'available'
			};
		} catch {
			state = { ...state, checkedAt: new Date().toISOString(), status: 'error' };
		}
		return state;
	})().finally(() => { inFlight = undefined; });
	return inFlight;
}

export function startUpdateChecks(): void {
	if (started) return;
	started = true;
	void checkForUpdates();
	const timer = setInterval(() => void checkForUpdates(), INTERVAL);
	timer.unref?.();
}

export function getUpdateStatus(): UpdateStatus {
	return state;
}
