// ⚠️ IMPORTANT: env.ts MUST be the first import so all other modules
// (database.ts, twilio.ts, etc.) can access process.env when they load.
import './config/env';

import dns from 'node:dns';
// Force IPv4 DNS resolution first to fix Docker/WSL2 IPv6 timeout issues with Supabase
dns.setDefaultResultOrder('ipv4first');

import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth';
import recoveryRoutes from './routes/recovery';
import { ensureRecoverySchema } from './db/recovery';
import emailRoutes from './routes/emails';
import inboxRoutes from './routes/inbox';
import { startMailWorker } from './services/scheduledMail';
import settingsRoutes from './routes/settings';
import contactsRoutes from './routes/contacts';

const app = express();
const PORT = process.env.PORT || process.env.BACKEND_PORT || 4000;

// Middleware — Dynamic CORS: allow any origin so the frontend on Vercel
// and mobile devices can reach the API without issues.
app.use(cors({
  origin: (origin, callback) => {
    // Support web and native client origins.
    return callback(null, true);
  },
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'Numo Backend',
    timestamp: new Date().toISOString(),
  });
});

// Apply the additive authentication migration before serving mailbox or sign-in requests.
app.use('/api', (_req, _res, next) => { ensureRecoverySchema().then(() => next(), next); });

// Routes
app.use('/api/auth', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use('/api/auth', authRoutes);
app.use('/api/auth', recoveryRoutes);
app.use('/api/emails', emailRoutes);
app.use('/api/inbox', inboxRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/contacts', contactsRoutes);

// Error handler
app.use('/api/auth', (err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // Body-parser and database errors can contain the submitted codes or addresses.
  const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;
  console.error('Account request failed', { status, type: err.name });
  res.status(status).json({ error: status < 500 ? 'Invalid account request.' : 'Account service unavailable. Please try again.' });
});
app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error('❌ Unhandled error:', err);
  res.status(500).json({ error: err.message, stack: err.stack });
});

// Bind to 0.0.0.0 so the server is reachable from other devices on the
// same network (fixes MacBook / mobile same-WiFi issue)
if (!process.env.VERCEL) {
  startMailWorker();
  app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`
    ╔══════════════════════════════════════════╗
    ║   📧 Numo Backend API              ║
    ║   Running on port ${PORT}                  ║
    ║   Listening on 0.0.0.0 (all interfaces) ║
    ║   Environment: ${process.env.NODE_ENV || 'development'}           ║
    ╚══════════════════════════════════════════╝
    `);
  });
}

export default app;
