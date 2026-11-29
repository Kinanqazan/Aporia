import { json } from '@sveltejs/kit';
import { checkForUpdates, getUpdateStatus } from '$lib/server/update-check';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () => json(getUpdateStatus(), { headers: { 'Cache-Control': 'no-store' } });
export const POST: RequestHandler = async () => json(await checkForUpdates(), { headers: { 'Cache-Control': 'no-store' } });
