export function grantedChannels(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every(item => typeof item === 'string') ? parsed : [];
  } catch { return []; }
}

export function allowsChannel(value: string, channelId: string, parentId?: string): boolean {
  const channels = grantedChannels(value);
  if (channels.includes('!' + channelId) || (parentId && channels.includes('!' + parentId))) return false;
  return channels.includes('*') || channels.includes(channelId) || (!!parentId && channels.includes(parentId));
}

export function grantsAllChannels(value: string): boolean {
  return grantedChannels(value).includes('*');
}
