# Deploy CryptoKit (frontend + login backend) on Vercel

## 1. Put the settings in Vercel (never in GitHub)
Vercel project > Settings > Environment Variables (tick Production, Preview, Development):

| Name | Value |
|---|---|
| MONGODB_URI | mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/cryptokit?retryWrites=true&w=majority |
| SESSION_SECRET | 48+ random characters: node -e "console.log(require('crypto').randomBytes(48).toString('hex'))" |
| APP_URL | https://crypto-kit-eight.vercel.app  (no slash at the end; use your own domain later) |
| SMTP_HOST / SMTP_PORT / SMTP_SECURE / SMTP_USER / SMTP_PASS / MAIL_FROM | your Gmail app-password settings (same as local .env) |
| REQUIRE_EMAIL_VERIFICATION | false (set true once emails arrive correctly) |

NODE_ENV is set to production by Vercel itself.

## 2. MongoDB Atlas
Database & Network Access > IP Access List > Add `0.0.0.0/0`  (Vercel's addresses change all the time). Keep the database password strong.

## 3. Vercel project settings
Framework Preset: Other. Build Command: empty. Output Directory: empty. Install Command: default (npm install).

## 4. Deploy
Push the changed files to GitHub. Vercel deploys automatically. After changing an environment variable you MUST redeploy (Deployments > ... > Redeploy).

## 5. Check
Open https://YOUR-SITE/api/auth/me
- {"error":"Not logged in"} (401)  -> backend + database are working
- {"error":"Server is not configured yet"} (500) -> an environment variable is missing; see Vercel > Logs
- {"error":"Service temporarily unavailable..."} (503) -> Atlas is refusing the connection (step 2) or MONGODB_URI is wrong
- 404 page -> vercel.json / api folder were not pushed

Then test: sign up, log out, log in, forgot password (email arrives, link opens /reset-password).

## Notes
- `npm start` still works exactly as before on your computer.
- Rate limits are counted per server instance on Vercel, so they are softer than on a single server.
- Emails are sent before the reply is returned (Vercel stops the function right after replying), so signup / forgot-password take 1-2 seconds longer.
