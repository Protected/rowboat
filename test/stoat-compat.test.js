import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, Permission } from 'stoat.js';

import EnvStoat from '../environment/EnvStoat.js';
import StoatClient from '../environment/StoatClient.js';
import AsyncEventEmitter from '../src/AsyncEventEmitter.js';

function createFixture() {
    const client = new Client();
    const user = client.users.getOrCreate('USER', {_id: 'USER', username: 'Alice', online: true});
    client.user = client.users.getOrCreate('BOT', {_id: 'BOT', username: 'Bot', online: true});
    const server = client.servers.getOrCreate('SERVER', {
        _id: 'SERVER', owner: 'OWNER', name: 'Server', channels: ['CHANNEL'],
        default_permissions: 0,
        roles: {ROLE: {name: 'Reader', rank: 1, permissions: {a: Number(Permission.ViewChannel), d: 0}}}
    });
    const channel = client.channels.getOrCreate('CHANNEL', {
        _id: 'CHANNEL', channel_type: 'TextChannel', server: 'SERVER', name: 'general'
    });
    const member = client.serverMembers.getOrCreate({server: 'SERVER', user: 'USER'}, {
        _id: {server: 'SERVER', user: 'USER'}, joined_at: '2026-01-01T00:00:00Z', roles: ['ROLE']
    });
    server.fetchMembers = async () => ({members: [member], users: [user]});
    const bridge = new AsyncEventEmitter();
    bridge.prepareClient = async () => client;
    bridge.detachFromClient = async () => {};
    const env = new EnvStoat('test');
    env._localClient = bridge;
    env.param = key => ({server: 'SERVER', privatemessages: true})[key];
    env.log = () => {};
    const events = [];
    env.emit = async (name, data) => { events.push([name, data]); };
    return {client, server, channel, member, user, bridge, env, events};
}

test('Stoat uses SDK composite member IDs, role IDs and channel permissions', async () => {
    const {env, member, channel, bridge, events} = createFixture();
    await env.connect();
    assert.deepEqual(env.listUserRoles('USER'), ['ROLE']);
    assert.deepEqual(await env.listUserIds('CHANNEL'), ['USER']);
    assert.deepEqual(env.findAccessChannels(member), [channel]);
    assert.equal(env.extractChannelId('<#01ABCDEFGHJKMNPQRSTVWXYZ12>'), '01ABCDEFGHJKMNPQRSTVWXYZ12');
    assert.equal(env.normalizeFormatting('<#CHANNEL> <%ROLE> <@USER>'), '#general @Reader @Alice');

    await bridge.emit('serverMemberUpdate', {
        member, previousMember: {id: member.id, roles: []}
    });
    assert.ok(events.some(([name, data]) => name === 'join' && data.userid === 'USER' && data.channelid === 'CHANNEL'));
    assert.ok(events.some(([name, data]) => name === 'gotRole' && data.userid === 'USER' && data.roleid === 'ROLE'));

    await bridge.emit('serverMemberLeave', {member: {id: member.id, roles: ['ROLE']}});
    assert.ok(events.some(([name, data]) => name === 'part' && data.userid === 'USER' && data.info.reason === 'remove'));
    await env.disconnect();
    const count = events.length;
    await bridge.emit('serverMemberJoin', {member});
    assert.equal(events.length, count);
});

test('Stoat forwards messages and presence changes using SDK snapshots', async () => {
    const {env, bridge, user, channel, events} = createFixture();
    await env.connect();
    const message = {author: user, channel, content: 'hello'};
    await bridge.emit('messageCreate', {message});
    assert.equal(events.at(-1)[1].authorid, 'USER');
    assert.equal(events.at(-1)[1].messageObject, message);
    await bridge.emit('messageCreate', {message: {...message, author: undefined}});
    await bridge.emit('userUpdate', {user: {...user, id: 'USER', online: false}, previousUser: {online: true, status: {presence: 'Focus'}}});
    assert.equal(events.at(-1)[0], 'part');
    assert.equal(events.at(-1)[1].info.status, 'Focus');
    await env.disconnect();
});

test('Stoat history processes SDK arrays in order and reports failures', async () => {
    const {env} = createFixture();
    const seen = [];
    const channel = {fetchMessagesWithUsers: async () => ({messages: [{id: '2'}, {id: '1'}]})};
    await env.scanEveryMessage(channel, async message => { seen.push(message.id); }, () => { seen.push('end'); });
    assert.deepEqual(seen, ['2', '1', 'end']);
    let logged;
    env.log = (level, message) => { logged = [level, message]; };
    await env.scanEveryMessage(channel, async () => { throw new Error('failed'); });
    assert.equal(logged[0], 'warn');
    assert.match(logged[1], /failed/);
});

test('Stoat sends SDK-compatible attachment IDs and text embeds and notifies after success', async () => {
    const previous = {outbox: StoatClient._outbox, environments: StoatClient._environments};
    StoatClient._outbox = [];
    const notifications = [];
    StoatClient._environments = {test: {
        param: () => 'SERVER',
        channelIdToType: async () => 'regular',
        emit: (...args) => notifications.push(args)
    }};
    try {
        let payload;
        const channel = {id: 'CHANNEL', serverId: 'SERVER', sendMessage: async data => {
            payload = data;
            return {id: 'MESSAGE'};
        }};
        const result = StoatClient.outbox(channel, {
            content: 'hello', attachments: [{id: 'FILE', size: 12}],
            embeds: [{type: 'Text', title: 'Title', iconUrl: 'https://example.com/icon'}]
        });
        StoatClient._outbox[0].ts -= 2000;
        StoatClient.deliverMsgs();
        assert.deepEqual(await result, {id: 'MESSAGE'});
        assert.deepEqual(payload.attachments, ['FILE']);
        assert.equal(payload.embeds[0].icon_url, 'https://example.com/icon');
        await Promise.resolve();
        assert.equal(notifications[0][0], 'messageSent');
    } finally {
        Object.assign(StoatClient, {_outbox: previous.outbox, _environments: previous.environments});
    }
});

test('Stoat shuts down through the SDK event connection', async () => {
    const previous = {client: StoatClient._realClient, environments: StoatClient._environments, login: StoatClient._loginPromise};
    let disconnected = false;
    const client = {options: {autoReconnect: true}, events: {disconnect: () => { disconnected = true; }}};
    try {
        StoatClient._realClient = client;
        StoatClient._environments = {test: {}};
        await StoatClient.detachFromClient({name: 'test'});
        assert.equal(disconnected, true);
        assert.equal(client.options.autoReconnect, false);
        assert.equal(StoatClient.realClient, null);
    } finally {
        StoatClient._realClient = previous.client;
        StoatClient._environments = previous.environments;
        StoatClient._loginPromise = previous.login;
    }
});

test('Stoat handles real SDK member update and presence event snapshots', async () => {
    const {client, env, bridge, member, events} = createFixture();
    await env.connect();
    client.on('serverMemberUpdate', (current, previous) => {
        bridge.emit('serverMemberUpdate', {member: current, previousMember: previous});
    });
    client.on('userUpdate', (user, previous) => {
        bridge.emit('userUpdate', {user, previousUser: previous});
    });

    client.events.emit('event', {
        type: 'ServerMemberUpdate', id: member.id, data: {}, clear: ['Roles']
    });
    assert.ok(events.some(([name, data]) => name === 'lostRole' && data.userid === 'USER' && data.roleid === 'ROLE'));
    client.events.emit('event', {
        type: 'ServerMemberUpdate', id: member.id, data: {roles: ['ROLE']}
    });
    client.events.emit('event', {type: 'UserPresence', id: 'USER', online: false});
    assert.ok(events.some(([name, data]) => name === 'part' && data.info.reason === 'part'));
    await env.disconnect();
});

test('Stoat splits long unbroken messages within the platform limit', () => {
    const {env} = createFixture();
    const text = 'x'.repeat(5000);
    const parts = env.splitMessage(text, {maxLength: 2000});
    assert.ok(parts.every(part => part.length <= 2000));
    assert.equal(parts.join(''), text);
});
