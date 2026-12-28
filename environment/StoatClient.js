/* Wrapper that allows multiple environments to use a stoat.js client. */

import { Client } from 'stoat.js';

import AsyncEventEmitter from '../src/AsyncEventEmitter.js';
import logger from '../src/Logger.js';

const BRIDGE_EVENTS = {
    messageCreate: ["message"],
    messageUpdate: ["message", "previousMessage"],
    messageDelete: ["message"],
    serverMemberJoin: ["member"],
    serverMemberLeave: ["member"],
    serverMemberUpdate: ["member", "previousMember"],
    serverCreate: ["server"],
    serverUpdate: ["server", "previousServer"],
    serverDelete: ["server"],
    messageDeleteBulk: ["messages", "channel"],
    channelStartTyping: ["channel", "user"],
    channelStopTyping: ["channel", "user"],
    channelAcknowledged: ["channel", "messageId"],
    emojiCreate: ["emoji"],
    emojiDelete: ["emoji"],
    userUpdate: ["user", "previousUser"],
    serverRoleUpdate: ["server", "roleId", "previousRole"],
    serverRoleDelete: ["server", "roleId", "role"],
    messageReactionAdd: ["message", "userId", "emoji"],
    messageReactionRemove: ["message", "userId", "emoji"],
    messageReactionRemoveEmoji: ["message", "emoji"],
    channelCreate: ["channel"],
    channelDelete: ["channel"],
    channelUpdate: ["channel", "previousChannel"],
};

const MAXIMUM_EMBEDS = 10;
const MAXIMUM_LENGTH = 1900;
const MAXIMUM_ATTACH = 8388608;

const EXPIRE_QUEUED_MESSAGE = 60; //seconds
const DELAY_RECENCY = 1000;
const DELAY_MAXQUEUE = 10;

export default new class StoatClient extends AsyncEventEmitter {

    constructor() {
        super();
    
        this._environments = {};

        this._realClient = null;
        
        this._outbox = [];
        this._carrier = null;

        this._reactionbox = [];
        this._reactioncarrier = null;
        this._reactioncap = 30;
        
        this._sendDelay = 1000;
        this._token = null;
        this._loginPromise = null;
        this._rejectLogin = null;
    }
    

    get realClient() {
        return this._realClient;
    }


    async prepareClient(envStoat, token, sendDelay) {
        if (this._realClient && token !== this._token) {
            throw new Error('Shared Stoat environments must use the same bot token.');
        }
        this._sendDelay = sendDelay;
        
        this._environments[envStoat.name] = envStoat;
        
        if (this._realClient) {
            return this._loginPromise;
        }
        
        this._token = token;
        
        this._realClient = new Client();
        
        this._realClient.on('error', (error) => {
            for (const name in this._environments) {
                this._environments[name].emit('error', {error: 'Serious connection error: ' + (error?.message ?? error?.data ?? error)});
            }
        });
        
        for (const [event, keys] of Object.entries(BRIDGE_EVENTS)) {
            this._realClient.on(event, (...args) => {
                this.emit(event, Object.fromEntries(keys.map((key, index) => [key, args[index]])));
            });
        }

        const self = this;
        this._realClient.once('ready', () => {
            this._carrier = setInterval(() => {
                self.deliverMsgs.apply(self, null);
            }, this._sendDelay);

            this._reactioncarrier = setInterval(() => {
                self.deliverReactions.apply(self, null);
            }, this._sendDelay);
            
        });

        const client = this._realClient;
        this._loginPromise = new Promise((resolve, reject) => {
            this._rejectLogin = reject;
            client.once('ready', () => {
                this._rejectLogin = null;
                resolve(client);
            });
            client.once('error', reject);
            client.loginBot(this._token).then(() => {
                if (this._realClient !== client) {
                    client.options.autoReconnect = false;
                    client.events.disconnect();
                }
            }).catch(reject);
        }).catch((error) => {
            if (this._realClient === client) {
                client.options.autoReconnect = false;
                client.events.disconnect();
                this._realClient = null;
                this._loginPromise = null;
                this._rejectLogin = null;
                this._token = null;
                this._environments = {};
            }
            throw error;
        });
        return this._loginPromise;
    }
    
    
    detachFromClient(envStoat) {
        if (!this._environments[envStoat.name]) { return Promise.resolve(); }
        delete this._environments[envStoat.name];
        if (Object.keys(this._environments).length) { return Promise.resolve(); }
        if (!this._realClient) { return Promise.resolve(); }
        this._realClient.options.autoReconnect = false;
        this._realClient.events.disconnect();
        this._rejectLogin?.(new Error('Stoat client disconnected during login.'));
        this._rejectLogin = null;
        clearInterval(this._carrier);
        clearInterval(this._reactioncarrier);
        this._carrier = null;
        this._reactioncarrier = null;
        for (const item of this._outbox.splice(0)) {
            item.reject(new Error('Stoat client disconnected.'));
        }
        this._reactionbox = [];
        this._realClient = null;
        this._loginPromise = null;
        this._token = null;
        return Promise.resolve();
    }


    deliverMsgs() {
        if (!this._outbox?.length) { return; }

        const now = Date.now();
        if (this._outbox?.length < DELAY_MAXQUEUE && now - this._outbox.at(-1).ts < DELAY_RECENCY) { return; }

        //Helper function adds an outboxed message to a package
        const outboxToPackage = (pack, entry, position, item) => {
            
            if (!entry.content?.length && !entry.attachments?.length && !entry.embeds?.length) {
                this._outbox.splice(position, 1);
                item.resolve(false);
                return position - 1;
            }

            pack.messages.push(entry);
            pack.length += (entry.content?.length || 0);
            for (const attachment of entry.attachments || []) {
                pack.attach += attachment?.size || 0;
            }
            pack.embed += (entry.embeds?.length || 0);
            pack.populated = true;
            pack.resolves.push(item.resolve);
            pack.rejects.push(item.reject);

            this._outbox.splice(position, 1);
            return position - 1;
        }

        //Create one package per channel, containing as many messages as possible (without exceeding limits)
        const packages = {};
        for (let i = 0; this._outbox && i < this._outbox.length; i++) {
            const entry = this._outbox[i].message;
            const rawchannelid = this._outbox[i].channel.id;

            let pack = packages[rawchannelid];
            if (!pack) {
                pack = packages[rawchannelid] = {
                    targetchan: this._outbox[i].channel,
                    messages: [],
                    length: 0,
                    attach: 0,
                    embed: 0,
                    populated: false,
                    resolves: [],
                    rejects: []
                };
            }

            if (!pack.messages.length) {
                //Always accept the first message for each channel
                i = outboxToPackage(pack, entry, i, this._outbox[i]);
                continue;
            }

            let reject = false;
            
            if (pack.length + (entry.content?.length || 0) + 1 > MAXIMUM_LENGTH) {
                //Message makes package contents too long
                reject = true;
            }

            let size = 0;
            for (const attachment of entry.attachments || []) {
                size += attachment?.size || 0;
            }
            if (pack.attach + size > MAXIMUM_ATTACH) {
                //Message makes attachments size too large
                reject = true;
            }

            if (pack.embed + (entry.embeds?.length || 0) > MAXIMUM_EMBEDS) {
                //Message adds too many embeds to package
                reject = true;
            }

            if (JSON.stringify(pack.messages[0].replies) !== JSON.stringify(entry.replies)
                || JSON.stringify(pack.messages[0].masquerade) !== JSON.stringify(entry.masquerade)
                || JSON.stringify(pack.messages[0].interactions) !== JSON.stringify(entry.interactions)
                || pack.messages[0].flags !== entry.flags) {
                //Message is replying to a different message
                reject = true;
            }

            if (!reject) {
                //Message accepted in package
                i = outboxToPackage(pack, entry, i, this._outbox[i]);
            } else if (now - this._outbox[i].ts > EXPIRE_QUEUED_MESSAGE * 1000) {
                //If the message failed to be packaged for delivery on time, discard it
                const expired = this._outbox.splice(i, 1)[0];
                i -= 1;
                expired.reject("Expired in queue.");
            }
        }
        
        //Deliver packages
        for (const rawchannelid in packages) {
            const pack = packages[rawchannelid];
            
            if (!pack.populated) { continue; }

            const realmessage = pack.messages.shift();

            for (const message of pack.messages) {
                if (!realmessage.content) {
                    realmessage.content = message.content;
                } else if (message.content) {
                    realmessage.content = realmessage.content + "\n" + message.content;
                }
                  
                for (const lst of ["embeds", "attachments"]) {
                    if (!realmessage[lst]?.length) {
                        realmessage[lst] = message[lst];
                    } else if (message[lst]?.length) {
                        realmessage[lst] = realmessage[lst].concat(message[lst]);
                    }
                }
            }

            const payload = {...realmessage};
            if (payload.attachments) {
                payload.attachments = payload.attachments.map(file => typeof file === 'string' ? file : file.id);
            }
            if (payload.embeds) {
                payload.embeds = payload.embeds.map(embed => {
                    if (embed.type !== 'Text') { return embed; }
                    return {
                        title: embed.title, description: embed.description, url: embed.url,
                        icon_url: embed.iconUrl ?? embed.icon_url, colour: embed.colour,
                        media: typeof embed.media === 'string' ? embed.media : embed.media?.id
                    };
                });
            }

            pack.targetchan.sendMessage(payload)
                .then((msg) => {
                    //Resolve promises
                    for (const resolve of pack.resolves) {
                        resolve(msg);
                    }
                    for (const env of Object.values(this._environments)) {
                        if (env.param('server') !== pack.targetchan.serverId) { continue; }
                        env.channelIdToType(pack.targetchan)
                            .then(type => env.emit('messageSent', {env, type, targetid: rawchannelid, message: realmessage.content}))
                            .catch(error => logger.info('Could not notify Stoat message sent: ' + error));
                    }
                })
                .catch((e) => {
                    for (const reject of pack.rejects) {
                        reject(e);
                    }
                });
            
        }
        
    }


    deliverReactions() {
        if (!this._reactionbox.length) { return; }
        const next = this._reactionbox.shift();
        if (!next || next.length !== 2) { return; }
        next[0].react(next[1]).catch(error => logger.info('Could not react to Stoat message: ' + error));
    }
    
    
    //Outbox a message
    outbox(stoatchan, messageoptions) {
        return new Promise((resolve, reject) => {
            this._outbox.push({
                channel: stoatchan,
                message: messageoptions,
                ts: Date.now(),
                resolve: resolve,
                reject: reject
            });
        });
    }


    //Outbox a reaction
    reactionbox(stoatmsg, emoji) {
        if (this._reactionbox.length >= this._reactioncap) { return false; }
        this._reactionbox.push([stoatmsg, emoji]);
        return true;
    }

};
