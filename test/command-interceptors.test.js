import test from 'node:test';
import assert from 'node:assert/strict';
import Commands, {CommandInterceptor} from '../behavior/Commands.js';

function createCommands() {
    const commands = new Commands('Commands');
    const logs = [];
    commands.param = name => ({
        defaultprefix: '!',
        prefixes: {other: '?'},
        permissions: {},
        aliases: {}
    })[name];
    commands.log = (...args) => logs.push(args);
    commands.eventLog = (...args) => logs.push(args);
    return {commands, logs};
}

const example = {name: 'Example', type: 'Example'};

test('interceptors receive each descriptor once in registration order, including replay', () => {
    const {commands, logs} = createCommands();
    const calls = [];
    const interceptor = name => ({
        name,
        notifyNewCommand(...args) {
            assert.equal(args.length, 1);
            assert.equal('callback' in args[0], false);
            calls.push([name, args[0].command, args[0].id]);
            args[0].description = 'changed copy';
        }
    });
    const first = interceptor('first');
    const second = interceptor('second');
    commands.registerCommand(example, 'one', {description: 'original'}, () => {});
    commands.registerInterceptor(first);
    commands.registerCommand(example, 'two words', () => {});
    commands.registerInterceptor(second);
    assert.equal(commands.registerInterceptor(first), false);
    commands.registerCommand(example, 'three', () => {});
    assert.deepEqual(calls, [
        ['first', 'one', 0], ['first', 'two words', 1],
        ['second', 'one', 0], ['second', 'two words', 1],
        ['first', 'three', 2], ['second', 'three', 2]
    ]);
    assert.equal(commands.getCommand('one').description, 'original');
    assert.equal(logs.filter(([level, message]) => level === 'info' && message.includes('interceptor')).length, 2);

    // A second callback shares the existing command and its ID.
    commands.registerCommand({name: 'Other', type: 'Example'}, 'one', () => {});
    assert.equal(calls.length, 6);
    assert.equal(commands.getCommand('one').id, 0);
    commands.unregisterCommand('two words');
    commands.registerCommand(example, 'two words', () => {});
    assert.deepEqual(calls.slice(-2), [['first', 'two words', 3], ['second', 'two words', 3]]);
});

test('removing a command notifies interceptors with separate callback-free copies', () => {
    const {commands, logs} = createCommands();
    const calls = [];
    for (const name of ['first', 'second']) {
        commands.registerInterceptor({
            notifyRemovedCommand(...args) {
                calls.push({name, args, present: !!commands.getCommand('group run')});
                args[0].description = name;
            }
        });
    }

    commands.registerCommand(example, 'group run', {description: 'original'}, () => {});
    const descriptor = commands.getCommand('group run');
    assert.equal(commands.unregisterCommand('group run'), true);
    assert.equal(commands.unregisterCommand('group run'), false);
    assert.deepEqual(calls.map(({name, present}) => [name, present]), [['first', false], ['second', false]]);
    for (const {args} of calls) {
        assert.equal(args.length, 1);
        assert.equal(args[0].id, descriptor.id);
        assert.equal('callback' in args[0], false);
    }
    assert.equal(descriptor.description, 'original');
    assert.notEqual(calls[0].args[0], calls[1].args[0]);
    assert.equal(logs.some(([level]) => level === 'error'), false);
});

test('chat validation preserves permission and syntax feedback ordering', async () => {
    const {commands, logs} = createCommands();
    const sent = [];
    const env = {
        name: 'other', type: 'Discord',
        applyFormatting: value => value,
        msg: (...args) => sent.push(['msg', ...args]),
        notice: (...args) => sent.push(['notice', ...args])
    };
    let allowed = false;
    const checks = [];
    commands.be = () => ({
        getHandlesById: async () => ['alice'],
        testPermissions: async (...args) => { checks.push(args); return allowed; }
    });
    const received = [];
    commands.registerCommand(example, 'group run', {
        args: [{name: 'first', limit: 1}, 'rest'],
        permissions: ['admin'], types: ['regular']
    }, context => received.push(context));
    const descriptor = commands.getCommand('group run');
    const context = {env, type: 'regular', authorid: 'user', channelid: 'channel', messageObject: {id: 'msg'}};
    let stopped = 0;
    const run = message => commands.onCommandMessage({...context, message}, {stopPropagation() { stopped++; }});

    await run('?group run "two words"');
    assert.equal(sent.length, 0);
    assert.equal(received.length, 0);
    assert.equal(checks.length, 1);
    assert.match(logs.at(-1).at(-1), /Failed permission check/);
    allowed = true;
    await run('?group run "two words"');
    assert.match(sent[0][2], /Syntax: \?\*\*group run\*\*/);
    await run('?GROUP RUN |Example| one "two words" three');
    assert.deepEqual(received[0].args, {first: 'one', rest: 'two words three'});
    assert.equal(received[0].handle, 'alice');
    assert.equal(stopped, 3);

    await commands.executeCommand(descriptor.id, {first: 'one', rest: 'two'}, context);
    assert.deepEqual(received[1].args, {first: 'one', rest: 'two'});
    commands.unregisterCommand('group run');
    assert.equal(await commands.executeCommand(descriptor.id, {}, context), undefined);
});

test('chat rejects invalid invocations before calling executeCommand', async () => {
    const {commands} = createCommands();
    const sent = [];
    const env = {
        name: 'chat', type: 'Discord',
        applyFormatting: value => value,
        msg: (...args) => sent.push(args)
    };
    commands.be = () => ({getHandlesById: async () => []});
    let executions = 0;
    const execute = commands.executeCommand.bind(commands);
    commands.executeCommand = (...args) => { executions++; return execute(...args); };
    commands.registerCommand(example, 'run', {
        args: [{name: 'value', limit: 1}], environments: ['Discord'], types: ['regular']
    }, () => {});
    const context = {env, type: 'regular', authorid: 'user', channelid: 'channel', messageObject: {id: 'msg'}};
    const run = (message, overrides = {}) => commands.onCommandMessage(
        {...context, ...overrides, message}, {stopPropagation() {}}
    );
    await run('!run');
    await run('!run "two words"');
    await run('!run value', {type: 'private'});
    await run('!run value', {env: {...env, type: 'Other'}});
    assert.equal(executions, 0);
    assert.equal(sent.length, 2);
    await run('!run value');
    assert.equal(executions, 1);
});

test('direct execution checks permissions without producing chat syntax feedback', async () => {
    const {commands} = createCommands();
    const sent = [];
    const env = {name: 'chat', type: 'Discord', msg: (...args) => sent.push(args)};
    let allowed = false;
    commands.be = () => ({
        getHandlesById: async () => [],
        testPermissions: async () => allowed
    });
    let calls = 0;
    commands.registerCommand(example, 'run', {
        args: [{name: 'value', limit: 1}], permissions: ['admin'], environments: ['Other'], types: ['private']
    }, ({syntaxError}) => { calls++; syntaxError(); });
    const id = commands.getCommand('run').id;
    const context = {env, type: 'regular', authorid: 'user', channelid: 'channel', messageObject: {id: 'msg'}};
    await commands.executeCommand(id, {value: 'two words'}, context);
    assert.equal(calls, 0);
    allowed = true;
    let reported = 0;
    assert.equal(await commands.executeCommand(id, {value: 'two words'}, context, {
        targetmod: 'Example',
        responses: {reportSyntaxError: () => { reported++; }}
    }), undefined);
    assert.equal(calls, 1);
    assert.equal(reported, 1);
    assert.deepEqual(sent, []);
});

test('execution reports syntax only when the callback requests it and logs the outcome', async () => {
    const {commands, logs} = createCommands();
    const env = {name: 'chat', type: 'Discord'};
    commands.be = () => ({getHandlesById: async () => []});
    let reject = false;
    commands.registerCommand(example, 'run', {args: ['value']}, async ({syntaxError}) => {
        await Promise.resolve();
        if (reject) { syntaxError(); syntaxError(); }
    });
    const id = commands.getCommand('run').id;
    const context = {env, type: 'regular', authorid: 'user', channelid: 'channel'};
    let reported = 0;
    const options = {responses: {reportSyntaxError: () => { reported++; }}};
    assert.equal(await commands.executeCommand(id, {value: 'one'}, context, options), undefined);
    assert.equal(reported, 0);
    assert.equal(logs.at(-1).at(-1), 'run ("one")');
    reject = true;
    await commands.executeCommand(id, {value: 'two'}, context, options);
    assert.equal(reported, 1);
    assert.match(logs.at(-1).at(-1), /Rejected by handler of \|Example\|/);
    await commands.executeCommand(id, {value: 'three'}, context);
    assert.equal(reported, 1);
});

test('interceptor base declares Commands and registers itself', async () => {
    const interceptor = new CommandInterceptor('Example', 'MyInterceptor');
    let registered;
    const opt = {
        config: {
            loadBehaviorConfig() {},
            setBehaviorDefaults() {},
            getBehaviorCommonConfig: () => ({}),
            getBehaviorConfig: () => ({Commands: 'Commands'})
        },
        beExists: (name, type) => name === 'Commands' && type === 'Commands',
        beProxy: () => ({registerInterceptor: async value => { registered = value; }})
    };
    assert.deepEqual(interceptor.requiredBehaviors, {Commands: 'Commands'});
    assert.equal(interceptor.initialize(opt), true);
    assert.equal(registered, interceptor);
});
