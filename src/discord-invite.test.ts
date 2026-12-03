import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import { createDiscordInviteUrl } from './discord-invite.js';

test('invite uses our application and grants role and webhook permissions without Administrator', () => {
  const url = new URL(createDiscordInviteUrl('123456789012345678'));
  const permissions = BigInt(url.searchParams.get('permissions')!);
  assert.equal(url.origin, 'https://discord.com');
  assert.equal(url.searchParams.get('client_id'), '123456789012345678');
  assert.equal(url.searchParams.get('scope'), 'bot applications.commands');
  assert.ok((permissions & PermissionFlagsBits.ManageRoles) !== 0n);
  assert.ok((permissions & PermissionFlagsBits.ManageWebhooks) !== 0n);
  assert.equal(permissions & PermissionFlagsBits.Administrator, 0n);
});
