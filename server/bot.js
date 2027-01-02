import { Client, GatewayIntentBits, Events, SlashCommandBuilder, REST, Routes, ChannelType } from 'discord.js';

const MAX_ROOM_PLAYERS = 8;

function humanMembersIn(channel) {
  if (!channel?.members) return [];
  return [...channel.members.values()].filter((m) => m && !m.user?.bot);
}

/**
 * Optional Discord bot: "/dub" reads the members of the caller's voice
 * channel (their server nicknames and server avatars), asks the Dub Party
 * server to create a room, moves everyone into a temporary voice channel,
 * and deletes that channel when the last person leaves.
 * Starts only when DISCORD_BOT_TOKEN is set (and DISCORD_BOT_DISABLED is not).
 */
export async function startBot({
  token,
  clientId,
  guildId,
  internalUrl,
  publicUrl,
  allowSelfSignedInternal = false,
  log = console.log,
}) {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });
  const command = new SlashCommandBuilder()
    .setName('dub')
    .setDescription('Open a Dub Party room and move everyone to a temporary voice channel')
    .toJSON();

  client.once(Events.ClientReady, async (c) => {
    log(`[bot] logged in as ${c.user.tag}`);
    try {
      const rest = new REST({ version: '10' }).setToken(token);
      const appId = clientId || c.application?.id || c.user.id;
      if (guildId) {
        await rest.put(Routes.applicationGuildCommands(appId, guildId), { body: [command] });
        log(`[bot] /dub registered in guild ${guildId}`);
      } else {
        await rest.put(Routes.applicationCommands(appId), { body: [command] });
        log('[bot] /dub registered globally');
      }
    } catch (err) {
      console.error('[bot] could not register /dub:', err?.message || err);
    }
  });

  attachDubBot(client, { token, internalUrl, publicUrl, allowSelfSignedInternal, log });

  try {
    await client.login(token);
  } catch (err) {
    console.error('[bot] login failed:', err?.message || err);
  }
  return client;
}

/**
 * Wire the /dub command and temporary voice-channel cleanup onto a discord.js
 * client. Exported so tests can drive it with a stand-in client.
 */
export function attachDubBot(client, {
  token,
  internalUrl,
  publicUrl,
  allowSelfSignedInternal = false,
  graceMs = 1000,
  log = console.log,
}) {
  /** channelId -> { guildId, guild, channel, ready, timer } */
  const tempChannels = new Map();

  function guildFor(entry) {
    return client.guilds?.cache?.get?.(entry.guildId) ?? entry.guild;
  }

  function liveChannel(entry, channelId) {
    const guild = guildFor(entry);
    return guild?.channels?.cache?.get?.(channelId) ?? entry.channel ?? null;
  }

  async function deleteTempChannel(channelId) {
    const entry = tempChannels.get(channelId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    tempChannels.delete(channelId);
    try {
      const channel = liveChannel(entry, channelId);
      if (!channel) return;
      if (humanMembersIn(channel).length > 0) return;
      await channel.delete('Dub Party voice channel is empty');
      log(`[bot] deleted temporary voice channel #${channel.name || channelId}`);
    } catch (err) {
      log(`[bot] could not delete temporary voice channel: ${err?.message || err}`);
    }
  }

  function checkTempChannel(channelId) {
    const entry = tempChannels.get(channelId);
    if (!entry || !entry.ready) return;
    const channel = liveChannel(entry, channelId);
    if (!channel) {
      if (entry.timer) clearTimeout(entry.timer);
      tempChannels.delete(channelId);
      return;
    }
    if (humanMembersIn(channel).length > 0) {
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      return;
    }
    if (entry.timer) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void deleteTempChannel(channelId);
    }, graceMs);
    entry.timer.unref?.();
  }

  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    const ids = new Set([oldState?.channelId, newState?.channelId]);
    for (const id of ids) {
      if (id && tempChannels.has(id)) checkTempChannel(id);
    }
  });

  client.on(Events.ChannelDelete, (channel) => {
    const entry = tempChannels.get(channel?.id);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    tempChannels.delete(channel.id);
  });

  async function postRoom(payload) {
    const url = `${internalUrl}/api/discord/room`;
    const body = JSON.stringify(payload);
    const headers = { 'content-type': 'application/json', 'x-bot-token': token };
    // A direct local HTTPS server uses a self-signed certificate, which Node's fetch rejects.
    if (allowSelfSignedInternal && url.startsWith('https://')) {
      const https = await import('node:https');
      return await new Promise((resolve, reject) => {
        const req = https.request(
          url,
          {
            method: 'POST',
            headers: { ...headers, 'content-length': Buffer.byteLength(body) },
            rejectUnauthorized: false,
          },
          (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => (text += chunk));
            res.on('end', () => {
              let data = {};
              try {
                data = text ? JSON.parse(text) : {};
              } catch {
                /* ignore */
              }
              const status = res.statusCode || 500;
              resolve({ ok: status >= 200 && status < 300, data });
            });
          },
        );
        req.on('error', reject);
        req.end(body);
      });
    }
    const res = await fetch(url, { method: 'POST', headers, body });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  }

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'dub') return;
    try {
      await interaction.deferReply();
      if (!interaction.guild) {
        return interaction.editReply('Use /dub inside a Discord server, in a voice channel.');
      }
      const member = interaction.member;
      const channel = member?.voice?.channel;
      if (!channel) {
        return interaction.editReply('Join a voice channel first, then run /dub again.');
      }
      const guild = interaction.guild;
      const ids = [...guild.voiceStates.cache.values()]
        .filter((vs) => vs.channelId === channel.id && vs.id)
        .map((vs) => vs.id);
      if (!ids.includes(interaction.user.id)) ids.unshift(interaction.user.id);
      let members;
      try {
        members = await guild.members.fetch({ user: ids });
      } catch {
        members = guild.members.cache.filter((m) => ids.includes(m.id));
      }
      const requester = members.get(interaction.user.id);
      const ordered = [requester, ...[...members.values()].filter((m) => m && m.id !== interaction.user.id)].filter(Boolean);
      const participants = ordered.filter((m) => !m.user?.bot);
      const list = [];
      for (const m of participants) {
        if (list.length >= MAX_ROOM_PLAYERS) break;
        list.push({
          discordId: m.id,
          name: (m.nickname || m.user.globalName || m.user.username || 'Player').slice(0, 16),
          avatarUrl: m.displayAvatarURL({ extension: 'png', size: 128 }),
        });
      }
      if (!list.length) return interaction.editReply('No players found in your voice channel.');
      const { ok, data } = await postRoom({
        guildId: guild.id,
        guildName: guild.name,
        channelId: channel.id,
        channelName: channel.name,
        publicUrl,
        members: list,
      });
      if (!ok) {
        return interaction.editReply(`Could not open a Dub Party room: ${data?.error || 'server error'}`);
      }

      // Create a temporary voice channel and move every human participant there.
      let tempChannel = null;
      let channelError = null;
      try {
        tempChannel = await guild.channels.create({
          name: `dub-party-${data.code}`,
          type: ChannelType.GuildVoice,
          parent: channel.parentId ?? undefined,
          reason: `Temporary voice channel for Dub Party room ${data.code}`,
        });
      } catch (err) {
        channelError = err?.message || String(err);
        log(`[bot] could not create a temporary voice channel: ${channelError}`);
      }

      if (tempChannel) {
        const entry = { guildId: guild.id, guild, channel: tempChannel, ready: false, timer: null };
        tempChannels.set(tempChannel.id, entry);
        let moved = 0;
        for (const m of participants) {
          if (m.voice?.channelId === tempChannel.id) continue;
          try {
            await m.voice.setChannel(tempChannel, `Dub Party room ${data.code}`);
            moved++;
          } catch (err) {
            log(`[bot] could not move ${m.user?.username || m.id}: ${err?.message || err}`);
          }
        }
        if (moved === 0) {
          tempChannels.delete(tempChannel.id);
          const empty = tempChannel;
          tempChannel = null;
          try {
            await empty.delete('Dub Party: no members were moved');
          } catch {
            /* ignore */
          }
        } else {
          entry.ready = true;
          checkTempChannel(tempChannel.id);
        }
      }

      const names = list.map((m) => `• ${m.name}`).join('\n');
      const movedText = tempChannel
        ? `I made a temporary voice channel <#${tempChannel.id}> and moved everyone there. It is deleted when the last person leaves.`
        : `I could not make a temporary voice channel${channelError ? ' (give me Manage Channels and Move Members permissions)' : ''}. Stay in **${channel.name}**.`;
      return interaction.editReply({
        content: `🎙️ **Dub Party** room **${data.code}** is open for **${channel.name}**!\n${names}\n\n${movedText}\n\nJoin here (log in with Discord to keep your server name and avatar): ${data.url}\nOr open Dub Party and type the code **${data.code}**.`,
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      console.error('[bot] /dub failed:', err?.message || err);
      try {
        if (interaction.deferred || interaction.replied) await interaction.editReply('Something went wrong while opening the room. Try again.');
        else await interaction.reply({ content: 'Something went wrong while opening the room. Try again.', ephemeral: true });
      } catch {
        /* ignore */
      }
    }
  });
}
