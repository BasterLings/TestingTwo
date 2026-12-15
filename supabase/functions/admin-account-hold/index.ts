import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
}

function readKey(legacyNames: string[], mapName?: string) {
    for (const name of legacyNames) {
        const value = Deno.env.get(name);
        if (value) return value;
    }
    if (mapName) {
        const rawMap = Deno.env.get(mapName);
        if (rawMap) {
            try {
                const parsed = JSON.parse(rawMap);
                if (typeof parsed === 'string') return parsed;
                if (parsed && typeof parsed === 'object') {
                    if (typeof parsed.default === 'string' && parsed.default) return parsed.default;
                    const values = Object.values(parsed).filter(value => typeof value === 'string' && value);
                    if (values.length) return values[0] as string;
                }
            } catch {
                return rawMap;
            }
        }
    }
    return '';
}

Deno.serve(async request => {
    if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) {
        return json({ error: 'Sign in as an administrator.' }, 401);
    }
    const jwt = authorization.replace(/^Bearer\s+/i, '').trim();
    if (!jwt) {
        return json({ error: 'Sign in as an administrator.' }, 401);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = readKey(['SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY'], 'SUPABASE_SECRET_KEYS');
    if (!supabaseUrl || !serviceRoleKey) {
        console.error('Account moderation requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
        return json({ error: 'Account moderation is not configured on the Edge Function.' }, 500);
    }

    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false }
    });

    const { data: { user }, error: authError } = await serviceClient.auth.getUser(jwt);
    if (authError || !user) {
        return json({ error: 'Your administrator session is invalid or expired.' }, 401);
    }

    const { data: adminProfile } = await serviceClient
        .from('profiles')
        .select('role')
        .eq('id', user.id)
        .single();
    if (adminProfile?.role !== 'admin') {
        return json({ error: 'Administrator access is required.' }, 403);
    }

    let body: { userId?: string; hold?: boolean; reason?: string };
    try {
        body = await request.json();
    } catch {
        return json({ error: 'Invalid request payload.' }, 400);
    }

    if (!body.userId || typeof body.hold !== 'boolean' || body.userId === user.id) {
        return json({ error: 'Choose a valid student account and hold action.' }, 400);
    }

    const { data: student } = await serviceClient
        .from('profiles')
        .select('id, role')
        .eq('id', body.userId)
        .single();
    if (!student || student.role !== 'student') {
        return json({ error: 'Only student accounts can be placed on hold.' }, 404);
    }

    const { error: authUpdateError } = await serviceClient.auth.admin.updateUserById(student.id, {
        ban_duration: body.hold ? '876000h' : 'none'
    });
    if (authUpdateError) {
        console.error('Supabase Auth account hold update failed:', authUpdateError.message);
        return json({ error: `Could not update sign-in status: ${authUpdateError.message}` }, 500);
    }

    const { error: profileUpdateError } = await serviceClient
        .from('profiles')
        .update({
            is_frozen: body.hold,
            frozen_at: body.hold ? new Date().toISOString() : null,
            frozen_reason: body.hold ? (body.reason?.trim().slice(0, 500) || null) : null
        })
        .eq('id', student.id);

    if (profileUpdateError) {
        await serviceClient.auth.admin.updateUserById(student.id, {
            ban_duration: body.hold ? 'none' : '876000h'
        });
        console.error('Student profile hold update failed:', profileUpdateError.message);
        return json({ error: `Could not save the account hold: ${profileUpdateError.message}` }, 500);
    }

    return json({ isFrozen: body.hold });
});