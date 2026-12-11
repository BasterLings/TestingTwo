# Resend Auth email setup

The `send-email` Edge Function sends Supabase Auth email through Resend's HTTP API. The Resend API key stays in Edge Function secrets and is never exposed to browser code.

1. In the root `.env`, set `RESEND_API_KEY` to the Resend API key and `RESEND_FROM_EMAIL` to a sender on a domain verified in Resend.
2. Link this checkout to the existing Supabase project if it is not already linked, then deploy the function and load the secrets.

   ```powershell
   npx supabase link --project-ref lrgujbasqgzxgvsipyed
   npx supabase secrets set --env-file .env
   npx supabase functions deploy send-email
   ```

3. In Supabase Dashboard, open **Authentication → Hooks**, add an HTTP **Send Email** hook, and use this endpoint.

   ```text
   https://lrgujbasqgzxgvsipyed.supabase.co/functions/v1/send-email
   ```

4. Copy the generated hook secret into `SEND_EMAIL_HOOK_SECRET` in `.env`, then run `npx supabase secrets set --env-file .env` again. Save the hook in the dashboard.
5. In **Authentication → Providers → Email**, enable email signups and email confirmation. Add the app's deployed URL and local dev URL to the allowed redirect URLs.
6. Send a test signup to a mailbox you control and confirm that the email arrives and its link returns to the app.

The root `.env` also contains the publishable Supabase URL and key for the app. Those values are intended for browser use. The Resend key and hook secret are private and must only be stored as local environment values and Supabase Edge Function secrets.
