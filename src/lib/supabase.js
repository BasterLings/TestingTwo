import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env.PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = import.meta.env.PUBLIC_SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error('Set PUBLIC_SUPABASE_URL and PUBLIC_SUPABASE_ANON_KEY in your .env file.');
}

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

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

export async function requireStudent() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
        window.location.href = '/student-login';
        return null;
    }
    const { data: profile, error } = await supabase
        .from('profiles').select('role, is_frozen').eq('id', user.id).single();
    if (error || profile?.role !== 'student' || profile?.is_frozen) {
        await supabase.auth.signOut();
        window.showToast(profile?.is_frozen ? 'Your account is temporarily on hold. Contact the school administrator.' : 'This page is for student accounts.', 'error');
        window.location.href = '/student-login';
        return null;
    }
    return user;
}

export async function requireAdmin() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
        window.location.href = '/admin-login';
        return null;
    }
    const { data: profile } = await supabase
        .from('profiles').select('role').eq('id', user.id).single();
    if (profile?.role !== 'admin') {
        window.showToast('This page is for administrators only.', 'error');
        window.location.href = '/admin-login';
        return null;
    }
    return user;
}

export async function signInStudent(email, password) {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;

    const { data: profile, error: profileError } = await supabase
        .from('profiles').select('role, is_frozen').eq('id', data.user.id).single();
    if (profileError || profile?.role !== 'student' || profile?.is_frozen) {
        await supabase.auth.signOut();
        throw new Error(profile?.is_frozen ? 'This account is temporarily on hold. Contact the school administrator.' : 'This account is not registered as a student.');
    }

    await supabase.from('profiles')
        .update({ last_login: new Date().toISOString() })
        .eq('id', data.user.id);
    return data.user;
}

export async function signUpStudent({ email, password, name, studentId }) {
    await screenText([{ label: 'name', text: name }]);
    const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: { data: { name, student_id: studentId, role: 'student' } }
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
        .select('*, profiles(student_id, name)')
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
        .select('*')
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
