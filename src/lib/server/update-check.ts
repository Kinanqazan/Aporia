import packageInfo from '../../../package.json';

const INTERVAL = 24 * 60 * 60 * 1000;
const RELEASES_URL = 'https://api.github.com/repos/kinanqazan/aporia/releases?per_page=100';

type UpdateStatus = {
	currentVersion: string;
	latestVersion: string | null;
	releaseUrl: string | null;
	checkedAt: string | null;
	status: 'checking' | 'up-to-date' | 'available' | 'no-release' | 'error';
};

let state: UpdateStatus = { currentVersion: packageInfo.version, latestVersion: null, releaseUrl: null, checkedAt: null, status: 'checking' };
let inFlight: Promise<UpdateStatus> | undefined;
let started = false;

function parseVersion(value: string): number[] | null {
	const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
	return match ? match.slice(1).map(Number) : null;
}

function compare(a: number[], b: number[]): number {
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
	return 0;
}

export function checkForUpdates(): Promise<UpdateStatus> {
	if (inFlight) return inFlight;
	inFlight = (async () => {
		try {
			const response = await fetch(RELEASES_URL, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Aporia-update-check' }, signal: AbortSignal.timeout(10000) });
			if (!response.ok) throw new Error('Release lookup failed');
			const releases: unknown = await response.json();
			if (!Array.isArray(releases)) throw new Error('Invalid release response');
			const current = parseVersion(packageInfo.version);
			if (!current) throw new Error('Invalid current version');
			const stable = releases.filter((release) => release && !release.draft && !release.prerelease && typeof release.tag_name === 'string' && /^v/.test(release.tag_name) && parseVersion(release.tag_name))
				.sort((a, b) => compare(parseVersion(b.tag_name)!, parseVersion(a.tag_name)!));
			const latest = stable[0];
			state = {
				currentVersion: packageInfo.version,
				latestVersion: latest ? latest.tag_name.slice(1) : null,
				releaseUrl: latest ? `https://github.com/kinanqazan/aporia/releases/tag/${encodeURIComponent(latest.tag_name)}` : null,
				checkedAt: new Date().toISOString(),
				status: !latest ? 'no-release' : compare(parseVersion(latest.tag_name)!, current) > 0 ? 'available' : 'up-to-date'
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
