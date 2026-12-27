import { EmbedBuilder, ChannelType } from 'discord.js';

import Behavior from '../src/Behavior.js';

export default class DiscordReactionRoles extends Behavior {

    get description() { return "Assign roles to users based on message reactions, one message per role color"; }

    get requiredEnvironments() { return {
        Discord: 'Discord'
    }; }

    get requiredBehaviors() { return {
        Users: 'Users',
        Commands: 'Commands'
    }; }
    
    get denv() {
        return this.env('Discord');
    }

    constructor(name) {
        super('DiscordReactionRoles', name);

        this._data = null;  //{roles: {ROLEID: {emoji, desc, add, remove, require}, ...}, groups: {COLOR: {label, channel, message}, ...}}
        this._emoji = {};  //Index of registered roles by emoji
    }

    initialize(opt) {
        if (!super.initialize(opt)) { return false; }

      
        //Initialize

        this._data = this.loadData(undefined, {roles: {}, groups: {}}, {quiet: true});
        this.initializeEmojiIndex();


        //Register callbacks

        const roleDeleteHandler = async (role) => {
            const roledata = this.getRole(role.id);
            if (!roledata) { return; }

            if (this._emoji[roledata.emoji]) {
                delete this._emoji[roledata.emoji];
            }
            
            this.unsetRole(role.id);

            const group = this.getGroup(role.hexColor);
            if (group) {
                const channel = this.denv.server.channels.cache.get(group.channel);
                const message = await channel.messages.fetch(group.message);
                const embed = await this.generateGroupMessageEmbed(role.hexColor);
                message.edit({embeds: [embed]});
                this.setupGroupReactions(role.hexColor, message);
            }

            for (const roleid in this._data.roles) {
                this.roleUnrelate(roleid, role.id);
            }

        }

        const roleUpdateHandler = async (oldRole, role) => {
            if (oldRole.hexColor === role.hexColor) { return; }

            const oldGroup = this.getGroup(oldRole.hexColor);
            if (oldGroup && oldGroup.message) {
                const channel = this.denv.server.channels.cache.get(oldGroup.channel);
                const message = await channel.messages.fetch(oldGroup.message);
                const embed = await this.generateGroupMessageEmbed(oldRole.hexColor);
                message.edit({embeds: [embed]});
                this.setupGroupReactions(oldRole.hexColor, message);
            }

            const group = this.getGroup(role.hexColor);
            if (group) {
                const channel = this.denv.server.channels.cache.get(group.channel);
                const message = await channel.messages.fetch(group.message);
                const embed = await this.generateGroupMessageEmbed(role.hexColor);
                message.edit({embeds: [embed]});
                this.setupGroupReactions(role.hexColor, message);
            }

        }

        const channelDeleteHandler = (channel) => {

            this.resetGroupMessagesByChannel(channel.id);

        }

        const messageDeleteHandler = (message) => {
        
            this.resetGroupMessageByMessage(message.id);
            
        };

        const messageReactionAddHandler = async (messageReaction, user) => {
            if (user.id === this.denv.server.members.me.id) { return; }

            const color = this.getGroupColorByMessage(messageReaction.message.channel.id, messageReaction.message.id);
            if (!color) { return; }

            const emoji = this.emojiFromReaction(messageReaction);

            if (this._emoji[emoji]) {
                const role = await this.denv.server.roles.fetch(this._emoji[emoji]);
                const member = this.denv.server.members.cache.get(user.id);
                if (role && member) {

                    let effects;
                    if (member.roles.cache.get(role.id)) {
                        effects = this.resolveRevokeEffects(role.id);
                    } else {
                        effects = this.resolveGrantEffects(role.id, member);
                    }

                    if (Object.keys(effects.add).length) {
                        await member.roles.add(Object.keys(effects.add), "Reacted to " + messageReaction.message.id + " with " + emoji);
                    }
                    if (Object.keys(effects.remove).length) {
                        member.roles.remove(Object.keys(effects.remove), "Reacted to " + messageReaction.message.id + " with " + emoji);
                    }

                }
            }
            
            messageReaction.users.remove(user.id);

        };

        this.denv.on("connected", async () => {

            //Validate roles

            {
                const items = Object.keys(this._data.roles);
                const requests = [];
                for (const roleid of items) {
                    requests.push(this.denv.server.roles.fetch(roleid));
                }
                const values = await Promise.all(requests);
                for (const [index, roleid] of items.entries()) {
                    const role = values[index];
                    if (!role) { this.unsetRole(roleid); }
                }
            }

            //Validate group messages

            {
                const items = Object.keys(this._data.groups);
                const requests = [];
                for (const color of items) {
                    requests.push((this.getGroup(color).message && this.denv.server.channels.cache.get(this.getGroup(color).channel)) ? this.denv.server.channels.cache.get(this.getGroup(color).channel).messages.fetch(this.getGroup(color).message) : undefined);
                }
                const values = await Promise.all(requests);
                for (const [index, color] of items.entries()) {
                    const group = this.getGroup(color);
                    if (!group.message) { continue; }
                    let message;
                    const channel = this.denv.server.channels.cache.get(group.channel);
                    if (channel) { message = values[index]; }
                    if (!channel || !message) {
                         this.delGroup(color);
                    }
                }
            }

            this.denv.client.on("roleDelete", roleDeleteHandler);
            this.denv.client.on("roleUpdate", roleUpdateHandler);
            this.denv.client.on("channelDelete", channelDeleteHandler);
            this.denv.client.on("messageDelete", messageDeleteHandler);
            this.denv.client.on("messageReactionAdd", messageReactionAddHandler);
        });

        
        //Register commands
        
        
        const permAdmin = this.be("Users").defaultPermAdmin;

        
        this.be("Commands").registerCommand(this, 'members', {
            description: 'Lists the Discord users with the given role(s).',
            details: [
                "Use & to intersect multiple roles; Users must have every role to be listed."
            ],
            args: [{name: 'role', limit: false}],
            environments: ['Discord']
        }, async ({env, args, reply}) => {
            
            const intersect = args.role.split("&").map(el => el.trim());

            if (intersect.length < 1) {
                reply("Specify at least one role.");
                return true;
            }

            const roles = await env.server.roles.fetch();

            let resultids = null;

            for (const role of intersect) {
                let roleobj = roles.get(role);
                if (!roleobj) { roleobj = roles.find(checkrole => checkrole.name.toLowerCase() === role.toLowerCase()); }

                if (!roleobj) {
                    reply("The role \"" + role + "\" doesn't currently exist in this environment.");
                    return true;
                }

                const members = roleobj.members.map(member => member.id);
                if (!resultids) {
                    resultids = members;
                } else {
                    resultids = resultids.filter(el => members.indexOf(el) > -1);
                }
            }

            let results = [];
            for (const id of resultids) {
                results.push(env.idToDisplayName(id));
            }
            
            if (results.length) {
                while (results.length) {
                    const outbound = results.slice(0, 10).join(', ');
                    reply(outbound);
                    results = results.slice(10);
                }
            } else {
                reply("No members found.");
            }
            
            return true;
        });


        this.be('Commands').registerRootDetails(this, 'rrole', {
            description: "Manage reaction-based role assignment.",
            details: [
                "Register roles to associate them with an emoji (for reactions) and label. These are used everywhere the role is displayed. Roles can also have relations with other roles.",
                "Register a color group to declare that roles with that color are managed by this module.",
                "Color groups can have an associated message. If so, reactions to that message will toggle roles with the associated emoji (and relations) as appropriate."
            ]
        });


        this.be('Commands').registerCommand(this, 'rrole set', {
            description: "Registers a role.",
            details: [
                "If a description isn't provided, the role name will be used."
            ],
            args: ["roleid", "emoji", {name: "description", limit: false}],
            minArgs: 2,
            permissions: [permAdmin]
        }, ({env, args, reply, ok}) => {
    
            const roleid = this.denv.extractRoleId(args.roleid);

            const emoji = args.emoji;
            if (!emoji) {
                reply("You must specify an emoji to be used in reactions that manipulate this role.");
                return true;
            }

            if (this._emoji[emoji] && this._emoji[emoji] !== roleid) {
                reply("This emoji is already in used by another role (" + roleid + ").");
                return true;
            }

            let description = args.description;

            env.server.roles.fetch(roleid)
                .then(role => {
                    if (!description) { description = role.name; }
                    this.setRole(role.id, emoji, description);
                    this._emoji[emoji] = role.id;
                    ok();
                })
                .catch (e => {
                    reply("Role not found.");
                })
    
            return true;
        });
    
        this.be('Commands').registerCommand(this, 'rrole unset', {
            description: "Unregisters a role.",
            args: ["roleid"],
            permissions: [permAdmin]
        }, ({args, ok}) => {
    
            const roleid = this.denv.extractRoleId(args.roleid);

            const roledata = this.getRole(roleid);
            if (this._emoji[roledata.emoji]) {
                delete this._emoji[roledata.emoji];
            }

            this.unsetRole(roleid);
            ok();
    
            return true;
        });

        this.be('Commands').registerCommand(this, 'rrole checkcolor', {
            description: "Retrieve the current color of a role.",
            args: ["roleid"],
            permissions: [permAdmin]
        }, ({env, args, reply}) => {

            const roleid = this.denv.extractRoleId(args.roleid);

            env.server.roles.fetch(roleid)
                .then(role => {
                    reply(role.name + ": " + role.hexColor);
                })
                .catch (e => {
                    reply("Role not found.");
                })

            return true;
        });


        const relateMultipleRoles = (env, args, ep, relateMethod, argWords) => {
            const roleid = env.extractRoleId(args.roleid);
            const targetroleids = env.extractRoleIdsFromCollection(argWords("targetroleid"));
            let checkroles = targetroleids.slice();
            checkroles.unshift(roleid);
            checkroles = checkroles.map(checkroleid => env.server.roles.fetch(checkroleid));
            Promise.all(checkroles)
                .then(roles => {
                    for (const relateid of targetroleids) {
                        if (this.isRoleSomehowRelated(roleid, relateid)) {
                            ep.reply(roleid + " already has a prior relationship with " + relateid + ".");
                            continue;
                        }
                        if (relateMethod.call(this, roleid, relateid)) {
                            ep.reply("Relationship established between " + roleid + " and " + relateid + ".");
                        } else {
                            ep.reply("Could not establish relationship between " + roleid + " and " + relateid + ".");
                        }
                    }
                })
                .catch(e => {
                    ep.reply("One or more roles not found.");
                });
            return true;
        }

        this.be('Commands').registerCommand(this, 'rrole relate add', {
            description: "When the role is granted, the target role is also granted.",
            details: [
                "Losing the role does not result in the loss of the target role."
            ],
            args: ["roleid", {name: "targetroleid", limit: false}],
            permissions: [permAdmin]
        }, ({env, args, reply, argWords}) => relateMultipleRoles(env, args, {reply}, this.roleRelateAdd, argWords));

        this.be('Commands').registerCommand(this, 'rrole relate remove', {
            description: "When the role is granted, the target role is removed.",
            details: [
                "Losing the role does not result in the recovery of the target role."
            ],
            args: ["roleid", {name: "targetroleid", limit: false}],
            permissions: [permAdmin]
        }, ({env, args, reply, argWords}) => relateMultipleRoles(env, args, {reply}, this.roleRelateRemove, argWords));

        this.be('Commands').registerCommand(this, 'rrole relate require', {
            description: "The role can only be granted if the user has the target role.",
            details: [
                "The loss of the target role results in the loss of the role."
            ],
            args: ["roleid", {name: "targetroleid", limit: false}],
            permissions: [permAdmin]
        }, ({env, args, reply, argWords}) => relateMultipleRoles(env, args, {reply}, this.roleRelateRequire, argWords));

        this.be('Commands').registerCommand(this, 'rrole unrelate', {
            description: "Removes the relationship between the role and the target role (if any).",
            args: ["roleid", {name: "targetroleid", limit: false}],
            permissions: [permAdmin]
        }, ({args, reply, ok, argWords}) => {

            const roleid = this.denv.extractRoleId(args.roleid);
            const targetroleids = this.denv.extractRoleIdsFromCollection(argWords("targetroleid"));

            if (this.roleUnrelate(roleid, targetroleids)) {
                ok();
            } else {
                reply("Can't unrelate a role from itself!");
            }

            return true;
        });


        const addCollectionToEmbed = async (env, embed, roledata, collection, label) => {
            let roles = roledata[collection];
            if (!roles || !roles.length) { return; }
            try {
                const checkroles = roles.map(relationroleid => env.server.roles.fetch(relationroleid));
                const checkedroles = await Promise.all(checkroles)
                roles = checkedroles.map(role => role.name);
            } catch (e) { /* Intentionally ignored. */ }
            embed.addFields({name: label, value: roles.join(", ")});
        };
        
        this.be('Commands').registerCommand(this, 'rrole info', {
            description: "Shows information associated with a registered role.",
            args: ["roleid"],
            permissions: [permAdmin]
        }, async ({env, args, reply}) => {

            const roleid = this.denv.extractRoleId(args.roleid);
            const roledata = this.getRole(roleid);
            if (!roledata) {
                reply("Role not known.");
                return true;
            }

            const role = await env.server.roles.fetch(roleid);

            const embed = new EmbedBuilder();

            embed.setTitle(role.name);
            embed.setColor(role.color);
            embed.setDescription(roledata.emoji + " " + roledata.desc);

            await addCollectionToEmbed(env, embed, roledata, "require", "Requires:");
            await addCollectionToEmbed(env, embed, roledata, "add", "Grants:");
            await addCollectionToEmbed(env, embed, roledata, "remove", "Revokes:");

            reply(embed);

            return true;
        });


        this.be('Commands').registerCommand(this, 'rrole group add', {
            description: "Registers a group of roles with a certain color.",
            args: ["color", {name: "label", limit: false}],
            minArgs: 1,
            permissions: [permAdmin]
        }, ({args, reply, ok}) => {
    
            let color = args.color;
            if (!this.isValidColor(color)) {
                reply("Invalid color. Please use hexadecimal RGB format, for example #ab1257 .");
                return true;
            }
            color = color.toLowerCase();

            const label = args.label;

            this.addGroup(color, label, args.joiner);
            ok();
    
            return true;
        });
    
        this.be('Commands').registerCommand(this, 'rrole group remove', {
            description: "Unregisters the group of roles with a certain color.",
            args: ["color"],
            permissions: [permAdmin]
        }, ({args, reply, ok}) => {
    
            let color = args.color;
            if (!this.isValidColor(color)) {
                reply("Invalid color. Please use hexadecimal RGB format, for example #ab1257 .");
                return true;
            }
            color = color.toLowerCase();

            this.delGroup(color);
            ok();
    
            return true;
        });

        this.be('Commands').registerCommand(this, 'rrole group list', {
            description: "Lists all the registered color groups.",
            permissions: [permAdmin]
        }, ({reply}) => {

            if (!this._data.groups || !Object.keys(this._data.groups).length) {
                reply("There are no groups.");
                return true;
            }

            const results = [];
            for (const color in this._data.groups) {
                const group = this.getGroup(color);
                const url = this.groupMessageURL(color);
                results.push(color + " " + group.label + (url ? " (" + url + ")" : ""));
            }

            reply(results.join("\n"));

            return true;
        });

        this.be('Commands').registerCommand(this, 'rrole group roles', {
            description: "Lists all the roles currently in a group.",
            args: ["color"],
            permissions: [permAdmin]
        }, async ({env, args, reply}) => {

            let color = args.color;
            if (!this.isValidColor(color)) {
                reply("Invalid color. Please use hexadecimal RGB format, for example #ab1257 .");
                return true;
            }
            color = color.toLowerCase();
            const group = this.getGroup(color);
            if (!group) {
                reply("There is no group with this color.");
                return true;
            }

            const embed = new EmbedBuilder();

            embed.setTitle(group.label || null);
            embed.setColor(color);

            const roles = await this.rolesByColor(color);
            let description = roles.map(role => {
                const roledata = this.getRole(role.id);
                return roledata.emoji + " " + role.name + " (" + role.id + ")" + (role.name !== roledata.desc ? ": " + roledata.desc : "");
            }).join("\n");

            if (group.channel && group.message) {
                description += "\n\n[Go to message](https://discord.com/channels/" + env.server.id + "/" + group.channel + "/" + group.message + ")"; 
            }

            embed.setDescription(description || "No roles.");

            reply(embed);

            return true;
        });


        this.be('Commands').registerCommand(this, 'rrole message create', {
            description: "Creates a new message for the assignment of roles of this color in the specified channel.",
            args: ["color", "targetchannelid"],
            minArgs: 1,
            permissions: [permAdmin]
        }, async ({env, channelid, args, reply, ok}) => {

            const targetchannelid = this.denv.extractChannelId(args.targetchannelid) || channelid;

            let color = args.color;
            if (!this.isValidColor(color)) {
                reply("Invalid color. Please use hexadecimal RGB format, for example #ab1257 .");
                return true;
            }
            color = color.toLowerCase();

            const group = this.getGroup(color);
            if (!group) {
                reply("There is no group with this color.");
                return true;
            }

            if (group.message) {
                reply("This group already has a message.");
                return true;
            }

            const channel = env.server.channels.cache.get(targetchannelid);
            if (!channel || channel.type !== ChannelType.GuildText) {
                reply("Text channel not found.");
                return true;
            }

            const embed = await this.generateGroupMessageEmbed(color);
            const message = await channel.send({embeds: [embed]});
            this.setGroupMessage(color, channel.id, message.id);
            this.setupGroupReactions(color, message);
            ok();

            return true;
        });

        this.be('Commands').registerCommand(this, 'rrole message assign', {
            description: "Uses an existing message for the assignment of roles of this color.",
            args: ["color", "messageid", "targetchannelid"],
            minArgs: 2,
            permissions: [permAdmin]
        }, async ({env, channelid, args, reply, ok}) => {

            const targetchannelid = this.denv.extractChannelId(args.targetchannelid) || channelid;

            let color = args.color;
            if (!this.isValidColor(color)) {
                reply("Invalid color. Please use hexadecimal RGB format, for example #ab1257 .");
                return true;
            }
            color = color.toLowerCase();

            const group = this.getGroup(color);
            if (!group) {
                reply("There is no group with this color.");
                return true;
            }

            if (group.message) {
                reply("This group already has a message.");
                return true;
            }

            const channel = await env.server.channels.fetch(targetchannelid);
            if (!channel || channel.type !== ChannelType.GuildText) {
                reply("Text channel not found.");
                return true;
            }

            try {
                const message = await channel.messages.fetch(args.messageid);
                const embed = await this.generateGroupMessageEmbed(color);
                message.edit({embeds: [embed]});
                this.setGroupMessage(color, channel.id, args.messageid);
                this.setupGroupReactions(color, message);
                ok();
            } catch (e) {
                reply("Message not found.");
            };

            return true;
        });

        this.be('Commands').registerCommand(this, 'rrole message update', {
            description: "Updates the assigned message for the given color.",
            args: ["color"],
            permissions: [permAdmin]
        }, async ({env, args, reply, ok}) => {

            let color = args.color;
            if (!this.isValidColor(color)) {
                reply("Invalid color. Please use hexadecimal RGB format, for example #ab1257 .");
                return true;
            }
            color = color.toLowerCase();

            const group = this.getGroup(color);
            if (!group) {
                reply("There is no group with this color.");
                return true;
            }

            if (!group.message) {
                reply("This group doesn't have a message.");
                return true;
            }

            const channel = env.server.channels.cache.get(group.channel);

            try {
                const message = await channel.messages.fetch(group.message);
                const embed = await this.generateGroupMessageEmbed(color);
                message.edit({embeds: [embed]});
                this.setupGroupReactions(color, message);
                ok();
            } catch (e) {
                reply("Message not found.");
            };

            return true;
        });


        this.be('Commands').registerCommand(this, 'rrole message unassign', {
            description: "Detaches the message (if any) assigned to a group of roles.",
            details: [
                "The message will not be deleted automatically."
            ],
            args: ["color"],
            permissions: [permAdmin]
        }, ({args, reply, ok}) => {

            let color = args.color;
            if (!this.isValidColor(color)) {
                reply("Invalid color. Please use hexadecimal RGB format, for example #ab1257 .");
                return true;
            }
            color = color.toLowerCase();

            const group = this.getGroup(color);
            if (!group) {
                reply("There is no group with this color.");
                return true;
            }            

            this.resetGroupMessage(color);
            ok();

            return true;
        });
    
      
        return true;
    };
    
    
    // # Module code below this line #
    
    initializeEmojiIndex() {
        if (!this._data.roles) { return; }
        this._emoji = {};
        for (const roleid in this._data.roles) {
            this._emoji[this._data.roles[roleid].emoji] = roleid;
        }
    }


    //Registered roles

    setRole(roleid, emoji, description) {
        if (!roleid || !emoji || !description) { return false; }
        if (!this._data.roles) {
            this._data.roles = {};
        }
        this._data.roles[roleid] = {
            emoji: emoji,
            desc: description
        };
        this._data.save();
        return true;
    }

    unsetRole(roleid) {
        if (!roleid) { return false; }
        if (!this._data.roles || !this._data.roles[roleid]) { return true; }
        delete this._data.roles[roleid];
        this._data.save();
        return true;
    }

    getRole(roleid) {
        if (!roleid) { return null; }
        return this._data.roles[roleid];
    }

    roleRelateAdd(roleid, relateid) {
        return this.pushRelation(roleid, "add", relateid);
    }

    roleRelateRemove(roleid, relateid) {
        return this.pushRelation(roleid, "remove", relateid);
    }

    roleRelateRequire(roleid, relateid) {
        return this.pushRelation(roleid, "require", relateid);
    }

    pushRelation(roleid, collection, relateid) {
        if (!roleid || !relateid || roleid === relateid) { return false; }
        if (!this._data.roles || !this._data.roles[roleid]) { return false; }
        if (!this._data.roles[roleid][collection]) {
            this._data.roles[roleid][collection] = [];
        }
        if (!this._data.roles[roleid][collection].includes(relateid)) {
            this._data.roles[roleid][collection].push(relateid);
            this._data.save();
        }
        return true;
    }

    roleUnrelate(roleid, relateid) {
        if (!roleid || !relateid) { return false; }
        if (Array.isArray(relateid) && relateid.includes(roleid) || !Array.isArray(relateid) && roleid === relateid) { return false; }
        if (!this._data.roles || !this._data.roles[roleid]) { return false; }
        this.deleteRelation(roleid, "add", relateid);
        this.deleteRelation(roleid, "remove", relateid);
        this.deleteRelation(roleid, "require", relateid);
        return true;
    }

    deleteRelation(roleid, collection, relateid) {
        if (!roleid || !relateid) { return false; }
        if (Array.isArray(relateid) && relateid.includes(roleid) || !Array.isArray(relateid) && roleid === relateid) { return false; }
        if (!this._data.roles || !this._data.roles[roleid]) { return false; }
        if (!this._data.roles[roleid][collection]) { return true; }
        if (Array.isArray(relateid)) {
            this._data.roles[roleid][collection] = this._data.roles[roleid][collection].filter(checkid => !relateid.includes(checkid));
        } else {
            if (!this._data.roles[roleid][collection].includes(relateid)) { return true; }
            this._data.roles[roleid][collection] = this._data.roles[roleid][collection].filter(checkid => checkid !== relateid);
        }
        this._data.save();
        return true;
    }

    isRoleSomehowRelated(roleid, relateid) {
        return this.isRoleRelateAdd(roleid, relateid)
            || this.isRoleRelateRemove(roleid, relateid)
            || this.isRoleRelateRequire(roleid, relateid)
            ;
    }

    isRoleRelateAdd(roleid, relateid) {
        return this.checkRelation(roleid, "add", relateid);
    }

    isRoleRelateRemove(roleid, relateid) {
        return this.checkRelation(roleid, "remove", relateid);
    }

    isRoleRelateRequire(roleid, relateid) {
        return this.checkRelation(roleid, "require", relateid);
    }

    checkRelation(roleid, collection, relateid) {
        if (!roleid || !relateid || roleid === relateid) { return false; }
        if (!this._data.roles || !this._data.roles[roleid] || !this._data.roles[roleid][collection]) { return false; }
        return this._data.roles[roleid][collection].includes(relateid);
    }

    getRolesByRequire(relateid) {
        if (!relateid) { return []; }
        const result = [];
        for (const roleid in this._data.roles) {
            if (this.isRoleRelateRequire(roleid, relateid)) {
                result.push(roleid);
            }
        }
        return result;
    }

    async rolesByColor(color) {  //throws
        if (!color || !this.isValidColor(color) || !this._data.roles) { return []; }
        const rolepromises = [];
        for (const roleid in this._data.roles) {
            rolepromises.push(this.denv.server.roles.fetch(roleid));
        }
        const roles = await Promise.all(rolepromises);
        return roles.filter(role => role.hexColor === color);
    }

    resolveGrantEffects(roleid, member) {
        //Add role and add and remove its add/remove relations trees, except for adds for which not all requires are present
        const result = {
            add: {},
            remove: {}
        };
        if (!member || !roleid) { return result; }
        const stack = [roleid];  //Roles to be added
        const missingreq =  {};
        const processed = {};
        while (stack.length) {
            const processing = stack.pop();
            if (!processing) { break; }
            const roledata = this.getRole(processing);
            if (!roledata) { continue; }

            //Validate requirements
            let allowed = true;
            if (roledata.require && roledata.require.length) {
                for (const reqroleid of roledata.require) {
                    if (!result.add[reqroleid] && !member.roles.cache.get(reqroleid)) {
                        missingreq[processing] = reqroleid;
                        allowed = false;
                        break;
                    }
                }
            }

            if (!allowed) { continue; }

            //Add to result. Override removal if present.
            result.add[processing] = true;  
            if (result.remove[processing]) {
                delete result.remove[processing];
            }

            //Requirement is now present for previously rejected role; retry
            for (const blockedroleid in missingreq) {
                if (missingreq[blockedroleid] === processing) {
                    delete missingreq[blockedroleid];
                    stack.push(blockedroleid);
                }
            }

            //Removes for accepted add; these don't chain so just put them in result
            if (roledata.remove && roledata.remove.length) {
                for (const relateid of roledata.remove) {
                    if (!result.add[relateid]) {
                        result.remove[relateid] = true;
                    }
                }
            }

            //Adds for accepted add; put in stack
            if (roledata.add && roledata.add.length) {
                for (const relateid of roledata.add) {
                    if (!processed[relateid]) {
                        stack.push(relateid);
                    }
                }
            }

            processed[processing] = true;
        }
        return result;
    }

    resolveRevokeEffects(roleid) {
        //Remove role and its dependent tree
        const result = {
            add: {},  //Always empty
            remove: {}
        };
        if (!roleid) { return result; }
        const stack = [roleid];  //Roles to be removed
        const processed = {};
        while (stack.length) {
            const processing = stack.pop();
            if (!processing) { break; }
            const roledata = this.getRole(processing);
            if (!roledata) { continue; }

            for (const deproleid of this.getRolesByRequire(processing)) {
                if (!processed[deproleid]) {
                    stack.push(deproleid);
                }
            }

            result.remove[processing] = true;
            processed[processing] = true;
        }
        return result;
    }


    //Color groups

    isValidColor(color) {
        return color && color.match(/^#[a-z0-9]{6}$/i);
    }

    addGroup(color, label) {
        if (!color) { return false; }
        if (!label) { label = ""; }
        if (!this._data.groups) {
            this._data.groups = {};
        }
        this._data.groups[color] = {
            label: label,
            channel: null,
            message: null
        };
        this._data.save();
        return true;
    }

    delGroup(color) {
        if (!color) { return false; }
        if (!this._data.groups || !this._data.groups[color]) { return true; }
        delete this._data.groups[color];
        this._data.save();
        return true;
    }

    getGroup(color) {
        if (!color) { return null; }
        return this._data.groups[color];
    }

    getGroupColorByMessage(channelid, messageid) {
        if (!this._data.groups || !channelid || !messageid) { return null; }
        for (const color in this._data.groups) {
            if (this._data.groups[color].channel === channelid && this._data.groups[color].message === messageid) {
                return color;
            }
        }
        return null;
    }

    setGroupMessage(color, channelid, messageid) {
        if (!color || !this._data.groups || !this._data.groups[color]) { return false; }
        this._data.groups[color].channel = channelid;
        this._data.groups[color].message = messageid;
        this._data.save();
        return true;
    }

    resetGroupMessage(color) {
        if (!color || !this._data.groups || !this._data.groups[color]) { return false; }
        this._data.groups[color].channel = null;
        this._data.groups[color].message = null;
        this._data.save();
        return true;
    }

    resetGroupMessageByMessage(messageid) {
        if (!messageid || !this._data.groups) { return false; }
        for (const color in this._data.groups) {
            if (this._data.groups[color].message && this._data.groups[color].message === messageid) {
                return this.resetGroupMessage(color);
            }
        }
        return false;
    }

    resetGroupMessagesByChannel(channelid) {
        if (!channelid || !this._data.groups) { return 0; }
        let count = 0;
        for (const color in this._data.groups) {
            if (this._data.groups[color].channel && this._data.groups[color].channel === channelid) {
                this._data.groups[color].channel = null;
                this._data.groups[color].message = null;
                count += 1;
            }
        }
        this._data.save();
        return count;
    }

    async generateGroupMessageEmbed(color) {
        const env = this.denv;
        const group = this.getGroup(color);

        const embed = new EmbedBuilder();

        embed.setTitle(group.label || null);
        embed.setColor(color);

        const roles = await this.rolesByColor(color);
        const description = roles.map(role => {
            const roledata = this.getRole(role.id);
            let result = roledata.emoji + " " + roledata.desc;
            if (roledata.require && roledata.require.length) {
                result += (" (Req.: " + roledata.require.map(reqroleid => env.server.roles.cache.get(reqroleid)?.name || reqroleid) + ")");
            }
            return result;
        }).join("\n");

        embed.setDescription(description || "No roles.");

        return embed;
    }

    async setupGroupReactions(color, message) {
        if (!color || !message || !this._data.groups || !this._data.groups[color]) { return false; }
        const roles = await this.rolesByColor(color);
        if (!roles.length) { return; }
        return message.reactions.removeAll()
            .then(() => {
                for (const role of roles) {
                    const roledata = this.getRole(role.id);
                    message.react(roledata.emoji);
                }
            });
    }

    groupMessageURL(color) {
        const group = this.getGroup(color);
        if (group.channel && group.message) {
            return "https://discord.com/channels/" + this.denv.server.id + "/" + group.channel + "/" + group.message;
        }
        return null;
    }



    //Helpers
    
    emojiFromReaction(reaction) {
        //Returns the string that produces the emoji or emote in the actual message
        if (!reaction || !reaction.emoji.identifier) { return null; }
        if (reaction.emoji.identifier.indexOf(":") > -1) { return "<:" + reaction.emoji.identifier + ">"; }
        return reaction.emoji.name;
    }


}
