import { error } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';
import { validateServerSession } from '$lib/server/auth';

export const load: LayoutServerLoad = async (event) => {
	event.depends('app:auth');
	event.setHeaders({
		'cache-control': 'private, no-store'
	});

	const result = await validateServerSession(event);

	if (result.status === 'config_error') {
		error(500, result.message);
	}

	if (result.status === 'service_unavailable') {
		error(503, result.message);
	}

	if (result.status === 'authenticated') {
		return { user: result.user };
	}

	return { user: null };
};
