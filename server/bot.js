import { Client, GatewayIntentBits, Events, SlashCommandBuilder, REST, Routes } from 'discord.js';

/**
 * Optional Discord bot: "/dub" reads the members of the caller's voice
 * channel (their server nicknames and server avatars), asks the Dub Party
 * server to create a room, and posts the join link in the channel.
 * Starts only when DISCORD_BOT_TOKEN is set (and DISCORD_BOT_DISABLED is not).
 */
export async function startBot({ token, clientId, guildId, internalUrl, publicUrl, log = console.log }) {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });
  const command = new SlashCommandBuilder()
    .setName('dub')
    .setDescription('Open a Dub Party room for everyone in your voice channel')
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
      const list = [];
      const requester = members.get(interaction.user.id);
      const ordered = [requester, ...[...members.values()].filter((m) => m && m.id !== interaction.user.id)].filter(Boolean);
      for (const m of ordered) {
        if (m.user?.bot || list.length >= 8) continue;
        list.push({
          discordId: m.id,
          name: (m.nickname || m.user.globalName || m.user.username || 'Player').slice(0, 16),
          avatarUrl: m.displayAvatarURL({ extension: 'png', size: 128 }),
        });
      }
      if (!list.length) return interaction.editReply('No players found in your voice channel.');
      const res = await fetch(`${internalUrl}/api/discord/room`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bot-token': token },
        body: JSON.stringify({
          guildId: guild.id,
          guildName: guild.name,
          channelId: channel.id,
          channelName: channel.name,
          publicUrl,
          members: list,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return interaction.editReply(`Could not open a Dub Party room: ${data?.error || 'server error'}`);
      }
      const names = list.map((m) => `• ${m.name}`).join('\n');
      return interaction.editReply({
        content: `🎙️ **Dub Party** room **${data.code}** is open for **${channel.name}**!\n${names}\n\nJoin here (log in with Discord to keep your server name and avatar): ${data.url}\nOr open Dub Party and type the code **${data.code}**.`,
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

  try {
    await client.login(token);
  } catch (err) {
    console.error('[bot] login failed:', err?.message || err);
  }
  return client;
}
