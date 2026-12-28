import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, Collection, Events } from 'discord.js';

import EnvDiscord from '../environment/EnvDiscord.js';
import DiscordClient from '../environment/DiscordClient.js';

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
    onMessage({message});
    assert.deepEqual(emitted.at(-1), ['message', {env, type: 'regular', message: 'hello', authorid: 'user', channelid: 'channel', messageObject: message}]);
    assert.equal(emitted.at(-1)[1].messageObject, message);

    const dm = {...message, channel: {id: 'dm', type: ChannelType.DM}};
    onMessage({message: dm});
    assert.deepEqual(emitted.at(-1), ['message', {env, type: 'private', message: 'hello', authorid: 'user', channelid: 'user', messageObject: dm}]);

    const count = emitted.length;
    onMessage({message: {...message, author: null}});
    onMessage({message: {...message, channel: null}});
    onMessage({message: {...message, author: {id: 'bot'}}});
    onMessage({message: {...message, channel: {id: 'group', type: ChannelType.GroupDM}}});
    onMessage({message: {...message, channel: {id: 'other', guild: {id: 'other'}}}});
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
    onPresence({oldPresence: {status: 'offline'}, newPresence: {guild: {id: 'other'}, userId: 'user', status: 'online'}});
    onPresence({oldPresence: {status: 'offline'}, newPresence: {guild, userId: 'user', status: 'online'}});
    assert.deepEqual(joins, [['user', ['channel'], {reason: 'join', status: 'online'}]]);
});

test('Discord member lookup returns null when both requests fail', async () => {
    const env = Object.create(EnvDiscord.prototype);
    env._server = {members: {fetch: async () => { throw new Error('DNS failure'); }}};
    assert.equal(await env.displayNameToId('name'), null);
});

test('Discord notice forwards the message result and rejection', async () => {
    const env = Object.create(EnvDiscord.prototype);
    const message = {id: 'message'};
    env.msg = async (...args) => {
        assert.deepEqual(args, ['channel', 'hello', {test: true}]);
        return message;
    };
    assert.equal(await env.notice('channel', 'hello', {test: true}), message);
    env.msg = async () => { throw new Error('send failed'); };
    await assert.rejects(env.notice('channel', 'hello'), /send failed/);
});

test('Discord message scans log fetch and callback failures', async () => {
    await Promise.all([true, false].map(async (failFetch) => {
        const env = Object.create(EnvDiscord.prototype);
        const logged = new Promise(resolve => { env.log = (level, message) => resolve({level, message}); });
        const channel = {messages: {fetch: async () => {
            if (failFetch) { throw new Error('fetch failed'); }
            return new Collection([['1', {id: '1'}]]);
        }}};
        env.scanEveryMessage(channel, async () => { throw new Error('callback failed'); });
        const result = await logged;
        assert.equal(result.level, 'warn');
        assert.match(result.message, failFetch ? /fetch failed/ : /callback failed/);
    }));
});

test('Discord messageSent receives the resolved channel type', {timeout: 2000}, async (t) => {
    const previous = {
        environments: DiscordClient._environments,
        outbox: DiscordClient._outbox
    };
    t.after(() => {
        DiscordClient._environments = previous.environments;
        DiscordClient._outbox = previous.outbox;
    });
    const sent = new Promise(resolve => {
        const env = {
            param: () => 'guild',
            channelIdToType: async () => 'regular',
            emit: (...args) => resolve(args)
        };
        DiscordClient._environments = {env};
        DiscordClient._outbox = [];
        const channel = {id: 'channel', guild: {id: 'guild'}, send: async () => ({id: 'message'})};
        DiscordClient.outbox(channel, {content: 'hello'});
        DiscordClient._outbox[0].ts = 0;
        DiscordClient.deliverMsgs();
    });
    const [event, {type, targetid: channelid, message: content}] = await sent;
    assert.deepEqual([event, type, channelid, content], ['messageSent', 'regular', 'channel', 'hello']);
});
