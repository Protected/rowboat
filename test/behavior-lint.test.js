import test from 'node:test';
import assert from 'node:assert/strict';
import Grabber from '../behavior/Grabber.js';
import DuckDuckGo from '../behavior/DuckDuckGo.js';
import DiscordReactionRoles from '../behavior/DiscordReactionRoles.js';
import VRChat from '../behavior/VRChat.js';
import VRChatPhotos from '../behavior/VRChatPhotos.js';
import Users from '../behavior/Users.js';
import Radio from '../behavior/Radio.js';
import Memo from '../behavior/Memo.js';
import VRChatGroups from '../behavior/VRChatGroups.js';
import { encodeForm } from '../src/Behavior.js';

test('form encoding preserves repeated fields and legacy escaping', () => {
    assert.equal(
        encodeForm({a: " !'()*~+/%", b: [null, undefined, 1, true, {}, 1n]}),
        "a=%20!'()*~%2B%2F%25&b=&b=&b=1&b=true&b=&b=1"
    );
    assert.equal(encodeForm({empty: [], invalid: Infinity}), 'invalid=');
});

test('permission providers run concurrently', async () => {
    const users = Object.create(Users.prototype);
    const pending = [];
    users._permissionProviders = [
        () => new Promise(resolve => pending.push(resolve)),
        () => new Promise(resolve => pending.push(resolve))
    ];
    users.getHandlesById = async () => [];
    const result = users.testPermissions('chat', 'user', null, ['read', 'write'], true);
    assert.equal(pending.length, 2);
    pending[1](['write']);
    pending[0](['read']);
    assert.equal(await result, true);
});

test('missing VRChat friends are checked concurrently', async () => {
    const vrchat = Object.create(VRChat.prototype);
    vrchat._people = {one: {vrc: 'v1'}, two: {vrc: 'v2'}, known: {vrc: 'v3'}};
    vrchat._friends = {v3: {}};
    vrchat.getPerson = id => vrchat._people[id];
    const pending = new Map();
    vrchat.vrcUser = id => new Promise(resolve => pending.set(id, resolve));
    const result = vrchat.checkMissingPeopleIndividually();
    assert.deepEqual([...pending.keys()], ['v1', 'v2']);
    pending.get('v2')({friendKey: true});
    pending.get('v1')(null);
    assert.deepEqual(await result, ['one']);
});

test('VRChat group pagination requests the next page after a full page', async () => {
    const groups = Object.create(VRChatGroups.prototype);
    groups._groups = {group: {name: 'Group', members: []}, save() {}};
    const offsets = [];
    const first = Array.from({length: 100}, (_, i) => ({userId: 'user' + i, roleIds: []}));
    groups.be = () => ({
        vrcGroupMembers: async (id, count, offset) => {
            offsets.push(offset);
            return offset === 0 ? first : [{userId: 'last', roleIds: []}];
        },
        getUseridByVrc: async () => null
    });
    groups.getRolesByGroupRole = () => [];
    groups.getMultipleRolesByGroupRoles = () => [];
    groups.dqueue = () => {};
    groups.groupGreetChan = () => null;
    await groups.updateGroupMembers('group', true);
    assert.deepEqual(offsets, [0, 100]);
    assert.equal(groups._groups.group.members.length, 101);
});

test('memo reports the first invalid recipient in descriptor order', async () => {
    const memo = Object.create(Memo.prototype);
    const pending = new Map();
    memo.be = () => ({getUser: handle => new Promise(resolve => pending.set(handle, resolve))});
    memo._envExists = () => false;

    const result = memo.parseDescriptor('chat', ['=first', '&', '=second', '&', '{missing}', 'recipient']);
    assert.deepEqual([...pending.keys()], ['first', 'second']);
    pending.get('second')(null);
    pending.get('first')(null);
    assert.deepEqual(await result, {error: 2, subject: 'first'});
});

test('memo resolves recipient details without changing their order', async () => {
    const memo = Object.create(Memo.prototype);
    const pending = new Map();
    memo._envProxy = () => ({
        displayNameToId: name => new Promise(resolve => pending.set('id:' + name, resolve)),
        idToDisplayName: name => new Promise(resolve => pending.set('name:' + name, resolve))
    });

    const result = memo.parseDescriptor('chat', ['alice', '&', 'bob', 'hello']);
    assert.equal(pending.size, 4);
    pending.get('name:bob')('Bob');
    pending.get('id:bob')('2');
    pending.get('name:alice')('Alice');
    pending.get('id:alice')('1');
    const parsed = await result;
    assert.deepEqual(parsed.to.map(({userid, display}) => [userid, display]), [['1', 'Alice'], ['2', 'Bob']]);
    assert.equal(parsed.message, 'hello');
});

test('handle checks run concurrently and retain account order', async () => {
    const users = Object.create(Users.prototype);
    users._userdata = [{handle: 'first'}, {handle: 'second'}, {handle: 'third'}];
    const pending = new Map();
    users.isIdHandle = handle => new Promise(resolve => pending.set(handle, resolve));

    const result = users.getHandlesById('chat', 'user');
    assert.deepEqual([...pending.keys()], ['first', 'second', 'third']);
    pending.get('third')(true);
    pending.get('second')(false);
    pending.get('first')(true);
    assert.deepEqual(await result, ['first', 'third']);
});

test('radio checks listener opinions concurrently', async () => {
    const radio = Object.create(Radio.prototype);
    const pending = new Map();
    radio.be = () => ({
        getSongLikeability: (hash, listener) => new Promise(resolve => pending.set(listener, resolve))
    });

    const result = radio.unanimousOpinion('song', ['one', 'two'], 1);
    assert.deepEqual([...pending.keys()], ['one', 'two']);
    pending.get('two')(0);
    pending.get('one')(2);
    assert.equal(await result, false);
});

test('song offsets interpret the captured digits as numbers', () => {
    const grabber = Object.create(Grabber.prototype);
    grabber._sessionGrabs = [['first'], ['second']];
    assert.equal(grabber.parseHashArg('-'), 'first');
    assert.equal(grabber.parseHashArg('-0'), null);
    assert.equal(grabber.parseHashArg('-2'), 'second');
    assert.equal(grabber.parseHashArg('-3'), false);
});

test('empty search queries return the options object', () => {
    const search = Object.create(DuckDuckGo.prototype);
    search.param = () => 5;
    const options = search.parseQuery([]);
    assert.equal(options.query, '');
    assert.equal(options.count, 5);
});

test('roles blocked by a requirement are retried when it is granted', () => {
    const roles = Object.create(DiscordReactionRoles.prototype);
    const definitions = {
        root: {add: ['required', 'blocked']},
        required: {},
        blocked: {require: ['required']}
    };
    roles.getRole = id => definitions[id];
    const effects = roles.resolveGrantEffects('root', {roles: {cache: new Map()}});
    assert.deepEqual(Object.keys(effects.add).sort(), ['blocked', 'required', 'root']);
});

test('photo metadata recognizes the string version in the header', () => {
    const photos = Object.create(VRChatPhotos.prototype);
    assert.deepEqual(photos.lfsMetadataToObject('lfs|2|author:usr_1,Name|world:wrld_1,123,World'), {
        author: {id: 'usr_1', name: 'Name'},
        world: {id: 'wrld_1', instanceId: '123', name: 'World'}
    });
});

test('announcement updates for the same state run in order', async () => {
    const vrchat = Object.create(VRChat.prototype);
    const state = {};
    const events = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    vrchat.updateAnnStateStack = async id => {
        events.push('start ' + id);
        if (id === 'first') { await gate; }
        events.push('end ' + id);
        return id;
    };
    const first = vrchat.annStateStack('first', state);
    const second = vrchat.annStateStack('second', state);
    await Promise.resolve();
    release();
    assert.deepEqual(await Promise.all([first, second]), ['first', 'second']);
    assert.deepEqual(events, ['start first', 'end first', 'start second', 'end second']);
});

test('command dispatch passes context and reply helpers in one object', async () => {
    const {default: Commands} = await import('../behavior/Commands.js');
    const commands = new Commands('Commands');
    commands.param = name => ({
        defaultprefix: '!',
        prefixes: {},
        permissions: {},
        aliases: {}
    })[name];
    commands.be = () => ({getHandlesById: async () => ['alice']});
    commands.log = () => {};
    commands.eventLog = () => {};

    let context;
    commands.registerCommand({name: 'Example', type: 'Example'}, 'echo', {
        args: ['text']
    }, value => {
        context = value;
        return true;
    });

    const sent = [];
    const env = {
        name: 'chat',
        type: 'Discord',
        applyFormatting: value => value,
        msg: (...args) => sent.push(['msg', ...args]),
        react: (...args) => sent.push(['react', ...args])
    };
    const rawobject = {id: 'message'};
    await commands.onCommandMessage({env, type: 'regular', message: '!echo hello', authorid: 'user', channelid: 'channel', messageObject: rawobject}, {stopPropagation() {}});

    assert.deepEqual(Object.keys(context).sort(), [
        'argWords', 'args', 'channelid', 'command', 'env', 'handle', 'ok', 'priv', 'pub', 'rawobject', 'react', 'reply', 'syntaxError', 'type', 'userid'
    ]);
    assert.equal(context.env, env);
    assert.equal(context.userid, 'user');
    assert.equal(context.channelid, 'channel');
    assert.equal(context.handle, 'alice');
    assert.equal(context.type, 'regular');
    assert.equal(context.command, 'echo');
    assert.deepEqual(context.args, {text: 'hello'});
    assert.equal(context.rawobject, rawobject);

    context.reply('reply');
    context.pub('public');
    context.priv('private');
    context.react('star');
    context.ok();
    assert.deepEqual(sent, [
        ['msg', 'channel', 'reply', {reply: {messageReference: 'message', failIfNotExists: false}}],
        ['msg', 'channel', 'public'],
        ['msg', 'user', 'private'],
        ['react', rawobject, 'star'],
        ['react', rawobject, '✅']
    ]);
});

async function createCommandHarness() {
    const {default: Commands} = await import('../behavior/Commands.js');
    const commands = new Commands('Commands');
    commands.param = name => ({
        defaultprefix: '!',
        prefixes: {},
        permissions: {},
        aliases: {}
    })[name];
    commands.be = () => ({getHandlesById: async () => ['alice']});
    commands.log = () => {};
    commands.eventLog = () => {};
    const messages = [];
    const env = {
        name: 'chat',
        type: 'Discord',
        applyFormatting: value => value,
        msg: (channel, message) => messages.push(message),
        notice: (user, message) => messages.push(message)
    };
    const register = (name, args, callback, options = {}) => commands.registerCommand(
        {name: 'Example', type: 'Example'}, name, {args, ...options}, callback
    );
    const run = message => commands.onCommandMessage({env, type: 'regular', message, authorid: 'user', channelid: 'channel', messageObject: {id: 'message'}}, {stopPropagation() {}});
    return {commands, messages, register, run};
}

test('command syntax errors are requested after asynchronous work completes', async () => {
    const {register, run, messages} = await createCommandHarness();
    register('invalid', [], async ({syntaxError}) => {
        await Promise.resolve();
        syntaxError();
        syntaxError();
    });
    await run('!invalid');
    assert.deepEqual(messages, ['Syntax: !**invalid**']);
});

test('command return values do not request syntax errors', async () => {
    const {register, run, messages} = await createCommandHarness();
    register('ignored', [], () => false);
    await run('!ignored');
    assert.deepEqual(messages, []);
});

test('arguments aggregate quotes and trailing words as strings', async () => {
    const {register, run} = await createCommandHarness();
    let received;
    register('parse', ['first', {name: 'second', limit: false}], context => {
        received = context;
        return true;
    });
    await run('!parse "two words" three "four five" six');
    assert.deepEqual(received.args, {first: 'two words', second: 'three four five six'});
    assert.deepEqual(received.argWords('first'), ['two', 'words']);
    assert.deepEqual(received.argWords('second'), ['three', 'four', 'five', 'six']);
    assert.deepEqual(received.argWords('missing'), []);
});

test('all exceeded word limits are reported and the callback is skipped', async () => {
    const {register, run, messages} = await createCommandHarness();
    let called = false;
    register('limited', [{name: 'first', limit: 1}, {name: 'last', limit: 2}], () => {
        called = true;
        return true;
    });
    await run('!limited "two words" three four five');
    assert.equal(called, false);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /Argument first may contain at most 1 word\./);
    assert.match(messages[0], /Argument last may contain at most 2 words\./);
    await run('!limited one two three');
    assert.equal(called, true);
});

test('syntax shows ellipsis only for an explicitly falsy last limit', async () => {
    const {commands, register} = await createCommandHarness();
    const callback = () => true;
    register('plain', ['value'], callback);
    register('unspecified', [{name: 'value'}], callback);
    register('unlimited', [{name: 'value', limit: false}], callback);
    register('zero', [{name: 'value', limit: 0}], callback);
    register('bounded', [{name: 'first', limit: false}, {name: 'last', limit: 2}], callback);
    assert.equal(commands.buildCommandSyntax('plain'), '**plain** *VALUE*');
    assert.equal(commands.buildCommandSyntax('unspecified'), '**unspecified** *VALUE*');
    assert.equal(commands.buildCommandSyntax('unlimited'), '**unlimited** *VALUE* ...');
    assert.equal(commands.buildCommandSyntax('zero'), '**zero** *VALUE* ...');
    assert.equal(commands.buildCommandSyntax('bounded'), '**bounded** *FIRST* *LAST*');
});
