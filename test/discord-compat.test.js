import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, Collection, Events } from 'discord.js';

import EnvDiscord from '../environment/EnvDiscord.js';

async function createDiscordEnvironment() {
    const handlers = new Map();
    const emitted = [];
    const guild = {id: 'guild', members: {cache: new Collection()}};
    const client = {
        user: {id: 'bot'},
        guilds: {fetch: async () => guild}
    };
    const env = Object.create(EnvDiscord.prototype);
    env._localClient = {
        prepareClient: async () => client,
        on: (event, handler) => handlers.set(event, handler)
    };
    env.param = key => ({server: 'guild', privatemessages: true})[key];
    env.log = () => {};
    env.emit = (...args) => emitted.push(args);
    await env.connect();
    return {env, guild, handlers, emitted};
}

test('Discord forwards the original message and handles uncached and non-guild channels', async () => {
    const {env, guild, handlers, emitted} = await createDiscordEnvironment();
    const onMessage = handlers.get(Events.MessageCreate);
    const message = {
        author: {id: 'user'},
        channel: {id: 'channel', type: ChannelType.GuildText, guild},
        content: 'hello'
    };
    onMessage(message);
    assert.deepEqual(emitted.at(-1), ['message', env, 'regular', 'hello', 'user', 'channel', message]);
    assert.equal(emitted.at(-1).at(-1), message);

    const dm = {...message, channel: {id: 'dm', type: ChannelType.DM}};
    onMessage(dm);
    assert.deepEqual(emitted.at(-1), ['message', env, 'private', 'hello', 'user', 'user', dm]);

    const count = emitted.length;
    onMessage({...message, author: null});
    onMessage({...message, channel: null});
    onMessage({...message, author: {id: 'bot'}});
    onMessage({...message, channel: {id: 'group', type: ChannelType.GroupDM}});
    onMessage({...message, channel: {id: 'other', guild: {id: 'other'}}});
    assert.equal(emitted.length, count);
});

test('Discord presence uses userId and ignores other guilds', async () => {
    const {env, guild, handlers} = await createDiscordEnvironment();
    const member = {id: 'user'};
    guild.members.cache.set(member.id, member);
    const joins = [];
    env.findAccessChannels = () => ['channel'];
    env.triggerJoin = (...args) => joins.push(args);
    const onPresence = handlers.get(Events.PresenceUpdate);
    onPresence({status: 'offline'}, {guild: {id: 'other'}, userId: 'user', status: 'online'});
    onPresence({status: 'offline'}, {guild, userId: 'user', status: 'online'});
    assert.deepEqual(joins, [['user', ['channel'], {reason: 'join', status: 'online'}]]);
});
