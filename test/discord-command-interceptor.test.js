import test from 'node:test';
import assert from 'node:assert/strict';
import {ApplicationCommandOptionType as OptionType, ApplicationCommandType, InteractionContextType, MessageFlags} from 'discord.js';

import Commands from '../behavior/Commands.js';
import DiscordInterceptor, {planDiscordCommands} from '../behavior/CommandInterceptorDiscordCommands.js';

function descriptor(command, args = [], extra = {}) {
    return {command, args, targets: ['Example'], description: command, ...extra};
}

test('Discord layout groups commands and flattens executable parents and deep paths', () => {
    const plan = planDiscordCommands([
        descriptor('song'), descriptor('song kw'), descriptor('song kw add', ['name']),
        descriptor('song list'), descriptor('song kw add extra'), descriptor('song-run'),
        descriptor('echo', [{name: 'Target Behavior'}, 'text'], {minArgs: 1, targets: ['A', 'B']})
    ]);
    assert.deepEqual(plan.errors, []);
    assert.deepEqual([...plan.routes.keys()].sort(), [
        'echo', 'song kw', 'song kw-add-extra', 'song kw-add', 'song list', 'song-run', 'song-run-2'
    ].sort());
    const song = plan.commands.find(command => command.name === 'song');
    assert.equal(song.options.find(option => option.name === 'kw').type, OptionType.Subcommand);
    const echo = plan.commands.find(command => command.name === 'echo');
    assert.deepEqual(echo.options.map(option => [option.name, option.required]), [
        ['target-behavior', true], ['text', false], ['target-behavior-2', false]
    ]);
    assert.deepEqual(plan.routes.get('echo').names.map(option => option.original), ['Target Behavior', 'text']);
    assert.deepEqual(echo.options.at(-1).choices.map(choice => choice.value), ['A', 'B']);
});

test('Discord layout retains group prefixes when flattening deeper paths', () => {
    const plan = planDiscordCommands([
        descriptor('admin user list'), descriptor('admin user list all'),
        descriptor('admin user list-all'), descriptor('admin role'),
        descriptor('admin role add'), descriptor('admin role add all')
    ]);

    assert.deepEqual(plan.errors, []);
    assert.deepEqual([...plan.routes.keys()].sort(), [
        'admin user list', 'admin user list-all', 'admin user list-all-2',
        'admin role', 'admin role-add', 'admin role-add-all'
    ].sort());
    const admin = plan.commands.find(command => command.name === 'admin');
    assert.equal(admin.options.find(option => option.name === 'user').type, OptionType.SubcommandGroup);
    assert.equal(admin.options.find(option => option.name === 'role').type, OptionType.Subcommand);
});

test('Discord layout reports commands that exceed the option limit', () => {
    const plan = planDiscordCommands([descriptor('too-many', Array.from({length: 26}, (_, index) => 'arg' + index))]);
    assert.equal(plan.commands.length, 0);
    assert.match(plan.errors[0], /More than 25 arguments/);
});

function createHarness() {
    const commands = new Commands('Commands');
    commands.param = name => ({defaultprefix: '!', prefixes: {}, aliases: {}, permissions: {}})[name];
    commands.log = () => {};
    commands.eventLog = () => {};
    commands.be = () => ({getHandlesById: async () => ['alice'], testPermissions: async () => true});
    const interceptor = new DiscordInterceptor('Slash');
    const remote = new Map();
    const operations = [];
    let nextId = 0;
    const manager = {
        fetch: async () => new Map(remote),
        create: async data => {
            operations.push(['create', data.name]);
            const entry = {...data, id: String(nextId++)};
            remote.set(entry.id, entry);
            return entry;
        },
        edit: async (id, data) => {
            operations.push(['edit', data.name]);
            remote.set(id, {...data, id});
        },
        delete: async id => { operations.push(['delete', id]); remote.delete(id); },
        set: async entries => {
            operations.push(['set', entries]);
            remote.clear();
            for (const data of entries) {
                const entry = {...data, id: String(nextId++)};
                remote.set(entry.id, entry);
            }
        }
    };
    // Discord.js fetch returns a Collection with find().
    manager.fetch = async () => ({size: remote.size, find: predicate => [...remote.values()].find(predicate)});
    const env = {
        name: 'chat', type: 'Discord', server: {id: 'guild', commands: manager},
        client: {on() {}},
        param: async () => false,
        applyFormatting: value => String(value)
    };
    interceptor.denvOverride = env;
    Object.defineProperty(interceptor, 'denv', {get: () => env, configurable: true});
    interceptor.be = () => commands;
    interceptor.log = () => {};
    commands.registerInterceptor(interceptor);
    interceptor.scheduleSync = () => {};
    interceptor.connected(env);
    return {commands, interceptor, env, remote, operations};
}

function interaction(commandName, values, group = null, sub = null) {
    const calls = [];
    return {
        calls, commandName, guildId: 'guild', channelId: 'channel', user: {id: 'user'},
        isChatInputCommand: () => true,
        options: {
            getSubcommandGroup: () => group, getSubcommand: () => sub,
            getString: name => values[name] ?? null
        },
        reply: async payload => { calls.push(['reply', payload]); },
        deferReply: async payload => { calls.push(['defer', payload]); },
        editReply: async payload => { calls.push(['edit', payload]); },
        followUp: async payload => { calls.push(['follow', payload]); },
        deleteReply: async () => { calls.push(['delete']); }
    };
}

test('slash callbacks and command logs receive the connected environment', async () => {
    const {commands, interceptor, env} = createHarness();
    const entries = [];
    env.idToDisplayName = id => id === 'user' ? 'Alice' : id;
    env.channelIdToDisplayName = () => 'general';

    // Cross-module proxy methods normally return promises.
    const proxy = new Proxy(env, {
        get(target, key) {
            if (key === 'idToDisplayName' || key === 'channelIdToDisplayName') {
                return async (...args) => target[key](...args);
            }
            return target[key];
        }
    });
    Object.defineProperty(interceptor, 'denv', {get: () => proxy});
    interceptor.connected(env);
    commands.eventLog = Commands.prototype.eventLog;
    commands.optBeExists = () => true;
    commands.be = name => name === 'EventLogger'
        ? {templateWrite: (...args) => entries.push(args)}
        : {getHandlesById: async () => ['alice']};
    commands.registerCommand({name: 'Example', type: 'Example'}, 'roll', ({env: commandEnv, userid, reply}) => {
        reply(commandEnv.idToDisplayName(userid) + ': 7');
    });
    await interceptor.syncCommands();
    const input = interaction('roll', {});
    await interceptor.onInteraction(input);
    assert.deepEqual(input.calls[1], ['edit', {content: 'Alice: 7'}]);
    assert.equal(entries[0][2].user, 'Alice');
    assert.equal(entries[0][2].channel, 'general');
});

test('slash sync and interaction dispatch use named arguments and interaction replies', async () => {
    const {commands, interceptor, remote, operations} = createHarness();
    const received = [];
    const behavior = {name: 'Example', type: 'Example'};
    commands.registerCommand(behavior, 'group run', {
        args: [{name: 'first', limit: 1}, 'rest'], minArgs: 1, environments: ['Discord']
    }, async context => {
        received.push(context);
        context.reply('result');
        context.priv('private');
    });
    commands.registerCommand({name: 'Other', type: 'Example'}, 'group run', () => {});
    commands.registerCommand(behavior, 'hidden', {environments: ['Other']}, () => {});
    await interceptor.syncCommands();
    assert.deepEqual(operations, [['create', 'group']]);
    await interceptor.syncCommands();
    assert.equal(operations.length, 1);
    assert.equal([...remote.values()][0].type, ApplicationCommandType.ChatInput);

    const missing = interaction('group', {first: 'one'}, null, 'run');
    await interceptor.onInteraction(missing);
    assert.match(missing.calls[0][1].content, /Choose a target/);
    const input = interaction('group', {first: 'one', rest: 'two words', 'target-behavior': 'Example'}, null, 'run');
    await interceptor.onInteraction(input);
    assert.deepEqual(received[0].args, {first: 'one', rest: 'two words'});
    assert.deepEqual(input.calls, [
        ['defer', {flags: MessageFlags.Ephemeral}], ['edit', {content: 'result'}],
        ['follow', {content: 'private', flags: MessageFlags.Ephemeral}]
    ]);

    commands.unregisterCommand('group run');
    await interceptor.syncCommands();
    assert.equal(remote.size, 0);
});

test('slash syntax errors are ephemeral and other guilds are ignored', async () => {
    const {commands, interceptor} = createHarness();
    let called = 0;
    commands.registerCommand({name: 'Example', type: 'Example'}, 'check', {
        args: [{name: 'value', limit: 1}]
    }, ({syntaxError}) => { called++; syntaxError(); });
    await interceptor.syncCommands();
    const invalid = interaction('check', {value: 'two words'});
    await interceptor.onInteraction(invalid);
    assert.equal(called, 0);
    assert.equal(invalid.calls[0][1].flags, MessageFlags.Ephemeral);
    const valid = interaction('check', {value: 'one'});
    await interceptor.onInteraction(valid);
    assert.equal(called, 1);
    assert.deepEqual(valid.calls.slice(1), [
        ['edit', {content: 'Syntax: /check'}]
    ]);
    const other = interaction('check', {value: 'one'});
    other.guildId = 'other';
    await interceptor.onInteraction(other);
    assert.deepEqual(other.calls, []);
});

test('removing a command invalidates its route and updates the published group', async () => {
    const {commands, interceptor, remote, operations} = createHarness();
    const behavior = {name: 'Example', type: 'Example'};
    let calls = 0;
    commands.registerCommand(behavior, 'group first', () => { calls++; });
    commands.registerCommand(behavior, 'group second', () => {});
    await interceptor.syncCommands();

    commands.unregisterCommand('group first');
    const removed = interaction('group', {}, null, 'first');
    await interceptor.onInteraction(removed);
    assert.deepEqual(removed.calls, []);
    assert.equal(calls, 0);

    await interceptor.syncCommands();
    assert.deepEqual(operations.at(-1), ['edit', 'group']);
    assert.deepEqual([...remote.values()][0].options.map(option => option.name), ['second']);

    commands.unregisterCommand('group second');
    await interceptor.syncCommands();
    assert.equal(remote.size, 0);
    assert.equal(interceptor._descriptors.size, 0);
});

test('shutdown clears guild and global commands, including stale entries', async () => {
    const {commands, interceptor, env, remote, operations} = createHarness();
    const global = new Map([['old', {name: 'old'}]]);
    env.server.client = {application: {commands: {set: async entries => {
        assert.deepEqual(entries, []);
        global.clear();
    }}}};
    remote.set('old', {name: 'old'});
    commands.registerCommand({name: 'Example', type: 'Example'}, 'current', () => {});
    await interceptor.syncCommands();
    assert.equal(remote.size, 2);

    await interceptor.shutdownCommands();
    assert.equal(remote.size, 0);
    assert.equal(global.size, 0);
    assert.deepEqual(operations.at(-1), ['set', []]);
    await interceptor.syncCommands();
    assert.equal(remote.size, 0);
});

test('shutdown waits for an in-flight publication before clearing commands', async () => {
    const {commands, interceptor, env, remote, operations} = createHarness();
    let start;
    let release;
    const started = new Promise(resolve => { start = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const manager = env.server.commands;
    const create = manager.create;
    manager.create = async data => {
        start();
        await gate;
        return create(data);
    };
    commands.registerCommand({name: 'Example', type: 'Example'}, 'current', () => {});
    const sync = interceptor.syncCommands();
    await started;
    const shutdown = interceptor.shutdownCommands();
    release();
    await Promise.all([sync, shutdown]);
    assert.deepEqual(operations, [['create', 'current'], ['set', []]]);
    assert.equal(remote.size, 0);
});

test('startup installs routes before waiting for Discord and publishes an empty scope in bulk', async () => {
    const {commands, interceptor, env, remote, operations} = createHarness();
    const behavior = {name: 'Example', type: 'Example'};
    let calls = 0;
    commands.registerCommand(behavior, 'first', ({reply}) => { calls++; reply('ready'); });
    commands.registerCommand(behavior, 'second', () => {});

    const manager = env.server.commands;
    const fetch = manager.fetch;
    let start;
    let release;
    const started = new Promise(resolve => { start = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    manager.fetch = async () => { start(); await gate; return fetch(); };
    const sync = interceptor.syncCommands();
    await started;

    // A previously published command can be used while the REST request waits.
    const input = interaction('first', {});
    await interceptor.onInteraction(input);
    assert.equal(calls, 1);
    assert.equal(input.calls[0][0], 'defer');
    assert.deepEqual(input.calls[1], ['edit', {content: 'ready'}]);

    release();
    await sync;
    assert.equal(remote.size, 2);
    assert.equal(operations.length, 1);
    assert.equal(operations[0][0], 'set');
    assert.equal(operations[0][1].length, 2);
});

test('private messages use separate global BotDM commands only when enabled', async () => {
    const {commands, interceptor, env, remote} = createHarness();
    const global = new Map();
    const manager = {
        fetch: async () => ({find: predicate => [...global.values()].find(predicate)}),
        create: async data => { global.set(data.name, {...data, id: data.name}); },
        edit: async (id, data) => { global.set(id, {...data, id}); },
        delete: async id => { global.delete(id); }
    };
    env.server.client = {application: {commands: manager}};
    let enabled = false;
    env.param = async () => enabled;
    const received = [];
    const behavior = {name: 'Example', type: 'Example'};
    commands.registerCommand(behavior, 'both', () => {});
    commands.registerCommand(behavior, 'guild', {types: ['regular']}, () => {});
    commands.registerCommand(behavior, 'reload', {types: ['private']}, context => {
        received.push(context);
        context.reply('reloaded');
    });
    await interceptor.syncCommands();
    assert.equal(global.size, 0);
    assert.deepEqual([...remote.values()].map(item => item.name).sort(), ['both', 'guild']);
    enabled = true;
    await interceptor.syncCommands();
    assert.deepEqual([...global.keys()].sort(), ['both', 'reload']);
    assert.deepEqual(global.get('reload').contexts, [InteractionContextType.BotDM]);
    const dm = interaction('reload', {});
    dm.guildId = null;
    dm.context = InteractionContextType.BotDM;
    await interceptor.onInteraction(dm);
    assert.equal(received[0].type, 'private');
    assert.equal(received[0].channelid, 'user');
    assert.deepEqual(dm.calls, [['defer', {flags: MessageFlags.Ephemeral}], ['edit', {content: 'reloaded'}]]);
    const guild = interaction('reload', {});
    await interceptor.onInteraction(guild);
    assert.deepEqual(guild.calls, []);

    commands.unregisterCommand('both');
    await interceptor.syncCommands();
    assert.deepEqual([...global.keys()], ['reload']);
    assert.deepEqual([...remote.values()].map(item => item.name), ['guild']);

    enabled = false;
    await interceptor.syncCommands();
    assert.equal(global.size, 0);
    const disabled = interaction('reload', {});
    disabled.guildId = null;
    disabled.context = InteractionContextType.BotDM;
    await interceptor.onInteraction(disabled);
    assert.deepEqual(disabled.calls, []);
});

test('slash responses bundle text per endpoint and only pub sends to the channel', async () => {
    const {commands, interceptor, env} = createHarness();
    const publicMessages = [];
    env.msg = async (...args) => publicMessages.push(args);
    commands.registerCommand({name: 'Example', type: 'Example'}, 'bundle', ({reply, pub, priv, ok}) => {
        reply('first');
        reply('second');
        pub('public one');
        pub('public two');
        priv('private one');
        priv('private two');
        ok();
        reply({embeds: [{description: 'An embed'}]});
    });
    await interceptor.syncCommands();
    const input = interaction('bundle', {});
    await interceptor.onInteraction(input);
    assert.deepEqual(publicMessages, [['channel', {content: 'public one\npublic two'}]]);
    assert.deepEqual(input.calls, [
        ['defer', {flags: MessageFlags.Ephemeral}],
        ['edit', {content: 'first\nsecond'}],
        ['follow', {content: 'private one\nprivate two', flags: MessageFlags.Ephemeral}],
        ['follow', {content: '✅', flags: MessageFlags.Ephemeral}],
        ['follow', {embeds: [{description: 'An embed'}], flags: MessageFlags.Ephemeral}]
    ]);
});

test('slash responses flush for awaited replies and split long text', async () => {
    const {commands, interceptor} = createHarness();
    commands.registerCommand({name: 'Example', type: 'Example'}, 'long', async ({reply}) => {
        await reply('ready');
        reply('x'.repeat(4000));
    });
    await interceptor.syncCommands();
    const input = interaction('long', {});
    await interceptor.onInteraction(input);
    assert.equal(input.calls[1][1].content, 'ready');
    const parts = input.calls.slice(2).map(([, payload]) => payload.content);
    assert.deepEqual(parts.map(part => part.length), [1900, 1900, 200]);
    assert.equal(parts.join(''), 'x'.repeat(4000));
});

test('public-only responses remove the deferred ephemeral placeholder', async () => {
    const {commands, interceptor, env} = createHarness();
    const publicMessages = [];
    env.msg = async (...args) => publicMessages.push(args);
    commands.registerCommand({name: 'Example', type: 'Example'}, 'announce', ({pub}) => {
        pub({content: 'one'});
        pub('two');
    });
    await interceptor.syncCommands();
    const input = interaction('announce', {});
    await interceptor.onInteraction(input);
    assert.deepEqual(publicMessages, [['channel', {content: 'one\ntwo'}]]);
    assert.deepEqual(input.calls, [['defer', {flags: MessageFlags.Ephemeral}], ['delete']]);
});
