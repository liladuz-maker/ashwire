import { PermissionFlagsBits } from 'discord.js';

const firstRunPermissions = [
  PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.SendMessagesInThreads,
].reduce((bits, permission) => bits | permission, 0n);

export function createDiscordInviteUrl(clientId: string): string {
  if (!/^\d{17,20}$/.test(clientId)) throw new Error('Invalid Discord application ID');
  const url = new URL('https://discord.com/oauth2/authorize');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('permissions', firstRunPermissions.toString());
  url.searchParams.set('integration_type', '0');
  url.searchParams.set('scope', 'bot applications.commands');
  return url.toString();
}
