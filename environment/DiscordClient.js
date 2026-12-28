/* Wrapper that allows multiple environments to use a discord.js client. */

import discord from 'discord.js';
import { setTimeout as delay } from 'node:timers/promises';

import AsyncEventEmitter from '../src/AsyncEventEmitter.js';
import logger from '../src/Logger.js';

const Events = discord.Events;
const Intents = discord.IntentsBitField.Flags;

const BRIDGE_EVENTS = {
    guildAuditLogEntryCreate: ["auditLogEntry", "guild"],
    messageCreate: ["message"],
    messageUpdate: ["oldMessage", "newMessage"],
    messageDelete: ["message"],
    guildMemberAdd: ["member"],
    guildMemberRemove: ["member"],
    guildMemberUpdate: ["oldMember", "newMember"],
    presenceUpdate: ["oldPresence", "newPresence"],
    roleCreate: ["role"],
    roleDelete: ["role"],
    roleUpdate: ["oldRole", "newRole"],
    voiceStateUpdate: ["oldState", "newState"],
    messageReactionAdd: ["reaction", "user", "details"],
    messageReactionRemove: ["reaction", "user", "details"],
    messagePollVoteAdd: ["pollAnswer", "userId"],
    messagePollVoteRemove: ["pollAnswer", "userId"],
    channelCreate: ["channel"],
    channelDelete: ["channel"],
    channelUpdate: ["oldChannel", "newChannel"],
    channelPinsUpdate: ["channel", "date"],
    threadCreate: ["thread", "newlyCreated"],
    threadDelete: ["thread"],
    threadUpdate: ["oldThread", "newThread"],
    threadMemberUpdate: ["oldMember", "newMember"],
    threadMembersUpdate: ["addedMembers", "removedMembers", "thread"],
    threadListSync: ["threads", "guild"],
    webhooksUpdate: ["channel"],
    interactionCreate: ["interaction"],
};

const INTENTS = [
    Intents.Guilds,
    Intents.GuildMembers,
    Intents.GuildWebhooks,
    Intents.GuildVoiceStates,
    Intents.GuildPresences,
    Intents.GuildMessages,
    Intents.GuildMessageReactions,
    Intents.DirectMessages,
    Intents.MessageContent
];

const MAXIMUM_EMBEDS = 10;
const MAXIMUM_LENGTH = 1900;
const MAXIMUM_ATTACH = 8388608;
const MAXIMUM_COMPROWS = 5;

const EXPIRE_QUEUED_MESSAGE = 60; //seconds
const DELAY_RECENCY = 1000;
const DELAY_MAXQUEUE = 10;

// Retry transient DNS failures only for requests that are safe to repeat.
export async function makeDiscordRequest(url, options, request = discord.DefaultRestOptions.makeRequest) {
    const retryable = ['GET', 'HEAD'].includes((options.method ?? 'GET').toUpperCase());
    const send = async (attempt) => {
        options.signal?.throwIfAborted();
        try {
            return await request(url, options);
        } catch (error) {
            options.signal?.throwIfAborted();
            const code = error?.cause?.code ?? error?.code;
            if (!retryable || code !== 'EAI_AGAIN' || attempt >= 2) { throw error; }
            await delay(250 * (attempt + 1), undefined, { signal: options.signal });
            return send(attempt + 1);
        }
    };
    return send(0);
}

export default new class DiscordClient extends AsyncEventEmitter {

    constructor() {
        super();
    
        this._environments = {};

        this._realClient = null;
        this._resolveOnLogin = [];
        
        this._outbox = [];
        this._carrier = null;

        this._reactionbox = [];
        this._reactioncarrier = null;
        this._reactioncap = 30;
        
        this._sendDelay = 1000;
        this._token = null;
    }
    
    
    get realClient() {
        return this._realClient;
    }
    
    
    async prepareClient(envDiscord, token, sendDelay) {
        this._sendDelay = sendDelay;
        
        this._environments[envDiscord.name] = envDiscord;
        
        if (this._realClient) {
            return new Promise((resolve) => {
                this._resolveOnLogin.push(resolve);
            });
        }
        
        this._token = token;
        
        this._realClient = new discord.Client({
            partials: Object.values(discord.Partials),
            intents: INTENTS,
            rest: {makeRequest: makeDiscordRequest}
        });
        
        this._realClient.on('error', (error) => {
            for (const name in this._environments) {
                this._environments[name].emit('error', {error: 'Serious connection error: ' + error.message});
            }
        });
        
        for (const [event, keys] of Object.entries(BRIDGE_EVENTS)) {
            this._realClient.on(event, (...args) => {
                this.emit(event, Object.fromEntries(keys.map((key, index) => [key, args[index]])));
            });
        }

        const self = this;
        this._realClient.once(Events.ClientReady, () => {
            this._carrier = setInterval(() => {
                self.deliverMsgs.apply(self, null);
            }, this._sendDelay);

            this._reactioncarrier = setInterval(() => {
                self.deliverReactions.apply(self, null);
            }, this._sendDelay);
            
            for (const resolve of this._resolveOnLogin) {
                resolve(this._realClient);
            }
        });

        return new Promise((resolve, reject) => {
            this._realClient.login(this._token)
                .catch(e => reject(e));

            this._resolveOnLogin.push(resolve);
        });
    }
    
    
    detachFromClient(envDiscord) {
        if (!this._environments[envDiscord.name]) { return Promise.resolve(); }
        delete this._environments[envDiscord.name];
        if (Object.keys(this._environments).length) { return Promise.resolve(); }
        return this._realClient.destroy()
            .then(() => {
                
                if (this._carrier) {
                    clearInterval(this._carrier);
                    this._carrier = null;
                }

                if (this._reactioncarrier) {
                    clearInterval(this._reactioncarrier);
                    this._reactioncarrier = null;
                }

                this._realClient = null;
            });
    }
    
    
    deliverMsgs() {
        if (!this._outbox?.length) { return; }

        const now = Date.now();
        if (this._outbox?.length < DELAY_MAXQUEUE && now - this._outbox.at(-1).ts < DELAY_RECENCY) { return; }

        //Helper function adds an outboxed message to a package
        const outboxToPackage = (pack, entry, position, item) => {
            
            if (!entry.content?.length && !entry.attachments?.length && !entry.embeds?.length && !entry.components?.length) {
                this._outbox.splice(position, 1);
                return position - 1;
            }

            pack.messages.push(entry);
            pack.length += (entry.content?.length || 0);
            for (const attachment of entry.attachments || []) {
                pack.attach += attachment.size;
            }
            pack.embed += (entry.embeds?.length || 0);
            pack.comprows += (entry.components?.length || 0);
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
                    comprows: 0,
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
            
            if (pack.length + entry.content?.length + 1 > MAXIMUM_LENGTH) {
                //Message makes package contents too long
                reject = true;
            }

            let size = 0;
            for (const attachment of entry.attachments || []) {
                size += attachment.size;
            }
            if (pack.attach + size > MAXIMUM_ATTACH) {
                //Message makes attachments size too large
                reject = true;
            }

            if (pack.embed + (entry.embeds?.length || 0) > MAXIMUM_EMBEDS) {
                //Message adds too many embeds to package
                reject = true;
            }

            if (pack.comprows + (entry.components?.length || 0) > MAXIMUM_COMPROWS) {
                //Message adds too many component rows to package
                reject = true;
            }

            if (pack.messages[0].reply?.messageReference !== entry.reply?.messageReference) {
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
            realmessage.tts = false;
            realmessage.allowedMentions = undefined;

            for (const message of pack.messages) {
                if (!realmessage.content) {
                    realmessage.content = message.content;
                } else if (message.content) {
                    realmessage.content = realmessage.content + "\n" + message.content;
                }
                  
                for (const lst of ["embeds", "files", "components", "attachments", "stickers"]) {
                    if (!realmessage[lst]?.length) {
                        realmessage[lst] = message[lst];
                    } else if (message[lst]?.length) {
                        realmessage[lst] = realmessage[lst].concat(message[lst]);
                    }
                }
            }

            pack.targetchan.send(realmessage)
                .then((msg) => {
                    //Resolve promises
                    for (const resolve of pack.resolves) {
                        resolve(msg);
                    }
                })
                .catch((e) => {
                    for (const reject of pack.rejects) {
                        reject(e);
                    }
                });
            
            //List environments that target the server the package was delivered to
            const notifyEnvironments = [];
            for (const name in this._environments) {
                const env = this._environments[name];
                if (env.param('server') === pack.targetchan.guild?.id) {
                    notifyEnvironments.push(env);
                }
            }
            
            //Trigger messageSent event on listed environments
            setTimeout(() => {
                for (const env of notifyEnvironments) {
                    env.channelIdToType(pack.targetchan)
                        .then(type => env.emit('messageSent', {env, type, targetid: rawchannelid, message: realmessage.content}))
                        .catch(error => logger.info('Could not notify Discord message sent: ' + error));
                }
            }, 1);
        }
        
    }


    deliverReactions() {
        if (!this._reactionbox.length) { return; }
        const next = this._reactionbox.shift();
        if (!next || next.length !== 2) { return; }
        next[0].react(next[1])
            .catch(error => logger.info('Could not react to Discord message: ' + error));
    }
    
    
    //Outbox a message
    outbox(discordchan, messageoptions) {
        return new Promise((resolve, reject) => {
            this._outbox.push({
                channel: discordchan,
                message: messageoptions,
                ts: Date.now(),
                resolve: resolve,
                reject: reject
            });
        });
    }


    //Outbox a reaction
    reactionbox(discordmsg, emoji) {
        if (this._reactionbox.length >= this._reactioncap) { return false; }
        this._reactionbox.push([discordmsg, emoji]);
        return true;
    }

}
