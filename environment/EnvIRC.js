import irc from 'matrix-org-irc';

import Environment from '../src/Environment.js';

const DISPLAY_MODES = {
    o: 'operator',
    v: 'voice'
};

export default class EnvIRC extends Environment {

    get description() { return "Connects to an IRC server"; }

    get params() { return [
        
        {n: 'serverhost', d: "IP address or hostname of the IRC server"},
        {n: 'nickname', d: "Nickname for the connection"},
        {n: 'channels', d: "List of channels to join (each item is a string representing a channel name)"},

        {n: 'port', d: "Port of the IRC server"},
        {n: 'ssl', d: "Use SSL connection"},
        {n: 'nickservnick', d: "Nickserv's nickname"},
        {n: 'nickpass', d: "Nickserv password"},
        {n: 'ident', d: "Username"},
        {n: 'realname', d: "Real name"},
        {n: 'senddelay', d: "Send delay (ms)"}

    ]; }
    
    get defaults() { return {
        port: 6667,
        ssl: false,
        nickservnick: 'Nickserv',
        nickpass: null,
        ident: 'myshelter',
        realname: 'Not a pun, just a misunderstanding.',
        senddelay: 500
    }; }
    
    constructor(name) {
        super('IRC', name);
        
        this._client = null;
        this._prefixes = [];
        this._people = {};  //see addPeople
        
        this._retake = null;
    }


    connect() {
        return new Promise((resolve) => {
        
            const self = this;

            this._client = new irc.Client(this.param('serverhost'), this.param('nickname'), {
                port: this.param('port'),
                secure: this.param('ssl'),
                channels: this.param('channels'),
                userName: this.param('ident'),
                realName: this.param('realname'),
                floodProtection: true,
                floodProtectionDelay: this.param('senddelay'),
                stripColors: false,
                password: null
            });

            this.log(`Connecting to ${this.param('serverhost')}.`);
            
            this._client.addListener('error', (message) => {
                this.genericErrorHandler(JSON.stringify(message, null, 4));
            });
            
            
            this._client.addListener('registered', (messageObj) => {
                this.emit('connected', {env: this});
                this._hasConnected = true;
                if (this._client.nick !== this.param('nickname')) {
                    this.log('warning', "I am " + this._client.nick + " but should be " + this.param('nickname') + "; Will try to retake.");
                    this._retake = setInterval(() => {
                        self.retakeNickname.apply(self, null);
                    }, 15000);
                }
                resolve(this._client);
            });
            
        
            this._client.addListener('message', (from, to, message, messageObj) => {
                const authorid = from + '!' + messageObj.user + '@' + messageObj.host;
                let type = "regular";
                let channelid = to;
                if (to[0] !== "#") {
                    type = "private";
                    channelid = authorid;
                }
                this.emit('message', {env: this, type, message, authorid, channelid, messageObject: messageObj});
            });
        
            this._client.addListener('action', (from, to, message, messageObj) => {
                const authorid = from + '!' + messageObj.user + '@' + messageObj.host;
                let type = "action";
                let channelid = to;
                if (to[0] !== "#") {
                    type = "privateaction";
                    channelid = authorid;
                }
                this.emit('message', {env: this, type, message, authorid, channelid, messageObject: messageObj});
            });
            
            this._client.addListener('notice', (from, to, message, messageObj) => {
                if (this.param('nickpass') && from && this.param('nickservnick') && from.toLowerCase() === this.param('nickservnick').toLowerCase()) {
                    if (/This.*nickname.*registered/i.exec(message)) {
                        this._client.say(this.param('nickservnick'), "IDENTIFY " + this.param('nickpass'));
                    }
                }
            });
        
            
            this._client.addListener('join', (channel, nick, messageObj) => {
                this.addPeople(nick, [channel], messageObj);
                if (nick.toLowerCase() === this.param('nickname').toLowerCase()) {
                    this._client.send('WHO', channel);
                } 
                this.triggerJoin(nick, [channel], messageObj);
            });
            
            this._client.addListener('part', (channel, nick, reason, messageObj) => {
                this.remPeople(nick, [channel]);
                this.triggerPart(nick, ['part', reason], [channel], messageObj);
            });
            
            this._client.addListener('quit', (nick, reason, channels, messageObj) => {
                this.remPeople(nick, channels);
                this.triggerPart(nick, ['quit', reason], channels, messageObj);
            });
            
            this._client.addListener('kick', (channel, nick, by, reason, messageObj) => {
                this.remPeople(nick, [channel]);
                this.triggerPart(nick, ['kick', reason, by], [channel], messageObj);
            });
            
            this._client.addListener('nick', (oldnick, newnick, channels, messageObj) => {
                const modes = this._people[oldnick].modes;
                this.remPeople(oldnick, channels);
                this.triggerPart(oldnick, ['nick', 'Nickname change', newnick], channels, messageObj);
                this.addPeople(newnick, channels, messageObj, modes);
                this.triggerJoin(newnick, channels, messageObj);
            });
            
            
            this._client.addListener('+mode', (channel, by, mode, arg, messageObj) => {
                if (!channel || !arg || !this._people[arg]) { return; }
                if (!this._people[arg].modes[channel]) { this._people[arg].modes[channel] = []; }
                this._people[arg].modes[channel].push(mode);
                this.emit('gotRole', {env: this, userid: this._people[arg].id, roleid: mode, channelid: channel});
            });
            
            this._client.addListener('-mode', (channel, by, mode, arg, messageObj) => {
                if (!channel || !arg || !this._people[arg]) { return; }
                if (this._people[arg].modes[channel]) {
                    this._people[arg].modes[channel] = this._people[arg].modes[channel].filter((eachmode) => eachmode !== mode);
                }
                this.emit('lostRole', {env: this, userid: this._people[arg].id, roleid: mode, channelid: channel});
            });
            
            
            this._client.addListener('raw', (messageObj) => {
                if (messageObj.rawCommand === '005') { //VERSION reply
                    for (const arg of messageObj.args) {
                        const getprefs = arg.match(/PREFIX=\([^\)]+\)(.+)/);
                        if (getprefs) {
                            this._prefixes = getprefs[1].split('');
                        }
                    }
                }
                if (messageObj.rawCommand === '352') { //WHO reply
                    this.addPeople(messageObj.args[5], [messageObj.args[1]], {user: messageObj.args[2], host: messageObj.args[3]});
                }
                if (messageObj.rawCommand === '307') { //WHOIS reply - identified
                    if (this._people[messageObj.args[1]]) {
                        this._people[messageObj.args[1]].identified = true;
                    }
                }
                if (messageObj.rawCommand === '671') { //WHOIS reply - secured
                    if (this._people[messageObj.args[1]]) {
                        this._people[messageObj.args[1]].secured = true;
                    }
                }
            });
            
        });
    }


    async disconnect() {
        if (this._client) {
            this._client.disconnect();
        }
        this._client = null;
        await this.emit('disconnected', {env: this});
    }


    async msg(targetid, msg, options) {
        if (!targetid) {
            targetid = this.param('channels')[0];
        }
        
        let parts;
        
        try {
            let sent = false;
            parts = targetid.match(/^([^!]+)![^@]+@.+$/);
            if (parts) {
                this._client.say(parts[1], msg);
                sent = true;
            }
            parts = targetid.match(/^#.+$/);
            if (parts) {
                this._client.say(targetid, msg);
                sent = true;
            }
            if (sent) {
                const self = this;
                setTimeout(() => { self.emit('messageSent', {env: self, type: self.channelIdToType(targetid), targetid, message: msg}); }, 1);
            }
        } catch (e) {
            this.genericErrorHandler(e.message);
        }
    }
    
    
    async notice(targetid, msg, options) {
        if (!targetid) {
            targetid = this.param('channels')[0];
        }
        
        let parts;
        
        try {
            parts = targetid.match(/^([^!]+)![^@]+@.+$/);
            if (parts) {
                this._client.notice(parts[1], msg);
            }
            parts = targetid.match(/^#.+$/);
            if (parts) {
                this._client.notice(targetid, msg);
            }
        } catch (e) {
            this.genericErrorHandler(e.message);
        }
    }


    idToDisplayName(id) {
        const parts = id.split("!");
        return parts?.[0];
    }


    async displayNameToId(displayname) {
        if (this._people[displayname]) {
            return this._people[displayname].id;
        }
        return null;
    }
    
    
    idToMention(id) {
        return this.idToDisplayName(id);
    }


    idIsSecured(id) {
        const parts = id.split("!");
        const person = this._people[parts?.[0]];
        return (person && person.secured);
    }


    idIsAuthenticated(id) {
        const parts = id.split("!");
        const person = this._people[parts?.[0]];
        if (!person) { return false; }
        if (person.identified) { return true; }
        this._client.send('WHOIS ', parts[0]);
        return false;
    }
    
    
    listUserIds(channel) {
        if (!channel) { return []; }
        
        if (channel[0] !== "#") {
            //PM
            if (this._people[channel]) {
                return [this._people[channel].id];
            }
            return [];
        }
        
        //#channel
        const ids = [];
        for (const nick in this._people) {
            const desc = this._people[nick];
            if (desc.channels.indexOf(channel) > -1) {
                ids.push(desc.id);
            }
        }
        return ids;
    }
    
    
    listUserRoles(id, channel) {
        if (!channel) { return []; }
        const parts = id.split("!");
        const person = this._people[parts?.[0]];
        if (!person) { return false; }
        let result = [];
        if (person.modes[channel]) {
            result = person.modes[channel].slice();
        }
        return result;
    }
    
    
    channelIdToDisplayName(channelid) {
        return channelid;
    }
    
    channelIdToType(channelid) {
        if (channelid.match(/^([^!]+)![^@]+@.+$/)) { return "private"; }
        if (channelid.match(/^#.+$/)) { return "regular"; }
        return "unknown";
    }
    
    
    roleIdToDisplayName(roleid) {
        if (DISPLAY_MODES[roleid]) { return DISPLAY_MODES[roleid]; }
        return "mode_" + roleid;
    }
    
    
    displayNameToRoleId(displayName) {
        if (!displayName) { return null; }
        for (const mode of DISPLAY_MODES) {
            if (DISPLAY_MODES[mode] === displayName) {
                return mode;
            }
        }
        const parts = displayName.split("_");
        if (parts.length !== 2 || parts[0] !== "mode_" || parts[1].length !== 1) { return null; }
        return parts[1];
    }
    
    
    normalizeFormatting(text) {
        let bold = null;
        let und = null;
        let ita = null;
        const order = [];
        text = String(text).replace(/([0-9]{1,2}(,[0-9]{1,2})?)?/g, "").replace(//g, "") + "";
        for (let i = 0; i < text.length; i++) {
            if (text[i] === "") {
                if (und === null) {
                    und = i;
                    order.push('und');
                } else {
                    text = text.slice(0, und) + "__" + text.slice(und + 1, i) + "__" + text.slice(i + 1);
                    und = null;
                    i += 2;
                    order.splice(order.indexOf('und'), 1);
                }
            } else if (text[i] === "") {
                if (bold === null) {
                    bold = i;
                    order.push('bold');
                } else {
                    text = text.slice(0, bold) + "**" + text.slice(bold + 1, i) + "**" + text.slice(i + 1);
                    bold = null;
                    i += 2;
                    order.splice(order.indexOf('bold'), 1);
                }
            } else if (text[i] === "") {
                if (ita === null) {
                    ita = i;
                    order.push('ita');
                } else {
                    text = text.slice(0, ita) + "*" + text.slice(ita + 1, i) + "*" + text.slice(i + 1);
                    ita = null;
                    order.splice(order.indexOf('ita'), 1);
                }
            } else if (text[i] === "") {
                let insert = '';
                let offset = 0;
                let next = null;
                while ((next = order.pop())) {
                    if (next === 'ita' && ita !== null) {
                        text = text.slice(0, ita) + "*" + text.slice(ita + 1);
                        insert += '*';
                    }
                    if (next === 'bold' && bold !== null) {
                        text = text.slice(0, bold) + "**" + text.slice(bold + 1);
                        insert += '**';
                        offset += 1;
                    }
                    if (next === 'und' && und !== null) {
                        text = text.slice(0, und) + "__" + text.slice(und + 1);
                        insert += '__';
                        offset += 1;
                    }
                }
                text = text.slice(0, i + offset) + insert + text.slice(i + offset + 1);
                i += offset + insert.length;
                bold = null;
                und = null;
                ita = null;
            }
        }
        return text;
    }
    
    
    applyFormatting(text) {
        return String(text).replace(/__(.*?)__/g, "$1").replace(/\*\*(.*?)\*\*/g, "$1").replace(/\*(.*?)\*/g, "$1");
    }


    //Auxiliary methods
    
    
    retakeNickname() {
        this._client.send('NICK ', this.param('nickname'));
        if (this._client.nick === this.param('nickname')) {
            clearInterval(this._retake);
            this._retake = null;
            return;
        }
        if (this.param('nickpass')) {
            this._client.say(this.param('nickservnick'), "GHOST " + this.param('nickname') + " " + this.param('nickpass'));
        }
    }
    

    addPeople(nick, channels, messageObj, carryModes) {
        if (!messageObj) { return false; }
        if (!this._people[nick]) {
            this._people[nick] = {
                id: null,
                channels: [],
                modes: {},
                identified: false,
                secured: false
            }
            this._client.send('WHOIS ', nick);
        }
        this._people[nick].id = nick + '!' + messageObj.user + '@' + messageObj.host;
        for (const channel of channels) {
            this._people[nick].channels.push(channel);
            if (carryModes && carryModes[channel]) {
                this._people[nick].modes[channel] = carryModes[channel];
            } else {
                this._people[nick].modes[channel] = [];
            }
        }
        return true;
    }

    remPeople(nick, channels) {
        if (!this._people[nick]) { return false; }
        const newchans = this._people[nick].channels.filter(chan => !channels.find(remchan => remchan === chan));
        if (newchans.length) {
            this._people[nick].channels = newchans;
        } else {
            delete this._people[nick];
        }
        return true;
    }
    
    
    triggerJoin(nick, channels, messageObj) {
        const authorid = nick + '!' + messageObj.user + '@' + messageObj.host;
        
        for (const channelid of channels) {
            this.emit('join', {env: this, userid: authorid, channelid, info: messageObj});
        }
    }
    
    triggerPart(nick, reason, channels, messageObj) {
        const authorid = nick + '!' + messageObj.user + '@' + messageObj.host;
        messageObj.reason = reason;
        
        for (const channelid of channels) {
            this.emit('part', {env: this, userid: authorid, channelid, info: messageObj});
        }
    }
    
}
