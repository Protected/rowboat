import { verifyString } from 'discord.js';
import { Permission } from 'stoat.js';

import Environment from '../src/Environment.js';

const MAXIMUM_MSG_LENGTH = 2000;

const BASE_CHANNEL_OPERATIONS = [
    "TextChannel"
];

export default class EnvStoat extends Environment {

    get description() { return "Connects to a Stoat server."; }

    get params() { return [

        {n: 'token', d: "Stoat bot token"},
        {n: 'server', d: "Server ID to operate on (bot must have been previously added to server)"},

        {n: 'privatemessages', d: "Environment will receive private messages to the bot"},
        {n: 'senddelay', d: "Message queue send delay (ms)"}

    ]; }
    
    get defaults() { return {
        privatemessages: false,
        senddelay: 500
    }; }

    get sharedModules() { return [
        'StoatClient'
    ]; }

    //Replace with @decorators once they become available
    get synchronousMethods() { 
        return super.synchronousMethods.concat(["extractRoleId", "extractChannelId", "extractRoleIdsFromCollection", "extractChannelIdsFromCollection"]);
    }
    
    constructor(name) {
        super('Stoat', name);

        this._localClient = null;  //StoatClient
        this._client = null;  //Actual stoat.js Client object
        this._server = null;  //stoat.js Server object for the server identified by this environment's 'server' ID.
        this._channels = Object.create(null);
        this._clientListeners = [];
    }


    initialize(opt) {
        if (!super.initialize(opt)) { return false; }

        this._localClient = opt.sharedInstances.StoatClient;

        return true;
    }


    connect() {

        this.log(`Connecting to ${this.param('server')}`);

        return this._localClient.prepareClient(this, this.param('token'), this.param('senddelay'))
            .then(async (client) => {
                this._client = client;
                this._server = await client.servers.fetch(this.param('server'));
                
                if (!this._server) {
                    throw new Error("Could not obtain Stoat server object.");
                }
                await this._server.fetchMembers();
                
                this.onClientEvent("messageCreate", ({message}) => {
                    if (!message.author || !message.channel || message.author.id === client.user?.id) { return; }
                    
                    let type = "regular";
                    let channelid = message.channel.id;
                    
                    if (message.channel.type === "DirectMessage") {
                        if (!this.param('privatemessages')) { return; }
                        type = "private";
                        channelid = message.author.id;
                    } else {
                        if (message.channel.serverId !== this._server.id) { return; }
                    }

                    this.emit('message', {env: this, type, message: message.content, authorid: message.author.id, channelid, messageObject: message});
                });
                
                
                this.onClientEvent("serverMemberJoin", ({member}) => {
                    if (member.id.server !== this._server.id) { return; }

                    const chans = this.findAccessChannels(member);
                    if (chans.length) {
                        this.triggerJoin(member.id.user, chans, {reason: "add"});
                    }
                    for (const roleid of member.roles) {
                        this.emit('gotRole', {env: this, userid: member.id.user, roleid});
                    }
                });


                this.onClientEvent("serverMemberLeave", ({member}) => {
                    if (member.id.server !== this._server.id) { return; }
                    const chans = this.findAccessChannels(this.memberSnapshot(member));
                    if (chans.length) {
                        this.triggerPart(member.id.user, chans, {reason: "remove"});
                    }
                    for (const roleid of member.roles) {
                        this.emit('lostRole', {env: this, userid: member.id.user, roleid});
                    }
                });


                this.onClientEvent("serverMemberUpdate", ({member, previousMember}) => {
                    if (member.id.server !== this._server.id) { return; }

                    //Channels
                
                    let had = {};
                    for (const chan of this.findAccessChannels(this.memberSnapshot(previousMember))) {
                        had[chan.id] = chan;
                    }
                    
                    const tojoin = [];
                    const topart = [];
                    
                    for (const chan of this.findAccessChannels(member)) {
                        if (!had[chan.id]) {
                            tojoin.push(chan);
                        } else {
                            delete had[chan.id];
                        }
                    }
                    for (const chanid in had) {
                        topart.push(had[chanid]);
                    }            
                
                    if (tojoin.length) {
                        this.triggerJoin(member.id.user, tojoin, {reason: "permissions"});
                    }
                    if (topart.length) {
                        this.triggerPart(previousMember.id.user, topart, {reason: "permissions"});
                    }
                    
                    //Roles
                    
                    had = {};
                    for (const roleid of previousMember.roles) {
                        had[roleid] = true;
                    }
                    
                    const toget = [];
                    const tolose = [];
                    
                    for (const roleid of member.roles) {
                        if (!had[roleid]) { toget.push(roleid); }
                        else { delete had[roleid]; }
                    }
                    for (const roleid in had) {
                        tolose.push(roleid);
                    }
                    
                    for (const roleid of toget) {
                        this.emit('gotRole', {env: this, userid: member.id.user, roleid, channelid: null, ischange: true});
                    }
                    
                    for (const roleid of tolose) {
                        this.emit('lostRole', {env: this, userid: previousMember.id.user, roleid, channelid: null, ischange: true});
                    }
                    
                });
                
                
                this.onClientEvent("userUpdate", ({user, previousUser}) => {
                    let reason = null;

                    if (!previousUser.online && user.online) {
                        reason = "join";
                    }
                    if (previousUser.online && !user.online) {
                        reason = "part";
                    }
                    if (!reason) { return; }
                    
                    const member = this._server.getMember(user.id);
                    if (!member) { return; }
                    const chans = this.findAccessChannels(member);
                    
                    if (reason === "join") {
                        this.triggerJoin(member.id.user, chans, {reason: reason, status: user.presence});
                    }
                    if (reason === "part") {
                        if (member) {
                            this.triggerPart(member.id.user, chans, {reason: reason, status: previousUser.status?.presence});
                        }
                    }
                });
                
                
                this.log("Environment is now ready!");
                
                this._hasConnected = true;
                this.emit('connected', {env: this});
            }).catch(async (error) => {
                await this._localClient.detachFromClient(this);
                this._client = null;
                this._server = null;
                throw error;
            });

    }

    disconnect() {
        for (const [event, listener] of this._clientListeners) {
            this._localClient.removeListener(event, listener);
        }
        this._clientListeners = [];
        this._channels = Object.create(null);

        return this._localClient.detachFromClient(this)
            .then(() => {
                this._client = null;
                this._server = null;
                this._hasConnected = false;
                this.log(`Disconnected from ${this._name}`);
                this.emit('disconnected', {env: this});
            });
    }


    async msg(targetid, msg, options) {
        const targetchan = await this.getActualChanFromTarget(targetid);
        if (!targetchan || !options && !msg) { return false; }
        
        if (!options) {
            options = {};
        } else {
            options = {...options};
        }

        if (msg) {
            if (typeof msg === "object") {
                if (msg.type !== undefined) {
                    options.embeds = [msg];
                } else if (msg.originalUrl !== undefined) {
                    options.attachments = [msg];
                } else {
                    for (const key in msg) {
                        options[key] = msg[key];
                    }
                }
            } else {
                if (msg.length > MAXIMUM_MSG_LENGTH) {
                    let code = msg.trim().match(/^```[a-z0-9_+-]*/i);
                    if (!msg.trim().match(/```$/)) { code = undefined; }
                    const partPromises = [];
                    for (const part of this.splitMessage(msg, {
                        maxLength: MAXIMUM_MSG_LENGTH,
                        prepend: code ? code[0] + '\n' : undefined,
                        append: code ? '\n```' : undefined
                    })) {
                        if (part !== msg) {
                            partPromises.push(this.msg(targetid, part, options));
                        }
                    }
                    return Promise.all(partPromises);
                } else {
                    options.content = msg;
                }
            }
        }

        return this._localClient.outbox(targetchan, options);
    }

    react(msg, emoji) {
        return this._localClient.reactionbox(msg, emoji);
    }
    
    async notice(targetid, msg, options) {
        return this.msg(targetid, msg, options);
    }


    idToDisplayName(id) {
        const member = this._server.getMember(id);
        if (member) { return member.displayName; }
        const user = this._client.users.get(id);
        if (user) { return user.displayName; }
        return id;
    }
    
    async displayNameToId(displayname) {
        let refuser = null;

        try {
            refuser = await this._server.fetchMember(displayname);  //By ID
        } catch (e) { /*do nothing*/ }
        if (!refuser) {
            const {members} = await this._server.fetchMembers();
            refuser = members.find(member => member.displayName === displayname);
        }

        if (refuser) {
            return refuser.id;
        }
        
        return null;
    }
    
    
    idToMention(id) {
        return "<@" + id + ">";
    }
    
    
    idIsSecured(id) {
        return !!this._server.getMember(id);
    }
    
    idIsAuthenticated(id) {
        return !!this._server.getMember(id);
    }

    
    async listUserIds(channel) {
        const targetchan = await this.getActualChanFromTarget(channel);
        if (!targetchan) { return []; }
        
        if (targetchan.type === "DirectMessage") {
            return targetchan.recipient ? [targetchan.recipient.id] : [];
        }
        if (targetchan.type === "Group") {
            return [...targetchan.recipientIds].filter(id => id !== this._client.user?.id);
        }
        if (targetchan.serverId !== this._server.id) { return []; }
        const {members} = await this._server.fetchMembers();
        return members.filter(member => this.memberCanViewChannel(member, targetchan)).map(member => member.id.user);
    }
    
    listUserRoles(id) {
        const member = this._server.getMember(id);
        if (!member) { return []; }
        return member.orderedRoles.map(role => role.id);
    }
    
    
    channelIdToDisplayName(channelid) {
        const channel = this._server.channels.find(channel => channel.id === channelid);
        if (channel) { return channel.name; }
        return channelid;
    }
    
    async channelIdToType(channelid) {
        const chan = await this.getActualChanFromTarget(channelid);
        if (!chan) { return "unknown"; }
        if (chan.type === undefined || chan.type === "DirectMessage") { return "private"; }
        return "regular";
    }
    
    roleIdToDisplayName(roleid) {
        const role = this._server.roles.get(roleid);
        if (role) { return role.name; }
        return roleid;
    }
    
    
    displayNameToRoleId(displayName) {
        if (!displayName) { return null; }
        const role = this._server.orderedRoles.find(r => r.name.toLowerCase() === displayName.toLowerCase());
        if (role) { return role.id; }
        return null;
    }
    
    
    normalizeFormatting(text) {
        text = String(text).replace(/<%([0-9A-Z]+)>/g, (match, id) => {
            const role = this._server.roles.get(id);
            if (!role) { return ""; }
            return "@" + role.name;
        });
        
        text = text.replace(/<@([0-9A-Z]+)>/g, (match, id) => {
            const user = this._server.getMember(id);
            if (!user) { return ""; }
            return "@" + user.displayName;
        });
        
        text = text.replace(/<#([0-9A-Z]+)>/g, (match, id) => {
            const chan = this._server.channels.find(channel => channel.id === id);
            if (!chan) { return ""; }
            return "#" + chan.name;
        });
    
        return text.replace(/~~(.*?)~~/g, "$1").replace(/(^|[^a-z0-9])_(.*?)_([^a-z0-9]|$)/gi, "$1*$2*$3");
    }
    
    
    applyFormatting(text) {
        //Normalized formatting is already fully compatible with Stoat (underline not supported)
        return String(text);
    }


    //Auxiliary methods
    
    get client() { return this._localClient; }
    get server() { return this._server; }

    onClientEvent(event, listener) {
        this._localClient.on(event, listener);
        this._clientListeners.push([event, listener]);
    }

    // SDK update and leave events contain hydrated data rather than ServerMember instances.
    memberSnapshot(member) {
        return {...member, user: this._client.users.get(member.id.user), server: this._server};
    }

    memberCanViewChannel(member, channel) {
        if (!member || !channel || channel.serverId !== this._server.id) { return false; }
        if (member.user?.privileged || member.id.user === this._server.ownerId) { return true; }

        let permissions = BigInt(this._server.defaultPermissions ?? 0);
        const roles = (member.roles ?? []).map(id => this._server.roles.get(id)).filter(Boolean)
            .sort((a, b) => b.rank - a.rank);
        const apply = override => {
            if (override) { permissions = (permissions | BigInt(override.a)) & ~BigInt(override.d); }
        };
        for (const role of roles) { apply(role.permissions); }
        apply(channel.defaultPermissions);
        for (const role of roles) { apply(channel.rolePermissions?.[role.id]); }
        return (permissions & Permission.ViewChannel) === Permission.ViewChannel;
    }
    
    
    async getActualChanFromTarget(targetid) {
        let targetchan = null;

        if (typeof targetid === "string") {
            if (!this._channels[targetid]) {
                this._channels[targetid] = this._server.channels.find(channel => BASE_CHANNEL_OPERATIONS.includes(channel.type) && channel.id === targetid);
            }
            if (!this._channels[targetid]) {
                const targetmember = this._server.getMember(targetid);
                if (targetmember?.user) {
                    this._channels[targetid] = await targetmember.user.openDM();
                }
            }
            if (!this._channels[targetid]) {
                this._channels[targetid] = this._server.channels.find(channel => BASE_CHANNEL_OPERATIONS.includes(channel.type) && channel.name.toLowerCase() === targetid.toLowerCase());
            }
            if (!this._channels[targetid] && this._server.queryMembersExperimental) {
                const query = await this._server.queryMembersExperimental(targetid);
                if (query.users.length) {
                    this._channels[targetid] = await query.users[0].openDM();
                }
            }
            if (this._channels[targetid]) {
                targetchan = this._channels[targetid];
            }
        } else {
            targetchan = targetid;
        }
        
        return targetchan;
    }


    findAccessChannels(member) {
        if (!member || member.id.server !== this._server.id) { return []; }
        return this._server.channels.filter(channel => this.memberCanViewChannel(member, channel));
    }
    
    
    triggerJoin(authorid, channels, info) {
        if (!info) { info = {}; }
        for (const channel of channels) {
            this.emit('join', {env: this, userid: authorid, channelid: channel.id, info});
        }
    }
    
    triggerPart(authorid, channels, info) {
        if (!info) { info = {}; }
        for (const channel of channels) {
            this.emit('part', {env: this, userid: authorid, channelid: channel.id, info});
        }
    }


    /* eslint-disable no-await-in-loop -- History pages and callbacks must be processed in order. */
    scanEveryMessage(channel, onMessage, onEnd) {
        if (!channel || !onMessage) { return; }
        const scanner = async () => {
            let before;
            while (true) {
                const {messages} = await channel.fetchMessagesWithUsers({limit: 100, before});
                for (const message of messages) {
                    await onMessage(message);
                }
                if (messages.length < 100) { break; }
                const next = messages.at(-1).id;
                if (next === before) { throw new Error('Stoat history cursor did not advance.'); }
                before = next;
                await new Promise(resolve => setTimeout(resolve, 500));
            }
            await onEnd?.(channel);
        };
        return scanner().catch(error => this.log('warn', 'Could not scan Stoat messages: ' + error));
    }
    /* eslint-enable no-await-in-loop */


    extractRoleId(roleid) {
        if (!roleid) { return null; }
        if (roleid.match(/^[0-9A-Z]+$/)) { return roleid; }
        const extr = roleid.match(/<%([0-9A-Z]+)>/);
        if (extr) { return extr[1]; }
        return null;
    }

    extractChannelId(channelid) {
        if (!channelid) { return null; }
        if (channelid.match(/^[0-9A-Z]+$/)) { return channelid; }
        const extr = channelid.match(/<#([0-9A-Z]+)>/);
        if (extr) { return extr[1]; }
        return null;
    }

    extractRoleIdsFromCollection(roleids) {
        if (!roleids) { return []; }
        return roleids.map(roleid => this.extractRoleId(roleid)).filter(checkroleid => !!checkroleid);
    }

    extractChannelIdsFromCollection(channelids) {
        if (!channelids) { return []; }
        return channelids.map(channelid => this.extractChannelId(channelid)).filter(checkchannelid => !!checkchannelid);
    }


    //Written by the djs contributors
    splitMessage(text, { maxLength = 2_000, char = '\n', prepend = '', append = '' } = {}) {
        text = verifyString(text);
        if (text.length <= maxLength) { return [text]; }
        let splitText = [text];
        if (Array.isArray(char)) {
            while (char.length > 0 && splitText.some(elem => elem.length > maxLength)) {
                const currentChar = char.shift();
                if (currentChar instanceof RegExp) {
                    splitText = splitText.flatMap(chunk => chunk.match(currentChar));
                } else {
                    splitText = splitText.flatMap(chunk => chunk.split(currentChar));
                }
            }
        } else {
            splitText = text.split(char);
        }
        if (splitText.some(elem => elem.length > maxLength - prepend.length - append.length - char.length)) {
            const messages = [];
            let remaining = text;
            while (remaining.length) {
                const prefix = messages.length ? prepend : '';
                const capacity = maxLength - prefix.length - append.length;
                if (capacity <= 0) { throw new RangeError('SPLIT_MAX_LEN'); }
                if (remaining.length + prefix.length <= maxLength) {
                    messages.push(prefix + remaining);
                    break;
                }
                const cut = remaining.lastIndexOf(' ', capacity);
                const end = cut > capacity / 2 ? cut + 1 : capacity;
                messages.push(prefix + remaining.slice(0, end) + append);
                remaining = remaining.slice(end);
            }
            return messages;
        }
        const messages = [];
        let msg = '';
        for (const chunk of splitText) {
            if (msg && (msg + char + chunk + append).length > maxLength) {
                messages.push(msg + append);
                msg = prepend;
            }
            msg += (msg && msg !== prepend ? char : '') + chunk;
        }
        return messages.concat(msg).filter(m => m);
    }

}
