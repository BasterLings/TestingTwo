import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env.PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = import.meta.env.PUBLIC_SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error('Set PUBLIC_SUPABASE_URL and PUBLIC_SUPABASE_ANON_KEY in your .env file.');
}

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

const AUTH_CACHE_KEY = 'systim:auth-cache';
const AUTH_CACHE_TTL_MS = 60 * 1000;
let inFlightAuthPromise = null;

export function getSiteOrigin() {
    const configured = import.meta.env.PUBLIC_SITE_URL?.trim();
    if (configured) {
        try {
            return new URL(configured).origin;
        } catch {
            // Fall back to browser origin if PUBLIC_SITE_URL is malformed
        }
    }
    return window.location.origin;
}

export function queueToast(message, type = 'info') {
    try {
        sessionStorage.setItem('systim:pending-toast', JSON.stringify({ message, type }));
    } catch {
        // Ignore storage restrictions
    }
}

export function clearAuthCache() {
    inFlightAuthPromise = null;
    try {
        sessionStorage.removeItem(AUTH_CACHE_KEY);
    } catch {
        // Ignore storage restrictions
    }
}

function readAuthCache(userId) {
    try {
        const raw = sessionStorage.getItem(AUTH_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.userId !== userId) return null;
        if (Date.now() - parsed.cachedAt > AUTH_CACHE_TTL_MS) return null;
        return parsed;
    } catch {
        return null;
    }
}

function writeAuthCache(userId, profile) {
    try {
        sessionStorage.setItem(
            AUTH_CACHE_KEY,
            JSON.stringify({
                userId,
                role: profile?.role || null,
                isFrozen: Boolean(profile?.is_frozen),
                cachedAt: Date.now()
            })
        );
    } catch {
        // Ignore storage restrictions
    }
}

export async function getActiveSession() {
    const { data: { session } } = await supabase.auth.getSession();
    return session;
}

export async function getVerifiedAuth() {
    if (inFlightAuthPromise) return inFlightAuthPromise;

    inFlightAuthPromise = (async () => {
        const { data: { user }, error } = await supabase.auth.getUser();
        if (error || !user) return { user: null, profile: null };
        const { data: profile, error: profileError } = await supabase
            .from('profiles')
            .select('role, is_frozen')
            .eq('id', user.id)
            .maybeSingle();

        if (!profileError && profile) {
            writeAuthCache(user.id, profile);
            return { user, profile };
        }
        return { user, profile: null, profileError };
    })();

    try {
        return await inFlightAuthPromise;
    } finally {
        inFlightAuthPromise = null;
    }
}

// ---------- Helpers shared by every page ----------

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function formatDate(iso) {
    return iso ? new Date(iso).toLocaleString('en-PH') : '';
}

async function handleStudentGuardFailure(isFrozen) {
    clearAuthCache();
    await supabase.auth.signOut();
    const message = isFrozen
        ? 'Your account is temporarily on hold. Contact the school administrator.'
        : 'This page is for student accounts.';
    queueToast(message, 'error');
    window.location.href = '/student-login';
}

export async function requireStudent() {
    const session = await getActiveSession();
    if (!session?.user) {
        clearAuthCache();
        window.location.href = '/student-login';
        return null;
    }

    const cached = readAuthCache(session.user.id);
    if (cached && cached.role === 'student' && !cached.isFrozen) {
        // Background verification ensures held/revoked accounts are still blocked promptly
        void getVerifiedAuth().then(({ user, profile }) => {
            if (!user || profile?.role !== 'student' || profile?.is_frozen) {
                void handleStudentGuardFailure(Boolean(profile?.is_frozen || !profile));
            }
        });
        return session.user;
    }

    const { user, profile } = await getVerifiedAuth();
    if (!user) {
        clearAuthCache();
        window.location.href = '/student-login';
        return null;
    }

    if (!profile || profile.role !== 'student' || profile.is_frozen) {
        await handleStudentGuardFailure(Boolean(profile?.is_frozen || !profile));
        return null;
    }

    return user;
}

export async function requireAdmin() {
    const session = await getActiveSession();
    if (!session?.user) {
        clearAuthCache();
        window.location.href = '/admin-login';
        return null;
    }

    const cached = readAuthCache(session.user.id);
    if (cached && cached.role === 'admin') {
        void getVerifiedAuth().then(({ user, profile }) => {
            if (!user || profile?.role !== 'admin') {
                clearAuthCache();
                queueToast('This page is for administrators only.', 'error');
                window.location.href = '/admin-login';
            }
        });
        return session.user;
    }

    const { user, profile } = await getVerifiedAuth();
    if (!user) {
        clearAuthCache();
        window.location.href = '/admin-login';
        return null;
    }

    if (profile?.role !== 'admin') {
        clearAuthCache();
        queueToast('This page is for administrators only.', 'error');
        window.location.href = '/admin-login';
        return null;
    }

    return user;
}

export async function signInStudent(email, password) {
    clearAuthCache();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;

    const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('role, is_frozen')
        .eq('id', data.user.id)
        .maybeSingle();

    if (profileError || !profile || profile.role !== 'student' || profile.is_frozen) {
        await supabase.auth.signOut();
        clearAuthCache();
        throw new Error(
            !profile || profile?.is_frozen
                ? 'This account is temporarily on hold or unavailable. Contact the school administrator.'
                : 'This account is not registered as a student.'
        );
    }

    writeAuthCache(data.user.id, profile);
    await supabase.from('profiles')
        .update({ last_login: new Date().toISOString() })
        .eq('id', data.user.id);
    return data.user;
}

export async function signUpStudent({ email, password, name, studentId }) {
    if (!/^02000\d{6}$/.test(studentId)) {
        throw new Error('Student ID must start with 02000 and contain exactly 11 digits with no decimals.');
    }
    await screenText([{ label: 'name', text: name }]);
    const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
            emailRedirectTo: new URL('/student-login', getSiteOrigin()).toString(),
            data: { name, student_id: studentId, role: 'student' }
        }
    });
    if (error) throw error;
    return data;
}

export async function screenText(items) {
    const { data, error } = await supabase.functions.invoke('screen-text', { body: { items } });
    if (error || data?.error) throw new Error(data?.error || error.message || 'Text screening is temporarily unavailable.');
    if (data?.safe !== true) throw new Error('Please revise the text to remove profanity or inappropriate language.');
}

export async function fetchConcerns() {
    const { data, error } = await supabase
        .from('concerns')
        .select('id, user_id, submission_type, category, subject, details, photo_url, status, created_at, updated_at, profiles(student_id, name)')
        .order('created_at', { ascending: false });

    if (error) {
        console.error('Could not load concerns:', error);
        return [];
    }

    return data.map(c => ({
        id: c.id,
        userId: c.user_id,
        studentId: c.profiles?.student_id || '',
        studentName: c.profiles?.name || 'Unknown',
        category: c.category,
        submissionType: c.submission_type || (c.subject?.startsWith('[Suggestion]') ? 'suggestion' : 'concern'),
        subject: c.subject,
        details: c.details,
        photo: c.photo_url,
        status: c.status,
        createdAt: c.created_at,
        updatedAt: c.updated_at,
        date: formatDate(c.created_at)
    }));
}

export async function fetchStudents() {
    const { data, error } = await supabase
        .from('profiles')
        .select('id, student_id, name, email, last_login, is_frozen')
        .eq('role', 'student')
        .order('name');

    if (error) {
        console.error('Could not load students:', error);
        return [];
    }

    const oneHour = 60 * 60 * 1000;
    return data.map(p => ({
        id: p.id,
        studentId: p.student_id || '',
        name: p.name || 'Student',
        email: p.email || '',
        lastLoginRaw: p.last_login,
        lastLogin: p.last_login ? formatDate(p.last_login) : '',
        status: p.is_frozen ? 'On Hold' : p.last_login && (Date.now() - new Date(p.last_login)) < oneHour ? 'Logged In' : 'Active',
        isFrozen: Boolean(p.is_frozen)
    }));
}

export async function sendNotification({ recipientId = null, concernId = null, type, title, message }) {
    const { error } = await supabase.from('notifications').insert({
        recipient_id: recipientId,
        concern_id: concernId,
        type,
        title,
        message
    });
    if (error) console.error('Could not send notification:', error);
}

export function onRefresh(callback) {
    window.addEventListener('systim:refresh', callback);
}