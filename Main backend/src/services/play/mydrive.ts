import crypto from 'node:crypto';
import { FastifyInstance } from 'fastify';
import { getGlobalConfig, setGlobalConfig } from '../../database';
import { isPrivate, onlyMine, onlyOwner } from './lock';

// THE OWNER'S GOOGLE DRIVE, for a private page (lock.ts). The owner connects it once, on their computer. This server keeps what
// Google gives it for that (encrypted) and hands approved devices a login that lasts about an hour, so they never have to sign
// in. The game itself goes straight between Google and the device, never through here, and the login is only good for the files
// that Nova saved there (drive.file).

const KEPT = 'play.drive', SCOPE = 'https://www.googleapis.com/auth/drive.file', TOKENS = 'https://oauth2.googleapis.com/token', REVOKE = 'https://oauth2.googleapis.com/revoke';
const id = (): string => process.env.NOVA_GOOGLE_CLIENT?.trim() ?? '', secret = (): string => process.env.NOVA_GOOGLE_SECRET?.trim() ?? '';
const lockWith = (): Buffer => Buffer.from(crypto.hkdfSync('sha256', secret(), '', 'nova my drive', 32));

function seal(text: string): string { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', lockWith(), iv), body = Buffer.concat([c.update(text, 'utf8'), c.final()]); return [iv, c.getAuthTag(), body].map((b) => b.toString('base64url')).join('.'); }
function unseal(text: string): string | null { try { const [iv, tag, body] = text.split('.').map((s) => Buffer.from(s, 'base64url')), d = crypto.createDecipheriv('aes-256-gcm', lockWith(), iv); d.setAuthTag(tag); return Buffer.concat([d.update(body), d.final()]).toString('utf8'); } catch { return null; } }

export const canLink = (): boolean => isPrivate() && !!id() && !!secret();
const lasting = (): string | null => { const s = canLink() ? getGlobalConfig(KEPT) : null; return s ? unseal(s) : null; };
export const linked = (): boolean => lasting() !== null;

export const myDriveRoutes = (ask: typeof fetch = fetch) => async (fastify: FastifyInstance): Promise<void> => {
  let now: { token: string; until: number } | null = null, asking: Promise<{ token: string; until: number } | null> | null = null;
  const google = async (url: string, what: Record<string, string>) => { const r = await ask(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(what).toString(), signal: AbortSignal.timeout(20_000) }); return { ok: r.ok, body: (await r.json().catch(() => ({}))) as Record<string, any> }; };
  const took = (b: Record<string, any>) => (now = { token: String(b.access_token), until: Date.now() + (Number(b.expires_in) || 3600) * 1000 });
  const forget = () => { now = null; setGlobalConfig(KEPT, ''); };

  /** A fresh login from Google. null: the owner has to connect it again. Throws when Google can't be reached. */
  async function fresh(): Promise<{ token: string; until: number } | null> {
    const refresh_token = lasting(); if (!refresh_token) return null;
    const r = await google(TOKENS, { client_id: id(), client_secret: secret(), refresh_token, grant_type: 'refresh_token' });
    if (r.ok && r.body.access_token) return took(r.body); if (r.body.error === 'invalid_grant') { forget(); return null; } throw new Error(`Google: ${r.body.error ?? 'no answer'}`);
  }

  /** POST /nova/api/play/drive/token { old? } — the login for now. old: one that Google just refused. */
  fastify.post('/nova/api/play/drive/token', { onRequest: onlyMine }, async (request, reply) => {
    reply.header('cache-control', 'no-store'); if (!canLink()) return reply.status(404).send({ ok: false });
    const old = (request.body as { old?: unknown } | null)?.old; if (now && (now.token === old || now.until < Date.now() + 5 * 60_000)) now = null;
    try {
      const t = now ?? (await (asking ??= fresh().finally(() => { asking = null; })));
      return t ? reply.send({ ok: true, token: t.token, until: t.until }) : reply.send({ ok: false, connect: true, message: 'Google Drive isn’t connected any more. Connect it again on your computer.' });
    } catch { return reply.status(502).send({ ok: false, message: 'Google didn’t answer. Try again in a moment.' }); }
  });

  /** POST /nova/api/play/drive/connect { code } — the owner comes back from Google's page with this code. */
  fastify.post('/nova/api/play/drive/connect', { onRequest: onlyOwner }, async (request, reply) => {
    const code = (request.body as { code?: unknown } | null)?.code; if (!canLink() || typeof code !== 'string' || !code || code.length > 2048) return reply.status(400).send({ ok: false, message: 'Google Drive isn’t connected. Try again.' });
    let r; try { r = await google(TOKENS, { client_id: id(), client_secret: secret(), code, grant_type: 'authorization_code', redirect_uri: `${request.protocol}://${request.hostname}/play/page/` }); } catch { return reply.status(502).send({ ok: false, message: 'Google didn’t answer. Try again in a moment.' }); }
    if (!r.ok || !r.body.access_token || !r.body.refresh_token) { console.warn(`[Play] Google refused to connect Drive: ${String(r.body.error ?? 'no lasting login')}`); return reply.status(400).send({ ok: false, message: 'Google refused the connection. Try again.' }); }
    if (!String(r.body.scope ?? '').split(' ').includes(SCOPE)) return reply.status(400).send({ ok: false, message: 'Nova needs the permission for its own files in Drive. Connect again and leave it ticked.' });
    setGlobalConfig(KEPT, seal(String(r.body.refresh_token))); took(r.body); return reply.send({ ok: true });
  });

  /** POST /nova/api/play/drive/disconnect — the copy stays in Drive; this server can't reach it any more. */
  fastify.post('/nova/api/play/drive/disconnect', { onRequest: onlyOwner }, async (_request, reply) => {
    const token = lasting(); forget(); if (token) await google(REVOKE, { token }).catch(() => null); return reply.send({ ok: true });
  });
};
