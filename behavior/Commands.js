import Behavior from '../src/Behavior.js';

const DISCORD_ENVIRONMENT = "Discord";
const STOAT_ENVIRONMENT = "Stoat";
const REACT_ENVIRONMENT = ["Discord", "Stoat"];  //Type match for specific behavior
const OK_EMOJI = '✅';

export default class Commands extends Behavior {

    get description() { return "Framework for providing responses to text triggers in a standardized format"; }

    get params() { return [
        {n: 'defaultprefix', d: "Default prefix for text commands"},
        {n: 'allowedenvs', d: "List of environments to activate this behavior on (null means all)"},
        {n: 'prefixes', d: "Map of per-environment command prefixes {name: prefix, ...}"},
        {n: 'permissions', d: "Map of permission overrides {command: [permission, ...], ...}"},
        {n: 'aliases', d: "Map of command aliases {command: [alias, ...], ...}"},
        {n: 'logTemplateCommand', d: "Template for the EventLogger behavior, if present (the channel will be 'command')"}
    ]; }

    get defaults() { return {
        
        defaultprefix: "!",
        allowedenvs: null,  //All of them
        prefixes: {},

        //{command: [permission, ...], ...} Also supports: true (always allow) and false (disable command)
        permissions: {},

        //{command: [alias, ...], ...} Note: Permission overrides for commands do not propagate to their aliases.
        //You can rename a command by disabling it using a permission override and then providing an alias for it.
        //You can also independently provide permission overrides for aliases.
        aliases: {},

        //The following placeholders can be used: %(MOMENT_FORMAT)% %env% %userid% %user% %channelid% %channel% %message%
        logTemplateCommand: "%(HH:mm:ss)% {%env%} [%channel%] !! %user% %message%"

    }; }
    
    get requiredBehaviors() { return {
        Users: "Users"
    }; }

    get optionalBehaviors() { return {
        EventLogger: "EventLogger"
    }; }

    get isCoreAccess() { return true; }

    constructor(name) {
        super('Commands', name);
    
        this._config = null;
        this._core = null;

        this._commands = [];
        this._commandsById = new Map();
        this._nextCommandId = 0;
        this._interceptors = [];
        this._index = {};
        this._rootDetails = {};
        
    }


    initialize(opt) {
        if (!super.initialize(opt)) { return false; }

        this._config = opt.config;
        this._core = opt.core;


        //Register callbacks
        
        if (!this.param('allowedenvs')) {
            this.env().on('message', this.onCommandMessage, this);
        } else {
            for (const name of this.param('allowedenvs')) {
                opt.envProxy(name).on('message', this.onCommandMessage, this);
            }
        }

        const permAdmin = this.be("Users").defaultPermAdmin;
        
        this.registerCommand(this, 'help', {
            description: "Obtain a list of commands or information about a specific command.",
            args: [{name: "command", limit: false}],
            minArgs: 0,
            unobtrusive: true
        }, async ({env, type, userid, channelid, args, reply, priv, argWords}) => {
        
            if (args.command.length > 0) {
                const command = args.command;
                const descriptor = this._index[command.toLowerCase()];
                const subcommands = this.findSubcommands(command);
                
                if (!descriptor && !subcommands.length) {
                    reply('No such command!');
                    return;
                }
                
                if (!descriptor) {
                    reply('  **' + command + '** *SUBCOMMAND* [...]');
                    
                    const parts = command.toLowerCase().match(/^([^ ]+)/);
                    if (parts && this._rootDetails[parts[1]]) {
                        const rootdetails = this._rootDetails[parts[1]];
                        if (rootdetails.description) {
                            reply('    ' + rootdetails.description);
                        }
                        if (rootdetails.details && rootdetails.details.length) {
                            reply('  ');
                            for (const line of rootdetails.details) {
                                reply('    ' + line);
                            }
                        }
                    }
                    
                } else {
                    reply('  ' + this.buildCommandSyntax(descriptor.command));
                    reply('    ' + descriptor.description);
                    
                    if (descriptor.details && descriptor.details.length) {
                        reply('  ');
                        for (const line of descriptor.details) {
                            reply('    ' + line);
                        }
                    }
                    
                    if (descriptor.environments || descriptor.types || descriptor.permissions) {
                        reply('  ');  //Blank line
                    }
                    
                    if (descriptor.environments) {
                        reply('    Environment(s): *' + descriptor.environments.join('*, *') + '*');
                    }
                    
                    if (descriptor.types) {
                        reply('    Message type(s): *' + descriptor.types.join('*, *') + '*');
                    }
                    
                    if (descriptor.permissions) {
                        let permstring = '';
                        if (descriptor.permissions.length === 0) {
                            permstring = 'LOCKED';
                        } else {
                            if (descriptor.permissions.length > 1) {
                                if (descriptor.requireAllPermissions) { permstring = 'All of: '; }
                                else { permstring = 'One of: '; }
                            }
                            permstring = permstring + '*' + descriptor.permissions.join('*, *') + '*';
                        }
                        reply('    Permissions required: ' + permstring);
                    }
                    
                }
                
                if (subcommands.length) {
                    reply('  ');  //Blank line
                    reply('    __Subcommands:__');
                    {
                        const items = subcommands;
                        const requests = [];
                        for (const subcommand of items) {
                            requests.push((subcommand.permissions && (!subcommand.environments || subcommand.environments.indexOf(env.type) >= 0) && (!subcommand.types || subcommand.types.indexOf(type) >= 0)) ? this.be('Users').testPermissions(env.name, userid, channelid, subcommand.permissions, subcommand.requireAllPermissions) : undefined);
                        }
                        const values = await Promise.all(requests);
                        for (const [index, subcommand] of items.entries()) {
                        
                            if (subcommand.environments && subcommand.environments.indexOf(env.type) < 0) {
                                continue;
                            }
                        
                            if (subcommand.types && subcommand.types.indexOf(type) < 0) {
                                continue;
                            }

                            if (subcommand.permissions) {
                                if (!values[index]) {
                                    continue;
                                }
                            }
                    
                            reply('  ' + this.buildSubcommandLine(subcommand, argWords("command").length));
                        }
                    }
                }
            
            } else {
            
                priv('Available commands (use help COMMAND for more information):');
                
                const groups = {};  //Command has subcommands, display aggregate help line if it's virtual
                const perfectmatch = {};  //Command is not virtual, so never display aggregate help line

                const commands = this._commands.slice();
                commands.sort((a, b) => a.command.localeCompare(b.command));
                
                {
                    const items = commands;
                    const requests = [];
                    for (const descriptor of items) {
                        requests.push((descriptor.permissions && (!descriptor.environments || descriptor.environments.indexOf(env.type) >= 0) && (!descriptor.types || descriptor.types.indexOf(type) >= 0)) ? this.be('Users').testPermissions(env.name, userid, channelid, descriptor.permissions, descriptor.requireAllPermissions) : undefined);
                    }
                    const values = await Promise.all(requests);
                    for (const [index, descriptor] of items.entries()) {

                        if (descriptor.environments && descriptor.environments.indexOf(env.type) < 0) {
                            continue;
                        }
                    
                        if (descriptor.types && descriptor.types.indexOf(type) < 0) {
                            continue;
                        }
                    
                        if (descriptor.permissions) {
                            if (!values[index]) {
                                continue;
                            }
                        }

                        if (descriptor.command.toLowerCase() !== descriptor.commandroot) {
                            if (perfectmatch[descriptor.commandroot]) { continue; }
                            if (!groups[descriptor.commandroot]) {
                                groups[descriptor.commandroot] = 1;
                            } else {
                                groups[descriptor.commandroot] += 1;
                            }
                            continue;
                        } else {
                            perfectmatch[descriptor.commandroot] = true;
                            if (groups[descriptor.commandroot]) {
                                delete groups[descriptor.commandroot];
                            }
                        }
                    
                        priv('    **' + descriptor.command + '** - ' + descriptor.description);
                    }
                }
                
                for (const descriptor of commands) {
                    if (descriptor.command.toLowerCase() === descriptor.commandroot) { continue; }
                    if (!groups[descriptor.commandroot]) { continue; }
                    let description = 'Contains ' + groups[descriptor.commandroot] + ' subcommand' + (groups[descriptor.commandroot] === 1 ? '' : 's') + '.';
                    if (this._rootDetails[descriptor.commandroot] && this._rootDetails[descriptor.commandroot].description) {
                        description = this._rootDetails[descriptor.commandroot].description;
                    }
                    priv('    **' + descriptor.commandroot + '** - ' + description);
                    delete groups[descriptor.commandroot];
                }
            }
        
        });


        this.registerCommand(this, 'reload', {
            description: "Reload this application. All environments and behaviors will be reloaded.",
            types: ["private"],
            permissions: [permAdmin]
        }, async ({env, handle, reply}) => {
        
            reply('Reloading...');
            this.log('Reloading by request from ' + handle + ' in ' + env.name);
            
            await this._core.stopEnvironments(); //Note: Invalidates reply callback

            if (!this._config.loadMasterConfig()) {
                this.log('error','Failed to load master config.');
                process.exit(2);
            }
            
            this._core.resetContext();
            
            if (!await this._core.loadEnvironments()) {
                this.log('error','Failed to load environments.');
                process.exit(3);
            }
            
            if (!await this._core.loadBehaviors()) {
                this.log('error','Failed to load behaviors.');
                process.exit(4);
            }
            
            await this._core.runEnvironments();
        
            this.log('Reload successful.');
        
        });
        
        
        this.registerCommand(this, 'environments', {
            description: "Lists the configured enviroments.",
            permissions: [permAdmin]
        }, ({reply}) => {
        
            const allenvs = this._core.getAllEnvironments();
            if (!allenvs || !Object.keys(allenvs).length) {
                reply ("No environments found.");
                return;
            }
            
            for (const name in allenvs) {
                const thatenv = allenvs[name];
                reply ("  {**" + name + "**} - " + thatenv.type);
            }
        
        });
        
        
        this.registerCommand(this, 'behaviors', {
            description: "Lists the configured behaviors.",
            permissions: [permAdmin]
        }, ({reply}) => {
        
            const allbes = this._core.getAllBehaviors();
            if (!allbes || !Object.keys(allbes).length) {
                reply ("No behaviors found.");
                return;
            }
            
            const display = {};
            
            for (const name in allbes) {
                const thatbe = allbes[name];
                if (!display[thatbe.type]) {
                    display[thatbe.type] = [];
                }
                display[thatbe.type].push(thatbe);
            }
            
            for (const type in display) {
                if (!display[type][0].isMultiInstanceable) {
                    reply ("  |**" + type + "**|");
                } else {
                    const line = [];
                    for (const be of display[type]) {
                        line.push("|" + be.name + "|");
                    }
                    reply ("  **" + type + "**: " + line.join(", "));
                }
            }
        
        });
        
        
        return true;
    }


    // # Module code below this line #


    // Interceptors receive a shallow copy of each descriptor, including existing commands.
    registerInterceptor(interceptor) {
        if (!interceptor || this._interceptors.includes(interceptor)) { return false; }

        this._interceptors.push(interceptor);
        this.log('info', 'Registered command interceptor' + (interceptor.name ? ': ' + interceptor.name : '.'));

        for (const descriptor of this._commands.slice()) {
            this.notifyInterceptor(interceptor, descriptor);
        }

        return true;
    }

    notifyInterceptor(interceptor, descriptor, method = 'notifyNewCommand') {
        const notify = interceptor[method];
        if (typeof notify !== 'function') { return; }

        const notification = {...descriptor};
        delete notification.callback;

        try {
            const result = notify.call(interceptor, notification);

            if (result && typeof result.then === 'function') {
                Promise.resolve(result).catch(error => this.log('error', error));
            }
        } catch (error) {
            this.log('error', error);
        }
    }


    //Register a command that can be invoked by users.
    registerCommand(behavior, command, options, callback) {
        if (arguments.length === 3) {
            callback = options;
            options = {};
        }
        if (!options) { options = {}; }
        if (!command || !callback) { return false; }
        
        const commandid = command.toLowerCase();
        let commandroot = commandid;
        let commandtail = null;
        const parts = commandid.match(/^([^ ]+) (.+)/);
        if (parts) {
            commandroot = parts[1];
            commandtail = parts[2];
        }
        
        if (commandid.split(" ").find(item => item === "command")) {
            this.log('error', 'Unable to register the command ID "' + commandid + '" because the token "command" is reserved and cannot be used here.');
            return false;
        }

        const aliases = this.param('aliases')[commandid];
        if (Array.isArray(aliases)) {
            for (const alias of aliases) {
                this.log('-> Registering alias for the command ID "' + commandid +'": "' + alias + '"');
                this.registerCommand(behavior, alias, options, callback);
            }
        }
        
        const descriptor = {
            behavior: behavior.type,
            command: command,
            commandroot: commandroot,
            commandtail: commandtail,
            callback: {},                       //callback({env, type, userid, channelid, command, args, argWords, handle, reply, pub, priv, react, ok, rawobject, syntaxError})
                                                //  -- args maps names to strings; argWords(name) splits an argument into words.
            args: [],                           //Argument names or objects with name and an optional word limit.
            minArgs: null,                      //Minimum amount of arguments that must be passed for the callback to be invoked, or 'null' for all arguments.
            description: "",                    //Short description for the new command displayed by the list of commands in "help".
            details: [],                        //List of additional instructions displayed by "help COMMAND" (each item is one line).
            environments: null,                 //List of environment types the command can be invoked from, or null for all loaded environments.
            types: null,                        //List of message types the command can be invoked from, or null for all message types (onMessage environment callback only).
            permissions: null,                  //List of individual sufficient Users behavior permissions required for invoking this command, or null for universal use (only null allows users without accounts to invoke the command).
            requireAllPermissions: false,       //If this boolean is true, the above list becomes a list of necessary permissions (all listed permissions will be simultaneously required).
            unobtrusive: false                  //If this boolean is true, priv will send a notice rather than a message.
        }
        
        descriptor.callback[behavior.name] = callback;
        
        if (options) {
            if (options.args) { descriptor.args = options.args; }
            if (options.minArgs !== undefined) { descriptor.minArgs = options.minArgs; }
            if (options.description) { descriptor.description = options.description; }
            if (options.details) { descriptor.details = options.details; }
            if (options.environments) { descriptor.environments = options.environments; }
            if (options.types) { descriptor.types = options.types; }
            if (options.permissions) { descriptor.permissions = options.permissions; }
            if (options.requireAllPermissions) { descriptor.requireAllPermissions = options.requireAllPermissions; }
            if (options.unobtrusive) { descriptor.unobtrusive = options.unobtrusive; }
        }

        const po = this.param('permissions')[commandid];
        if (po === true) {
            this.log('Permission override for the command ID "' + commandid + '": Always allow');
            descriptor.permissions = null;
        }
        if (po === false) {
            this.log('Permission override for the command ID "' + commandid + '": Disable command');
            return true;
        }
        if (Array.isArray(po)) {
            this.log('Permission override for the command ID "' + commandid + '": ' + po.join(", "));
            descriptor.permissions = po;
            descriptor.requireAllPermissions = false;
        }
        
        const deets = this._rootDetails[commandroot];
        if (deets) {
            if (deets.behavior !== behavior.type && !deets.extensions[behavior.type]) {
                this.log('warn', 'Unable to register the command ID "' + commandid + '" because the root "' + commandroot + '" was previously claimed by |' + deets.type + '|.');
                return false;
            }
        } else {
            const existsroot = this.findFirstCommandByRoot(commandroot);
            if (existsroot && existsroot.behavior !== behavior.type) {
                this.log('warn', 'Unable to register the command ID "' + commandid + '" because the root "' + commandroot + '" was previously registered by |' + existsroot.behavior + '|.');
                return false;
            }
        }
        
        const exists = this.getCommand(commandid);
        if (exists) {
            exists.callback[behavior.name] = callback;
        } else {
            descriptor.id = this._nextCommandId++;
            this._commands.push(descriptor);
            this._commandsById.set(descriptor.id, descriptor);
            this._index[commandid] = descriptor;

            for (const interceptor of this._interceptors.slice()) {
                this.notifyInterceptor(interceptor, descriptor);
            }
        }
        
        this.log('Registered command: ' + this.stripNormalizedFormatting(this.buildCommandSyntax(command))
                + (descriptor.permissions ? ' (permissions: ' + (descriptor.requireAllPermissions ? 'all of ' : 'any of ') + descriptor.permissions.join(', ') + ')' : ''));
        
        return true;
    }
    
    unregisterCommand(command) {
        const descriptor = this.getCommand(command);
        if (!descriptor) { return false; }
    
        const commandid = command.toLowerCase();
        
        this._commands = this._commands.filter((item) => (item.command.toLowerCase() !== commandid));
        this._commandsById.delete(descriptor.id);
        if (this._index[commandid]) {
            delete this._index[commandid];
        }

        for (const interceptor of this._interceptors.slice()) {
            this.notifyInterceptor(interceptor, descriptor, 'notifyRemovedCommand');
        }
        
        this.log('Unregistered command: ' + command);
        
        return true;
    }
    
    
    //Register metadata for a group of commands shared by multiple subcommands.
    registerRootDetails(behavior, commandroot, options) {
        commandroot = commandroot.toLowerCase();

        const aliases = this.param('aliases')[commandroot];
        if (Array.isArray(aliases)) {
            for (const alias of aliases) {
                this.log('-> Registering alias for the root "' + commandroot +'": "' + alias + '"');
                this.registerRootDetails(behavior, alias, options);
            }
        }

        const rootdescriptor = {
            behavior: behavior.type,
            commandroot: commandroot,
            description: "",
            details: [],
            extensions: {}
        };
        
        if (options) {
            if (options.description) { rootdescriptor.description = options.description; }
            if (options.details) { rootdescriptor.details = options.details; }
        }
        
        this._rootDetails[commandroot] = rootdescriptor;
        
        this.log('Registered details for root: ' + commandroot);
        return true;
    }
    
    unregisterRootDetails(commandroot) {
        commandroot = commandroot.toLowerCase();
        if (!this._rootDetails[commandroot]) { return false; }
        delete this._rootDetails[commandroot];
        this.log('Unregistered details for root: ' + commandroot);
        return true;
    }
    

    getCommand(command) {
        if (!command) { return null; }
        return this._index[command.toLowerCase()];
    }
    
    findFirstCommandByRoot(commandroot) {
        if (!commandroot) { return null; }
        return this._commands.find(item => item.commandroot === commandroot);
    }
    
    findSubcommands(commandpath) {
        if (!commandpath) { return null; }
        commandpath = commandpath.toLowerCase();
        const cplength = commandpath.split(" ").length;
        return this._commands.filter(
            (item) => item.command.toLowerCase().split(" ").slice(0, cplength).join(" ") === commandpath && item.command.toLowerCase() !== commandpath
        );
    }
    
    
    //Register a sub-behavior with a group of commands so it can add subcommands to that group (registerRootDetails must have been called by a requiredBehavior).
    registerRootExtension(behavior, rootBehaviorType, commandroot) {
        commandroot = commandroot.toLowerCase();
                
        if (!this._rootDetails[commandroot]) {
            this.log('warn', 'Details not found for the root "' + commandroot + '" when registering an extension behavior.');
            return false;
        }
        
        if (this._rootDetails[commandroot].behavior !== rootBehaviorType) {
            this.log('warn', 'Could not register an extension behavior on root "' + commandroot + '" because it was not claimed by |' + rootBehaviorType + '| but by |' + this._rootDetails[commandroot].behavior + '|.');
            return false;
        }
        
        this._rootDetails[commandroot].extensions[behavior.type] = true;
        
        return true;
    }
    


    //Event handler

    async onCommandMessage({env, type, message, authorid, channelid, messageObject}, {stopPropagation}) {

        let prefix = this.param('defaultprefix');
        const prefixes = this.param('prefixes');
        if (prefixes[env.name]) { prefix = prefixes[env.name]; }
        if (!message.startsWith(prefix)) { return; }
        
        
        //Identify command being used
        
        let command = null;
        let cmdwords = 0;
        
        const cmdline = message.slice(prefix.length);
        for (const commandid in this._index) {
            if (cmdline.toLowerCase().indexOf(commandid) !== 0) { continue; }
            if (cmdline.length !== commandid.length && cmdline.slice(commandid.length, commandid.length + 1) !== ' ') { continue; }
            const thesewords = commandid.split(' ').length;
            if (thesewords > cmdwords) {
                command = commandid;
                cmdwords = thesewords;
            }
        }

        if (!command) {
            //Not a known comand; Try to find subcommands
            const subcommands = this.findSubcommands(cmdline);
            if (!subcommands) { return; }
            {
                const items = subcommands;
                const requests = [];
                for (const subcommand of items) {
                    requests.push((subcommand.permissions && (!subcommand.environments || subcommand.environments.indexOf(env.type) >= 0) && (!subcommand.types || subcommand.types.indexOf(type) >= 0)) ? this.be('Users').testPermissions(env.name, authorid, channelid, subcommand.permissions, subcommand.requireAllPermissions) : undefined);
                }
                const values = await Promise.all(requests);
                for (const [index, subcommand] of items.entries()) {

                    if (subcommand.environments && subcommand.environments.indexOf(env.type) < 0) {
                        continue;
                    }
                
                    if (subcommand.types && subcommand.types.indexOf(type) < 0) {
                        continue;
                    }

                    if (subcommand.permissions) {
                        if (!values[index]) {
                            continue;
                        }
                    }
            
                    env.msg(channelid, env.applyFormatting(this.buildSubcommandLine(subcommand, 0)));
                }
            }
            
            return;
        }

        const descriptor = this._index[command];
        let args = cmdline.trim().split(/ +/).slice(cmdwords);
        let targetmod = null;
        if (args[0] && args[0].match(/^\|.+\|$/)) {
            targetmod = args.shift().slice(1, -1);
        }
        const targetArgs = args.slice();

        for (let i = 0; i < args.length - 1; i++) {
            while (i < args.length - 1 && args[i].match(/^".*[^"]$/)) {
                args[i] = args[i] + ' ' + args[i+1];
                args.splice(i+1, 1);
            }
        }

        for (let i = 0; i < args.length; i++) {
            const m = args[i].match(/^"(.*)"$/);
            if (m) { args[i] = m[1]; }
        }
        
        args = args.filter((arg) => !!arg);

        const passargs = {};

        for (const [i, arg] of descriptor.args.entries()) {
            const {name} = typeof arg === "string" ? {name: arg} : arg;
            passargs[name] = i === descriptor.args.length - 1 ? args.slice(i).join(" ") : args[i];
        }

        // Environment and message type restrictions apply to chat invocations.
        if (descriptor.environments && !descriptor.environments.includes(env.type)) {
            return stopPropagation();
        }

        if (descriptor.types && !descriptor.types.includes(type)) {
            return stopPropagation();
        }

        const minArgs = typeof descriptor.minArgs === "number" ? descriptor.minArgs : descriptor.args.length;
        const errors = [];

        for (const [i, arg] of descriptor.args.entries()) {
            const {name, limit} = typeof arg === "string" ? {name: arg} : arg;
            const value = i === descriptor.args.length - 1 ? args.slice(i).join(" ") : args[i];
            if (typeof limit === "number" && limit > 0 && value && value.split(" ").length > limit) {
                errors.push("Argument " + name + " may contain at most " + limit + " word" + (limit === 1 ? "" : "s") + ".");
            }
        }

        const target = this.resolveCommandTarget(descriptor, targetmod);

        if (!target || args.length < minArgs || errors.length) {
            // Preserve permission and target errors before displaying syntax feedback.
            if (!await this.authorizeCommand(descriptor, env, authorid, channelid)) {
                return stopPropagation();
            }

            if (!target) {
                const knownmods = Object.keys(descriptor.callback);
                const baseerror = (targetmod ? 'No callback for target behavior |' + targetmod + '|' : 'Target behavior not found');
                if (descriptor.unobtrusive) {
                    env.notice(authorid, env.applyFormatting(baseerror + '; Please choose one of: ' + knownmods.join(', ')));
                } else {
                    env.msg(channelid, env.applyFormatting(baseerror + '; Please choose one of: ' + knownmods.join(', ')));
                }
                this.eventLog(env, authorid, channelid, 'FAILED ' + descriptor.command + (targetArgs.length ? ' ("' + targetArgs.join('", "') + '")' : '') + ': Unable to resolve target behavior.');
                return stopPropagation();
            }

            const syntax = "Syntax: " + prefix + this.buildCommandSyntax(command) + (errors.length ? "\n" + errors.join("\n") : "");

            if (descriptor.unobtrusive) {
                env.notice(authorid, env.applyFormatting(syntax));
            } else {
                env.msg(channelid, env.applyFormatting(syntax));
            }

            this.eventLog(env, authorid, channelid, 'FAILED ' + descriptor.command + (args.length ? ' ("' + args.join('", "') + '")' : '') + ': Incorrect syntax.');
            return stopPropagation();
        }

        stopPropagation();

        await this.executeCommand(descriptor.id, passargs, {
            env, type, authorid, channelid, messageObject, rawArgs: args
        }, {
            targetmod: target,
            responses: {
                reportSyntaxError: () => {
                    const syntax = "Syntax: " + prefix + this.buildCommandSyntax(command);

                    if (descriptor.unobtrusive) {
                        env.notice(authorid, env.applyFormatting(syntax));
                    } else {
                        env.msg(channelid, env.applyFormatting(syntax));
                    }
                }
            }
        });
    }


    resolveCommandTarget(descriptor, targetmod) {
        const knownmods = Object.keys(descriptor.callback);
        if (!targetmod && knownmods.length === 1) { return knownmods[0]; }
        return targetmod && Object.hasOwn(descriptor.callback, targetmod) ? targetmod : null;
    }


    async authorizeCommand(descriptor, env, authorid, channelid) {
        const handles = await this.be('Users').getHandlesById(env.name, authorid, true);
        const handle = (handles.length ? handles[0] : null);

        if (descriptor.permissions) {
            if (!await this.be('Users').testPermissions(env.name, authorid, channelid, descriptor.permissions, descriptor.requireAllPermissions, handle)) {
                this.eventLog(env, authorid, channelid, 'FAILED ' + descriptor.command + ': Failed permission check.');
                return null;
            }
        }

        return {handle};
    }


    // Execute named arguments supplied by a caller. The caller can provide
    // syntax feedback for its own interaction format.
    async executeCommand(id, passargs, {env, type, authorid, channelid, messageObject, rawArgs}, {targetmod, responses} = {}) {
        const descriptor = this._commandsById.get(id);
        if (!descriptor) { return; }

        const target = this.resolveCommandTarget(descriptor, targetmod);
        if (!target) { return; }

        const authorization = await this.authorizeCommand(descriptor, env, authorid, channelid);
        if (!authorization) { return; }
        
        const {handle} = authorization;
        const command = descriptor.command.toLowerCase();
        const argWords = name => passargs[name] ? passargs[name].split(" ") : [];

        //Invoke command callback
        //callback receives command context and reply helpers in one object
        
        try {
            let invalidSyntax = false;
            const syntaxError = () => { invalidSyntax = true; };

            await descriptor.callback[target]({
                    env, type, userid: authorid, channelid, command, args: passargs, argWords, handle,
                    syntaxError,
                    reply: responses?.reply ?? function(msg) {
                        const options = {};
                        if (env.type === DISCORD_ENVIRONMENT) {
                            options.reply = {
                                messageReference: messageObject.id,
                                failIfNotExists: false
                            };
                        }
                        if (env.type === STOAT_ENVIRONMENT) {
                            options.replies = [{
                                id: messageObject.id,
                                fail_if_not_exists: false,
                                mention: false
                            }];
                        }
                        env.msg(channelid, (typeof msg === "object" ? msg : env.applyFormatting(msg)), options);
                    },
                    pub: responses?.pub ?? function(msg) {
                        env.msg((channelid === authorid ? null : channelid), (typeof msg === "object" ? msg : env.applyFormatting(msg)));
                    },
                    priv: responses?.priv ?? function(msg) {
                        if (descriptor.unobtrusive) {
                            env.notice(authorid, (typeof msg === "object" ? msg : env.applyFormatting(msg)));
                        } else {
                            env.msg(authorid, (typeof msg === "object" ? msg : env.applyFormatting(msg)));
                        }
                    },
                    react: responses?.react ?? function(emoji) {
                        if (REACT_ENVIRONMENT.find(type => type === env.type)) {
                            env.react(messageObject, emoji);
                        }
                    },
                    ok: responses?.ok ?? function() {
                        if (REACT_ENVIRONMENT.find(type => type === env.type)) {
                            env.react(messageObject, OK_EMOJI);
                        } else {
                            env.msg(channelid, "Ok.");
                        }
                    },
                    rawobject: messageObject
                });

            const args = rawArgs ?? descriptor.args.map(arg => passargs[typeof arg === "string" ? arg : arg.name]).filter(Boolean);
            const argumentLog = args.length ? ' ("' + args.join('", "') + '")' : '';

            if (invalidSyntax) {
                this.eventLog(env, authorid, channelid, 'FAILED ' + descriptor.command + argumentLog + ': Rejected by handler of |' + target + '|.');
                if (typeof responses?.reportSyntaxError === 'function') { await responses.reportSyntaxError(); }
            } else {
                this.eventLog(env, authorid, channelid, descriptor.command + argumentLog);
            }
        } catch (e) {
            this.log('error', e);
        }

    }


    eventLog(env, userid, channelid, message) {
        if (!this.optBeExists("EventLogger")) { return; }
        this.be("EventLogger").templateWrite('command', this.param('logTemplateCommand'), {
            env: env.name,
            userid: userid,
            user: env.idToDisplayName(userid),
            channelid: channelid,
            channel: (channelid ? env.channelIdToDisplayName(channelid) : null),
            message: message
        });
    }


    //Helper functions for... help

    buildCommandSyntax(command) {
        if (!this._index[command]) { return ""; }
        const descriptor = this._index[command];
        let syntax = '**' + command + '**';
        let optionals = false;
        for (let i = 0; i < descriptor.args.length; i++) {
            const arg = descriptor.args[i];
            const spec = typeof arg === "string" ? {name: arg} : arg;
            syntax += ' ';
            if (descriptor.minArgs !== null && i === descriptor.minArgs) {
                syntax += '[';
                optionals = true;
            }
            syntax += '*' + spec.name.toUpperCase() + '*';
            if (i === descriptor.args.length - 1 && spec.limit !== undefined && !spec.limit) {
                syntax += ' ...';
            }
        }
        if (optionals) { syntax += ']'; }
        return syntax;
    }
    
    
    buildSubcommandLine(subcommand, prefixlength) {
        const command = subcommand.command.split(" ").slice(prefixlength).join(" ");
        return '    **' + command + '** - ' + subcommand.description;
    }
    
}

// Base class for behaviors that observe command registrations.
export class CommandInterceptor extends Behavior {

    get description() { return "A command interceptor for Commands"; }

    get requiredBehaviors() { return {
        Commands: 'Commands'
    }; }

    constructor(interceptorname, name) {
        super('CommandInterceptor' + interceptorname, name);
    }

    initialize(opt) {
        if (!super.initialize(opt)) { return false; }

        Promise.resolve(this.be('Commands').registerInterceptor(this)).catch(error => this.log('error', error));

        return true;
    }

    notifyNewCommand(descriptor) {}

    notifyRemovedCommand(descriptor) {}
}
