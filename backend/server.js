'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') }); // always read backend/.env

const IS_VERCEL = Boolean(process.env.VERCEL);

// Windows/India networks par IPv6 / DNS ki wajah se Atlas timeout hota hai, isliye IPv4 + Google DNS (sirf local par)
if (!IS_VERCEL) {
  const dns = require('dns');
  dns.setDefaultResultOrder('ipv4first');
  try { dns.setServers(['8.8.8.8', '1.1.1.1']); } catch (e) { /* ignore */ }
}

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const mongoose = require('mongoose');

const authRoutes = require('./src/routes/auth');

const isProd = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 3000;
const MONGODB_URI = process.env.MONGODB_URI || (IS_VERCEL ? '' : 'mongodb://127.0.0.1:27017/cryptokit');

// Missing settings: stop with a clear message locally; on Vercel answer with an error (never crash the function)
let configError = null;
if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  configError = 'SESSION_SECRET is missing or too short (need 32+ characters).';
} else if (!MONGODB_URI) {
  configError = 'MONGODB_URI is missing.';
}
if (configError && !IS_VERCEL) {
  console.error('\n' + configError);
  console.error('Create backend/.env from .env.example and fill it in.\n');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
if (isProd) app.set('trust proxy', 1); // needed behind Vercel/Render/Nginx for secure cookies + real client IPs

// CSP is off so the existing frontend (inline scripts, CDNs) keeps working. Other helmet protections stay on.
app.use(helmet({ contentSecurityPolicy: false }));

if (process.env.CORS_ORIGIN) {
  app.use(cors({ origin: process.env.CORS_ORIGIN.split(','), credentials: true }));
}

app.use(express.json({ limit: '10kb' }));

// ---- Database: connect on first use and reuse the connection (works for a server AND for serverless) ----
let dbPromise = null;
function connectDB() {
  if (!dbPromise) {
    dbPromise = mongoose
      .connect(MONGODB_URI, {
        serverSelectionTimeoutMS: IS_VERCEL ? 8000 : 30000, // Vercel functions have a short time limit
        maxPoolSize: IS_VERCEL ? 5 : 10,
        family: 4,
      })
      .catch((err) => { dbPromise = null; throw err; }); // a failed attempt must not be remembered
  }
  return dbPromise;
}

// ---- Sessions (stored in MongoDB), created once the database is connected ----
let sessionMiddleware = null;
async function getSessionMiddleware() {
  const m = await connectDB();
  if (!sessionMiddleware) {
    sessionMiddleware = session({
      name: 'cryptokit.sid',
      secret: process.env.SESSION_SECRET,
      resave: false,
      saveUninitialized: false,
      store: MongoStore.create({ client: m.connection.getClient(), collectionName: 'sessions', stringify: false, ttl: 30 * 24 * 60 * 60 }),
      cookie: {
        httpOnly: true,
        secure: isProd,
        sameSite: 'lax',
        maxAge: 24 * 60 * 60 * 1000,
      },
    });
  }
  return sessionMiddleware;
}

// ---- API ----
app.use('/api', async (req, res, next) => {
  if (configError) {
    console.error('Server not configured:', configError);
    return res.status(500).json({ error: 'Server is not configured yet' });
  }
  try {
    const mw = await getSessionMiddleware();
    mw(req, res, next);
  } catch (err) {
    console.error('Database not reachable:', err.message);
    res.status(503).json({ error: 'Service temporarily unavailable. Please try again.' });
  }
});
app.use('/api/auth', authRoutes);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// ---- Small pages/files served by the backend ----
app.get('/reset-password', (req, res) => res.sendFile(path.join(__dirname, 'views', 'reset-password.html')));
app.use('/_backend', express.static(path.join(__dirname, 'public'))); // /_backend/auth-api.js

// ---- Testing helper: use the backend's new auth.js while the frontend folder is still untouched ----
if (process.env.USE_AUTH_OVERRIDE === 'true') {
  app.get('/auth.js', (req, res) => res.sendFile(path.join(__dirname, 'frontend-integration', 'auth.js')));
}

// ---- Frontend files. Only needed for `npm start`; on Vercel the website files are served by Vercel itself ----
if (!IS_VERCEL) {
  const fs = require('fs');
  const findFrontendDir = () => {
    const hasIndex = (d) => fs.existsSync(path.join(d, 'index.html'));
    if (process.env.FRONTEND_DIR) {
      const wanted = path.resolve(__dirname, process.env.FRONTEND_DIR);
      if (hasIndex(wanted)) return wanted;
      console.warn(`WARNING: FRONTEND_DIR in .env points to "${wanted}" but there is no index.html there. Ignoring it and searching automatically.`);
    }
    // First folder that really contains index.html: the parent of backend/, then the folder npm was started from
    const candidates = [path.resolve(__dirname, '..'), process.cwd(), path.resolve(process.cwd(), '..')];
    return candidates.find(hasIndex) || candidates[0];
  };
  const FRONTEND_DIR = findFrontendDir();
  const HAS_INDEX = fs.existsSync(path.join(FRONTEND_DIR, 'index.html'));
  const backendFolder = '/' + path.basename(__dirname).toLowerCase();
  app.locals.frontendDir = FRONTEND_DIR;

  app.use((req, res, next) => {
    let p;
    try { p = decodeURIComponent(req.path).toLowerCase(); } catch { return res.status(400).end(); }
    if (
      p === backendFolder || p.startsWith(backendFolder + '/') ||
      p.includes('/.git') || p.includes('node_modules') || p.endsWith('.env')
    ) return res.status(404).end();
    next();
  });
  app.use(express.static(FRONTEND_DIR, { dotfiles: 'ignore', index: 'index.html' }));
  if (!HAS_INDEX) {
    app.get('/', (req, res) => res.status(500).type('text/plain').send(
      'Backend is running, but no index.html was found in:\n  ' + FRONTEND_DIR +
      '\n\nFix: put the backend folder inside the folder that has index.html, or set FRONTEND_DIR in backend/.env.'
    ));
  }
}

// ---- Errors ----
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

// ---- Start: `npm start` runs a normal server. On Vercel the exported app is used as the function ----
if (require.main === module) {
  connectDB()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`CryptoKit running at http://localhost:${PORT}`);
        console.log(`Serving frontend from: ${app.locals.frontendDir}`);
      });
    })
    .catch((err) => {
      console.error('Could not connect to MongoDB:', err.message);
      process.exit(1);
    });
}

module.exports = app;
