import { Webhook } from 'https://esm.sh/standardwebhooks@1.0.0';

type EmailPayload = {
    user: {
        email: string;
        new_email?: string;
    };
    email_data: {
        email_action_type: string;
        redirect_to?: string;
        site_url?: string;
        token?: string;
        token_hash?: string;
        token_new?: string;
        token_hash_new?: string;
    };
};

function escapeHtml(value: string) {
    const entities: Record<string, string> = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    };
    return value.replace(/[&<>"']/g, character => entities[character] || character);
}

function emailCopy(action: string) {
    const copy: Record<string, { subject: string; heading: string; description: string; button: string }> = {
        signup: { subject: 'Verify your SYSTIM email', heading: 'Verify your email', description: 'Confirm your email address to finish creating your SYSTIM student account.', button: 'Verify email' },
        invite: { subject: 'You are invited to SYSTIM', heading: 'Complete your account setup', description: 'You have been invited to join SYSTIM.', button: 'Accept invitation' },
        recovery: { subject: 'Reset your SYSTIM password', heading: 'Reset your password', description: 'Use this link to securely choose a new password for your SYSTIM account.', button: 'Reset password' },
        magiclink: { subject: 'Your SYSTIM sign-in link', heading: 'Sign in to SYSTIM', description: 'Use this secure link to sign in to your account.', button: 'Sign in' },
        email_change: { subject: 'Confirm your SYSTIM email change', heading: 'Confirm email change', description: 'Confirm this email address change for your SYSTIM account.', button: 'Confirm email' },
        email_change_new: { subject: 'Confirm your SYSTIM email change', heading: 'Confirm email change', description: 'Confirm this email address change for your SYSTIM account.', button: 'Confirm email' }
    };
    return copy[action] || { subject: 'SYSTIM account verification', heading: 'Verify your account', description: 'Use the secure link below to continue with your SYSTIM account.', button: 'Continue' };
}

function isLocalUrl(rawUrl: string | undefined) {
    if (!rawUrl) return true;
    try {
        const hostname = new URL(rawUrl).hostname.toLowerCase();
        return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0';
    } catch {
        return true;
    }
}

function resolveRedirectTo(action: string, rawRedirect?: string, rawSiteUrl?: string) {
    const defaultPath = action === 'recovery' ? '/reset-password' : '/student-login';
    const configuredSite = (Deno.env.get('SITE_URL') || Deno.env.get('PUBLIC_SITE_URL') || '').trim();

    if (rawRedirect && !isLocalUrl(rawRedirect)) {
        return rawRedirect;
    }

    if (configuredSite && !isLocalUrl(configuredSite)) {
        try {
            const targetPath = rawRedirect ? new URL(rawRedirect).pathname : defaultPath;
            return new URL(targetPath || defaultPath, configuredSite).toString();
        } catch {
            return new URL(defaultPath, configuredSite).toString();
        }
    }

    if (rawRedirect) return rawRedirect;
    if (rawSiteUrl) {
        try {
            return new URL(defaultPath, rawSiteUrl).toString();
        } catch {
            // ignore malformed fallback
        }
    }
    return undefined;
}

function verificationUrl(tokenHash: string, action: string, redirectTo?: string) {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    if (!supabaseUrl) throw new Error('SUPABASE_URL is missing from the function environment.');
    const url = new URL('/auth/v1/verify', supabaseUrl);
    url.searchParams.set('token', tokenHash);
    url.searchParams.set('type', action);
    if (redirectTo) url.searchParams.set('redirect_to', redirectTo);
    return url.toString();
}

async function sendEmail(to: string, action: string, tokenHash: string, redirectTo: string | undefined, idempotencyKey: string) {
    const apiKey = Deno.env.get('RESEND_API_KEY');
    const from = Deno.env.get('RESEND_FROM_EMAIL');
    if (!apiKey || !from) throw new Error('Resend email settings are missing.');

    const copy = emailCopy(action);
    const link = verificationUrl(tokenHash, action, redirectTo);
    const safeLink = escapeHtml(link);
    const html = `<div style="margin:0;background:#f5f8ff;padding:40px 16px;font-family:Arial,sans-serif;color:#17243b"><div style="max-width:560px;margin:auto;background:#fff;border:1px solid #e1e9f4;border-radius:20px;padding:36px"><p style="margin:0 0 18px;color:#1758c4;font-size:12px;font-weight:700;letter-spacing:2px">SYSTIM STUDENT PORTAL</p><h1 style="margin:0 0 12px;font-size:26px">${copy.heading}</h1><p style="margin:0 0 28px;color:#64748b;line-height:1.7">${copy.description}</p><a href="${safeLink}" style="display:inline-block;padding:14px 20px;border-radius:10px;background:#1758c4;color:#fff;font-weight:700;text-decoration:none">${copy.button}</a><p style="margin:28px 0 0;color:#64748b;font-size:12px;line-height:1.6">If the button does not work, copy and paste this link into your browser:<br><a href="${safeLink}" style="color:#1758c4;word-break:break-all">${safeLink}</a></p></div></div>`;

    const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey
        },
        body: JSON.stringify({
            from,
            to: [to],
            subject: copy.subject,
            html,
            text: `${copy.heading}\n\n${copy.description}\n\n${copy.button}: ${link}`
        })
    });

    if (!response.ok) {
        const responseText = await response.text();
        console.error('Resend rejected Auth email:', response.status, responseText);
        throw new Error('Resend could not send the authentication email.');
    }
}

Deno.serve(async request => {
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

    try {
        const hookSecret = Deno.env.get('SEND_EMAIL_HOOK_SECRET');
        if (!hookSecret) throw new Error('SEND_EMAIL_HOOK_SECRET is missing.');

        const payload = await request.text();
        const webhook = new Webhook(hookSecret.replace(/^v1,whsec_/, ''));
        const event = webhook.verify(payload, Object.fromEntries(request.headers)) as EmailPayload;
        const { user, email_data: emailData } = event;
        const action = emailData.email_action_type;
        const eventId = request.headers.get('webhook-id') || crypto.randomUUID();
        const redirectTo = resolveRedirectTo(action, emailData.redirect_to, emailData.site_url);

        if (emailData.token && emailData.token_hash_new && user.email) {
            await sendEmail(user.email, action, emailData.token_hash_new, redirectTo, `${eventId}-current`);
        }
        if (emailData.token_new && emailData.token_hash && user.new_email) {
            await sendEmail(user.new_email, action, emailData.token_hash, redirectTo, `${eventId}-new`);
        }
        if (emailData.token_hash && user.email && !(emailData.token && emailData.token_hash_new) && !(emailData.token_new && user.new_email)) {
            await sendEmail(user.email, action, emailData.token_hash, redirectTo, eventId);
        }

        return Response.json({});
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to send authentication email.';
        console.error('Send Email Auth Hook failed:', message);
        return Response.json({ error: { http_code: 500, message } }, { status: 500 });
    }
});