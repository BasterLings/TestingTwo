import { createClient } from '@supabase/supabase-js';

// Your project's URL and publishable key (safe to be public; the database security rules protect the data)
const SUPABASE_URL = 'https://lrgujbasqgzxgvsipyed.supabase.co';
const SUPABASE_KEY = 'sb_publishable_YhTIzeSgSocwyqbSVWpTXQ_aPhZccoe';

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
        alert('This page is for administrators only.');
        window.location.href = '/admin-login';
        return null;
    }
    return user;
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
        status: p.last_login && (Date.now() - new Date(p.last_login)) < oneHour ? 'Logged In' : 'Active'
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