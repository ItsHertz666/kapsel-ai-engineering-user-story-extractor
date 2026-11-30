import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ parent, params }) => {
	const { user } = await parent();

	if (!user) {
		redirect(303, '/login');
	}

	if (!/^\d+$/.test(params.id) || Number(params.id) <= 0) {
		error(400, 'ID transkrip tidak valid.');
	}

	return {
		transcriptId: Number(params.id)
	};
};
