const fs = require("fs");
const path = require("path");
const express = require("express");
const {
  Client,
  GatewayIntentBits,
  PermissionsBitField,
  SlashCommandBuilder,
  REST,
  Routes,
  ChannelType,
} = require("discord.js");

const ALLOWED_ROLE_ID = "1568163233766838282";
const DATA_FILE = path.join(__dirname, "jail_data.json");

const app = express();
const PORT = process.env.PORT || 3000;
app.get("/", (_, res) => res.status(200).send("Jail Bot is running"));
app.listen(PORT, () => console.log(`Web server listening on port ${PORT}`));

function loadData() {
  if (!fs.existsSync(DATA_FILE)) {
    return { jailChannels: {}, jailedUsers: {} };
  }
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  } catch {
    return { jailChannels: {}, jailedUsers: {} };
  }
}

function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), "utf8");
}

const data = loadData();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
});

function hasJailPermission(member) {
  if (!member) return false;
  return (
    member.roles.cache.has(ALLOWED_ROLE_ID) ||
    member.permissions.has(PermissionsBitField.Flags.Administrator)
  );
}

async function getOrCreateJailRole(guild) {
  let role = guild.roles.cache.find((r) => r.name === "مسجون");
  if (!role) {
    role = await guild.roles.create({
      name: "مسجون",
      color: 0x2b2d31,
      reason: "رتبة المسجونين لنظام السجن",
    });
  }
  return role;
}

async function applyJailPermissions(guild, targetId, jailChannelId) {
  for (const [, channel] of guild.channels.cache) {
    if (
      channel.type === ChannelType.GuildText ||
      channel.type === ChannelType.GuildVoice ||
      channel.type === ChannelType.GuildForum ||
      channel.type === ChannelType.GuildAnnouncement
    ) {
      const isJailChannel = channel.id === jailChannelId;
      await channel.permissionOverwrites.edit(
        targetId,
        {
          ViewChannel: isJailChannel,
          SendMessages: isJailChannel,
          ReadMessageHistory: isJailChannel,
          Connect: false,
        },
        { reason: "تطبيق صلاحيات السجن" }
      );
    }
  }
}

async function removeJailPermissions(guild, targetId) {
  for (const [, channel] of guild.channels.cache) {
    if (channel.permissionOverwrites?.cache?.has(targetId)) {
      await channel.permissionOverwrites
        .delete(targetId, "فك السجن وإرجاع الرومات")
        .catch(() => {});
    }
  }
}

client.once("ready", async () => {
  console.log(`Logged in as ${client.user.tag}`);

  const commands = [
    new SlashCommandBuilder()
      .setName("روم")
      .setDescription("تحديد روم مخصص لشات السجن فقط")
      .addChannelOption((opt) =>
        opt
          .setName("القناة")
          .setDescription("اختر روم شات السجن")
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true)
      ),
  ].map((c) => c.toJSON());

  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
  try {
    await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
    console.log("Slash commands registered.");
  } catch (err) {
    console.error("Failed registering slash commands:", err);
  }
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.commandName !== "روم") return;

  if (!hasJailPermission(interaction.member)) {
    return interaction.reply({
      content: "❌ ما عندك صلاحية استخدام هذا الأمر.",
      ephemeral: true,
    });
  }

  const chosenChannel = interaction.options.getChannel("القناة", true);
  data.jailChannels[interaction.guildId] = chosenChannel.id;
  saveData(data);

  return interaction.reply({
    content: `✅ تم تحديد <#${chosenChannel.id}> كروم مخصص لشات السجن.`,
  });
});

client.on("messageCreate", async (message) => {
  if (message.author.bot || !message.guild) return;

  const args = message.content.trim().split(/\s+/);
  const command = args[0]?.toLowerCase();

  if (command === "-روم") {
    if (!hasJailPermission(message.member)) {
      return message.reply("❌ ما عندك صلاحية تحديد روم السجن.");
    }
    const mentionedChannel = message.mentions.channels.first();
    if (!mentionedChannel) {
      return message.reply("استخدم `/روم` واختر الروم، أو اكتب `-روم #اسم-الروم`.");
    }
    data.jailChannels[message.guild.id] = mentionedChannel.id;
    saveData(data);
    return message.reply(`✅ تم تحديد <#${mentionedChannel.id}> كروم مخصص لشات السجن.`);
  }

  if (command === "-سجن") {
    if (!hasJailPermission(message.member)) {
      return message.reply("❌ هذا الأمر مخصص للرتبة المحددة فقط.");
    }

    const jailChannelId = data.jailChannels[message.guild.id];
    if (!jailChannelId) {
      return message.reply("⚠️ لازم تحدد روم السجن أولاً عبر الأمر `/روم`.");
    }

    const target =
      message.mentions.members.first() ||
      (args[1] ? await message.guild.members.fetch(args[1]).catch(() => null) : null);

    if (!target) {
      return message.reply("منشن العضو اللي تبي تسجنه: `-سجن @العضو`");
    }

    if (target.id === message.guild.ownerId || !target.moderatable) {
      return message.reply("❌ ما أقدر أسجن هذا العضو (رتبته أعلى من رتبة البوت أو مالك السيرفر).");
    }

    const statusMsg = await message.reply(`⏳ جاري سجن ${target}...`);

    const savedRoles = target.roles.cache
      .filter((r) => r.id !== message.guild.id && !r.managed)
      .map((r) => r.id);

    const jailRole = await getOrCreateJailRole(message.guild);

    if (!data.jailedUsers[message.guild.id]) {
      data.jailedUsers[message.guild.id] = {};
    }
    data.jailedUsers[message.guild.id][target.id] = {
      roles: savedRoles,
      jailedAt: Date.now(),
    };
    saveData(data);

    await target.roles.set([jailRole.id], "تم سجن العضو").catch(() => {});
    await applyJailPermissions(message.guild, target.id, jailChannelId);

    const jailChannel = message.guild.channels.cache.get(jailChannelId);
    if (jailChannel && jailChannel.isTextBased()) {
      await jailChannel
        .send(`🔒 تم سجن ${target} بواسطة ${message.author}. هذا الروم فقط متاح لك حالياً.`)
        .catch(() => {});
    }

    return statusMsg.edit(`✅ تم سجن ${target} وإخفاء باقي الرومات عنه باستثناء <#${jailChannelId}>.`);
  }

  if (command === "-عفو") {
    if (!hasJailPermission(message.member)) {
      return message.reply("❌ هذا الأمر مخصص للرتبة المحددة فقط.");
    }

    const target =
      message.mentions.members.first() ||
      (args[1] ? await message.guild.members.fetch(args[1]).catch(() => null) : null);

    if (!target) {
      return message.reply("منشن العضو اللي تبي تعفو عنه: `-عفو @العضو`");
    }

    const guildJailed = data.jailedUsers?.[message.guild.id] || {};
    const record = guildJailed[target.id];

    const statusMsg = await message.reply(`⏳ جاري فك السجن عن ${target}...`);

    await removeJailPermissions(message.guild, target.id);

    const rolesToRestore = (record?.roles || []).filter((roleId) =>
      message.guild.roles.cache.has(roleId)
    );
    await target.roles.set(rolesToRestore, "تم العفو عن العضو وإرجاع رتبه").catch(() => {});

    delete guildJailed[target.id];
    saveData(data);

    return statusMsg.edit(`✅ تم العفو عن ${target} وإرجاع رتبه وكل رومات السيرفر.`);
  }
});

client.login(process.env.DISCORD_TOKEN);
