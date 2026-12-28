import crypto from 'node:crypto';

/**
 * Optional Discord login (OAuth2) for Dub Party.
 *
 * Enabled only when DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET are set.
 * After login the cookie stores the player's Discord identity plus their
 * server (guild) nickname and avatar, so rooms can show Discord names and
 * profile pictures. The bot uses the same profile data for its seats.
 */

const COOKIE = 'dubparty_auth';
const STATE_TTL_MS = 10 * 60_000;
const AVATAR_PREFIX = 'https://cdn.discordapp.com/';

export function createDiscordAuth({ app, getPublicBase }) {
  const clientId = process.env.DISCORD_CLIENT_ID || '';
  const clientSecret = process.env.DISCORD_CLIENT_SECRET || '';
  const guildId = process.env.DISCORD_GUILD_ID || '';
  const botToken = process.env.DISCORD_BOT_TOKEN || '';
  const enabled = !!(clientId && clientSecret);
  const secret = process.env.SESSION_SECRET || clientSecret || 'dub-party-dev-secret';
  const states = new Map();

  function sign(value) {
    return crypto.createHmac('sha256', secret).update(value).digest('base64url');
  }

  function encodeSession(user) {
    const body = Buffer.from(JSON.stringify(user), 'utf8').toString('base64url');
    return `${body}.${sign(body)}`;
  }

  function decodeSession(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const [body, sig] = raw.split('.');
    if (!body || !sig) return null;
    const expected = sign(body);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const user = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (!user || typeof user.id !== 'string' || typeof user.displayName !== 'string') return null;
      return user;
    } catch {
      return null;
    }
  }

  function parseCookies(header) {
    const out = {};
    for (const part of String(header || '').split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      const k = part.slice(0, i).trim();
      if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }

  /** Verified Discord user from a raw Cookie header (or null). Used by Socket.IO too. */
  function userFromCookieHeader(header) {
    if (!enabled) return null;
    return decodeSession(parseCookies(header)[COOKIE]);
  }

  function userFromRequest(req) {
    return userFromCookieHeader(req.headers?.cookie);
  }

  function cookieFor(req, res, value, maxAgeSec) {
    const secure = getPublicBase(req).startsWith('https://');
    res.setHeader(
      'Set-Cookie',
      `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`,
    );
  }

  function redirectUri(req) {
    return `${getPublicBase(req)}/api/auth/discord/callback`;
  }

  app.get('/api/auth/config', (_req, res) => {
    res.json({ discord: enabled, bot: !!botToken, guildId: guildId || null });
  });

  app.get('/api/auth/me', (req, res) => {
    res.json({ user: userFromRequest(req), discord: enabled });
  });

  app.get('/api/auth/discord', (req, res) => {
    if (!enabled) return res.status(404).json({ error: 'Discord login is not configured on this server.' });
    const state = crypto.randomBytes(16).toString('hex');
    const next = safeNext(String(req.query.next || '/'));
    states.set(state, { exp: Date.now() + STATE_TTL_MS, next });
    const url = new URL('https://discord.com/oauth2/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', redirectUri(req));
    url.searchParams.set('scope', 'identify guilds guilds.members.read');
    url.searchParams.set('state', state);
    url.searchParams.set('prompt', 'none');
    res.redirect(url.toString());
  });

  app.get('/api/auth/discord/callback', async (req, res) => {
    if (!enabled) return res.status(404).send('Discord login is not configured.');
    const state = String(req.query.state || '');
    const entry = states.get(state);
    states.delete(state);
    const next = entry && entry.exp > Date.now() ? entry.next : '/';
    const scheme = safeNext(next);
    const fail = (code) => res.redirect(`${scheme}${scheme.includes('?') ? '&' : '?'}auth=${code}`);
    if (!entry || entry.exp <= Date.now()) return fail('state');
    const code = String(req.query.code || '');
    if (!code) return fail('denied');
    try {
      const tokenRes = await fetch('https://discord.com/api/v10/oauth2/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri(req),
        }),
      });
      if (!tokenRes.ok) return fail('token');
      const token = await tokenRes.json();
      const meRes = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { authorization: `Bearer ${token.access_token}` },
      });
      if (!meRes.ok) return fail('profile');
      const me = await meRes.json();
      const user = await buildProfile(me, token.access_token);
      cookieFor(req, res, encodeSession(user), 30 * 24 * 60 * 60);
      res.redirect(scheme);
    } catch (err) {
      console.error('[discord auth]', err?.message || err);
      fail('error');
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    cookieFor(req, res, '', 0);
    res.json({ ok: true });
  });

  /** Find the member's server (guild) nickname and avatar. Falls back to the global Discord profile. */
  async function buildProfile(me, accessToken) {
    let member = null;
    let guildName = '';
    let guildIdUsed = '';
    try {
      let guildList = [];
      if (guildId) {
        guildList = [{ id: guildId }];
      } else {
        const gRes = await fetch('https://discord.com/api/v10/users/@me/guilds', {
          headers: { authorization: `Bearer ${accessToken}` },
        });
        if (gRes.ok) guildList = (await gRes.json()).slice(0, 20);
      }
      for (const g of guildList) {
        if (!g?.id) continue;
        const mRes = await fetch(
          `https://discord.com/api/v10/users/@me/guilds/${encodeURIComponent(g.id)}/member`,
          { headers: { authorization: `Bearer ${accessToken}` } },
        );
        if (mRes.ok) {
          member = await mRes.json();
          guildName = g.name || '';
          if (!guildName && mRes.guild?.name) guildName = mRes.guild.name;
          guildIdUsed = g.id;
          break;
        }
      }
    } catch {
      /* fall back to the global profile */
    }
    let avatarUrl;
    if (member?.avatar && guildIdUsed) {
      avatarUrl = `${AVATAR_PREFIX}guilds/${guildIdUsed}/users/${me.id}/avatars/${member.avatar}.png?size=128`;
    } else if (me.avatar) {
      avatarUrl = `${AVATAR_PREFIX}avatars/${me.id}/${me.avatar}.png?size=128`;
    } else {
      let index = 0;
      try {
        index = Number((BigInt(me.id) >> 22n) % 6n);
      } catch {
        index = 0;
      }
      avatarUrl = `${AVATAR_PREFIX}embed/avatars/${index}.png`;
    }
    const displayName = String(member?.nick || me.global_name || me.username || 'Player').slice(0, 16);
    return {
      id: String(me.id),
      username: String(me.username || ''),
      globalName: String(me.global_name || ''),
      displayName,
      avatarUrl,
      guildId: guildIdUsed || null,
      guildName: guildName || '',
    };
  }

  return { enabled, botToken, userFromCookieHeader, userFromRequest };
}

function safeNext(raw) {
  let next = String(raw || '/');
  if (!next.startsWith('/') || next.startsWith('//')) next = '/';
  return next;
}

export function isDiscordAvatarUrl(url) {
  return typeof url === 'string' && url.length <= 300 && url.startsWith(AVATAR_PREFIX);
}
