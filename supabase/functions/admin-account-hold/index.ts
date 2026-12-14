import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

Deno.serve(async request => {
    if (request.method !== 'POST') return Response.json({ error: 'Method not allowed.' }, { status: 405 });

    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) {
        return Response.json({ error: 'Sign in as an administrator.' }, { status: 401 });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const publishableKeys = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '{}');
    const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}');
    const anonKey = publishableKeys.default || Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = secretKeys.default || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
        return Response.json({ error: 'Account moderation is not configured.' }, { status: 500 });
    }

    const userClient = createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: authorization } },
        auth: { persistSession: false, autoRefreshToken: false }
    });
    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false }
    });

    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return Response.json({ error: 'Your session is invalid.' }, { status: 401 });

    const { data: adminProfile } = await serviceClient
        .from('profiles').select('role').eq('id', user.id).single();
    if (adminProfile?.role !== 'admin') {
        return Response.json({ error: 'Administrator access is required.' }, { status: 403 });
    }

    let body: { userId?: string; hold?: boolean; reason?: string };
    try {
        body = await request.json();
    } catch {
        return Response.json({ error: 'Invalid request.' }, { status: 400 });
    }

    if (!body.userId || typeof body.hold !== 'boolean' || body.userId === user.id) {
        return Response.json({ error: 'Choose a student account and hold or release it.' }, { status: 400 });
    }

    const { data: student } = await serviceClient
        .from('profiles').select('id, role').eq('id', body.userId).single();
    if (!student || student.role !== 'student') {
        return Response.json({ error: 'Only student accounts can be placed on hold.' }, { status: 404 });
    }

    const { error: authUpdateError } = await serviceClient.auth.admin.updateUserById(student.id, {
        ban_duration: body.hold ? '876000h' : 'none'
    });
    if (authUpdateError) {
        return Response.json({ error: 'Could not update the student sign-in status.' }, { status: 500 });
    }

    const { error: profileUpdateError } = await serviceClient.from('profiles').update({
        is_frozen: body.hold,
        frozen_at: body.hold ? new Date().toISOString() : null,
        frozen_reason: body.hold ? (body.reason?.trim().slice(0, 500) || null) : null
    }).eq('id', student.id);

    if (profileUpdateError) {
        await serviceClient.auth.admin.updateUserById(student.id, {
            ban_duration: body.hold ? 'none' : '876000h'
        });
        return Response.json({ error: 'Could not save the account hold. The sign-in change was rolled back.' }, { status: 500 });
    }

    return Response.json({ isFrozen: body.hold });
});
