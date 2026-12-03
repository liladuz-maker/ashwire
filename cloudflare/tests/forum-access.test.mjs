import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../src/mcp.ts';
import { allowsChannel } from '../src/access.ts';

test('forum and child exclusions apply to wildcard, discovery, archives and direct history', async t => {
  const guild='111111111111111111', forum='222222222222222222', hidden='333333333333333333', visible='444444444444444444';
  const channels_json=JSON.stringify(['*','!'+hidden]);
  assert.equal(allowsChannel(JSON.stringify(['*','!'+forum,visible]),visible,forum),false);
  assert.equal(allowsChannel(JSON.stringify([forum]),visible,forum),true);
  const parent={id:forum,type:15,guild_id:guild};
  const threads=[hidden,visible].map(id=>({id,type:11,guild_id:guild,parent_id:forum,name:id}));
  const env={DISCORD_BOT_TOKEN:'test',DISCORD_CLIENT_ID:'bot',DB:{prepare:sql=>({bind:()=>({
    all:async()=>({results:sql.includes('role_id')?[]:[{guild_id:guild,name:'Test',channels_json}]}),
    first:async()=>({channels_json})
  })})}};
  t.mock.method(globalThis,'fetch',async url=>{
    const path=String(url);
    if(path.endsWith('/threads/active') || path.includes('/archived/public')) return Response.json({threads,has_more:false});
    if(path.endsWith('/channels')) return Response.json([parent]);
    if(path.endsWith('/roles')) return Response.json([{id:guild,permissions:'1024'}]);
    if(path.includes('/members/')) return Response.json({roles:[]});
    if(path.endsWith('/'+forum)) return Response.json(parent);
    if(path.endsWith('/'+hidden)) return Response.json(threads[0]);
    throw Error('Unexpected Discord request');
  });
  const identity={id:'example'};
  const list=await callTool(env,identity,'list_discord_channels',{});
  assert.deepEqual(JSON.parse(list.content[0].text).map(c=>c.channel_id),[forum,visible]);
  const archive=await callTool(env,identity,'list_archived_discord_threads',{channel_id:forum});
  assert.deepEqual(JSON.parse(archive.content[0].text).threads.map(c=>c.channel_id),[visible]);
  assert.equal((await callTool(env,identity,'get_discord_messages',{channel_id:hidden})).isError,true);
});
