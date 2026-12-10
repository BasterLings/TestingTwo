import { createClient } from '@supabase/supabase-js';

// The URL and key come from the .env file in the project root.
export const supabase = createClient(
    import.meta.env.PUBLIC_SUPABASE_URL,
    import.meta.env.PUBLIC_SUPABASE_ANON_KEY
);

// ---------- Helpers shared by every page ----------

// Makes text safe to put inside innerHTML (stops students injecting HTML/scripts).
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

// Returns the logged-in user, or sends them to the login page.
export async function requireStudent() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
        window.location.href = '/student-login';
        return null;
    }
    return user;
}

// Returns the logged-in admin, or sends them to the admin login page.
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

// Loads concerns. Students only get their own (Row Level Security does that);
// admins get all of them. The names are converted back to the ones the pages already use.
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

// Loads all student profiles (admins only).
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

// Saves a notification. Leave recipientId empty to send it to the admins.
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

// Pages call this to reload their data when something changes in the database.
// NotificationBell fires the 'systim:refresh' event when a new notification arrives.
export function onRefresh(callback) {
    window.addEventListener('systim:refresh', callback);
}
