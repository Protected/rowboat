import moment from 'moment';
import crypto from 'node:crypto';
import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionsBitField } from 'discord.js';
import WebSocket from 'ws';
import Imap from 'imap';

import Behavior from '../src/Behavior.js';

const MAIL_FROM = /(^|<)noreply@vrchat.com(>|$)/;
const MAIL_OTP = /Your One-Time Code is ([0-9]+)/;
const TWOFA_DURATION = 2419200;  //28 days

const ENDPOINT = "https://api.vrchat.cloud/api/1/";
const WEBSOCKET = "wss://pipeline.vrchat.cloud/";
const HTTP_USER_AGENT_TEMPLATE = "Rowboat/$version$ $contact$";
const RATE_DELAY = 1000;
const GATEWAY_ERRORS = [502, 504, 522];  //Not thrown
const RECONNECT_DELAYS = [5, 20, 60, 120, 300];
const NONCE_LENGTH = 64;

const STATUS_ONLINE = ["active", "join me", "ask me"];
const TRUST_PRECEDENCE = ["system_trust_veteran", "system_trust_trusted", "system_trust_known", "system_trust_basic"];

const ZWSP = "​";  //Zero-width space (\u200b)
const TRUST_CHANGE_ICON = "👉";
const CLOCKS = ["🕛","🕧","🕐","🕜","🕑","🕝","🕒","🕞","🕓","🕟","🕔","🕠","🕕","🕡","🕖","🕢","🕗","🕣","🕘","🕤","🕙","🕥","🕚","🕦"];

const MAX_FIELDLEN = 1024;

export default class VRChat extends Behavior {

    get description() { return "Interact with the VRChat API and show information about VRChat users on Discord"; }

    get params() { return [
        {n: "username", d: "VRChat username"},
        {n: "password", d: "VRChat password"},
        {n: "imapUser", d: "E-mail username for OTP"},
        {n: "imapPassword", d: "E-mail password for OTP"},
        {n: "userAgentContact", d: "E-mail address that identifies bot owner to VRChat"},

        {n: "imapHost", d: "IMAP server hostname (defaults to localhost)"},
        {n: "imapPort", d: "IMAP server port (143, 993 if remote)"},
        {n: "imapTLS", d: "IMAP server TLS toggle (false, true if remote)"},
        {n: "otpTimeout", d: "How long to wait for VRChat's OTP (s)"},

        {n: "updatefreq", d: "How often to run the main update function (s)"},
        {n: "localaddress", d: "IP address of a local network interface"},
        {n: "friendliststale", d: "How long before the entire friend list should be refreshed by the update function (s)"},
        {n: "bakestale", d: "How long a baked status embed remains fresh and shouldn't be updated (s)"},
        {n: "statuschan", d: "ID of text channel for baked person status embeds"},
        {n: "knownrole", d: "ID of a role that will be automatically assigned to known people and unassigned from unknown people"},
        {n: "offlinetolerance", d: "How long to delay offline announcements to improve odds they're real and not slow world loading (s)"},

        {n: "worldfreq", d: "How often to run the world cache cleanup function (s)"},
        {n: "worldchan", d: "ID of text channel for worlds (warning: all contents will be deleted)"},
        {n: "worldstale", d: "How long after retrieval until an entry in the world cache goes stale (s)"},
        {n: "worldexpiration", d: "How long after emptying until an entry in the world cache is removed (h)"},
        {n: "instancechan", d: "ID of text channel for baked instance members embeds"},

        {n: "coloroffline", d: "Color for offline/unused embed accents"},
        {n: "coloronline", d: "Color for online/used embed accents"},

        {n: "announcechan", d: "ID of text channel for announcements"},
        {n: "useannstacks", d: "Whether to use announcement stacks (for online/offline announcements)"},
        {n: "anncollapse", d: "How long since the latest announcement to collapse announcements (s)"},
        {n: "anncollapseconsec", d: "How long since the latest announcement to collapse announcements if it's the latest message too (s)"},
        {n: "anncollapsetrans", d: "Maximum interval for collapsing a user's state transition (s)"},
        {n: "annremovetransmin", d: "Maximum interval for removing instead of collapsing a reconnect/peek (s)"},
        {n: "annmaxstack", d: "Maximum amount of names to list in a collapsed announcement"},

        {n: "expiration", d: "How long to stay unfriended before unassigning a person (h)"},
        {n: "absence", d: "How long can a known user stay offline before they're automatically unassigned (d)"},
        {n: "inactivity", d: "How long can a known user not talk on Discord before they're automatically unassigned (d)"},

        {n: "ddelay", d: "Delay between actions in the delayed action queue (ms) [used to prevent rate limiting]"},

        {n: "pinnedemoji", d: "Emoji used for pinning worlds"},
        {n: "inviteemoji", d: "Emoji used for requesting an invitation"},
        {n: "anyemoji", d: "Emoji that represents any visible instance"},
        {n: "publicemoji", d: "Emoji that represents a public instance"},
        {n: "friendsplusemoji", d: "Emoji that represents a friends+ instance ['hidden']"},
        {n: "friendsemoji", d: "Emoji that represents a friends instance"},
        {n: "deleteemoji", d: "Emoji for deleting things"},
        {n: "pcvremoji", d: "Emoji that represents PCVR compatibility"},
        {n: "androidemoji", d: "Emoji that represents Android compatibility"},

        {n: "alertmin", d: "Minimum amount of online people to vrcalert at"},
        {n: "alertcooldown", d: "How long until a user can be alerted again (mins)"},

        {n: "statedebug", d: "Log inbound state and location changes"}
    ]; }

    get defaults() { return {
        imapHost: "localhost",
        imapPort: 143,
        imapTLS: false,
        otpTimeout: 60,
     
        updatefreq: 180,
        localaddress: null,
        friendliststale: 179,
        bakestale: 29,
        statuschan: null,
        knownrole: null,
        offlinetolerance: 119,

        worldfreq: 900,
        worldchan: null,
        worldstale: 3600,
        worldexpiration: 25,
        instancechan: null,
        
        coloroffline: [200, 200, 200],
        coloronline: [40, 255, 40],

        announcechan: null,
        useannstacks: true,
        anncollapse: 600,
        anncollapseconsec: 1200,
        anncollapsetrans: 600,
        annremovetransmin: 45,
        annmaxstack: 10,

        expiration: 48,
        absence: 32,
        inactivity: 62,

        ddelay: 250,

        pinnedemoji: "📌",
        inviteemoji: "✉️",
        anyemoji: "🚪",
        publicemoji: "🌍",
        friendsplusemoji: "🥳",
        friendsemoji: "🧑‍🤝‍🧑",
        deleteemoji: "❌",
        pcvremoji: "🖥️",
        androidemoji: "📱",

        alertmin: 4,
        alertcooldown: 60,

        statedebug: false
    }; }

    get requiredEnvironments() { return {
        Discord: 'Discord'
    }; }

    get requiredBehaviors() { return {
        Users: 'Users',
        Commands: 'Commands'
    }; }

    get optionalBehaviors() { return {
        Time: 'Time',
        DiscordReactionRoles: 'DiscordReactionRoles',
        Activity: 'Activity',
        PinFavorites: 'VRChatFavorites'
    }; }

    get denv() {
        return this.env('Discord');
    }

    get statuschan() {
        return this.denv.server.channels.cache.get(this.param("statuschan"));
    }

    get announcechan() {
        return this.denv.server.channels.cache.get(this.param("announcechan"));
    }

    get worldchan() {
        return this.denv.server.channels.cache.get(this.param("worldchan"));
    }

    get instancechan() {
        return this.denv.server.channels.cache.get(this.param("instancechan"));
    }

    get httpUserAgent() {
        return HTTP_USER_AGENT_TEMPLATE
            .replace(/\$version\$/, this._version)
            .replace(/\$contact\$/, this.param("userAgentContact"))
            ;
    }

    constructor(name) {
        super('VRChat', name);

        this._version = null;

        this._people = null;  //{USERID: {see registerPerson}, ...}
        this._worlds = null;  //The worlds cache {WORLDID: {..., see getWorld}, ...}
        this._misc = null;  //Dynamic settings

        this._worldsinprogress = {};  //Locks for world message updates {WORLDID: Promise, ...}

        this._friends = null;  //The transient status cache {updated, VRCUSERID: {...}, ...}
        this._frupdated = null;

        this._sneaks = {};  //Users who were sneaking when they last went offline {USERID: TS, ...}
        this._invisibles = {};  //Users who were invisible when they last went offline {USERID: TS, ...}

        this._vrcconfig = null;  //The full object returned by the "config" API. This API must be called before any other request.
        this._auth = null;  //The auth cookie
        this._twofa = null;  //The 2FA cookie
        this._me = null;  //The bot user data
        this._ws = null;  //The websocket
        this._wstimeout = null;  //The websocket's ping timer
        this._wsping = 0;  //Pending pings
        this._wsreconnect = 0;  //Amount of reconnect attempts
        this._wsfail = true;  //Whether the websocket promise should reject if the connection fails

        this._lt_online = {prefix: "🟢 Online", msg: null, ts: null, stack: []};  //State of recent 'is online' announcements
        this._lt_offline = {prefix: "⚪ Offline", msg: null, ts: null, stack: []};  //State of recent 'is offline' announcements
        this._lt_reconnect = {prefix: "🟣 Reconnect", msg: null, ts: null, stack: []};  //State of recent 'reconnect' announcements
        this._lt_quickpeek = {prefix: "⚫ Quick peek", msg: null, ts: null, stack: []};  //State of recent 'quick peek' announcements

        this._ready = false;  //Whether we're done caching existing status messages and can start baking new ones.

        this._inviteSources = {};  //IDs of channels permitted to initiate interactions that create VRChat world invites

        this._timer = null;  //Main timer
        this._qtimer = null;  //Quick timer - Used in websocket mode only
        this._wtimer = null;  //World timer - Updates the world cache

        this._dqueue = [];  //Discord update queue
        this._dtimer = null;  //Discord update queue timer

        this._lastAnnounceMessageId = null;  //Id of the last message in the announce channel

        this._imap = null;  //Connection to the IMAP server
        this._mailReaders = [];  //Callbacks for expected e-mails {subjectFilter, expires, callback, expiredCallback}
        this._mtimer = null;  //Mail timer - Checks for expired callbacks

        this._otpPromise = null;  //A promise that will resolve when the OTP is validated
        this._addingWorldMember = {};  //Maintain consistency when adding and removing world members {userid: location}
    }
    
    
    initialize(opt) {
        if (!super.initialize(opt)) { return false; }

        this._version = opt.config.version;

    
        //# Load data

        this._people = this.loadData(undefined, undefined, {quiet: true});
        if (this._people === false) { return false; }

        this._worlds = this.loadData(this.name.toLowerCase() + ".worlds.json", {}, {quiet: true});

        this._misc = this.loadData(this.name.toLowerCase() + ".misc.json", {
            pronounscolor: null,
            statusrolegroups: []
        }, {quiet: true});

        if (this._misc.twofactorauth) {
            if (this._misc.twofactorauth.expires > moment().unix()) {
                this._twofa = this._misc.twofactorauth.twofa;
            } else {
                this.setTwoFactorAuth();
            }
        }

        this.resetAllPersons();


        //# Cleanup handler

        opt.pushShutdownHandler((next) => {
            if (this._auth) {
                this.vrcpost("logout", null, "PUT")
                    .then(() => {
                        this.log("Logged out from VRChat.");
                    })
                    .catch((e) => {
                        this.log("error", "Unable to log out from VRChat.");
                    })
                    .finally(() => {
                        this.emptyWorlds();
                        this.dqueue(next);
                    });
            } else {
                this.emptyWorlds();
                this.dqueue(next);
            }
        });


        //# IMAP connection

        this._imap = new Imap({
            user: this.param("imapUser"),
            password: this.param("imapPassword"),
            host: this.param("imapHost"),
            port: this.param("imapPort"),
            tls: this.param("imapTLS"),
            autotls: "always",
            tlsOptions: {
                rejectUnauthorized: false
            }
        });

        this._imap.once('ready', () => {

            this._imap.openBox('INBOX', false, (err, mailbox) => {
                if (err) {
                    this.log("error", "Failed to connect to IMAP server: " + err);
                    return;
                }
                this._imap.on('mail', (amount) => {
                    const fetch = this._imap.seq.fetch(`${mailbox.messages.total - amount + 1}:*`, {
                        bodies: 'HEADER.FIELDS (FROM SUBJECT)',
                        markSeen: true
                    });
                    fetch.on('message', (message) => {

                        message.on('body', (stream) => {
                            let buffer = '';
                            stream.on('data', (chunk) => {
                                buffer += chunk.toString('utf8');
                            });
                            stream.once('end', () => {
                                const headers = Imap.parseHeader(buffer);
                                for (const key in headers) {
                                    headers[key] = headers[key][0];
                                }

                                this.log("An e-mail has arrived:" + JSON.stringify(headers));

                                const now = moment().unix();

                                for (let i = 0; i < this._mailReaders.length; i++) {
                                    const mailReader = this._mailReaders[i];
                                    if (mailReader.expires <= now) { continue; }
                                    if (!mailReader.subjectFilter.exec(headers.subject)) { continue; }
                                    mailReader.callback(headers, mailReader);
                                    this._mailReaders.splice(i, 1);
                                }

                            });
                        });

                    });
                });
            });

            this._mtimer = setInterval(function() {

                const now = moment().unix();

                for (let i = 0; i < this._mailReaders.length; i++) {
                    const mailReader = this._mailReaders[i];
                    if (mailReader.expires <= now) {
                        if (mailReader.expiredCallback) {
                            mailReader.expiredCallback(mailReader);
                        }
                        this._mailReaders.splice(i, 1);
                        i -= 1;
                    }
                }

            }.bind(this), 5000);
            
        });
        
        this._imap.connect();

        
        //# Register Discord callbacks


        const guildMemberRemoveHandler = async ({member}) => {

            //Unlearn departing person

            const person = this.getPerson(member.id);
            if (person && this.statuschan && person.msg) {
                try {
                    const message = await this.statuschan.messages.fetch(person.msg);
                    if (message) { message.delete(); }
                } catch (e) { /* Intentionally ignored. */ }
            }

            this.unregisterPerson(member.id);
            if (person) {
                this.vrcUnfriend(person.vrc);
            }

        };


        const messageDeleteHandler = ({message}) => {
        
            //Clear deleted message references

            for (const userid in this._people) {
                const person = this.getPerson(userid);
                if (person.msg === message.id) {
                   this.clearPersonMsg(userid);
                   break; 
                }
            }

            for (const worldid in this._worlds) {
                const world = this.getCachedWorld(worldid);
                if (world.msg === message.id) {
                    this.clearWorldMsg(worldid);
                    break;
                }
            }

            const ids = this.findInstanceByMsg(message.id);
            if (ids) {
                this.clearInstance(ids[0], ids[1]);
            }
            
        };


        const voiceStateUpdateHandler = ({newState}) => {

            this.setLatestDiscord(newState.member?.id);

        };


        const messageReactionAddHandler = async ({reaction, user}) => {
            if (user.id === this.denv.server.members.me.id) { return; }

            const channelid = reaction.message.channel.id;

            //Regular (keep at the end)
            if ((!this.statuschan || channelid !== this.statuschan.id)
                    && (!this.worldchan || channelid !== this.worldchan.id)) {
                this.setLatestDiscord(user.id);
            }

        };


        const buttonHandler = async (buttonInteraction) => {

            const channelid = buttonInteraction.message.channel.id;

            if (buttonInteraction.customId === "pin") {
                //Pin worlds to favorites channel

                if (this.worldchan && channelid === this.worldchan.id && this.be("PinFavorites")) {

                    this.be("PinFavorites").potentialWorldPin(buttonInteraction.message, false, buttonInteraction.user.id)
                        .then(result => {
                            if (result) {
                                buttonInteraction.update({components: [this.worldInviteButtons(true)]});
                            }
                        });
                    this.setLatestDiscord(buttonInteraction.user.id);
    
                }
                
            }

            if (buttonInteraction.customId.match(/^invite/)) {
                //Invite to world instances

                if (this.worldchan && channelid === this.worldchan.id || this._inviteSources[channelid]) {
                    
                    const worldid = this.extractWorldFromMessage(buttonInteraction.message);
                    const person = this.getPerson(buttonInteraction.user.id);

                    if (person && person.vrc && worldid) {

                        buttonInteraction.deferReply({ephemeral: true});
                        
                        const region = await this.idealServerRegion(buttonInteraction.user.id);
                        let instance;

                        if (buttonInteraction.customId === "inviteany") {
                            try {
                                const world = await this.getWorld(worldid, true);
                                if (!world) { throw {}; }
                                const instances = Object.values(world.instances)
                                    .filter(ci => {
                                        if (ci.members && Object.keys(ci.members).length >= world.capacity) { return false; }
                                        const friends = ci.instance.split("~").find(element => element.match(/^friends\(/));
                                        if (friends) { return friends === "friends(" + this._me.id + ")"; }  //Can only invite to bot-owned friends instances
                                        return true;
                                    })
                                    .map(ci => ci.instance);
                                instance = instances[crypto.randomInt(instances.length)];
                            } catch (e) {
                                this.log("warn", "Failed to invite " + buttonInteraction.user.id + " to " + worldid + " because the world couldn't be retrieved.");
                                buttonInteraction.deleteReply().catch(() => {});
                            }
                        } else {
                            let instancedata;
                            if (buttonInteraction.customId === "invitepublic") {
                                instancedata = await this.vrcCreateInstance(worldid, "public", region);
                            }
                            if (buttonInteraction.customId === "invitefriendsplus") {
                                instancedata = await this.vrcCreateInstance(worldid, "hidden", region, this._me.id);
                            }
                            if (buttonInteraction.customId === "invitefriends") {
                                instancedata = await this.vrcCreateInstance(worldid, "friends", region, this._me.id);
                            }
                            instance = instancedata?.instanceId;
                        }

                        if (instance) {
                            this.vrcInvite(person.vrc, worldid, instance)
                                .then(() => buttonInteraction.editReply("Invite sent."))
                                .catch(e => {
                                    this.log("error", "Failed to invite " + buttonInteraction.user.id + " to " + worldid + " instance " + instance + ": " + JSON.stringify(e));
                                    buttonInteraction.deleteReply().catch(() => {});
                                });
                        } else {
                            this.log("error", "Failed to invite " + buttonInteraction.user.id + " to " + worldid + ": Could not generate instance.");
                            buttonInteraction.deleteReply().catch(() => {});
                        }

                    }

                }
                
            }

            if (buttonInteraction.customId === "join") {
                
                //Obtain public/friends location invite by reacting to user with inviteemoji
                if (this.statuschan && channelid === this.statuschan.id) {

                    buttonInteraction.deferReply({ephemeral: true});

                    const targetid = this.findPersonByMsg(buttonInteraction.message.id);
                    if (targetid) {

                        const target = this.getPerson(targetid);
                        const person = this.getPerson(buttonInteraction.user.id);
                        if (person && person.vrc && target.latestlocation && !target.sneak && !target.invisible) {
                            this.vrcInvite(person.vrc, this.worldFromLocation(target.latestlocation), this.instanceFromLocation(target.latestlocation))
                                .then(() => { buttonInteraction.editReply("Invite sent."); })
                                .catch(e => {
                                    this.log("error", "Failed to invite " + buttonInteraction.user.id + " to " + target.latestlocation + ": " + JSON.stringify(e))
                                    buttonInteraction.deleteReply();
                                });
                        } else {
                            buttonInteraction.deleteReply();
                        }
                    } else {
                        buttonInteraction.deleteReply();
                    }

                }

                //Obtain instance location invite by reacting with inviteemoji
                if (this.instancechan && channelid === this.instancechan.id) {

                    buttonInteraction.deferReply({ephemeral: true});

                    const ids = this.findInstanceByMsg(buttonInteraction.message.id);
                    if (ids) {
                        const world = this.getCachedWorld(ids[0]);
                        const person = this.getPerson(buttonInteraction.user.id);
                        if (person && person.vrc) {
                            this.vrcInvite(person.vrc, ids[0], world.instances[ids[1]].instance)
                                .then(() => { buttonInteraction.editReply("Invite sent."); })
                                .catch(e => {
                                    this.log("error", "Failed to invite " + buttonInteraction.user.id + " to " + ids[0] + ":" + ids[1] + ": " + JSON.stringify(e))
                                    buttonInteraction.deleteReply();
                                });
                        } else {
                            buttonInteraction.deleteReply();
                        }
                    } else {
                        buttonInteraction.deleteReply();
                    }

                }

            }

        };

        const interactionCreateHandler = async ({interaction}) => {
            if (interaction.isButton()) { await buttonHandler(interaction); }
        };


        const messageHandler = ({type, authorid, channelid, messageObject}) => {
            if (type !== "regular" || messageObject.webhookId) { return; }

            this.setLatestDiscord(authorid);

            if (channelid === this.announcechan?.id) {
                this._lastAnnounceMessageId = messageObject.id;
            }
        };

        
        this.denv.on("connected", async () => {

            const cachePromises = [];

            for (const userid in this._people) {
                const person = this.getPerson(userid);

                const member = this.denv.server.members.cache.get(userid);
                
                if (member) {

                    //Prefetch person status messages

                    if (this.statuschan && person.msg) {
                        try {
                            cachePromises.push(this.statuschan.messages.fetch(person.msg));
                        } catch (e) { /* Intentionally ignored. */ }
                    }

                } else {

                    //Unlearn missing persons

                    if (this.statuschan && person.msg) {
                        this.dqueue(function() {
                            this.statuschan.messages.fetch(person.msg)
                                .then(message => message.delete())
                                .catch((e) => { this.log("warn", "Failed to delete departed user's message: " + JSON.stringify(e)); });
                        }.bind(this));
                    }

                    this.unregisterPerson(userid);

                }
            }

            Promise.all(cachePromises).then(() => { this._ready = true; });

            if (this.worldchan) {

                //Prefetch and check world messages

                const index = {};
                for (const worldid in this._worlds) {
                    if (this._worlds[worldid].msg) {
                        index[this._worlds[worldid].msg] = true;
                    }
                }

                this.denv.scanEveryMessage(this.worldchan, (message) => {
                    if (!index[message.id]) {
                        this.dqueue(function() {
                            message.delete();
                        }.bind(this));
                    }
                });

                this.dqueue(function() {
                    this.emptyWorlds();
                }.bind(this));

            }

            this.denv.client.on("guildMemberRemove", guildMemberRemoveHandler);
            this.denv.client.on("messageDelete", messageDeleteHandler);
            this.denv.client.on("voiceStateUpdate", voiceStateUpdateHandler);
            this.denv.client.on("messageReactionAdd", messageReactionAddHandler);
            this.denv.client.on("interactionCreate", interactionCreateHandler);
            this.denv.on("message", messageHandler);
        });


        //# Set up VRChat session

        this.on("friendStateChange", ({userdata}) => {
            const vrcuserid = userdata.id;
            const state = userdata.state;
            const userid = this.getUseridByVrc(vrcuserid);
            const person = this.getPerson(userid);
            if (!person) { return; }

            if (this.param("statedebug")) {
                this.log("-> StateChange >> " + person.name + " " + state);
            }

            if (!userdata) { userdata = {}; }
            if (userdata.state) { delete userdata.state; }

            if (state === "active") { userdata.status = "website"; }
            if (state === "offline") { userdata.status = "offline"; userdata.location = "offline"; }
            if (state === "online") { userdata.location = "private"; }
            if (!this._friends[vrcuserid]) { this._friends[vrcuserid] = {}; }
            Object.assign(this._friends[vrcuserid], userdata);

            this.updateStatus(userid, this._friends[vrcuserid].status);

            if (this.statuschan) {
                this.dqueue(function() {
                    this.bakeStatus(userid, this._friends[vrcuserid]);
                }.bind(this));
            }
        });

        this.on("friendLocation", ({content}) => {
            const vrcuserid = content.userId;
            const userdata = Object.assign({}, content.user);
            const location = content.location;
            const userid = this.getUseridByVrc(vrcuserid);
            const person = this.getPerson(userid);
            if (!person) { return; }

            if (this.param("statedebug")) {
                this.log("-> LocationChange >> " + person.name + " " + location);
            }

            if (userdata.state) { delete userdata.state; }

            if (!this._friends[vrcuserid]) { this._friends[vrcuserid] = {}; }
            Object.assign(this._friends[vrcuserid], userdata);
            this._friends[person.vrc].location = location;

            const affectedworlds = {};

            if (person.latestlocation !== location) {
                const oldworldid = this.worldFromLocation(person.latestlocation), oldinstanceid = this.instanceIdFromLocation(person.latestlocation);
                if (oldworldid && !person.sneak && !person.invisible) {
                    this.removeWorldMember(oldworldid, userid);
                    if (!affectedworlds[oldworldid]) { affectedworlds[oldworldid] = {}; }
                    affectedworlds[oldworldid][oldinstanceid] = true;
                }
                this.updateLocation(userid, location);
                const worldid = this.worldFromLocation(location), instanceid = this.instanceIdFromLocation(location);
                if (worldid && !person.sneak && !person.invisible) {
                    this.addWorldMember(worldid, location, userid);
                    if (!affectedworlds[worldid]) { affectedworlds[worldid] = {}; }
                    affectedworlds[worldid][instanceid] = true;
                }
            }
            
            if (this.statuschan) {
                this.dqueue(function() {
                    this.bakeStatus(userid, this._friends[vrcuserid]);
                }.bind(this));
            }

            this.updateAffectedWorlds(affectedworlds);
            this.updateAffectedInstances(affectedworlds);
        });

        this.on("friendAdd", async ({content}) => {
            const userid = this.getUseridByVrc(content.userId);
            const person = this.getPerson(userid);
            this._friends[content.userId] = content.user;
            if (person && !person.confirmed) {
                this.confirmPerson(userid);
                this.assignKnownRole(userid, "User is now confirmed.");
                this.announce("I see you, " + (await this.denv.idToDisplayName(userid)) + "! You're my VRChat friend.");
            }
        });

        this.on("friendDelete", async ({content}) => {
            const userid = this.getUseridByVrc(content.userId);
            const person = this.getPerson(userid);
            if (person && person.confirmed) {
                this.unconfirmPerson(userid);
                this.unassignKnownRole(userid, "User is no longer confirmed.");
                this.announce("Uh oh... " + (await this.denv.idToDisplayName(userid)) + " is no longer my friend.");
            }
        });

        this.on("friendUpdate", ({content}) => {
            const vrcuserid = content.userId;
            const userdata = Object.assign({}, content.user);
            const userid = this.getUseridByVrc(vrcuserid);

            if (userdata.state) { delete userdata.state; }

            if (!this._friends[vrcuserid]) { this._friends[vrcuserid] = {}; }

            if (this.param("statedebug") && userid) {
                const person = this.getPerson(userid);
                for (const key in userdata) {
                    if (this._friends[vrcuserid][key] !== userdata[key]) {
                        this.log("-> Update >> " + person.name + " " + key + " (" + this._friends[vrcuserid][key] + " -> " + userdata[key] + ")");
                    }
                }
            }

            Object.assign(this._friends[vrcuserid], userdata);

            if (this.statuschan && userid && this.isBakeStale(userid)) {
                this.dqueue(async function() {
                    await this.bakeStatus(userid, this._friends[vrcuserid]);
                    if (this._friends[vrcuserid].location) {
                        const worldid = this.worldFromLocation(this._friends[vrcuserid].location);
                        if (worldid) {
                            this.updateAffectedWorlds({[worldid]: true});
                        }
                    }
                }.bind(this));
            }
        });

        //Initialize VRChat session

        this.vrcConfig()
            .then(() => this.vrcInitialize())
            .then(() => this.refreshFriends(true))
            .then(() => this.emit("connect"))
            .then(() => {  this._wsfail = false;  })  //From now on, websocket will attempt to reconnect if it fails
            .catch((e) => {
                this.log("error", "Failed to initialize VRChat behavior. Error:" + JSON.stringify(e));
                process.exit(11);
            });
            

        //# Start automation timers

        this._dtimer = setInterval(function () {

            if (!this._dqueue) { return; }
            const item = this._dqueue.shift();
            if (!item) { return; }
            item();

        }.bind(this), this.param("ddelay"));


        const maintimer = async function () {

            const now = moment().unix();

            //Refresh VRChat friends

            let reallymissing = [];
            if (this.areFriendsStale(now)) {
                await this.vrcMe();
                const missing  = await this.refreshFriends();
                reallymissing = await this.checkMissingPeopleIndividually(missing);
            }

            if (!this._frupdated) {
                this.log("error", "Friends list hasn't been initialized: Update will not run.");
                return;
            }

            //Unconfirm removed friends

            {
                const users = [];
                const requests = [];
                for (const vrcuserid of reallymissing) {
                    const userid = this.getUseridByVrc(vrcuserid);
                    const person = this.getPerson(userid);
                    if (!person || !person.confirmed) { continue; }
                    users.push(userid);
                    requests.push(this.denv.idToDisplayName(userid));
                }
                const names = await Promise.all(requests);
                for (const [index, userid] of users.entries()) {
                    this.unconfirmPerson(userid);
                    this.unassignKnownRole(userid, "User is no longer confirmed.");
                    this.announce("Uh oh... " + names[index] + " is no longer my friend.");
                }
            }

            //Remove absent and inactive users

            const personGone = (userid, person) => {
                if (this.statuschan && person.msg) {
                    this.statuschan.messages.fetch(person.msg)
                        .then((message) => {
                            if (message) { message.delete(); }
                        })
                        .catch(() => {});
                }
    
                this.unassignKnownRole(userid, "User is no longer confirmed.");
                this.unregisterPerson(userid);
            }

            for (const userid in this._people) {
                const person = this.getPerson(userid);
                if (!STATUS_ONLINE.includes(person.lateststatus) && person.latestflip && now - person.latestflip > this.param("absence") * 86400) {
                    personGone(userid, person);
                    this.vrcUnfriend(person.vrc);
                    this.announce("<@" + userid + "> I haven't seen you in VRChat in more than " + this.param("absence") + " days, so I'm forgetting you. If you return, use `vrchat assign` to become friends again!");
                } else if (person.latestdiscord && now - person.latestdiscord > this.param("inactivity") * 86400) {
                    personGone(userid, person);
                    this.announce("<@" + userid + "> I haven't seen you say or do anything in more than " + this.param("inactivity") + " days, so I'm forgetting you. If you return, use `vrchat assign` to become friends again!");
                }
            }

            //Do things to friends

            const hasStatuschan = !!this.statuschan;
            const affectedworlds = {};

            {
                const users = Object.keys(this._people);
                const requests = [];
                for (const userid of users) {
                    const person = this.getPerson(userid);
                    requests.push(!person.confirmed && this._friends[person.vrc] ? this.denv.idToDisplayName(userid) : undefined);
                }
                const names = await Promise.all(requests);
                for (const [index, userid] of users.entries()) {
                    const person = this.getPerson(userid);

                    /* === Websocket fallbacks === */

                    //Confirm or expire unconfirmed user (keep on top)
                    if (!person.confirmed) {
                        if (this._friends[person.vrc]) {
                            this.confirmPerson(userid);
                            this.assignKnownRole(userid, "User is now confirmed.");
                            this.announce("I see you, " + (names[index]) + "! You're my VRChat friend.");
                        } else {
                            if (now - person.waiting > this.param("expiration") * 3600) {
                                this.unregisterPerson(userid);
                            }
                            continue;
                        }
                    }

                    if (!this._friends[person.vrc]) { continue; }  //Friend not yet cached

                    //Update latest location (used in world embeds)
                    let location = this._friends[person.vrc].location;
                    if (location && (location === "offline" || location === "private")) { location = ""; }
                    if (person.latestlocation !== location) {

                        if (this.param("statedebug")) {
                            this.log("!> Location >> " + person.name + " " + location);
                        }

                        const oldworldid = this.worldFromLocation(person.latestlocation), oldinstanceid = this.instanceIdFromLocation(person.latestlocation);
                        if (oldworldid && !person.sneak && !person.invisible) {
                            this.removeWorldMember(oldworldid, userid);
                            if (!affectedworlds[oldworldid]) { affectedworlds[oldworldid] = {}; }
                            affectedworlds[oldworldid][oldinstanceid] = true;
                        }
                        this.updateLocation(userid, location);
                        const worldid = this.worldFromLocation(location), instanceid = this.instanceIdFromLocation(location);
                        if (worldid && !person.sneak && !person.invisible) {
                            this.addWorldMember(worldid, location, userid);
                            if (!affectedworlds[worldid]) { affectedworlds[worldid] = {}; }
                            affectedworlds[worldid][instanceid] = true;
                        }
                    }

                    //Update saved status and announce changes
                    if (this.param("statedebug") && person.lateststatus !== this._friends[person.vrc].status) {
                        this.log("!> Status >> " + person.name + " " + this._friends[person.vrc].status);
                    }
                    this.updateStatus(userid, this._friends[person.vrc].status);
                    if (person.pendingflip && now - person.latestflip >= this.param("offlinetolerance")) {
                        if (this.param("statedebug")) { this.log("!> Flip (timer) >> " + person.name); }
                        this.finishStatusUpdate(userid);
                    }

                    /* === Other sync === */

                    //Update stored vrchat name
                    this.setPersonName(userid, this._friends[person.vrc].displayName);

                    //Update stored avatar picture location
                    if (!person.stickypic) {
                        this.updatePic(userid, this._friends[person.vrc].profilePicOverride || this._friends[person.vrc].currentAvatarImageUrl);
                    }

                    //Synchronize nickname with vrchat username
                    if (person.syncnick && this.denv.server.members.me.permissions.has(PermissionsBitField.Flags.ManageNicknames)) {
                        const member = this.denv.server.members.cache.get(userid);
                        if (member && member.displayName !== this._friends[person.vrc].displayName) {
                            member.setNickname(this._friends[person.vrc].displayName, "Synchronizing nickname with VRChat.")
                                .catch(e => this.log("warn", "Error setting nickname of " + member.displayName + " to " + this._friends[person.vrc].displayName + ": " + e));
                        }
                    }

                    //Update stored trust and announce if pertinent
                    this.updateTrust(userid, this.highestTrustLevel(this._friends[person.vrc].tags));

                    //Bake status embed
                    if (hasStatuschan && this.isBakeStale(userid, now)) {
                        this.dqueue(function() {
                            this.bakeStatus(userid, this._friends[person.vrc], now);
                        }.bind(this));
                    }

                }
            }

            //Updated affected worlds
            this.updateAffectedWorlds(affectedworlds, now);
            this.updateAffectedInstances(affectedworlds);

            //Update previous world member counts.
            //We only add this to the queue so it's executed after all affected worlds have been baked (bakeWorld uses this to decide whether to reemit).

            this.dqueue(function() {
                for (const worldid in this._worlds) {
                    this.updatePrevMemberCount(worldid);
                }
            }.bind(this));

        }.bind(this);

        this._timer = setInterval(maintimer, this.param("updatefreq") * 1000);
        if (this.param("updatefreq") >= 40) { setTimeout(maintimer, 20000); }  //Run faster at startup


        if (this.param("updatefreq") > 300) {
            this._qtimer = setInterval(function () {

                const now = moment().unix();

                for (const userid in this._people) {
                    const person = this.getPerson(userid);

                    //Finish pending updates to offline status
                    if (person.pendingflip && now - person.latestflip >= this.param("offlinetolerance")) {
                        if (this.param("statedebug")) { this.log("!> Flip (det) >> " + person.name); }
                        this.finishStatusUpdate(userid);
                    }

                }

            }.bind(this), 59070);  //Don't align with maintimer
        }


        this._wtimer = setInterval(async function () {

            const now = moment().unix();

            //Remove old worlds from the cache

            const worldclears = [];

            for (const worldid in this._worlds) {
                const world = this.getCachedWorld(worldid);
                if (world.emptysince && now - world.emptysince > this.param("worldexpiration") * 3600
                        || !world.emptysince && !this.worldMemberCount(worldid)) {
                    worldclears.push(this.clearWorld(worldid, true));
                }
            }

            await Promise.all(worldclears);  //Some clears are queued and only resolve later
            this._worlds.save();

        }.bind(this), this.param("worldfreq") * 1000);


        //# Register commands

        const permAdmin = this.be("Users").defaultPermAdmin;

        this.be('Commands').registerRootDetails(this, 'vrchat', {description: "Control integration with your VRChat account."});
        
        const asscall = async (env, userid, discorduser, vrchatuser, ep) => {

            if (!this.testEnv(env)) { return true; }

            let targetid = userid;

            if (discorduser) {
                targetid = await env.displayNameToId(discorduser);
                if (!targetid) {
                    ep.reply("There is no such Discord user.");
                    return true;
                }
            }

            if (this.isValidUser(vrchatuser) && this.getPerson(targetid) && this.getPerson(targetid).vrc === vrchatuser) {
                ep.reply("VRChat account unchanged.");
                return true;
            }

            try {
            
                let data = await this.vrcUser(vrchatuser);
                if (!data) {
                    const search = await this.vrcUserSearch(vrchatuser, 20);
                    if (search) {
                        for (const check of search) {
                            if (check.displayName.toLocaleLowerCase() === vrchatuser.toLocaleLowerCase()) {
                                data = check;
                                break;
                            }
                        }
                        if (!data) {
                            ep.reply("There is no user with the ID or display name " + vrchatuser + ", but there is a user with the display name " + search[0].displayName + " whose ID is `" + search[0].id + "`. Is this you?");
                            return true;
                        }
                    } else {
                        ep.reply("There is no user with the ID or display name " + vrchatuser + " .");
                        return true;
                    }
                }

                if (!this.getPerson(targetid)) {
                    this.registerPerson(targetid, {vrc: data.id});
                }

                if (!data.isFriend) {
                    const fstatus = await this.vrcFriendStatus(data.id)
                    if (!fstatus || (!fstatus.isFriend && !fstatus.outgoingRequest)) {
                        await this.vrcFriendRequest(data.id);
                        ep.reply("VRChat account learned. I've sent you a friend request! Please accept it.");
                    } else if (fstatus.outgoingRequest) {
                        ep.reply("VRChat account learned. Please accept my pending friend request!");
                    }
                } else {
                    this.confirmPerson(userid);
                    this.assignKnownRole(userid, "User is now confirmed.");
                    ep.reply("VRChat account learned.");
                }

            } catch (e) {
                if (e.statusCode === 403 || e.statusCode === 404) {
                    ep.reply("Couldn't query the VRChat API. Try again later? Contact an admin if this problem persists.");
                }
            };

            return true;
        };

        this.be('Commands').registerCommand(this, 'vrchat assign', {
            description: "Assigns a VRChat user to you.",
            details: [
                "A friend request will be sent from the user '" + this.param("username") + "'."
            ],
            args: [{name: "vrchatuser", limit: false}],
            minArgs: 1,
            types: ["regular"]
        },  ({env, userid, args, reply}) => asscall(env, userid, null, args.vrchatuser, {reply}));

        this.be('Commands').registerCommand(this, 'vrchat assignto', {
            description: "Assigns a VRChat user to a Discord user.",
            details: [
                "If the Discord user is not provided, the current user is assumed.",
                "A friend request will be sent from the user '" + this.param("username") + "'."
            ],
            args: ["vrchatuser", {name: "discorduser", limit: false}],
            minArgs: 1,
            permissions: [permAdmin]
        },  ({env, userid, args, reply}) => asscall(env, userid, args.discorduser, args.vrchatuser, {reply}));


        const unasscall = async (env, userid, discorduser, ep, unfriend) => {

            if (!this.testEnv(env)) { return true; }

            let targetid = userid;
        
            if (discorduser) {
                targetid = await env.displayNameToId(discorduser);
                if (!targetid) {
                    ep.reply("There is no such Discord user.");
                    return true;
                }
            }

            const person = this.getPerson(targetid);
            if (!person) {
                ep.reply("This user doesn't have a known VRChat account.");
                return true;
            }

            if (this.statuschan && person.msg) {
                this.statuschan.messages.fetch(person.msg)
                    .then((message) => { message.delete(); })
                    .catch((e) => { this.log("warn", "Failed to delete unassigned user's message: " + JSON.stringify(e)); });
            }

            this.unassignKnownRole(targetid, "User is no longer confirmed.");

            this.unregisterPerson(targetid);
            ep.reply("VRChat account unlearned.");

            if (unfriend) {
                this.vrcUnfriend(person.vrc)
                    .then(() => {
                        ep.reply("And we are no longer friends!");
                    });
            }

            return true;
        };

        this.be('Commands').registerCommand(this, 'vrchat unassign', {
            description: "Unassigns your VRChat user.",
            types: ["regular"]
        },  ({env, userid, reply}) => unasscall(env, userid, null, {reply}));

        this.be('Commands').registerCommand(this, 'vrchat unassignfrom', {
            description: "Unassigns a Discord user's VRChat user.",
            details: [
                "If the Discord user is not provided, the current user is assumed."
            ],
            args: [{name: "discorduser", limit: false}],
            minArgs: 0,
            permissions: [permAdmin]
        },  ({env, userid, args, reply}) => unasscall(env, userid, args.discorduser, {reply}));

        this.be('Commands').registerCommand(this, 'vrchat delete', {
            description: "Unassigns your VRChat user and unfriends it.",
            details: [
                "If you want to assign again at a later date, you will have to accept my friend request again."
            ],
            types: ["regular"]
        },  ({env, userid, reply}) => unasscall(env, userid, null, {reply}, true));

        this.be('Commands').registerCommand(this, 'vrchat deletefrom', {
            description: "Unassigns a Discord user's VRChat user and unfriends it.",
            details: [
                "If the Discord user is not provided, the current user is assumed.",
                "If you want to assign again at a later date, you will have to accept my friend request again."
            ],
            args: [{name: "discorduser", limit: false}],
            minArgs: 0,
            permissions: [permAdmin]
        },  ({env, userid, args, reply}) => unasscall(env, userid, args.discorduser, {reply}, true));


        this.be('Commands').registerCommand(this, 'vrchat syncnick', {
            description: "Automatically synchronize your Discord nickname with your VRChat username.",
            args: ["state"],
            minArgs: 0
        },  ({env, userid, args, reply}) => {

            if (!this.testEnv(env)) { return true; }

            const person = this.getPerson(userid);
            if (!person) {
                reply("This user doesn't have a known VRChat account.");
                return true;
            }

            const state = this.processBooleanArg(args.state);
            if (state === undefined) {
                if (person.syncnick) {
                    reply("Nickname synchronization is on.");
                } else {
                    reply("Nickname synchronization is off.");
                }
                return true;
            }

            if (state) {
                this._people[userid].syncnick = true;
                reply("Nickname synchronization enabled.");
            } else {
                this._people[userid].syncnick = false;
                reply("Nickname synchronization disabled.");
            }

            this._people.save();
            return true;
        });


        this.be('Commands').registerCommand(this, 'vrchat stickypic', {
            description: "Retain your current avatar picture on Discord even if your avatar changes.",
            args: ["state"],
            minArgs: 0
        },  ({env, userid, args, reply}) => {

            if (!this.testEnv(env)) { return true; }

            const person = this.getPerson(userid);
            if (!person) {
                reply("This user doesn't have a known VRChat account.");
                return true;
            }

            const state = this.processBooleanArg(args.state);
            if (state === undefined) {
                if (person.stickypic) {
                    reply("Sticky avatar picture is on.");
                } else {
                    reply("Sticky avatar picture is off.");
                }
                return true;
            }

            if (state) {
                this._people[userid].stickypic = true;
                reply("Sticky avatar picture enabled.");
            } else {
                this._people[userid].stickypic = false;
                reply("Sticky avatar picture disabled.");
            }

            this._people.save();
            return true;
        });


        this.be('Commands').registerCommand(this, 'vrchat sneak', {
            description: "Disable location tracking for one session.",
            args: ["state"],
            minArgs: 0
        },  ({env, userid, args, reply}) => {

            if (!this.testEnv(env)) { return true; }

            const person = this.getPerson(userid);
            if (!person) {
                reply("You don't have a known VRChat account.");
                return true;
            }

            const state = this.processBooleanArg(args.state);
            if (state === undefined) {
                if (person.sneak) {
                    reply("Sneaking is on.");
                } else {
                    reply("Sneaking is off.");
                }
                return true;
            }

            if (this._people[userid].invisible && state) {
                reply("You're invisible. No need to sneak!");
                return true;
            }

            if (this._sneaks[userid]) {
                delete this._sneaks[userid];
            }

            const friend = this._friends[person.vrc];

            if (state) {

                const worldid = this.worldFromLocation(person.latestlocation), instanceid = this.instanceIdFromLocation(person.latestlocation);
                if (worldid) {
                    this.removeWorldMember(worldid, userid);
                    if (friend) {
                        this.dqueue(function () {
                            this.bakeStatus(userid, friend);
                        }.bind(this));
                    }
                    const affectedworlds = {[worldid]: {[instanceid]: true}};
                    this.updateAffectedWorlds(affectedworlds);
                    this.updateAffectedInstances(affectedworlds);
                }

                this._people[userid].sneak = true;
                reply("Sneaking enabled.");
            } else {
                this._people[userid].sneak = false;
                reply("Sneaking disabled.");

                const worldid = this.worldFromLocation(person.latestlocation), instanceid = this.instanceIdFromLocation(person.latestlocation);
                if (worldid) {
                    this.addWorldMember(worldid, person.latestlocation, userid)
                        .then(() => { if (friend) { return this.bakeStatus(userid, friend); } })
                        .then(() => {
                            const affectedworlds = {[worldid]: {[instanceid]: true}};
                            this.updateAffectedWorlds(affectedworlds);
                            this.updateAffectedInstances(affectedworlds);
                        });
                }
            }

            this._people.save();
            return true;
        });


        this.be('Commands').registerCommand(this, 'vrchat invisible', {
            description: "Disable status tracking for one session.",
            args: ["state"],
            minArgs: 0
        },  ({env, userid, args, reply}) => {

            if (!this.testEnv(env)) { return true; }

            const person = this.getPerson(userid);
            if (!person) {
                reply("You don't have a known VRChat account.");
                return true;
            }

            const state = this.processBooleanArg(args.state);
            if (state === undefined) {
                if (person.invisible) {
                    reply("Invisibility is on.");
                } else {
                    reply("Invisibility is off.");
                }
                return true;
            }

            if (this._invisibles[userid]) {
                delete this._invisibles[userid];
            }

            const friend = this._friends[person.vrc];

            if (state) {

                const worldid = this.worldFromLocation(person.latestlocation), instanceid = this.instanceIdFromLocation(person.latestlocation);
                if (worldid) {
                    this.removeWorldMember(worldid, userid);
                    if (friend) {
                        this.dqueue(function () {
                            this.bakeStatus(userid, friend);
                        }.bind(this));
                    }
                    const affectedworlds = {[worldid]: {[instanceid]: true}};
                    this.updateAffectedWorlds(affectedworlds);
                    this.updateAffectedInstances(affectedworlds);
                }

                if (this._people[userid].sneak) {
                    this._people[userid].sneak = false;
                    reply("Sneaking disabled.");
                }
                this._people[userid].invisible = true;
                reply("Invisibility enabled.");
            } else {
                this._people[userid].invisible = false;
                reply("Invisibility disabled.");

                const worldid = this.worldFromLocation(person.latestlocation), instanceid = this.instanceIdFromLocation(person.latestlocation);
                if (worldid) {
                    this.addWorldMember(worldid, person.latestlocation, userid)
                        .then(() => { if (friend) { return this.bakeStatus(userid, friend); } })
                        .then(() => {
                            const affectedworlds = {[worldid]: {[instanceid]: true}};
                            this.updateAffectedWorlds(affectedworlds);
                            this.updateAffectedInstances(affectedworlds);
                        });
                }
            }

            this._people.save();
            return true;
        });


        this.be('Commands').registerRootDetails(this, 'vrcany', {description: "Return a link to a random VRChat element."});


        this.be('Commands').registerCommand(this, 'vrcany user', {
            description: "Obtain a random known user."
        },  ({env, reply}) => {

            const person = this.randomPerson();
            if (!person) {
                reply("I don't know anyone yet!");
                return true;
            }
            
            reply("**" + env.idToDisplayName(person.key) + "**" + (this.statuschan ? " - " + this.getPersonMsgURL(person.key) : ""));

            return true;
        });

        this.be('Commands').registerCommand(this, 'vrcany onlineuser', {
            description: "Obtain a random online known user."
        },  ({env, reply}) => {

            const person = this.randomPerson(people => userid => STATUS_ONLINE.includes(people[userid].lateststatus) && !people[userid].invisible);
            if (!person) {
                reply("No one is online!");
                return true;
            }
            
            reply("**" + env.idToDisplayName(person.key) + "**" + (this.statuschan ? " - " + this.getPersonMsgURL(person.key) : ""));

            return true;
        });

        if (this.param("worldchan")) {

            const worldfilter = (worlds, worldid, filters) => this.matchAgainstFilters(worlds[worldid], filters, [
                    (world, filter) => world.name?.toLowerCase().indexOf(filter) > -1,
                    (world, filter) => world.description?.toLowerCase().indexOf(filter) > -1,
                    (world, filter) => world.authorName?.toLowerCase().indexOf(filter) > -1,
                    (world, filter) => {
                        for (let tag of world.tags) {
                            if (!tag.match(/^author_tag/)) { continue; }
                            tag = tag.replace(/author_tag_/, "").replace(/_/g, "");
                            if (tag === filter) { return true; }
                        }
                    }
                ]);

            this.be('Commands').registerCommand(this, 'vrcany recentworld', {
                description: "Obtain a random recently seen (cached) world.",
                args: [{name: "filter", limit: false}],
                minArgs: 0
            },  ({args, reply}) => {

                if (!this.worldchan) { return true; }

                let filter = undefined;
                if (args.filter.length) {
                    filter = worlds => worldid => worldfilter(worlds, worldid, args.filter);
                }

                const world = this.randomWorld(filter);
                if (!world) {
                    reply("I haven't seen any world recently" + (args.filter.length ? " matching your search" : "") + "!");
                    return true;
                }

                reply("**" + world.name + "** - " + this.getWorldMsgURL(world.key));

                return true;
            });

            this.be('Commands').registerCommand(this, 'vrcany activeworld', {
                description: "Obtain a random world currently in use by a known user.",
                args: [{name: "filter", limit: false}],
                minArgs: 0
            },  ({args, reply}) => {

                if (!this.worldchan) { return true; }

                let filter = undefined;
                if (args.filter.length) {
                    filter = worlds => worldid => {
                        if (this.worldMemberCount(worldid) < 1) { return false; }
                        if (args.filter.length) {
                            return worldfilter(worlds, worldid, args.filter);
                        }
                        return true;
                    }
                }

                const world = this.randomWorld(filter);
                if (!world) {
                    reply("No one is online in a visible world" + (args.filter.length ? " matching your search" : "") + "!");
                    return true;
                }

                reply("**" + world.name + "** - " + this.getWorldMsgURL(world.key));

                return true;
            });

        }


        this.be('Commands').registerRootDetails(this, 'vrcsave', {description: "Save backup data."});


        this.be('Commands').registerCommand(this, 'vrcalert', {
            description: "Receive a DM alert when a certain amount of known users are online.",
            details: [
                "When at least PEOPLE users are online (minimum: " + this.param("alertmin") +") I will DM you.",
                "Optionally, those users must be within MINUTES from your timezone (use 0 to require your exact timezone).",
                "After an alert is sent, no more alerts will be sent for " + Math.floor(this.param("alertcooldown") / 60) + "h" + (this.param("alertcooldown") % 60 ? (this.param("alertcooldown") % 60) + "m" : "") + ".",
                "To disable the alert use `vrcalert -` ."
            ],
            args: ["people", "minutes"],
            minArgs: 1
        }, async ({env, userid, args, reply}) => {

            if (!this.testEnv(env)) { return true; }

            const person = this.getPerson(userid);
            if (!person) {
                reply("This user doesn't have a known VRChat account.");
                return true;
            }

            const time = this.be("Time");

            let minutes = null;
            if (time && ((args.minutes ?? null) !== null)) { minutes = Math.max(0, parseInt(args.minutes)); }

            if (args.people === "-" || args.people === "cancel" || args.people === "disable" || args.people === "off") {
                this.updateAlertParameters(userid, false);
                reply("Alert unset.");
                return true;
            }

            const people = parseInt(args.people);
            if (people < this.param("alertmin")) {
                reply("You can only set an alert for " + this.param("alertmin") + " or more online people.");
                return true;
            }

            let m = null;
            if (time) {
                m = await time.getCurrentMomentByUserid(env.name, userid);
                if (((minutes ?? null) !== null) && !m) {
                    reply("You don't have a timezone! Use `tz` to set your timezone or set an alert without a timezone interval.");
                    return true;
                }
            }

            this.updateAlertParameters(userid, people, minutes);
            reply("Alert set for " + people + " or more people " + (m && ((minutes ?? null) !== null) ? "within " + minutes + " minute" + (minutes !== 1 ? "s" : "") + " of UTC" + m.format("Z") : "") + ".");

            return true;
        });


        this.be('Commands').registerRootDetails(this, 'vrcount', {description: "Counters for registered VR elements."});

        this.be('Commands').registerCommand(this, 'vrcount members', {
            description: "Returns the current amount of known users."
        }, ({env, userid, reply}) => {

            const count = Object.keys(this._people).length;
            if (count) {
                reply(env.idToDisplayName(userid) + ": " + count);
            } else{
                reply(env.idToDisplayName(userid) + ": I don't know anyone yet.");
            }

            return true;
        });


        this.be('Commands').registerCommand(this, 'vrcconfig pronouns', {
            description: "Sets the pronouns role color.",
            details: [
                "Use - to unset.",
                "Requires ReactionRoles."
            ],
            args: ["color"],
            permissions: [permAdmin]
        }, ({args, reply, ok}) => {

            let color = args.color;
            if (color !== "-" && !color.match(/^#[a-z0-9]{6}$/i)) {
                reply("Invalid color. Please use hexadecimal RGB format, for example #ab1257 .");
                return true;
            }

            if (color === "-") {
                color = undefined;
            } else {
                color = color.toLowerCase();
                if (!this.be("DiscordReactionRoles") || !this.be("DiscordReactionRoles").getGroup(color)) {
                    reply("There is no roles group with this color. Please create one first.");
                    return true;
                }
            }

            this.setPronounsColor(color);
            ok();

            return true;
        });

        this.be('Commands').registerCommand(this, 'vrcconfig addcolorgroup', {
            description: "Adds roles with a certain color to status embeds.",
            details: [
                "Requires ReactionRoles."
            ],
            args: ["color"],
            permissions: [permAdmin]
        }, ({args, reply, ok}) => {
    
            const color = args.color;
            if (!color.match(/^#[a-z0-9]{6}$/i)) {
                reply("Invalid color. Please use hexadecimal RGB format, for example #ab1257 .");
                return true;
            }

            if (!this.be("DiscordReactionRoles")|| !this.be("DiscordReactionRoles").getGroup(color)) {
                reply("There is no roles group with this color. Please create one first.");
                return true;
            }

            this.addStatusRoleGroup(color.toLowerCase());
            ok();
    
            return true;
        });
    
        this.be('Commands').registerCommand(this, 'vrcconfig delcolorgroup', {
            description: "Removes roles with a certain color from status embeds.",
            args: ["color"],
            permissions: [permAdmin]
        }, ({args, reply, ok}) => {
    
            const color = args.color;
            if (!color.match(/^#[a-z0-9]{6}$/i)) {
                reply("Invalid color. Please use hexadecimal RGB format, for example #ab1257 .");
                return true;
            }

            this.delStatusRoleGroup(color.toLowerCase());
            ok();
    
            return true;
        });
    

        this.be('Commands').registerRootDetails(this, 'vrcfix', {description: "Manual fixes for VRChat elements."});


        this.be('Commands').registerCommand(this, 'vrcfix simulatestatus', {
            description: "Simulates a status update.",
            args: ["userid", "status"],
            permissions: [permAdmin]
        }, ({args, reply}) => {
        
            const person = this.getPerson(args.userid);
            if (!person) {
                reply("Not a member or not a known person.");
                return true;
            }

            this.updateStatus(args.userid, args.status);

            reply("Done.");

            return true;
        });


        this.be('Commands').registerCommand(this, 'vrcfix ldfromactivity', {
            description: "Updates person latestdiscord fields with data from the Activity behavior.",
            permissions: [permAdmin]
        }, async ({reply}) => {

            if (!this.be("Activity")) {
                reply("Activity behavior not found.");
                return true;
            }

            const data = await this.be("Activity").getAllNickRegisters(this.param("env"));
            let count = 0;

            for (const actperson of data) {
                if (!actperson.last || !actperson.last.length) { continue; }
                const le = actperson.last[actperson.last.length - 1];
                if (this.setLatestDiscord(le[1], le[2])) {
                    count += 1;
                }
            }

            reply("Ok. Updated people: " + count);

            return true;
        });

      
        return true;
    };



    // # Module code below this line #


    //Dynamic settings

    addStatusRoleGroup(color) {
        if (!color) { return false; }
        if (!this._misc.statusrolegroups) {
            this._misc.statusrolegroups = [];
        }
        if (!this._misc.statusrolegroups.includes(color)) {
            this._misc.statusrolegroups.push(color);
        }
        this._misc.save();
        return true;
    }

    delStatusRoleGroup(color) {
        if (!color) { return false; }
        if (!this._misc.statusrolegroups || !this._misc.statusrolegroups.includes(color)) { return true; }
        this._misc.statusrolegroups = this._misc.statusrolegroups.filter(checkcolor => checkcolor !== color);
        this._misc.save();
        return true;
    }

    setPronounsColor(color) {
        if (color) {
            this._misc.pronounscolor = color;
        } else if (this._misc.pronounscolor) {
            delete this._misc.pronounscolor;
        }
        this._misc.save();
        return true;
    }

    setTwoFactorAuth(twofactorauth, duration) {
        if (twofactorauth) {
            this._misc.twofactorauth = {twofa: twofactorauth, expires: moment().unix() + (duration || 0)};
        } else if (this._misc.twofactorauth) {
            delete this._misc.twofactorauth;
        }
        this._misc.save();
        return true;
    }


    //Manipulate index of known users (people)

    getPerson(userid) {
        if (!userid) { return undefined; }
        return this._people[userid];
    }

    getPersonByVrc(vrcuserid) {
        if (!this.isValidUser(vrcuserid)) { return undefined; }
        for (const userid in this._people) {
            if (this._people[userid].vrc === vrcuserid) {
                return this._people[userid];
            }
        }
    }

    getUseridByVrc(vrcuserid) {
        if (!this.isValidUser(vrcuserid)) { return undefined; }
        for (const userid in this._people) {
            if (this._people[userid].vrc === vrcuserid) {
                return userid;
            }
        }
    }

    registerPerson(userid, fields, keep) {
        let person = {
            vrc: null,                      //VRChat user ID
            msg: null,                      //Status message ID
            name: null,                     //Cached VRChat display name
            confirmed: false,               //Whether the user is confirmed (friended)
            syncnick: true,                 //Whether to automatically change user's nickname to VRChat username
            latestpic: null,                //Latest synced avatar picture
            stickypic: false,               //Whether NOT to sync avatar pictures (keep current)
            sneak: false,                   //Whether to track locations
            invisible: false,               //Whether to track status
            alert: null,                    //{people, tzrange} DM alerts
            latestalert: null,              //Timestamp of latest alert
            alertable: true,                //Whether user can be alerted at all (used to prevent multiple per session)
            lateststatus: null,             //Latest VRChat status (used to detect changes)
            latesttrust: null,              //Latest VRChat trust level (used to detect changes)
            latestlocation: null,           //Latest VRChat location (used for links)
            latestflip: null,               //Timestamp of latest flip between online/offline
            pendingflip: false,             //Whether there's a pending unannounced flip
            latestdiscord: moment().unix(), //Latest activity on Discord
            creation: moment().unix(),      //Timestamp of the creation of the person entry (unchanging)
            waiting: moment().unix(),       //Timestamp of the start of the current waiting period for friending
            baked: null                     //Timestamp of latest baking
        };
        if (keep && this._people[userid]) {
            person = this._people[userid];
        }
        if (fields) {
            for (const key in fields) {
                person[key] = fields[key];
            }
        }
        this._people[userid] = person;
        this._people.save();
        return person;
    }

    confirmPerson(userid) {
        if (!this._people[userid]) { return false; }
        this._people[userid].confirmed = true;
        this._people[userid].waiting = null;
        this._people.save();
        return true;
    }

    unconfirmPerson(userid) {
        if (!this._people[userid]) { return false; }
        if (this._friends[this._people[userid].vrc]) {
            delete this._friends[this._people[userid].vrc];
        }
        this._people[userid].confirmed = false;
        this._people[userid].waiting = moment().unix();
        this._people.save();
        return true;
    }

    setPersonName(userid, name) {
        if (!this._people[userid]) { return false; }
        this._people[userid].name = name;
        this._people.save();
        return true;
    }

    setPersonMsg(userid, message) {
        if (!this._people[userid] || !message) { return false; }
        this._people[userid].msg = message.id;
        this._people.save();
        return true;
    }

    clearPersonMsg(userid) {
        if (!this._people[userid]) { return false; }
        this._people[userid].msg = null;
        this._people.save();
        return true;
    }

    getPersonMsgURL(userid) {
        if (!this._people[userid] || !this._people[userid].msg || !this.statuschan) { return ""; }
        return "https://discord.com/channels/" + this.denv.server.id + "/" + this.statuschan.id + "/" + this._people[userid].msg;
    }

    getCachedPersonMsgFromURL(url) {
        if (!url || !this.statuschan) { return null; }
        const match = url.match(/https:\/\/discord\.com\/channels\/([0-9]+)\/([0-9]+)\/([0-9]+)/);
        if (!match) { return null; }
        if (match[1] !== this.denv.server.id) { return null; }
        if (match[2] !== this.statuschan.id) { return null; }
        return this.statuschan.messages.cache.get(match[3]);
    }

    findPersonByMsg(msgid) {
        for (const userid in this._people) {
            if (this._people[userid].msg === msgid) {
                return userid;
            }
        }
        return null;
    }

    updatePic(userid, imageurl) {
        if (!this._people[userid]) { return false; }
        this._people[userid].latestpic = imageurl;
        this._people.save();
        return true;
    }

    updateStatus(userid, status) {
        if (!this._people[userid] || !status) { return false; }
        const prev = this._people[userid].lateststatus;
        if (prev === status) { return false; }
        this._people[userid].lateststatus = status;
        if (prev) {
            const now = moment().unix();

            if (!STATUS_ONLINE.includes(prev) && STATUS_ONLINE.includes(status)) {
                this._people[userid].latestflip = now;
                if (this._people[userid].pendingflip) {
                    //Cancel offline flip
                    this._people[userid].pendingflip = false;
                } else {
                    //Recover invisibility
                    if (this._invisibles[userid]) {
                        if (now - this._invisibles[userid] < this.param("anncollapsetrans")) {
                            this.setInvisible(userid, true);
                        }
                        delete this._invisibles[userid];
                    }
                    //Recover sneaking
                    if (this._sneaks[userid]) {
                        if (now - this._sneaks[userid] < this.param("anncollapsetrans")) {
                            this.setSneak(userid, true);
                        }
                        delete this._sneaks[userid];
                    }
                    if (!this._people[userid].invisible) {
                        //Announce to channel stack
                        if (this.param("useannstacks")) {
                            this.annOnline(userid);
                        }
                        //DM announcements
                        this.dqueue(function () {
                            this.deliverDMAlerts()
                        }.bind(this));
                    }
                }
            }

            if (STATUS_ONLINE.includes(prev) && !STATUS_ONLINE.includes(status)) {
                this._people[userid].latestflip = now;
                this._people[userid].pendingflip = true;
                //Delayed announcement is in timer
            }
        }
        this._people.save();
        return true;
    }

    async updateTrust(userid, trust) {
        if (!this._people[userid] || trust === undefined) { return false; }
        const prev = this._people[userid].latesttrust;
        if (prev === trust) { return false; }
        this._people[userid].latesttrust = trust;
        if (prev) {
            this.announce(this.trustLevelIcon(prev) + TRUST_CHANGE_ICON + this.trustLevelIcon(trust) + " Trust change: **" + (await this.denv.idToDisplayName(userid)) + "**");
        }
        this._people.save();
        return true;
    }

    setSneak(userid, sneak) {
        if (!this._people[userid]) { return false; }
        if (((sneak ?? null) === null)) { sneak = true; }
        this._people[userid].sneak = !!sneak;
        this._people.save();
        return true;
    }

    setInvisible(userid, invisible) {
        if (!this._people[userid]) { return false; }
        if (((invisible ?? null) === null)) { invisible = true; }
        this._people[userid].invisible = !!invisible;
        this._people.save();
        return true;
    }

    finishStatusUpdate(userid) {
        if (!this._people[userid].invisible && this.param("useannstacks")) {
            this.annOffline(userid);
        }
        const now = moment().unix();
        this._people[userid].pendingflip = false;
        if (this._people[userid].invisible) {
            this._invisibles[userid] = now;
            this._people[userid].invisible = false;
        }
        if (this._people[userid].sneak) {
            this._sneaks[userid] = now;
            this._people[userid].sneak = false;
        }
        this._people.save();
        this.resetDMAlerts();
    }

    updateLocation(userid, location) {
        if (location && (location === "offline" || location === "private")) { location = ""; }
        if (!this._people[userid] || location && !this.isValidLocation(location)) { return false; }
        this._people[userid].latestlocation = location;
        this._people.save();
        return true;
    }

    updateAlertParameters(userid, people, tzrange) {
        if (!this._people[userid] || !people) { return false; }
        if (((tzrange ?? null) === null)) { tzrange = null; } //normalize
        this._people[userid].alert = (people !== false ? {people: people, tzrange: tzrange}: null);
        this._people.save();
        return true;
    }

    canAlert(userid, now) {
        if (!this._people[userid] || !this._people[userid].alertable) { return false; }
        if (!this._people[userid].latestalert) { return true; }
        now = now || moment().unix();
        return now - this._people[userid].latestalert >= this.param("alertcooldown") * 60;
    }

    setAlerted(userid) {
        if (!this._people[userid]) { return false; }
        this._people[userid].latestalert = moment().unix();
        this._people[userid].alertable = false;
        this._people.save();
        return true;
    }

    resetAlerted(userid) {
        if (!this._people[userid]) { return false; }
        this._people[userid].alertable = true;
        this._people.save();
        return true;
    }

    setLatestDiscord(userid, now) {
        if (!this._people[userid]) { return false; }
        now = now || moment().unix();
        if (this._people[userid].latestdiscord && this._people[userid].latestdiscord >= now) { return false; }
        this._people[userid].latestdiscord = now;
        this._people.save();
        return true;
    }

    isBakeStale(userid, now) {
        if (!this._people[userid]) { return false; }
        if (!this._people[userid].baked) { return true; }
        now = now || moment().unix();
        return now - this._people[userid].baked >= this.param("bakestale");
    }

    setBaked(userid) {
        if (!this._people[userid]) { return false; }
        this._people[userid].baked = moment().unix();
        this._people.save();
        return true;
    }

    resetAllPersons() {
        for (const userid in this._people) {
            this._people[userid].latestlocation = null;
            this._people[userid].alertable = true;
            this._people[userid].latestalert = null;
        }
        this._people.save();
    }

    unregisterPerson(userid) {
        if (!this._people[userid]) { return false; }

        delete this._people[userid];
        this._people.save();

        for (const worldid in this._worlds) {
            this.removeWorldMember(worldid, userid);
        }

        return true;
    }

    randomPerson(makefilter) {
        return this.randomEntry(this._people, makefilter ? makefilter(this._people) : undefined);
    }

    getFriend(vrcuserid) {
        //For external use
        return this._friends[vrcuserid];
    }


    //Manipulate known users role

    async assignKnownRole(userid, reason) {
        if (!this.param("knownrole") || !userid) { return false; }
        const member = this.denv.server.members.cache.get(userid);
        if (!member) { return false; }
        try {
            await member.roles.add(this.param("knownrole"), reason);
            return true;
        } catch (e) {
            return false;
        }
    }

    async unassignKnownRole(userid, reason) {
        if (!this.param("knownrole") || !userid) { return false; }
        const member = this.denv.server.members.cache.get(userid);
        if (!member) { return false; }
        try {
            await member.roles.remove(this.param("knownrole"), reason);
            return true;
        } catch (e) {
            return false;
        }
    }


    //Transient friend list (VRChat)

    async refreshFriends(reset) {
        const notupdated = {};
        if (reset || !this._friends) {
            this._friends = {};
        } else {
            for (const vrcuserid of Object.keys(this._friends)){
                notupdated[vrcuserid] = true;
            }
        }
        try {
            const friendlist = await this.vrcFriendList();
            for (const friend of friendlist) {
                if (friend.status !== "offline" && (friend.location === "offline" || friend.location === "")) { friend.status = "website"; }
                if (STATUS_ONLINE.includes(friend.status) && this._me.activeFriends.includes(friend.id)) { friend.status = "website"; }
                this._friends[friend.id] = friend;
                if (notupdated[friend.id]) { delete notupdated[friend.id]; }
            }
            this._frupdated = moment().unix();
        } catch (e) {
            this.log("error", "Refreshing friend list: " + JSON.stringify(e));
            return null;
        }
        return notupdated;
    }

    async checkMissingPeopleIndividually(missing) {
        //Doesn't update this._friends anymore
        const reallymissing = [];
        const requests = [];
        for (const userid in this._people) {
            const person = this.getPerson(userid);
            if (!this._friends[person.vrc] || missing && missing[person.vrc]) {
                requests.push(this.vrcUser(person.vrc).then(vrcdata => {
                    if (!vrcdata || !vrcdata.friendKey) {
                        reallymissing.push(userid);
                    }
                }).catch(e => {
                    this.log("error", "Attempting to retrieve missing friend: " + JSON.stringify(e) + " (Assigned to " + userid + ")");
                }));
            }
        }
        await Promise.all(requests);
        return reallymissing;
    }

    areFriendsStale(now) {
        if (!this._friends || !this._frupdated) { return true; }
        now = now || moment().unix();
        return now - this._frupdated >= this.param("friendliststale");
    }


    //Manipulate world/instances cache

    async getWorld(worldid, refresh, dontcache) {
        let msg = null, members = {}, instances = {}, emptysince = null, prevmembercount = 0;
        const cachedWorld = this.getCachedWorld(worldid);
        if (cachedWorld) {
            if (!refresh && moment().unix() - cachedWorld.retrieved < this.param("worldstale")) {
                return cachedWorld;
            }
            msg = cachedWorld.msg;
            members = cachedWorld.members;
            instances = cachedWorld.instances;
            emptysince = cachedWorld.emptysince;
            prevmembercount = cachedWorld.prevmembercount;
        }
        return this.vrcWorld(worldid)
            .then(data => {
                if (!data) { return null; }
                data.retrieved = moment().unix();       //Time retrieved/refreshed
                data.msg = msg;                         //Status message ID
                data.members = members;                 //Set of members known to be in-world (discord userids)
                data.instances = instances;             //{INSTANCEID: {msg: status message ID, instance: full instance, members: set of members}, ...}
                data.emptysince = emptysince;           //Time of departure of last member
                data.prevmembercount = prevmembercount; //Member count on the previous iteration
                if (!dontcache) { this._worlds[worldid] = data; }
                return data;
            })
            .catch((e) => {
                if (e.statusCode === 404) {
                    this.clearWorld(worldid);
                    return null;
                } else {
                    this.log('warn', "Unable to retrieve world " + worldid + ": " + JSON.stringify(e));
                }
            });
    }

    getCachedWorld(worldid) {
        return this._worlds[worldid];
    }

    async addWorldMember(worldid, location, userid) {
        try {
            this._addingWorldMember[userid] = location;

            const world = await this.getWorld(worldid);
            if (!world) {
                if (this._addingWorldMember[userid]) { delete this._addingWorldMember[userid]; }
                throw {error: "Unable to retrieve world."};
            }
            if (this._addingWorldMember[userid] === location) {  //Conclude only if there hasn't been another call to add/remove
                world.members[userid] = true;
                world.emptysince = null;

                const instance = this.instanceFromLocation(location), instanceid = this.instanceIdFromLocation(location);
                if (!world.instances[instanceid]) {
                    world.instances[instanceid] = {msg: null, instance: instance, members: {}};
                }
                world.instances[instanceid].members[userid] = true;
            }

        } catch (e) {
            this.log('warn', "Failed to add world member " + userid + " to " + worldid + ": " + JSON.stringify(e));
        } finally {
            if (this._addingWorldMember[userid]) { delete this._addingWorldMember[userid]; }
        }
    }

    removeWorldMember(worldid, userid) {
        if (!this._worlds[worldid]) { return; }
        if (this._worlds[worldid].members[userid]) {
            delete this._worlds[worldid].members[userid];

            for (const instanceid in this._worlds[worldid].instances) {
                if (this._worlds[worldid].instances[instanceid].members[userid]) {
                    delete this._worlds[worldid].instances[instanceid].members[userid];
                    if (!Object.keys(this._worlds[worldid].instances[instanceid]).length
                            && !this._worlds[worldid].instances[instanceid].msg) {
                        delete this._worlds[worldid].instances[instanceid];
                    }
                    break;
                }
            }
        }
        if (this._addingWorldMember[userid]) { delete this._addingWorldMember[userid]; }
        if (!this.worldMemberCount(worldid)) {
            this._worlds[worldid].emptysince = moment().unix();
        }
    }

    worldMemberCount(worldid) {
        if (!this._worlds[worldid]) { return 0; }
        return Object.keys(this._worlds[worldid].members).length;
    }

    getWorldMsgURL(worldid) {
        if (!this._worlds[worldid] || !this._worlds[worldid].msg || !this.worldchan) { return ""; }
        return "https://discord.com/channels/" + this.denv.server.id + "/" + this.worldchan.id + "/" + this._worlds[worldid].msg;
    }

    findInstanceByMsg(msgid) {
        for (const worldid in this._worlds) {
            for (const instanceid in this._worlds[worldid].instances) {
                if (this._worlds[worldid].instances[instanceid].msg === msgid) {
                    return [worldid, instanceid];
                }
            }
        }
        return null;
    }

    updatePrevMemberCount(worldid) {
        if (!this._worlds[worldid]) { return undefined; }
        this._worlds[worldid].prevmembercount = this.worldMemberCount(worldid);
        return this._worlds[worldid].prevmembercount;
    }

    setWorldMsg(worldid, message) {
        if (!this._worlds[worldid] || !message) { return false; }
        this._worlds[worldid].msg = message.id;
        return true;
    }

    setInstanceMsg(worldid, instanceid, message) {
        if (!this._worlds[worldid] || !this._worlds[worldid].instances[instanceid] || !message) { return false; }
        this._worlds[worldid].instances[instanceid].msg = message.id;
        return true;
    }

    clearWorldMsg(worldid) {
        if (!this._worlds[worldid]) { return false; }
        this._worlds[worldid].msg = null;
        return true;
    }

    clearInstanceMsg(worldid, instanceid) {
        if (!this._worlds[worldid] || !this._worlds[worldid].instances[instanceid]) { return false; }
        this._worlds[worldid].instances[instanceid].msg = null;
        return true;
    }

    async clearWorld(worldid, dontsave) {
        if (!this._worlds[worldid]) { return true; }
        if (this._worlds[worldid].msg && this.worldchan) {
            try { 
                const message = await this.worldchan.messages.fetch(this._worlds[worldid].msg);
                message.delete();
            } catch (e) {
                //World no longer exists locally
            } finally {
                delete this._worlds[worldid];
                if (!dontsave) { this._worlds.save(); }
            }
        } else {
            delete this._worlds[worldid];
            if (!dontsave) { this._worlds.save(); }
        }
        return true;
    }

    clearInstance(worldid, instanceid, dontsave) {
        if (!this._worlds[worldid] || !this._worlds[worldid].instances[instanceid]) { return false; }
        const instance = this._worlds[worldid].instances[instanceid];
        if (instance.msg && this.instancechan) {
            this.dqueue(function() {
                this.instancechan.messages.fetch(instance.msg)
                    .then(message => {
                        //Delete instance first to prevent infinite recursion with the message deletion handler
                        delete this._worlds[worldid].instances[instanceid];
                        if (!dontsave) { this._worlds.save(); }
                        message.delete();
                    })
                    .catch(() => {});
            }.bind(this));
        } else {
            delete this._worlds[worldid].instances[instanceid];
            if (!dontsave) { this._worlds.save(); }
        }
        return true;
    }

    emptyWorlds() {
        const now = moment().unix();

        for (const userid in this._people) {
            if (!this._people[userid].latestlocation) { continue; }
            this._people[userid].latestlocation = null;
            this.dqueue(function() {
                this.clearStatus(userid);
            }.bind(this));
            this.dqueue(function() {
                this.clearInviteButton(userid);
            }.bind(this));
        }
        this._people.save();

        for (const worldid in this._worlds) {
            if (!this.worldMemberCount(worldid)) {
                if (!this._worlds[worldid].emptysince) {
                        this._worlds[worldid].emptysince = now;
                }
                continue;
            }
            for (const instanceid in this._worlds[worldid].instances) {
                this.clearInstance(worldid, instanceid, true);
            }
            this._worlds[worldid].members = {};
            this._worlds[worldid].emptysince = now;
            this.dqueue(function() {
                this.bakeWorld(worldid, now);
            }.bind(this));
        }
        this._worlds.save();
    }

    randomWorld(makefilter) {
        return this.randomEntry(this._worlds, makefilter ? makefilter(this._worlds) : undefined);
    }


    worldPlatformsAsEmojiField(world) {
        const unitypackages = world?.unityPackages;
        if (!unitypackages) { return "-"; }
        let result = "";
        if (unitypackages.find(pack => pack.platform === "standalonewindows")) {
            result += (this.param("pcvremoji") || "(PC)");
        }
        if (unitypackages.find(pack => pack.platform === "android")) {
            result += (this.param("androidemoji") || "(And)");
        }
        return result;
    }

    worldPlatformsAsList(world) {
        const unitypackages = world?.unityPackages;
        if (!unitypackages) { return []; }
        const result = [];
        if (unitypackages.find(pack => pack.platform === "standalonewindows")) {
            result.push("pcvr");
        }
        if (unitypackages.find(pack => pack.platform === "android")) {
            result.push("android");
        }
        return result;
    }

    testPlatformFromEmojiField(str, platform) {
        if (!str) { return false; }
        if (platform === "pcvr" && str.indexOf(this.param("pcvremoji") || "(PC)") > -1) { return true; }
        if (platform === "android" && str.indexOf(this.param("androidemoji") || "(And)") > -1) { return true; }
        return false;
    }

    testPlatformInWorld(world, platform) {
        const unitypackages = world?.unityPackages;
        if (!unitypackages) { return false; }
        if (platform === "pcvr" && unitypackages.find(pack => pack.platform === "standalonewindows")) {
            return true;
        }
        if (platform === "android" && unitypackages.find(pack => pack.platform === "android")) {
            return true;
        }
        return false;
    }


    //Status embeds

    async bakeStatus(userid, vrcdata, now) {
        if (!this._ready) { return false; }
        const person = this.getPerson(userid);
        if (!person || !vrcdata) { return false; }

        if (now) { now = moment.unix(now); }
        else { now = moment(); }
        
        let message = null, emb = null;
        if (person.msg) {
            message = this.statuschan.messages.cache.get(person.msg);
        }

        if (message && message.embeds?.length) {
            emb = EmbedBuilder.from(message.embeds[0]);
        }

        let previouslocationcontents = null;
        if (!emb) {
            emb = new EmbedBuilder();
        } else {
            previouslocationcontents = this.embedFieldByName(emb, "Location");
            if (previouslocationcontents) { previouslocationcontents = previouslocationcontents.value; }
        }

        let title = vrcdata.displayName;
        const pronouns = await this.userEmbedPronouns(userid);
        if (pronouns) { title += " " + pronouns; }

        emb.setTitle((title || "?").substring(0, 254));
        emb.setThumbnail(person.latestpic || null);
        emb.setColor(!person.invisible && STATUS_ONLINE.includes(vrcdata.status) ? this.param("coloronline") : this.param("coloroffline"));
        emb.setURL("https://vrchat.com/home/user/" + vrcdata.id);
        emb.data.fields = [];

        const trust = this.highestTrustLevel(vrcdata.tags);
        emb.addFields({name: "Trust", value: this.trustLevelIcon(trust) + " " + this.trustLevelLabel(trust), inline: true});

        emb.addFields({name: "Status", value: this.statusLabel(person.invisible ? "offline" : vrcdata.status), inline: true});

        if (vrcdata.location) {
            emb.addFields({name: "Location", value: person.invisible ? this.placeholderLocation("offline") : this.placeholderLocation(vrcdata.location, person.sneak, previouslocationcontents), inline: true});
        }

        if (this.be("DiscordReactionRoles") && this._misc.statusrolegroups) {
            {
                const requests = [];
                for (const rolecolor of this._misc.statusrolegroups) {
                    requests.push(Promise.all([this.be("DiscordReactionRoles").getGroup(rolecolor), this.userEmbedRoleBlock(userid, rolecolor)]));
                }
                const fields = await Promise.all(requests);
                for (const [group, block] of fields) {
                    emb.addFields({name: group.label, value: block + ZWSP /*mobile layout fix*/, inline: true});
                }
            }
        }

        const body = [];
        
        if (vrcdata.statusDescription) { body.push("*" + this.stripNormalizedFormatting(vrcdata.statusDescription.trim()) + "*"); }

        let clockline = [];
        const clock = await this.userEmbedClock(userid);
        if (clock) { clockline.push(clock); }
        clockline = clockline.concat(await this.flags(vrcdata.tags, userid));
        if (clockline.length) { body.push(clockline.join(" ")); }

        if (vrcdata.bio) { body.push(this.stripNormalizedFormatting(vrcdata.bio.trim())); }

        const taglabels = this.tagLabels(vrcdata.tags).join("\n");
        if (taglabels) { body.push(taglabels); }

        emb.setDescription(body.join("\n\n") || null);

        if (vrcdata.last_login && vrcdata.status === "offline" && !person.pendingflip && !person.invisible) {
            if (person.latestflip) {
                emb.setFooter({text: "Last seen " + moment.unix(person.latestflip).from(now)});
            } else if (vrcdata.last_login) {
                emb.setFooter({text: "Last logged in " + moment(vrcdata.last_login).from(now)});
            }
        } else {
            emb.setFooter(null);
        }

        let invitebutton = [];
        if (person.latestlocation && !person.sneak && !person.invisible) {
            invitebutton = [this.userInviteButton()];
        }

        let pr;
        if (message) {
            pr = message.edit({embeds: [emb], components: invitebutton});
        } else {
            pr = this.statuschan.send({embeds: [emb], components: invitebutton})
                    .then(newmessage => { this.setPersonMsg(userid, newmessage); return newmessage; });
        }

        pr.then((msg) => {
            this.setBaked(userid);
        });

        return true;
    }

    async userEmbedClock(userid) {
        if (!this.be("Time")) { return null; }
        const m = await this.be("Time").getCurrentMomentByUserid(this.denv.name, userid);
        if (!m) { return null; }
        let chour = (m.hour() % 12) * 2;
        const cmin = m.minute();
        if (cmin >= 15 && cmin < 45) { chour += 1; }
        else if (cmin >= 45) {
            chour += 2;
            if (chour > 23) { chour = 0; }
        }
        return CLOCKS[chour] + " " + m.format("HH:mm (Z)");
    }

    async userEmbedPronouns(userid) {
        if (!this.be("DiscordReactionRoles") || !this._misc.pronounscolor) { return null; }
        const member = this.denv.server.members.cache.get(userid);
        if (!member) { return null; }
        const result = [];
        {
            const items = Array.from(member.roles.cache.values());
            const requests = [];
            for (const role of items) {
                requests.push((role.hexColor.toLowerCase() === this._misc.pronounscolor) ? this.be("DiscordReactionRoles").getRole(role.id) : undefined);
            }
            const values = await Promise.all(requests);
            for (const [index, role] of items.entries()) {
                if (role.hexColor.toLowerCase() !== this._misc.pronounscolor) { continue; }
                const roledata = values[index];
                if (roledata) {
                    result.push(roledata.emoji);
                }
            }
        }
        return result.join(" ");
    }

    async userEmbedRoleBlock(userid, rolecolor) {
        if (!this.be("DiscordReactionRoles")) { return null; }
        const member = this.denv.server.members.cache.get(userid);
        if (!member) { return null; }
        const result = [];
        {
            const items = Array.from(member.roles.cache.values());
            const requests = [];
            for (const role of items) {
                requests.push((role.hexColor.toLowerCase() === rolecolor) ? this.be("DiscordReactionRoles").getRole(role.id) : undefined);
            }
            const values = await Promise.all(requests);
            for (const [index, role] of items.entries()) {
                if (role.hexColor.toLowerCase() !== rolecolor) { continue; }
                const roledata = values[index];
                if (roledata) {
                    result.push(roledata.emoji);
                }
            }
        }
        return result.join("");
    }

    async clearStatus(userid) {
        const person = this.getPerson(userid);
        if (!person) { return false; }
        let message = null, emb = null;
        if (person.msg) {
            try {
                message = await this.statuschan.messages.fetch(person.msg);
            } catch (e) { /* Intentionally ignored. */ }
        }
        if (message && message.embeds?.length) {
            emb = EmbedBuilder.from(message.embeds[0]);
        }
        if (!emb) { return false; }

        let field = this.embedFieldByName(emb, "Status");
        if (field) { field.value = this.statusLabel("offline"); }
        field = this.embedFieldByName(emb, "Location");
        if (field) { field.value = "-"; }

        emb.setColor(this.param("coloroffline"));
        message.edit({embeds: [emb]});
        return true;
    }

    clearInviteButton(userid) {
        const person = this.getPerson(userid);
        if (!person || !person.msg) { return false; }
        const message = this.statuschan.messages.cache.get(person.msg);
        if (!message) { return false; }
        if (message.components.length) {
            message.edit({components: []});
        }
        return true;
    }


    /* Modes: "normal" (default) | "stark" (reduced content) | "text" (no links) */
    async bakeWorld(worldid, now, mode) {
        if (!mode) { mode = "normal"; }
        const world = await this.getWorld(worldid);
        if (!world) { return; }

        const membercount = this.worldMemberCount(worldid);

        if (now) { now = moment.unix(now); }
        else { now = moment(); }

        let message = null, emb = null;
        if (world.msg) {
            try {
                message = await this.worldchan.messages.fetch(world.msg);
            } catch (e) { /* Intentionally ignored. */ }
            if (message && !world.prevmembercount && membercount) {
                //Force reset if transition is no members -> members
                message.delete().catch(() => {});
                message = null;
            }
        }

        if (message && message.embeds?.length) {
            emb = EmbedBuilder.from(message.embeds[0]);
        }

        if (!emb) {
            emb = new EmbedBuilder();
        }

        let title = world.name || "(unnamed)";
        title += " " + this.worldPlatformsAsEmojiField(world);
        emb.setTitle(title.substring(0, 254));

        emb.setThumbnail(world.imageUrl);
        emb.setColor(membercount ? this.param("coloronline") : this.param("coloroffline"));
        emb.setURL("https://vrchat.com/home/world/" + worldid);

        emb.data.fields = [];
        if (mode === "normal") {
            const tags = this.formatWorldTags(world.tags);
            if (tags.length) {
                emb.addFields({name: "Tags", value: tags.join(", ")});
            }

            emb.addFields(
                {name: "Players", value: String(world.publicOccupants || "0"), inline: true},
                {name: "Private", value: String(world.privateOccupants || "0"), inline: true},
                {name: "Popularity", value: "`" + ("#".repeat(world.popularity || 0) || "-") +  "`", inline: true}
            );
        }
        
        const body = [];

        if (mode === "normal") {
            body.push(world.description);
        }
        
        if (body.length) {
            emb.setDescription(body.join("\n\n") || null);
        }

        const members = [];
        if (!this.instancechan) {
            {
                const items = Object.keys(world.members);
                const requests = [];
                for (const userid of items) {
                    requests.push((!this.getPerson(userid).name) ? this.denv.idToDisplayName(userid) : undefined);
                }
                const values = await Promise.all(requests);
                for (const [index, userid] of items.entries()) {
                    let line;
                    const person = this.getPerson(userid);
                    if (mode === "text") {
                        line = (person.name || values[index]) + " (" + this.instanceIdFromLocation(person.latestlocation) + ")";
                    } else {
                        line = "[" + (person.name || values[index]) + "](" + this.getPersonMsgURL(userid) + ")"
                            + " ([" + this.instanceIdFromLocation(person.latestlocation) + "](" + this.linkFromLocation(person.latestlocation).replace(/\)/g, "\\)") + "))"
                            ;
                    }
                    members.push(line);
                }
            }
        }

        if (members.length) {
            //Pack members into embed fields whose contents are safely <MAX_FIELDLEN long
            let fieldcount = 0;
            let val = members.shift();
            while (members) {
                const line = members.shift();
                if (!line) { break; }
                const newval = val + "\n" + line;
                if (newval.length < MAX_FIELDLEN) {
                    val = newval;
                    continue;
                }
                emb.addFields({name: fieldcount ? "\u200b" : "In-world", value: val});
                fieldcount += 1;
                val = line;
            }
            if (val) { emb.addFields({name: fieldcount ? "\u200b" : "In-world", value: val}); }
        }

        emb.setTimestamp(moment.unix(world.retrieved).toDate());

        try {
            let pinnedmode = null;
            const pinfavorites = this.be("PinFavorites");
            if (pinfavorites) {
                pinnedmode = await pinfavorites.isWorldPinned(worldid);
            }
            if (message) {
                return await message.edit({embeds: [emb], components: [this.worldInviteButtons(pinnedmode)]});
            } else {
                return await this.worldchan.send({embeds: [emb], components: [this.worldInviteButtons(pinnedmode)]})
                    .then(newmessage => {
                        this.setWorldMsg(worldid, newmessage);
                        return newmessage;
                    });
            }
        } catch (e) {
            if (mode === "normal") {
                this.log("warn", "Failed to bake " + worldid + " in normal mode: " + JSON.stringify(e));
                return this.bakeWorld(worldid, now.unix(), "stark");
            }
            if (mode === "stark") {
                this.log("warn", "Failed to bake " + worldid + " in stark mode: " + JSON.stringify(e));
                return this.bakeWorld(worldid, now.unix(), "text");
            }
            this.log("warn", "Failed to bake " + worldid + " in text mode: " + JSON.stringify(e));
        };

    }


    async bakeInstance(worldid, instanceid) {
        const world = await this.getWorld(worldid);
        if (!world) { return; }

        const instance = world.instances[instanceid];
        if (!instance) { return; }

        let message = null, emb = null;
        if (instance.msg) {
            try {
                message = await this.instancechan.messages.fetch(instance.msg);
            } catch (e) { /* Intentionally ignored. */ }
        }

        if (message && message.embeds?.length) {
            emb = EmbedBuilder.from(message.embeds[0]);
        }

        if (!emb) {
            emb = new EmbedBuilder();
        }

        emb.setTitle(world.name.substring(0, 240) + "  (" + instanceid + ")");
        emb.setThumbnail(world.imageUrl);
        if (world.msg) {
            emb.setDescription("[Go to world](https://discord.com/channels/" + this.denv.server.id + "/" + this.worldchan.id + "/" + world.msg + ")");
        }
        
        let url = null;
        emb.data.fields = [];

        const members = [];
        {
            const items = Object.keys(instance.members);
            const requests = [];
            for (const userid of items) {
                requests.push((!this.getPerson(userid).name) ? this.denv.idToDisplayName(userid) : undefined);
            }
            const values = await Promise.all(requests);
            for (const [index, userid] of items.entries()) {
                const person = this.getPerson(userid);
                if (!url) { url = this.linkFromLocation(person.latestlocation); }
                const line = "[" + (person.name || values[index]) + "](" + this.getPersonMsgURL(userid) + ")";
                members.push(line);
            }
        }

        let invitebutton = [];
        if (url) {
            emb.setURL(url);
            invitebutton = [this.userInviteButton()];
        }

        if (members.length) {
            //Pack members into embed fields whose contents are safely <MAX_FIELDLEN long
            let fieldcount = 0;
            let val = members.shift();
            while (members) {
                const line = members.shift();
                if (!line) { break; }
                const newval = val + "\n" + line;
                if (newval.length < MAX_FIELDLEN) {
                    val = newval;
                    continue;
                }
                emb.addFields({name: fieldcount ? "\u200b" : "In-world", value: val});
                fieldcount += 1;
                val = line;
            }
            if (val) { emb.addFields({name: fieldcount ? "\u200b" : "In-world", value: val}); }
        }

        try {
            if (message) {
                if (members.length) {
                    return await message.edit({embeds: [emb], components: message.components});
                } else {
                    this.clearInstance(worldid, instanceid);
                    return null;
                }
            } else {
                return await this.instancechan.send({embeds: [emb], components: invitebutton})
                    .then(newmessage => {
                        this.setInstanceMsg(worldid, instanceid, newmessage);
                        return newmessage;
                    });
            }
        } catch (e) {
            this.log("warn", "Failed to bake " + worldid + ":" + instanceid + " : " + JSON.stringify(e));
        };

    }
    

    async setWorldLink(userid, worldname, worldmsg, instancemsg) {
        if (!userid || !worldname) { return false; }
        const person = this.getPerson(userid);
        if (!person) { return false; }
        let message;
        try {
            message = await this.statuschan.messages.fetch(person.msg);
        } catch (e) { /* Intentionally ignored. */ }
        if (!message) { return false; }
        let emb = null;
        if (message.embeds?.length) {
            emb = EmbedBuilder.from(message.embeds[0]);
        }
        if (!emb) { return false; }
        const field = this.embedFieldByName(emb, "Location");
        if (!field) { return false; }
        const oldvalue = field.value;
        if (instancemsg) {
            field.value = "[" + worldname + "](https://discord.com/channels/" + this.denv.server.id + "/" + this.instancechan.id + "/" + instancemsg.id + ")";
        } else if (worldmsg) {
            field.value = "[" + worldname + "](https://discord.com/channels/" + this.denv.server.id + "/" + this.worldchan.id + "/" + worldmsg.id + ")";
        } else {
            field.value = worldname;
        }
        if (oldvalue !== field.value) {
            message.edit({embeds: [emb]});
        }
        return true;
    }


    updateAffectedWorlds(affectedworlds, now) {
        if (!this.worldchan) { return; }
        now = now || moment().unix();
        for (const worldid in affectedworlds) {
            this.dqueue(function() {
                let before = this._worldsinprogress[worldid];
                if (!before) { before = Promise.resolve(); }
                this._worldsinprogress[worldid] = before.then(() => this.bakeWorld(worldid, now)
                        .then(worldmsg => {
                            if (!worldmsg || this.instancechan) { return; }
                            //Always update user links - world.members changed
                            const world = this.getCachedWorld(worldid);
                            for (const userid in world.members) {
                                this.dqueue(function() {
                                    this.setWorldLink(userid, world.name, worldmsg);
                                }.bind(this));
                            }
                        })
                        .catch((e) => {
                            this.log("warn", "Update affected worlds: " + JSON.stringify(e));
                        })
                        .finally(() => {
                            delete this._worldsinprogress[worldid];
                        })
                    );
            }.bind(this));
        }
    }    

    updateAffectedInstances(affectedinstances) {
        if (!this.instancechan) { return; }
        for (const worldid in affectedinstances) {
            for (const instanceid in affectedinstances[worldid]) {
                this.dqueue(function() {
                    this.bakeInstance(worldid, instanceid)
                        .then(instancemsg => {
                            if (!instancemsg) { return; }
                            const world = this.getCachedWorld(worldid);
                            const instance = world.instances[instanceid];
                            for (const userid in instance.members) {
                                this.dqueue(function() {
                                    this.setWorldLink(userid, world.name, null, instancemsg);
                                }.bind(this));
                            }
                        })
                        .catch((e) => {
                            this.log("warn", "Update affected instances: " + JSON.stringify(e));
                        });
                }.bind(this));
            }
        }
    }

    extractWorldFromMessage(message, verbose) {
        if (!message) { return null; }
        let emb = null;
        if (message.embeds?.length) {
            emb = message.embeds[0];
        }
        if (!emb || !emb.url) { return null; }
        const match = emb.url.match(/wrld_[0-9a-f-]+/);
        if (match) {
            if (verbose) {

                emb = EmbedBuilder.from(emb);
                
                let tags = [];
                const tagfield = this.embedFieldByName(emb, "Tags");
                if (tagfield) {
                    tags = tagfield.value.split(",").map(tag => tag.trim());
                }

                const plats = [];
                const platfield = this.embedFieldByName(emb, "Platforms");
                if (platfield) {
                    if (this.testPlatformFromEmojiField(platfield.value, "pcvr")) { plats.push("pcvr"); }
                    if (this.testPlatformFromEmojiField(platfield.value, "android")) { plats.push("android"); }
                }

                //Logic for finding "best" author
                let authorid = null;
                let authorfield = this.embedFieldByName(emb, "Added by");
                if (!authorfield) { authorfield = this.embedFieldByName(emb, "Pinned by"); }
                if (!authorfield) { authorfield = this.embedFieldByName(emb, "Shared by"); }
                if (authorfield) {
                    const msg = this.getCachedPersonMsgFromURL(authorfield.value);
                    if (msg) {
                        authorid = this.findPersonByMsg(msg.id);
                    } else {
                        const users = this.extractUsersFromText(authorfield.value);
                        if (users) { authorid = this.getUseridByVrc(users[0]); }
                    }
                }
                if (!authorid) {
                    if (!message.webhookId) {
                        authorid = message.author?.id;
                    }
                    if (!authorid) {
                        authorid = this.denv.server.members.me.id;
                    }
                }
                let authorname = authorid;
            const author = this.denv.server.members.cache.get(authorid);
                if (author) { authorname = author.displayName; }

                return {
                    worldid: match[0],
                    title: emb.data.title,
                    url: emb.data.url,
                    image: emb.data.image,
                    description: emb.data.description,
                    tags: tags,
                    platforms: plats,
                    sharedById: authorid,
                    sharedBy: authorname
                };
            } else {
                return match[0];
            }
        }
    }


    //Announcements

    announce(msg) {
        this.log(msg);
        const achan = this.announcechan;
        if (!achan || !msg) { return false; }
        this.denv.msg(achan.id, msg);
        return true;
    }

    async annOnline(userid) {
        this.log((await this.denv.idToDisplayName(userid)) + " is online.");
        if (!this.announcechan) { return false; }
        const now = moment().unix();

        if (this.annReconnect(userid, now)) { return true; }

        //QuickPeek, Online -> Online
        let idx;
        if (now - this._lt_quickpeek.ts <= this.param("anncollapsetrans")) {
            idx = this._lt_quickpeek.stack.indexOf(userid);
            if (idx > -1) { this._lt_quickpeek.stack.splice(idx, 1); }
        }

        this.dqueue(async function () {
            let prev;
            if (idx !== undefined) {
                prev = await this.annStateStack(null, this._lt_quickpeek, true);
            }
            this.annStateStack(userid, this._lt_online, prev, true);
        }.bind(this));
        return true;
    }

    async annOffline(userid) {
        this.log((await this.denv.idToDisplayName(userid)) + " is offline.");
        if (!this.announcechan) { return false; }
        const now = moment().unix();

        if (this.annQuickPeek(userid, now)) { return true; }

        //Reconnect, Offline -> Online
        let idx;
        if (now - this._lt_reconnect.ts <= this.param("anncollapsetrans")) {
            idx = this._lt_reconnect.stack.indexOf(userid);
            if (idx > -1) { this._lt_reconnect.stack.splice(idx, 1); }
        }

        this.dqueue(async function () {
            let prev;
            if (idx !== undefined) {
                prev = await this.annStateStack(null, this._lt_reconnect, true);
            }
            this.annStateStack(userid, this._lt_offline, prev);
        }.bind(this));
        return true;
    }

    annReconnect(userid, now) {
        now = now || moment().unix();

        //Offine, Online -> Reconnect
        const interv = now - this._lt_offline.ts;
        if (interv > this.param("anncollapsetrans")) { return false; }
        const idx = this._lt_offline.stack.indexOf(userid);
        if (idx < 0) { return false; }
        this._lt_offline.stack.splice(idx, 1);
        
        this.dqueue(async function () {
            const prev = await this.annStateStack(null, this._lt_offline, true);
            if (interv > this.param("annremovetransmin")) {
                this.annStateStack(userid, this._lt_reconnect, prev);
            } else if (prev && prev !== true) {
                prev.delete();
            }
        }.bind(this));

        return true;
    }

    annQuickPeek(userid, now) {
        now = now || moment().unix();

        //Online, Offline -> Quick peek
        const interv = now - this._lt_online.ts;
        if (interv > this.param("anncollapsetrans")) { return false; }
        const idx = this._lt_online.stack.indexOf(userid);
        if (idx < 0) { return false; }
        this._lt_online.stack.splice(idx, 1);

        this.dqueue(async function () {
            const prev = await this.annStateStack(null, this._lt_online, true);
            if (interv > this.param("annremovetransmin")) {
                this.annStateStack(userid, this._lt_quickpeek, prev);
            } else if (prev && prev !== true) {
                prev.delete();
            }
        }.bind(this));

        return true;
    }

    async annStateStack(userid, state, prevmessage, reemit) {
        this._annStateUpdates ??= new WeakMap();
        const previous = this._annStateUpdates.get(state) || Promise.resolve();
        const update = previous.catch(() => {}).then(() => this.updateAnnStateStack(userid, state, prevmessage, reemit));
        this._annStateUpdates.set(state, update);
        try {
            return await update;
        } finally {
            if (this._annStateUpdates.get(state) === update) { this._annStateUpdates.delete(state); }
        }
    }

    async updateAnnStateStack(userid, state, prevmessage, reemit) {
        //If userid is null, prevmessage can be true to retrieve stale message instead of deleting it (for reuse)
        //prevmessage will be used only instead of (re)emitting, otherwise it's deleted
        const now = moment().unix();

        //Create new stack (detach) if last stack is too old
        if (state.ts && now - state.ts > (this._lastAnnounceMessageId === state.msg ? this.param("anncollapseconsec") : this.param("anncollapse"))) {
            state.msg = null; state.ts = null; state.stack = [];
        }

        //Add or bump userid
        if (userid) {
            const idx = state.stack.indexOf(userid);
            if (idx > -1) { state.stack.splice(idx, 1); }
            state.stack.push(userid);
        }
        
        //Prepare list of users
        let txt = "";
        const prefix = state.prefix + ": ";
        let stack = state.stack;
        let extralen = 0;

        if (stack.length > this.param("annmaxstack")) {
            extralen = stack.length - this.param("annmaxstack");
            stack = stack.slice(0, this.param("annmaxstack"));
        }

        const stackDisplayNames = [];
        {
            const items = Array.from(stack);
            const requests = [];
            for (const stackuserid of items) {
                requests.push(this.denv.idToDisplayName(stackuserid));
            }
            const values = await Promise.all(requests);
            for (const value of values) {
                stackDisplayNames.push(value);
            }
        }

        txt += "**" + stackDisplayNames.join("**, **") + "**";
        if (extralen) {
            txt += "and **" + extralen + "** other" + (extralen !== 1 ? "s": "");
        }
        
        //Create, update or delete message.
        let ret;
        let messageid = state.msg;
        if (messageid) {
            let message;
            try {
                message = await this.announcechan.messages.fetch(messageid);
                if (!stack.length) {
                    if (prevmessage === true) {
                        ret = message;
                    } else {
                        message.delete();
                    }
                    messageid = null;
                } else if (reemit) {
                    message.delete();
                    messageid = null;
                } else {
                    message.edit(prefix + txt);
                }
            } catch (e) { /* Intentionally ignored. */ }
        }
        if (!messageid && stack.length) {
            let message;
            if (prevmessage && prevmessage.edit) {
                message = prevmessage;
                message.edit(prefix + txt);
            } else {
                message = await this.denv.msg(this.announcechan, prefix + txt);
            }
            messageid = message.id;
        } else if (prevmessage && prevmessage !== true) {
            prevmessage.delete();
        }

        Object.assign(state, {msg: messageid, ts: now});
        return ret;
    }


    async mapOnlinePeople(timezones) {
        const onlinemap = {};
        {
            const items = Object.keys(this._people);
            const requests = [];
            for (const userid of items) {
                requests.push((STATUS_ONLINE.includes(this._people[userid].lateststatus) && timezones && this.be("Time")) ? this.be("Time").getCurrentUtcOffsetByUserid(this.denv.name, userid) : undefined);
            }
            const values = await Promise.all(requests);
            for (const [index, userid] of items.entries()) {
                if (STATUS_ONLINE.includes(this._people[userid].lateststatus)) {
                    onlinemap[userid] = (timezones && this.be("Time") ? values[index] : true);
                }
            }
        }
        return onlinemap;
    }

    deliverDMAlert(userid, count, isTimezone) {
        this.dqueue(function() {
            this.denv.msg(userid, "**" + count + "** friends of mine are currently online" + (isTimezone ? " near your timezone." : ""));
        }.bind(this));
    }

    async deliverDMAlerts() {

        //Create map of online people

        const onlinemap = await this.mapOnlinePeople(true);
        const onlinecount = Object.keys(onlinemap).length;

        //Alert whoever

        const now = moment().unix();

        {
            const items = Object.keys(this._people);
            const requests = [];
            for (const userid of items) {
                requests.push((!onlinemap[userid] && this.getPerson(userid).alert && this.canAlert(userid, now) && (this.getPerson(userid).alert.tzrange ?? null) !== null) ? this.be("Time").getCurrentUtcOffsetByUserid(this.denv.name, userid) : undefined);
            }
            const values = await Promise.all(requests);
            for (const [index, userid] of items.entries()) {
                const person = this.getPerson(userid);
                if (onlinemap[userid] || !person.alert) { continue; }
                if (!this.canAlert(userid, now)) { continue; }
            
                //Simple alert (everyone)
                if (((person.alert.tzrange ?? null) === null) && onlinecount >= person.alert.people) {
                    this.deliverDMAlert(userid, onlinecount);
                    this.setAlerted(userid);
                    continue;
                }

                //Timezone-based
                if (((person.alert.tzrange ?? null) !== null)) {
                    const offset = values[index];
                    let restrictedcount = 0;
                    for (const userid in onlinemap) {
                        if (onlinemap[userid] && Math.abs(offset - onlinemap[userid]) <= person.alert.tzrange) {
                            restrictedcount += 1;
                        }
                    }
                    if (restrictedcount >= person.alert.people) {
                        this.deliverDMAlert(userid, restrictedcount, true);
                        this.setAlerted(userid);
                    }
                }
            }
        }

    }

    async resetDMAlerts() {

        //Create map of online people

        const onlinemap = await this.mapOnlinePeople(true);
        const onlinecount = Object.keys(onlinemap).length;

        //Reset alerts as soon as previous alert conditions are no longer met

        {
            const items = Object.keys(this._people);
            const requests = [];
            for (const userid of items) {
                requests.push((!onlinemap[userid] && this.getPerson(userid).alert && (this.getPerson(userid).alert.tzrange ?? null) !== null) ? this.be("Time").getCurrentUtcOffsetByUserid(this.denv.name, userid) : undefined);
            }
            const values = await Promise.all(requests);
            for (const [index, userid] of items.entries()) {
                const person = this.getPerson(userid);
                if (onlinemap[userid] || !person.alert) { continue; }

                if (((person.alert.tzrange ?? null) === null) && onlinecount < person.alert.people) {
                    this.resetAlerted(userid);
                    continue;
                }

                if (((person.alert.tzrange ?? null) !== null)) {
                    const offset = values[index];
                    let restrictedcount = 0;
                    for (const userid in onlinemap) {
                        if (onlinemap[userid] && Math.abs(offset - onlinemap[userid]) <= person.alert.tzrange) {
                            restrictedcount += 1;
                        }
                    }
                    if (restrictedcount < person.alert.people) {
                        this.resetAlerted(userid);
                    }
                }
            }
        }

    }


    //Groups

    async getMyGroupMemberships() {
        return this.vrcUserGroupMemberships(this._me.id);
    }

    async amInGroup(vrcgroupid) {
        return this.vrcIsUserGroupMember(this._me.id, vrcgroupid);
    }


    //High level api methods

    async vrcConfig() {
        return this.vrcget("config").then(data => { if (data) { this._vrcconfig = data; } });
    }

    async vrcTime() {
        return this.vrcget("time");
    }

    async vrcVisits() {
        return this.vrcget("visits");
    }

    async vrcMe() {
        return this.vrcget("auth/user").then(data => { if (data) { this._me = data; } });
    }

    async vrcUserSearch(query, n) {
        if (!n) { n = 1; }
        return this.vrcget("users/?n=" + n + "&search=" + encodeURIComponent(query));
    }

    async vrcUser(vrcuser) {
        if (!this.isValidUser(vrcuser)) { return null; }
        return this.vrcget("users/" + vrcuser);
    }

    async vrcFriendList(state) {
        let list = [];
        if (!state || state === "online") {
            const onlist = await this.vrcget("auth/user/friends/?offline=false");
            if (!onlist) { throw {error: "Failure to retrieve friend list."}; }
            list = list.concat(onlist);
        }
        if (!state || state === "offline") {
            const offlist = await this.vrcget("auth/user/friends/?offline=true");
            if (!offlist) { throw {error: "Failure to retrieve friend list."}; }
            list = list.concat(offlist);
        }
        return list;
    }

    async vrcFriendRequest(vrcuserid) {
        if (!this.isValidUser(vrcuserid)) { throw {error: "Invalid user ID."}; }
        this.log("Sending friend request to " + vrcuserid + ".");
        return this.vrcpost("user/" + vrcuserid + "/friendRequest");
    }

    async vrcUnfriend(vrcuserid) {
        if (!this.isValidUser(vrcuserid)) { throw {error: "Invalid user ID."}; }
        this.log("Unfriending " + vrcuserid + ".");
        return this.vrcpost("auth/user/friends/" + vrcuserid, undefined, "DELETE");
    }

    async vrcFriendStatus(vrcuserid) {
        if (!this.isValidUser(vrcuserid)) { throw {error: "Invalid user ID."}; }
        return this.vrcget("user/" + vrcuserid + "/friendStatus");
    }

    async vrcWorld(worldid, instanceid) {
        if (!this.isValidWorld(worldid)) { "Invalid world ID." };
        return this.vrcget("worlds/" + worldid + (instanceid ? "/" + instanceid : ""));
    }

    async vrcAvatar(avatarid) {
        if (!this.isValidAvatar(avatarid)) { throw {error: "Invalid avatar ID."}; }
        return this.vrcget("avatars/" + avatarid);
    }

    async vrcInvite(vrcuserid, worldid, instanceid) {
        if (!this.isValidUser(vrcuserid)) { throw {error: "Invalid user ID."}; }
        if (!this.isValidWorld(worldid)) { throw {error: "Invalid world ID."}; }
        const location = worldid + (instanceid ? ":" + instanceid : "");
        this.log("Sending invite to " + vrcuserid + " for " + location + ".");
        return this.vrcpost("invite/" + vrcuserid, {
            instanceId: location,
            messageSlot: 0
        });
    }

    async vrcCreateInstance(worldid, type, region, vrcownerid, options) {
        options = options || {};
        
        options.worldId = worldid;
        options.region = region;

        if (type === "private+") {
            type = "private";
            options.canRequestInvite = true;
        }
        options.type = type;

        if (type !== "public") {
            options.ownerId = vrcownerid;
        }

        return this.vrcpost("instances", options);
    }


    async vrcUserGroupMemberships(vrcuserid) {
        return this.vrcget("users/" + vrcuserid + "/groups");
    }

    async vrcGroupJoin(vrcgroupid) {
        return this.vrcpost("groups/" + vrcgroupid + "/join");
    }

    async vrcGroupLeave(vrcgroupid) {
        return this.vrcpost("groups/" + vrcgroupid + "/leave");
    }

    async vrcGroupInvite(vrcgroupid, vrcuserid) {
        return this.vrcpost("groups/" + vrcgroupid + "/invites", {
            userId: vrcuserid
        });
    }

    async vrcGroup(vrcgroupid, includeRoles) {
        return this.vrcget("groups/" + vrcgroupid + "?includeRoles=" + (includeRoles || false));
    }

    async vrcGroupMembers(vrcgroupid, n, offset, desc) {
        if (!n) { n = 20; }
        if (!offset) { offset = 0; }
        const sort = "joinedAt:" + (desc ? "desc" : "asc");
        return this.vrcget("groups/" + vrcgroupid + "/members?n=" + n + "&offset=" + offset + "&sort=" + sort);
    }

    async vrcGroupRoles(vrcgroupid) {
        return this.vrcget("groups/" + vrcgroupid + "/roles");
    }

    async vrcGroupPosts(vrcgroupid, n, offset, publiconly) {
        if (!n) { n = 5; }
        if (!offset) { offset = 0; }
        return this.vrcget("groups/" + vrcgroupid + "/posts?n=" + n + "&offset=" + offset + (publiconly ? "&publicOnly=true" : ""));
    }

    async vrcIsUserGroupMember(vrcgroupid, vrcuserid) {
        try {
            const groupMember = await this.vrcget("groups/" + vrcgroupid + "/members/" + vrcuserid);
            if (!groupMember) { return false; }
            if (groupMember?.error?.statusCode !== 403) { return true; }
            return false;
        } catch (e) {
            return null;
        }
    }


    async vrcInitialize() {
        await this.vrcMe();  //Login

        const buildWebsocket = () => new Promise((resolve, reject) => {

            const ws = new WebSocket(WEBSOCKET + "?authToken=" + this._auth, {headers: {"User-Agent": this.httpUserAgent}, localAddress: this.param("localAddress")});

            const reconnectWebsocket = () => {
                if (this._wstimeout) { clearInterval(this._wstimeout); }

                setTimeout(() => {
                    if ([ws.OPEN, ws.CLOSING].includes(this._ws.readyState)) {
                        this._ws.terminate();
                    }
                    buildWebsocket();
                }, 1000 * RECONNECT_DELAYS[Math.min(this._wsreconnect, RECONNECT_DELAYS.length - 1)]);

                this._wsreconnect += 1;

            }
            
            const connectionError = (err) => {
                this.log("warn", "Websocket error (" + this._wsreconnect + "): " + JSON.stringify(err));
                if (this._wsfail) {
                    if (this._wstimeout) { clearInterval(this._wstimeout); }
                    reject(err);
                } else {
                    reconnectWebsocket();
                }
            };

            const resetPing = () => this._wsping = [0, moment().unix()];

            ws.on('ping', (data) => { resetPing(); ws.pong(data); });
            
            ws.on('pong', (data) => { resetPing(); });

            ws.on('error', connectionError);

            ws.on('open', () => {
                this._ws = ws;
                this.log("Established connection to the websocket.");
                this._wsreconnect = 0;
                resolve();
                //ws.removeListener('error', connectionError);

                resetPing();
                this._wstimeout = setInterval(() => {
                    if (moment().unix() - this._wsping[1] < 30) { return; }
                    if (this._wsping[0] > 2) {
                        
                        this.log("warn", "Recreating websocket (ping timeout).")
                        this._ws.close();
    
                        reconnectWebsocket();

                    } else {
                        this._ws.ping(this._wsping[0]);
                        this._wsping[0] += 1;
                    }
                }, 30000);

            });

            ws.on('message', (data) => {
                resetPing();
                const message = JSON.parse(data);
                try {
                    const content = JSON.parse(message.content);
                    if (["friend-active", "friend-online", "friend-offline"].includes(message.type)) {
                        this.emit("friendStateChange", {userdata: Object.assign({state: message.type.split("-")[1], id: message.userId || content.user?.id}, content.user)});
                    }
                    this.emit(message.type.split("-").map((elm, i) => i > 0 ? elm[0].toUpperCase() + elm.substring(1) : elm).join(""), {content});
                } catch (e) {
                    this.log("warn", "Could not parse websocket message " + message.type + ": " + message.content + " (" + JSON.stringify(e) + ")");
                }
            });

        });

        return buildWebsocket();
    }

    vrcEmailOtpVerify(code) {
        this.log("OTP verification with code " + code);
        return this.vrcpost("auth/twofactorauth/emailotp/verify", {
            code: code
        });
    }


    //Low level api methods

    setCookies(result) {
        if (result.cookies) {
            for (const cookie of result.cookies) {
                const parts = cookie.split(";")[0].split("=");
                if (parts[0] === "auth") {
                    this.log("Setting authentication cookie.");
                    this._auth = parts[1];
                }
                if (parts[0] === "twoFactorAuth") {
                    this.log("Setting two factor authentication cookie.");
                    this._twofa = parts[1];
                    this.setTwoFactorAuth(this._twofa, moment().unix() + TWOFA_DURATION);
                }
            }
        }
        return result.body;
    }

    handleVrcApiError(e, path) {
        if (!e.statusCode) {
            if (e.error && e.error.code === "ENOTFOUND") {
                this.log("warn", "DNS lookup failure: " + e.error.hostname);
            } else if (e.error && e.error.code === "ETIMEDOUT") {
                this.log("warn", "Timeout connecting to the VRChat API at " + path);
            } else {
                //Unexpected error
                this.log("error", JSON.stringify(e));
                throw e;
            }
        } else {
            if (GATEWAY_ERRORS.indexOf(e.statusCode) > -1) {
                this.log("warn", "Oh no, gateway errors (" + e.statusCode + ")...");
            } else if (e.statusCode !== 401) {
                this.log("error", "API rejection at " + path + ": " + JSON.stringify(e));
                throw e;
            }
        }
    }

    async rateDelay(promise) {
        const result = await promise;
        return new Promise((resolve, reject) => {
            setTimeout(function() { 
                resolve(result);
             }.bind(this), RATE_DELAY);
        });
    }

    async vrcget(path) {
        if (!path) { return null; }
        const options = {headers: {
            Cookie: [],
            "User-Agent": this.httpUserAgent
        }, returnFull: true, localAddress: this.param("localAddress")};

        if (this._twofa) { options.headers.Cookie.push("twoFactorAuth=" + this._twofa) }
        if (this._auth) { options.headers.Cookie.push("auth=" + this._auth); }
        else { options.auth = this.param("username") + ':' + this.param("password"); }

        //this.log("vrcget: " + path + " (" + JSON.stringify(options) + ")");

        let result;
        try {
            result = await this.jsonget(ENDPOINT + path, options)
        } catch (e) {
            this.handleVrcApiError(e, path);
            return null;
        }

        return this.vrcrequestchecks(result, () => this.vrcget(path));
    }

    async vrcpost(path, fields, method) {
        if (!path) { return null; }
        const options = {headers: {
            Cookie: [],
            "User-Agent": this.httpUserAgent
        }, returnFull: true, localAddress: this.param("localAddress")};
        if (method) { options.method = method; }

        if (this._twofa) { options.headers.Cookie.push("twoFactorAuth=" + this._twofa) }
        if (this._auth) { options.headers.Cookie.push("auth=" + this._auth); }
        else { options.auth = this.param("username") + ':' + this.param("password"); }

        //this.log("vrcpost: " + path + " (" + JSON.stringify(options) + ")");

        let result;
        try {
            result = await this.jsonpost(ENDPOINT + path, fields, options);
        } catch (e) {
            this.handleVrcApiError(e, path);
            return null;
        }
        
        return this.vrcrequestchecks(result, () => this.vrcpost(path, fields, method));
    }

    async vrcrequestchecks(result, redo) {

        if (result.statusCode === 401 && this._auth) {
            //Expired session
            this._auth = null;
            return redo();
        }

        if (result.body.requiresTwoFactorAuth && result.body.requiresTwoFactorAuth.find(method => method === "emailOtp")) {
            //Wait for OTP E-mail
            this.setCookies(result);
            this.log("Awaiting OTP E-mail.");

            if (!this._otpPromise) {
                
                this._otpPromise = new Promise((resolve, reject) => {
                    this._mailReaders.push({
                        subjectFilter: MAIL_OTP,
                        callback: (headers) => {
                            if (!headers.from.match(MAIL_FROM)) { return; }
                            const extract = headers.subject.match(MAIL_OTP);
                            resolve(this.vrcEmailOtpVerify(extract[1])
                                .then(() => {
                                    this.log("OTP Verification successful.");
                                    this._otpPromise = null;
                                })
                                .then(() => redo()));
                        },
                        expires: moment().unix() + this.param("otpTimeout"),
                        expiredCallback: () => {
                            this.log("error", "Timeout before receiving OTP e-mail.");
                            reject("Timeout before receiving OTP e-mail.")
                        }
                    });
                });

                return this._otpPromise;
            } else {

                return this._otpPromise.then(() => redo());
            }
        }
        
        return this.setCookies(result);
    }


    //Helpers

    dqueue(func) {
        this._dqueue.push(func);
        /*
        let f = __function, l = __line;
        this._dqueue.push(() => {
            console.log(moment().format("HH:mm:ss"), "->", f, l);
            func();
        });
        */
    }

    testEnv(env) {
        return env.name === this.denv.name;
    }

    isValidUser(vrcuserid) {
        return vrcuserid && vrcuserid.match(/^usr_[0-9a-f-]+$/);
    }

    isValidWorld(worldid) {
        return worldid && worldid.match(/^wrld_[0-9a-f-]+$/);
    }

    isValidAvatar(avatarid) {
        return avatarid && avatarid.match(/^avtr_[0-9a-f-]+$/);
    }

    isStatusOnline(status) {
        return STATUS_ONLINE.includes(status);
    }

    worldFromLocation(location) {
        if (!location) { return null; }
        const parts = location.split(":");
        if (!this.isValidWorld(parts[0])) { return null; }
        return parts[0];
    }

    linkFromLocation(location) {
        if (!location) { return ""; }
        const parts = location.split(":");
        let link = "https://vrchat.com/home/launch?worldId=" + parts[0];
        if (parts[1]) { link += "&instanceId=" + parts[1]; }
        return link;
    }

    joinFromLocation(location) {
        if (!location) { return ""; }
        return "https://www.myshelter.net/vrc/" + location;
    }

    instanceIdFromLocation(location) {
        if (!location) { return ""; }
        const parts = location.split(":");
        if (!parts[1]) { return ""; }
        const instparts = parts[1].split("~");
        if (!instparts[0].match(/^[0-9]+$/)) { return ""; }
        return instparts[0];
    }

    instanceFromLocation(location) {
        if (!location) { return ""; }
        const parts = location.split(":");
        if (!parts[1]) { return ""; }
        return parts[1];
    }

    locationFromWorldAndInstance(worldid, instanceid) {
        let loc = worldid;
        if (instanceid) { loc += ":" + instanceid; }
        return loc;
    }

    isValidLocation(location) {
        if (!location) { return false; }
        const parts = location.split(":");
        if (!this.isValidWorld(parts[0])) { return false; }
        if (parts[1]) {
            const instparts = parts[1].split("~");
            if (!instparts[0].match(/^[0-9]+$/)) { return false; }
        }
        return true;
    }

    processBooleanArg(arg) {
        if (!arg) { return undefined; }
        if (arg.match(/(on|y|yes|enable|true|1)/i)) { return true; }
        if (arg.match(/(off|n|no|disable|false|0)/i)) { return false; }
    }

    trustLevelColor(tags) {
        if (!tags) { return [0, 0, 0]; }
        if (tags.includes("system_trust_veteran")) { return [129, 67, 230]; }
        if (tags.includes("system_trust_trusted")) { return [255, 123, 66]; }
        if (tags.includes("system_trust_known")) { return [43, 207, 92]; }
        if (tags.includes("system_trust_basic")) { return [23, 120, 255]; }
        return [204, 204, 204];
    }

    highestTrustLevel(tags) {
        for (const trust of TRUST_PRECEDENCE) {
            if (tags.includes(trust)) { return trust; }
        }
        return null;
    }

    trustLevelIcon(trust) {
        if (trust === "system_trust_veteran") { return "🟪"; }
        if (trust === "system_trust_trusted") { return "🟧"; }
        if (trust === "system_trust_known") { return "🟩"; }
        if (trust === "system_trust_basic") { return "🟦"; }
        return "⬜";
    }

    trustLevelLabel(trust) {
        if (trust === "system_trust_veteran") { return "Trusted User"; }
        if (trust === "system_trust_trusted") { return "Known User"; }
        if (trust === "system_trust_known") { return "User"; }
        if (trust === "system_trust_basic") { return "New User"; }
        return "Visitor";
    }

    tagLabels(tags) {
        const labels = [];
        if (tags.includes("admin_moderator")) { labels.push("🛡️ VRChat moderator"); }
        if (tags.includes("system_probable_troll")) { labels.push("🚩 Suspected troll"); }
        if (tags.includes("system_troll")) { labels.push("👹 Troll"); }
        if (tags.includes("system_supporter")) { labels.push("➕ VRChat plus"); }
        if (tags.includes("system_early_adopter")) { labels.push("🐈 Early supporter"); }
        return labels;
    }
    
    async idealServerRegion(userid) {
        let utcOffset = null;
        if (this.be("Time") && userid) {
            utcOffset = await this.be("Time").getCurrentUtcOffsetByUserid(this.denv.name, userid);
        }
        if (((utcOffset ?? null) !== null) && utcOffset <= -300) { return "us"; }
        else if (((utcOffset ?? null) !== null) && utcOffset > 0 && utcOffset < 300) { return "eu"; }
        else if (((utcOffset ?? null) !== null) && utcOffset >= 300) { return "jp"; }
        return "use";
    }

    async flags(tags, userid) {
        const flags = [];
        let utcOffset = null;
        if (this.be("Time") && userid) {
            utcOffset = await this.be("Time").getCurrentUtcOffsetByUserid(this.denv.name, userid);
        }
        if (tags.includes("language_eng")) {
            if (((utcOffset ?? null) !== null) && utcOffset <= -240) { flags.push("🇺🇸"); }
            else if (((utcOffset ?? null) !== null) && utcOffset >= 480 && utcOffset <= 660) { flags.push("🇦🇺"); }
            else if (((utcOffset ?? null) !== null) && utcOffset >= 720) { flags.push("🇳🇿"); }
            else { flags.push("🇬🇧"); }
        }
        if (tags.includes("language_kor")) { flags.push("🇰🇷"); }
        if (tags.includes("language_rus")) { flags.push("🇷🇺"); }
        if (tags.includes("language_spa")) { flags.push("🇪🇸"); }
        if (tags.includes("language_por")) {
            if (((utcOffset ?? null) !== null) && utcOffset >= -300 && utcOffset <= -120) { flags.push("🇧🇷"); }
            else { flags.push("🇵🇹"); }
        }
        if (tags.includes("language_zho")) { flags.push("🇨🇳"); }
        if (tags.includes("language_deu")) { flags.push("🇩🇪"); }
        if (tags.includes("language_jpn")) { flags.push("🇯🇵"); }
        if (tags.includes("language_fra")) { flags.push("🇫🇷"); }
        if (tags.includes("language_swe")) { flags.push("🇸🇪"); }
        if (tags.includes("language_nld")) { flags.push("🇳🇱"); }
        if (tags.includes("language_pol")) { flags.push("🇵🇱"); }
        if (tags.includes("language_dan")) { flags.push("🇩🇰"); }
        if (tags.includes("language_nor")) { flags.push("🇳🇴"); }
        if (tags.includes("language_ita")) { flags.push("🇮🇹"); }
        if (tags.includes("language_tha")) { flags.push("🇹🇭"); }
        if (tags.includes("language_fin")) { flags.push("🇫🇮"); }
        if (tags.includes("language_hun")) { flags.push("🇭🇺"); }
        if (tags.includes("language_ces")) { flags.push("🇨🇿"); }
        if (tags.includes("language_tur")) { flags.push("🇹🇷"); }
        if (tags.includes("language_ara")) {
            if (((utcOffset ?? null) !== null) && utcOffset === 180) { flags.push("🇸🇦"); }
            else if (((utcOffset ?? null) !== null) && utcOffset === 120) { flags.push("🇪🇬"); }
            else { flags.push("🇦🇪"); }
        }
        if (tags.includes("language_ron")) { flags.push("🇷🇴"); }
        if (tags.includes("language_vie")) { flags.push("🇻🇳"); }
        return flags;
    }

    statusLabel(status) {
        let icon = "";
        if (status === "active") { icon = "🟢"; }
        if (status === "join me") { icon = "🔵"; }
        if (status === "ask me") { icon ="🟠"; }
        if (status === "busy") { icon = "🔴"; }
        if (status === "website") { icon = "🟣"; }  //Nonstandard, displays as "Active" on the website with a random status color
        if (status === "offline") { icon = "⚪"; }
        if (icon) { icon += " "; }

        let label = status;
        if (label === "active") { label = "in-world"; }
        label = label[0].toUpperCase() + label.slice(1);

        return icon + label;
    }

    worldInviteButtons(pinnedmode) {
        const row = new ActionRowBuilder();
        if (pinnedmode === true || pinnedmode === false) {
            row.addComponents(
                new ButtonBuilder()
                    .setCustomId("pin")
                    .setStyle(ButtonStyle.Primary)
                    .setEmoji(this.param("pinnedemoji"))
                    .setLabel(pinnedmode ? "Pinned" : "Pin")
                    .setDisabled(pinnedmode)
            );
        }
        row.addComponents(
            new ButtonBuilder()
                .setCustomId("inviteany")
                .setStyle(ButtonStyle.Primary)
                .setEmoji(this.param("anyemoji"))
                .setLabel("Invite to random"),
            new ButtonBuilder()
                .setCustomId("invitepublic")
                .setStyle(ButtonStyle.Secondary)
                .setEmoji(this.param("publicemoji"))
                .setLabel("Public new"),
            new ButtonBuilder()
                .setCustomId("invitefriendsplus")
                .setStyle(ButtonStyle.Secondary)
                .setEmoji(this.param("friendsplusemoji"))
                .setLabel("Friends+ new"),
            new ButtonBuilder()
                .setCustomId("invitefriends")
                .setStyle(ButtonStyle.Secondary)
                .setEmoji(this.param("friendsemoji"))
                .setLabel("Friends-only new")
        );
        return row;
    }

    registerInviteSource(channelid) {
        if (!channelid) { return false; }
        this._inviteSources[channelid] = true;
        return true;
    }

    userInviteButton() {
        return new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId("join")
                .setStyle(ButtonStyle.Primary)
                .setEmoji(this.param("inviteemoji"))
                .setLabel("Join")
        );
    }

    placeholderLocation(location, sneak, defaultcontents) {
        if (location === "offline") { return "-"; }
        if (sneak) { return "Being sneaky"; }
        if (location === "private") { return "In private world"; }
        return defaultcontents || "Processing...";
    }

    randomEntry(map, filter) {
        let keys = Object.keys(map);
        if (filter) { keys = keys.filter(filter); }
        if (!keys.length) { return null; }
        const key = keys[crypto.randomInt(keys.length)];
        return Object.assign({key: key}, map[key]);
    }

    formatWorldTags(tags) {
        tags = tags || [];
        return tags.filter(tag => tag.match(/^author_tag/)).map(tag => tag.replace(/author_tag_/, "").replace(/_/g, ""));
    }

    embedFieldByName(emb, name) {  //For EmbedBuilders
        if (!emb || !emb.data.fields || !name) { return null; }
        for (const field of emb.data.fields) {
            if (field.name.toLowerCase() === name.toLowerCase()) {
                return field;
            }
        }
        return null;
    }

    matchAgainstFilters(thing, filterstr, tests) {
        //tests = [(thing, filter) => true|false, ...]
        if (!thing || !filterstr || !tests || !tests.length) { return false; }
        const orfilters = filterstr.toLowerCase().split("|").map(filter => filter.trim());
        for (const orfilter of orfilters) {
            let ofresult = true;
            const andfilters = orfilter.split("&").map(filter => filter.trim());
            for (const andfilter of andfilters) {
                let afresult = false;
                for (const test of tests) {
                    if (test(thing, andfilter)) { afresult = true; break; }  //one valid test validates filter
                }
                if (!afresult) { ofresult = false; break; }  //one failed filter invalidates and section
            }
            if (ofresult) { return true; }  //one successful and section validates or section
        }
        return false;
    }

    extractUsersFromText(txt) {
        if (!txt) { return []; }
        return txt.match(/usr_[0-9a-f-]+/g) || [];
    }

}
