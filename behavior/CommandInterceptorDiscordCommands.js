import {ApplicationCommandOptionType as OptionType, ApplicationCommandType, ChannelType, InteractionContextType, MessageFlags} from 'discord.js';

import {CommandInterceptor} from './Commands.js';

const VALID_NAME = /^[a-z0-9_-]{1,32}$/;
const MAX_OPTIONS = 25;
const MAX_MESSAGE_LENGTH = 1900;
const RESPONSE_BATCH_DELAY = 100;

function slug(value) {
    return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'command';
}

function description(value, fallback) {
    return (value || fallback).slice(0, 100);
}

function uniqueName(base, used) {
    let name = slug(base);
    let suffix = 1;

    while (used.has(name)) {
        const ending = '-' + (++suffix);
        name = slug(base).slice(0, 32 - ending.length) + ending;
    }
    used.add(name);
    return name;
}

// Build a Discord command layout, keeping the longest usable group prefix.
export function planDiscordCommands(descriptors) {
    const roots = new Map();
    const flattened = [];
    const commands = [];
    const errors = [];

    for (const descriptor of descriptors) {
        const words = descriptor.command.toLowerCase().split(' ');

        if (words.some(word => !VALID_NAME.test(word))) {
            flattened.push({descriptor, name: descriptor.command.replace(/ +/g, '-')});
            continue;
        }
        let children = roots;
        let node;

        for (const word of words) {
            if (!children.has(word)) { children.set(word, {children: new Map(), descriptor: null}); }

            node = children.get(word);
            children = node.children;
        }
        node.descriptor = descriptor;
    }

    const usedRoots = new Set(roots.keys());
    const routes = new Map();

    const addLeaf = (descriptor, path) => {
        const specs = descriptor.args.map(arg => typeof arg === 'string' ? {name: arg} : arg);
        if (specs.length > MAX_OPTIONS) { throw new Error('More than 25 arguments'); }

        const used = new Set();
        const minArgs = typeof descriptor.minArgs === 'number' ? descriptor.minArgs : specs.length;
        const names = specs.map(spec => ({
            name: uniqueName(spec.name, used), original: spec.name, limit: spec.limit
        }));

        const options = names.map(({name}, index) => ({
            type: OptionType.String, name, description: description(specs[index].name, 'Argument'),
            required: index < minArgs
        }));

        let targetOption;

        if (descriptor.targets.length > 1) {
            if (options.length === MAX_OPTIONS) { throw new Error('No room for target option'); }

            targetOption = uniqueName('target-behavior', used);

            const option = {
                type: OptionType.String, name: targetOption,
                description: 'Behavior whose command callback should run', required: false
            };

            if (descriptor.targets.length <= MAX_OPTIONS && descriptor.targets.every(name => name.length <= 100)) {
                option.choices = descriptor.targets.map(name => ({name, value: name}));
            }

            options.push(option);
        }

        routes.set(path.join(' '), {descriptor, names, targetOption});
        return options;
    };

    const makeLeaf = (descriptor, path, type) => ({
        type, name: path.at(-1), description: description(descriptor.description, descriptor.command),
        options: addLeaf(descriptor, path)
    });

    const addStandalone = (descriptor, base) => {
        const name = uniqueName(base, usedRoots);

        try {
            commands.push(makeLeaf(descriptor, [name], ApplicationCommandType.ChatInput));
        } catch (error) {
            errors.push(descriptor.command + ': ' + error.message);
        }
    };

    const collect = (node, path = []) => [
        ...(node.descriptor ? [{descriptor: node.descriptor, path}] : []),
        ...[...node.children].flatMap(([word, child]) => collect(child, [...path, word]))
    ];

    const appendLeaf = (options, descriptor, path) => {
        try {
            options.push(makeLeaf(descriptor, path, OptionType.Subcommand));
        } catch (error) {
            errors.push(descriptor.command + ': ' + error.message);
        }
    };

    for (const [root, node] of roots) {
        if (!node.children.size) {
            try {
                commands.push(makeLeaf(node.descriptor, [root], ApplicationCommandType.ChatInput));
            } catch (error) {
                errors.push(node.descriptor.command + ': ' + error.message);
            }

            continue;
        }

        // A group can contain only subcommands. An executable child keeps
        // its name, and its descendants share the root's subcommand list.
        const branches = [...node.children].map(([sub, child]) => ({
            sub, child, descendants: collect(child).filter(item => item.path.length)
        }));
        const optionCount = branches.reduce((count, {child, descendants}) =>
            count + (child.descriptor ? 1 + descendants.length : 1), 0);
        const oversizedGroup = branches.some(({child, descendants}) => !child.descriptor && descendants.length > MAX_OPTIONS);

        if (optionCount > MAX_OPTIONS || oversizedGroup) {
            for (const {descriptor, path} of collect(node)) {
                flattened.push({descriptor, name: [root, ...path].join('-')});
            }

            continue;
        }

        if (node.descriptor) { addStandalone(node.descriptor, root + '-run'); }

        const options = [];
        const usedSubs = new Set(node.children.keys());

        for (const {sub, child, descendants} of branches) {
            if (child.descriptor) {
                appendLeaf(options, child.descriptor, [root, sub]);

                for (const {descriptor, path} of descendants) {
                    const name = uniqueName([sub, ...path].join('-'), usedSubs);
                    appendLeaf(options, descriptor, [root, name]);
                }
            } else {
                const suboptions = [];
                const usedLeaves = new Set(child.children.keys());

                for (const {descriptor, path} of descendants) {
                    const name = path.length === 1 ? path[0] : uniqueName(path.join('-'), usedLeaves);
                    appendLeaf(suboptions, descriptor, [root, sub, name]);
                }

                if (suboptions.length) {
                    options.push({type: OptionType.SubcommandGroup, name: sub, description: sub, options: suboptions});
                }
            }
        }

        if (options.length) {
            commands.push({type: ApplicationCommandType.ChatInput, name: root, description: 'Commands for ' + root, options});
        }
    }

    for (const {descriptor, name} of flattened) { addStandalone(descriptor, name); }

    return {commands, routes, errors};
}

function interactionPath(interaction) {
    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand(false);

    return [interaction.commandName, group, sub].filter(Boolean).join(' ');
}

function comparableOptions(options = []) {
    return options.map(option => ({
        type: option.type, name: option.name, description: option.description,
        required: !!option.required,
        choices: (option.choices ?? []).map(({name, value}) => ({name, value})),
        options: comparableOptions(option.options)
    }));
}

function matchesCommand(existing, desired) {
    return existing.description === desired.description &&
        (!desired.contexts || JSON.stringify(existing.contexts) === JSON.stringify(desired.contexts)) &&
        JSON.stringify(comparableOptions(existing.options)) === JSON.stringify(comparableOptions(desired.options));
}

// Convert common Rowboat message values into Discord interaction payloads.
function responsePayload(env, value) {
    if (typeof value !== 'object' || value === null) { return {content: env.applyFormatting(value)}; }

    if (value.data !== undefined) { return {embeds: [value]}; }
    if (value.size !== undefined || value.attachment !== undefined) { return {files: [value]}; }

    return {...value};
}

// Split long text at a nearby boundary when possible, keeping each Discord
// message within the same text limit used by DiscordClient.
function splitResponseText(text) {
    const parts = [];

    while (text.length > MAX_MESSAGE_LENGTH) {
        let end = text.lastIndexOf('\n', MAX_MESSAGE_LENGTH);

        if (end < MAX_MESSAGE_LENGTH / 2) { end = text.lastIndexOf(' ', MAX_MESSAGE_LENGTH); }
        if (end < MAX_MESSAGE_LENGTH / 2) { end = MAX_MESSAGE_LENGTH; }
        if (/[\uD800-\uDBFF]/.test(text[end - 1])) { end--; }

        parts.push(text.slice(0, end));
        text = text.slice(end + (text[end] === '\n' || text[end] === ' ' ? 1 : 0));
    }

    if (text) { parts.push(text); }

    return parts;
}

// Batch text by response endpoint. Non-text payloads are sent individually.
function createResponseBuffer(env, deliver, logError) {
    let batches = [];
    let timer = null;
    let delivery = Promise.resolve();
    const latest = new Map();

    const flush = () => {
        clearTimeout(timer);
        timer = null;

        const pending = batches;
        batches = [];
        latest.clear();

        for (const batch of pending) {
            delivery = delivery.then(() => deliver(batch.endpoint, batch.payload))
                .catch(logError)
                .then(() => { for (const resolve of batch.resolves) { resolve(); } });
        }

        return delivery;
    };

    const send = (endpoint, value) => {
        const payload = responsePayload(env, value);
        const textOnly = typeof payload.content === 'string' && Object.keys(payload).length === 1;
        const parts = textOnly ? splitResponseText(payload.content) : [null];
        const waits = [];

        for (const part of parts) {
            let batch = latest.get(endpoint);

            if (part === null || !batch || batch.text.length + 1 + part.length > MAX_MESSAGE_LENGTH) {
                batch = {endpoint, payload: part === null ? payload : {content: part}, text: part ?? '', resolves: []};
                batches.push(batch);

                if (part === null) {
                    latest.delete(endpoint);
                } else {
                    latest.set(endpoint, batch);
                }
            } else {
                batch.text += '\n' + part;
                batch.payload.content = batch.text;
            }

            waits.push(new Promise(resolve => batch.resolves.push(resolve)));
        }

        // A timer also flushes when a command awaits a response mid-execution.
        if (!timer && batches.length) { timer = setTimeout(flush, RESPONSE_BATCH_DELAY); }

        return Promise.all(waits);
    };

    return {send, flush};
}

export default class CommandInterceptorDiscordCommands extends CommandInterceptor {

    get description() { return "Expose registered text commands as Discord slash commands"; }

    get requiredEnvironments() { return {Discord: 'Discord'}; }

    get isMultiInstanceable() { return true; }

    get denv() { return this.env('Discord'); }

    constructor(name) {
        super('DiscordCommands', name);

        this._descriptors = new Map();
        this._routes = new Map();
        this._managed = new Set();
        this._privateRoutes = new Map();
        this._privateManaged = new Set();

        this._privateEnabled = false;
        this._connected = false;
        this._client = null;
        this._discordEnv = null;

        this._timer = null;
        this._syncing = false;
        this._syncTask = null;
        this._dirty = false;
        this._interval = null;
        this._stopped = false;

        this._guildCommands = null;
        this._globalCommands = null;
    }

    initialize(opt) {
        if (!super.initialize(opt)) { return false; }

        this.denv.on('connected', ({env}) => this.connected(env), this);
        this.denv.on('disconnected', () => {
            this._connected = false;
            this._discordEnv = null;
        }, this);

        if (this.denv.hasConnected && this.denv.server) { this.connected(); }

        // Refresh also catches removals and additional callbacks on shared names.
        this._interval = setInterval(() => this.scheduleSync(), 300000);
        this._interval.unref();

        opt.pushShutdownHandler?.(next => {
            this.shutdownCommands().then(next, error => {
                this.log('error', error);
                next();
            });
        });

        opt.pushCleanupHandler?.(() => {
            this._stopped = true;
            clearInterval(this._interval);
            clearTimeout(this._timer);
        });

        return true;
    }

    notifyNewCommand(descriptor) {
        this._descriptors.set(descriptor.id, descriptor);

        this.scheduleSync();
    }

    notifyRemovedCommand(descriptor) {
        this._descriptors.delete(descriptor.id);

        for (const routes of [this._routes, this._privateRoutes]) {
            for (const [path, route] of routes) {
                if (route.descriptor.id === descriptor.id) { routes.delete(path); }
            }
        }

        // Rebuild groups and remove any now-unused Discord commands.
        this.scheduleSync();
    }

    connected(env) {
        if (this._stopped) { return; }

        // The connected event supplies the same environment instance used by
        // text messages. Its synchronous methods remain synchronous.
        if (!env) {
            return this.denv.whenConnected().then(connectedEnv => this.connected(connectedEnv))
                .catch(error => this.log('error', error));
        }

        this._discordEnv = env;
        this._connected = true;
        const client = env.client;
        const server = env.server;

        this._guildCommands = server?.commands ?? this._guildCommands;
        this._globalCommands = server?.client?.application?.commands ?? this._globalCommands;

        if (client !== this._client) {
            this._client = client;

            client.on('interactionCreate', ({interaction}) => this.onInteraction(interaction), this);
        }
        this.scheduleSync();
    }

    scheduleSync() {
        if (!this._connected || this._stopped) { return; }

        this._dirty = true;

        if (this._timer || this._syncing) { return; }

        this._timer = setTimeout(() => {
            this._timer = null;

            this.syncCommands().catch(error => this.log('error', error));
        }, 100);

        this._timer.unref();
    }

    async syncCommands() {
        if (!this._connected || this._syncing || this._stopped) { return; }

        const task = this.performCommandSync();
        this._syncTask = task;

        try {
            await task;
        } finally {
            this._syncTask = null;
        }
    }

    async performCommandSync() {

        this._syncing = true;
        this._dirty = false;

        try {
            const descriptors = (await Promise.all([...this._descriptors].map(async ([id, descriptor]) => {
                const current = await this.be('Commands').getCommand(descriptor.command);

                if (!this._descriptors.has(id)) { return null; }

                if (!current || current.id !== id) {
                    this._descriptors.delete(id);
                    return null;
                }
                if (current.environments && !current.environments.includes('Discord')) { return null; }
                return {...descriptor, targets: Object.keys(current.callback)};
            }))).filter(Boolean);

            const manager = this.denv.server?.commands;
            if (!manager || this._stopped) { return; }

            const privateEnabled = await this.denv.param('privatemessages');
            this._privateEnabled = !!privateEnabled;

            const guild = descriptors.filter(descriptor => !descriptor.types || descriptor.types.includes('regular'));
            const privateCommands = privateEnabled
                ? descriptors.filter(descriptor => !descriptor.types || descriptor.types.includes('private'))
                : [];

            const guildPlan = planDiscordCommands(guild);
            const privatePlan = planDiscordCommands(privateCommands);

            // Install routes before waiting on Discord's REST rate limits.
            // Existing commands can be invoked while publication is in progress.
            this._routes = new Map([...this._routes, ...guildPlan.routes]);
            this._privateRoutes = privateEnabled
                ? new Map([...this._privateRoutes, ...privatePlan.routes])
                : new Map();

            this._routes = await this.publishCommands(manager, guildPlan, this._managed);

            if (privateEnabled || this._privateManaged.size) {
                const globalManager = this.denv.server.client.application.commands;
                this._privateRoutes = await this.publishCommands(globalManager, privatePlan, this._privateManaged, [InteractionContextType.BotDM]);
            } else {
                this._privateRoutes.clear();
            }
        } finally {
            this._syncing = false;

            if (this._dirty) { this.scheduleSync(); }
        }
    }

    async shutdownCommands() {
        this._stopped = true;
        this._connected = false;
        clearInterval(this._interval);
        clearTimeout(this._timer);

        // Finish any publication already in progress before clearing Discord.
        if (this._syncTask) {
            try { await this._syncTask; } catch (error) { this.log('error', error); }
        }

        const server = this.denv.server;
        const managers = new Set([
            this._guildCommands ?? server?.commands,
            this._globalCommands ?? server?.client?.application?.commands
        ].filter(Boolean));

        await Promise.all([...managers].map(async manager => {
            try {
                // Bulk overwrite also removes commands left by earlier runs.
                await manager.set([]);
            } catch (error) {
                this.log('error', 'Could not clear Discord commands: ' + error);
            }
        }));

        this._routes.clear();
        this._privateRoutes.clear();
        this._managed.clear();
        this._privateManaged.clear();
    }

    async publishCommands(manager, plan, managed, contexts) {
        for (const error of plan.errors) { this.log('warn', 'Cannot expose ' + error); }

        const existing = await manager.fetch();
        const desired = new Set(plan.commands.map(command => command.name));
        const published = new Set();

        // After a clean shutdown the scope is empty. Publish the entire layout
        // in one request instead of creating each command separately.
        if (existing.size === 0 && plan.commands.length > 1) {
            try {
                await manager.set(plan.commands.map(command => contexts ? {...command, contexts} : command));

                for (const command of plan.commands) {
                    managed.add(command.name);
                    published.add(command.name);
                }

                return new Map(plan.routes);
            } catch (error) {
                this.log('error', 'Could not publish Discord commands in bulk: ' + error);
            }
        }

        await Promise.all(plan.commands.map(async command => {
            const data = contexts ? {...command, contexts} : command;
            const previous = existing.find(item => item.type === ApplicationCommandType.ChatInput && item.name === data.name);

            if (contexts && previous && (!previous.contexts || previous.contexts.some(context => !contexts.includes(context)))) {
                this.log('warn', 'Global command /' + data.name + ' already uses other contexts; leaving it unchanged.');
                return;
            }

            try {
                if (previous) {
                    if (!matchesCommand(previous, data)) { await manager.edit(previous.id, data); }
                } else {
                    await manager.create(data);
                }

                managed.add(data.name);
                published.add(data.name);
            } catch (error) {
                this.log('error', 'Could not publish /' + data.name + ': ' + error);
            }
        }));

        await Promise.all([...managed].filter(name => !desired.has(name)).map(async name => {
            const previous = existing.find(item => item.type === ApplicationCommandType.ChatInput && item.name === name);

            try {
                if (previous) { await manager.delete(previous.id); }

                managed.delete(name);
            } catch (error) {
                this.log('error', 'Could not remove /' + name + ': ' + error);
            }
        }));

        return new Map([...plan.routes].filter(([path]) => published.has(path.split(' ')[0])));
    }

    async onInteraction(interaction) {
        if (!this._connected || !this._discordEnv || !interaction.isChatInputCommand()) { return; }

        const isPrivate = !interaction.guildId && this._privateEnabled &&
            (interaction.context === InteractionContextType.BotDM || interaction.channel?.type === ChannelType.DM);

        if (!isPrivate && (!interaction.guildId || interaction.guildId !== this.denv.server?.id)) { return; }

        const route = (isPrivate ? this._privateRoutes : this._routes).get(interactionPath(interaction));
        if (!route || !this._descriptors.has(route.descriptor.id)) { return; }

        const {descriptor, names, targetOption} = route;
        const env = this._discordEnv;
        const passargs = {};
        const rawArgs = [];
        const minArgs = typeof descriptor.minArgs === 'number' ? descriptor.minArgs : names.length;
        let invalid = false;

        for (const [index, {name, original, limit}] of names.entries()) {
            const value = interaction.options.getString(name);

            passargs[original] = value ?? (index === names.length - 1 ? '' : undefined);
            if (value) { rawArgs.push(value); }
            if (index < minArgs && !value || limit > 0 && value && value.split(' ').length > limit) { invalid = true; }
        }

        if (invalid) {
            await interaction.reply({content: 'Syntax: /' + interactionPath(interaction), flags: MessageFlags.Ephemeral});
            return;
        }

        const targetmod = targetOption ? interaction.options.getString(targetOption) : undefined;

        if (targetOption && !targetmod || targetmod && !descriptor.targets.includes(targetmod)) {
            await interaction.reply({
                content: 'Choose a target behavior: ' + descriptor.targets.join(', '),
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        await interaction.deferReply({flags: MessageFlags.Ephemeral});

        let responded = false;
        const markResponded = () => { responded = true; };

        const responses = createResponseBuffer(env, async (endpoint, payload) => {
            if (endpoint === 'pub') {
                const channelid = isPrivate ? interaction.user.id : interaction.channelId;
                await env.msg(channelid, payload);
            } else if (!responded) {
                await interaction.editReply(payload);
                markResponded();
            } else {
                await interaction.followUp({...payload, flags: MessageFlags.Ephemeral});
            }
        }, error => this.log('error', error));

        try {
            await this.be('Commands').executeCommand(descriptor.id, passargs, {
                env, type: isPrivate ? 'private' : 'regular', authorid: interaction.user.id,
                channelid: isPrivate ? interaction.user.id : interaction.channelId,
                messageObject: interaction, rawArgs
            }, {
                targetmod,
                responses: {
                    reply: value => responses.send('reply', value),
                    pub: value => responses.send('pub', value),
                    priv: value => responses.send('priv', value),
                    react: emoji => responses.send('react', emoji),
                    ok: () => responses.send('ok', '✅'),
                    reportSyntaxError: () => responses.send('reportSyntaxError', 'Syntax: /' + interactionPath(interaction))
                }
            });
        } catch (error) {
            this.log('error', error);
        } finally {
            await responses.flush();

            if (!responded) {
                try { await interaction.deleteReply(); } catch (error) { this.log('error', error); }
            }
        }
    }
}
