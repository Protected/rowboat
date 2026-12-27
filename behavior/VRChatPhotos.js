import moment from 'moment';
import { EmbedBuilder } from 'discord.js';
import pngextract from 'png-chunks-extract';
import fs from 'node:fs';
import { randomInt } from 'node:crypto';

import Behavior from '../src/Behavior.js';

const PERM_ADMIN = 'administrator';

const MAX_FIELDLEN = 1024;

const ZWSP = "​";  //Zero-width space (\u200b)

export default class VRChatPhotos extends Behavior {

    get description() { return "Manages a channel for sharing VRChat photos and screenshots"; }

    get params() { return [
        {n: "photochan", d: "ID of text channel for photos"},
        {n: "listname", d: "Album name override (unique between this module and VRChatFavorites)"},
        {n: "deleteemoji", d: "Emoji for deleting things"},
        {n: "backuppath", d: "Subdirectory for backups"},
        {n: "usewebhook", d: "Use a webhook to re-emit photos"},
        {n: "embedwithoutmeta", d: "Whether to re-emit photos without metadata"},

        /* Contest */
        {n: "contestchan", d: "ID of text channel for contest candidates"},
        {n: "nominationrole", d: "Role required for nominating"},
        {n: "candidatemin", d: "Minimum timestamp for eligible candidates"},
        {n: "candidatemax", d: "Maximum timestamp for eligible candidates"},
        {n: "maxnominations", d: "Maximum candidates per member"},
        {n: "nominationemoji", d: "Reaction emoji used for nominating"},
        {n: "contestemojis", d: "List of emojis allowed to 'stick' in the contest channel (for votes)"},
        {n: "candidatedelete", d: "Whether candidates can be deleted using a reaction"}
    ]; }

    get defaults() { return {
        listname: null,
        deleteemoji: "❌",
        backuppath: null,
        usewebhook: true,
        embedwithoutmeta: false,
        contestchan: null,
        nominationrole: null,
        candidatemin: null,
        candidatemax: null,
        maxnominations: 3,
        nominationemoji: "⭐",
        contestemojis: [],
        candidatedelete: true
    }; }

    get requiredEnvironments() { return {
        Discord: 'Discord'
    }; }

    get requiredBehaviors() { return {
        Users: "Users",
        Commands: "Commands",
        VRChat: "VRChat"
    }; }

    get isMultiInstanceable() { return true; }

    get denv() {
        return this.env("Discord");
    }

    get vrchat() {
        return this.be("VRChat");
    }

    get photochan() {
        return this.denv.server.channels.cache.get(this.param("photochan"));
    }

    get contestchan() {
        return this.denv.server.channels.cache.get(this.param("contestchan"));
    }

    constructor(name) {
        super('VRChatPhotos', name);
     
        this._listName = name;

        this._index = {};  //{ID: MESSAGE, ...}

        this._contestindex = {};  //{MESSAGEID: {contestant: USERID, msg: MESSAGE, original: ORIGMESSAGEID}, ...}
        this._contestants = {};  //{USERID: [MESSAGEID, ...]}
        this._contestoriginals = {};  //{ORIGMESSAGEID: MESSAGEID, ...}
    }
    
    
    initialize(opt) {
        if (!super.initialize(opt)) { return false; }

        if (this.param("listname")) { this._listName = this.param("listname"); }
        
        //# Register Discord callbacks

        const messageReactionAddHandler = async (messageReaction, user) => {
            if (user.id === this.denv.server.members.me.id) { return; }

            if (this.photochan && messageReaction.message.channelId === this.photochan.id) {

                if (messageReaction.message.partial) { await messageReaction.message.fetch(); }

                //Delete photos
                if (messageReaction.emoji.name === this.param("deleteemoji")) {
                    const owners = Object.values(await this.extractOwnersFromPicture(messageReaction.message));
                    if (owners && owners.find(owner => owner === user.id)) {
                        messageReaction.message.delete();
                    } else {
                        messageReaction.users.remove(user.id);
                    }
                }

                //Create contest candidate
                if (this.contestchan && messageReaction.emoji.name === this.param("nominationemoji") && this.messageHasPhotos(messageReaction.message)) {
                    if (this._contestants[user.id] && this._contestants[user.id].length >= this.param("maxnominations")) {
                        this.denv.msg(user.id, "You have reached the maximum amount of nominations. Delete an existing candidate first.");
                    } else {
                        const member = await this.denv.server.members.fetch(user);
                        if (!this.param("nominationrole") || member.roles.cache.get(this.param("nominationrole"))) {
                            const ct = messageReaction.message.createdTimestamp / 1000;
                            const et = messageReaction.message.editedTimestamp ? messageReaction.message.editedTimestamp / 1000 : ct;
                            if (this.param("candidatemin") && (ct < this.param("candidatemin") || et < this.param("candidatemin"))
                                    || this.param("candidatemax") && (ct > this.param("candidatemax") || et > this.param("candidatemax"))) {
                                this.denv.msg(user.id, "That photo was shared or edited outside the contest period.");
                            } else if (this._contestoriginals[messageReaction.message.id]) {
                                this.denv.msg(user.id, "That photo is already nominated!");
                            } else {
                                const owners = await this.extractOwnersFromPicture(messageReaction.message);
                                const fields = this.getPhotoMessageFields(messageReaction.message);
                                const candidate = await this.bakeCandidate(member, owners, fields, this.getPhotoMsgURL(messageReaction.message.id));
                                if (candidate) {
                                    this._contestindex[candidate.id] = {contestant: user.id, msg: candidate, original: messageReaction.message.id};
                                    if (!this._contestants[user.id]) { this._contestants[user.id] = []; }
                                    this._contestants[user.id].push(candidate.id);
                                    this._contestoriginals[messageReaction.message.id] = candidate.id;
                                }
                            }
                        }
                    }
                    messageReaction.users.remove(user.id);
                }

            }
            
            if (this.contestchan && messageReaction.message.channelId === this.contestchan.id) {

                if (messageReaction.message.partial) { await messageReaction.message.fetch(); }

                //Delete contest candidate
                if (messageReaction.emoji.name === this.param("deleteemoji") && this.param("candidatedelete")) {
                    const contestant = await this.extractContestantFromPicture(messageReaction.message);
                    if (contestant === user.id) {
                        const message = messageReaction.message;
                        message.delete()
                            .then(() => {
                                const contestant = this._contestindex[message.id].contestant;
                                this._contestants[contestant] = this._contestants[contestant].filter(entry => entry !== message.id);
                                if (this._contestoriginals[this._contestindex[message.id].original]) { delete this._contestoriginals[this._contestindex[message.id].original]; }
                                delete this._contestindex[message.id];
                            });
                        return;
                    }
                }

                if (!this.param("contestemojis").find(ce => ce === messageReaction.emoji.name)) {
                    messageReaction.users.remove(user.id);
                }
            }

        };


        const messageHandler = (env, type, message, authorid, channelid, messageObject) => {
            if (type !== "regular") { return; }
            if (channelid !== this.photochan?.id) { return; }
                
            //Sharing to photochan

            if (this.messageHasAttachmentPhotos(messageObject)) {
                this.reemitMessage(messageObject);

                return true;
            }

        };


        const messageUpdateHandler = (oldMessage, message) => {
            if (oldMessage.partial || message.partial) { return; }
            if (!this.messageHasPhotos(oldMessage) && this.messageHasPhotos(message)) {
                this._index[message.id] = message;
            }
            if (this.messageHasPhotos(oldMessage) && !this.messageHasPhotos(message)) {
                delete this._index[message.id];
            }
        };

        const messageDeleteHandler = (message) => {

            if (this._index[message.id]) {
                delete this._index[message.id];
                return;
            }

            if (this._contestindex[message.id]) {
                const contestant = this._contestindex[message.id].contestant;
                this._contestants[contestant] = this._contestants[contestant].filter(entry => entry !== message.id);
                if (this._contestoriginals[this._contestindex[message.id].original]) { delete this._contestoriginals[this._contestindex[message.id].original]; }
                delete this._contestindex[message.id];
                return;
            }

            if (this._contestoriginals[message.id]) {
                delete this._contestoriginals[message.id];
                return;
            }

        };

        
        this.denv.on("connected", async () => {

            //Prefetch and index channel contents

            this._index = {};
            
            this.denv.scanEveryMessage(this.photochan, (message) => {
                if (this.messageHasPhotos(message)) {
                    this._index[message.id] = message;
                }
            });

            //Prefetch and index contest channel contents
            
            if (this.contestchan) {

                this._contestindex = {};
                this._contestants = {};
                this._contestoriginals = {};

                this.denv.scanEveryMessage(this.contestchan, async (message) => {
                    if (this.messageHasPhotos(message)) {
                        const contestant = await this.extractContestantFromPicture(message);
                        if (contestant) {
                            const original = this.extractOriginalFromCandidatePicture(message);
                            this._contestindex[message.id] = {contestant: contestant, msg: message, original: original};
                            if (!this._contestants[contestant]) { this._contestants[contestant] = []; }
                            this._contestants[contestant].push(message.id);
                            if (original) { this._contestoriginals[original] = message.id; }
                        }
                    }
                });

            }

            this.denv.client.on("messageReactionAdd", messageReactionAddHandler);
            this.denv.on("message", messageHandler);
            this.denv.client.on("messageUpdate", messageUpdateHandler);
            this.denv.client.on("messageDelete", messageDeleteHandler);
        });


        //# Register commands

        this.be('Commands').registerRootExtension(this, 'VRChat', 'vrcfix');

        this.be('Commands').registerCommand(this, 'vrcfix ' + this._listName + ' process', {
            description: "Process an unprocessed photo message as if it had just been sent.",
            args: ["messageid"],
            permissions: [PERM_ADMIN]
        }, async ({args, reply, ok}) => {

            const message = await this.photochan.messages.fetch(args.messageid);
            if (!message) {
                reply("Message not found.");
                return true;
            }

            await this.reemitMessage(message);
            ok();

            return true;
        });

        this.be('Commands').registerCommand(this, 'vrcfix ' + this._listName + ' recandidate', {
            description: "Re-bakes a contest candidate message (edits the original).",
            args: ["messageid"],
            permissions: [PERM_ADMIN]
        }, async ({args, reply, ok}) => {

            if (!this.contestchan) {
                reply("There is no contest channel.");
                return true;
            }

            const message = await this.contestchan.messages.fetch(args.messageid);
            if (!message) {
                reply("Candidate message not found.");
                return true;
            }

            const photomessage = await this.getPhotoMsgFromURL(message.content);
            if (!photomessage) {
                reply("Original message not found in candidate.");
                return true;
            }

            const owners = await this.extractOwnersFromPicture(photomessage);
            const fields = this.getPhotoMessageFields(photomessage);
            await this.bakeCandidate(null, owners, fields, this.getPhotoMsgURL(photomessage.id), message);

            ok();

            return true;
        });



        this.be('Commands').registerRootExtension(this, 'VRChat', 'vrcany');

        this.be('Commands').registerCommand(this, 'vrcany ' + this._listName, {
            description: "Obtain a random photo from the " + this._listName + " album.",
            details: [
                "The filter is applied against the full usernames of the participants in the photo (if known)."
            ],
            args: [{name: "filter", limit: false}],
            minArgs: 0
        }, async ({env, userid, channelid, args, reply}) => {

            if (!this.photochan) { return true; }

            let filter = undefined;
            if (args.filter.length) {
                filter = messages => messageid => {
                    const data = this.getPhotoMessageFields(messages[messageid]);
                    return this.matchAgainstFilters(data, args.filter, [
                        (data, filter) => data.sharedBy.toLowerCase() === filter,
                        (data, filter) => data.author?.toLowerCase() === filter,
                        (data, filter) => data.with && data.with.find(participant => participant.toLowerCase() === filter)
                    ]);
                };
            }

            const message = this.randomPhoto(filter);
            if (!message) {
                reply("There are no photos" + (args.filter.length ? " matching your search" : "") + "!");
                return true;
            }

            const data = this.getPhotoMessageFields(message);
            if (!data) { return true; }

            let channel;
            if (userid === channelid) {
                channel = await env.client.realClient.users.fetch(userid).then(user => user.createDM());
            } else {
                channel = env.server.channels.cache.get(channelid);
            }

            const pickembed = new EmbedBuilder();
            pickembed.setImage(data.image);

            env.msg(channel, this.getPhotoMsgURL(message.id), pickembed);

            return true;
        });


        this.be('Commands').registerRootExtension(this, 'VRChat', 'vrcsave');

        this.be('Commands').registerCommand(this, 'vrcsave ' + this._listName, {
            description: "Back up the photos from the " + this._listName + " album.",
            permissions: [PERM_ADMIN],
            type: ["private"]
        }, async ({reply}) => {

            if (!this.photochan) { return true; }

            if (!this.param("backuppath")) {
                reply("There is no backup path.");
                return true;
            }

            let counter = 0;
            let queue = [];

            for (const id in this._index) {
                const message = this._index[id];
                queue.push(message);
            }

            let existing = await fs.promises.readdir(this.param("backuppath"));
            existing = existing.map(filename => {
                const extrid = filename.match(/([0-9]+)(\.[^.]+)?$/);
                if (extrid) { return extrid[1]; }
            });

            queue = queue.filter(queued => !existing.find(test => test === queued.id));

            const inProgress = {};
            const downloadTimer = setInterval(async function() {
                if (Object.keys(inProgress).length >= 2) {  //maximum simultaneous
                    return;
                }

                const message = queue.pop();
                if (!message) {
                    clearInterval(downloadTimer);
                    reply("Done!");
                    return;
                }

                inProgress[message.id] = true;
                const newdownload = await this.downloadMessagePhoto(message, this.param("backuppath"), () => {
                    delete inProgress[message.id];
                    counter += 1;
                    if (!(counter % 50)) {
                        reply("Downloaded: " + counter);
                    }
                }, (e) => {
                    delete inProgress[message.id];
                    this.log("Failed " + message.id + ": " + e);
                });

                // Completion callbacks release the reserved slot.
                if (!newdownload) {
                    delete inProgress[message.id];
                    return;
                }

            }.bind(this), 2000);

            reply("Starting downloads, please wait...");

            return true;
        });


        this.be('Commands').registerRootExtension(this, 'VRChat', 'vrcount');

        this.be('Commands').registerCommand(this, 'vrcount ' + this._listName, {
            description: "Returns the current amount of photos in the " + this._listName + " album."
        }, ({env, userid, reply}) => {

            const count = Object.keys(this._index).length;
            if (count) {
                reply(env.idToDisplayName(userid) + ": " + count);
            } else{
                reply(env.idToDisplayName(userid) + ": There are no photos in this album yet.");
            }

            return true;
        });

        if (this.param("contestchan")) {

            this.be('Commands').registerCommand(this, 'vrcount ' + this._listName + " candidates", {
                description: "Returns the current amount of contest candidates associated with the " + this._listName + " album."
            }, ({env, userid, reply}) => {
    
                const count = Object.keys(this._contestindex).length;
                if (count) {
                    reply(env.idToDisplayName(userid) + ": " + count);
                } else{
                    reply(env.idToDisplayName(userid) + ": There are no contest candidates yet.");
                }
    
                return true;
            });

        }


        
        return true;
    };



    // # Module code below this line #


    //Handling of messages with pictures

    messageHasAttachmentPhotos(message) {
        if (!message) { return false; }
        for (const attachment of message.attachments.values()) {
            if (attachment.width) { return true; }
        }
        return false;
    }

    messageHasPhotos(message) {
        if (!message) { return false; }
        for (const embed of message.embeds) {
            if (embed.image) { return true; }
        }
        for (const attachment of message.attachments.values()) {
            if (attachment.width) { return true; }
        }
        return false;
    }

    getMessageAttachmentPhoto(message, onPhoto, onError) {
        if (!message || !onPhoto) { return null; }

        for (const attachment of message.attachments.values()) {
            if (!attachment.width) { continue; }

            return this.urlget(attachment.url, {buffer: true})
                .then((data) => onPhoto(attachment, data))
                .catch((e) => onError ? onError(e) : undefined)
                ;
        }

        return null;
    }

    getMessageEmbedPhoto(message, onPhoto, onError) {
        if (!message || !onPhoto) { return null; }

        for (const embed of message.embeds) {
            if (!embed.image) { continue; }

            return this.urlget(embed.image.url, {buffer: true})
                .then((data) => onPhoto(embed.image, data))
                .catch((e) => onError ? onError(e) : undefined)
                ;
        }

    }

    getPhotoMessageFields(message) {
        if (!message) { return {}; }

        for (const embed of message.embeds) {
            if (embed.image) {

                const data = this.extractParticipantNamesFromPicture(message);

                return {
                    type: "extracted",
                    sharedBy: data.sharedBy || "",
                    image: embed.image.url,
                    width: embed.image.width,
                    height: embed.image.height,
                    author: data.author || "",
                    with: data.with || []
                }
            }
        }

        for (const attachment of message.attachments.values()) {
            if (attachment.width) {
                return {
                    type: "attachment",
                    sharedBy: message.member?.displayName || message.author?.username,
                    image: attachment.url,
                    width: attachment.width,
                    height: attachment.height
                }
            }
        }

        return {type: "notfound"}
    }


    reemitMessage(message) {
        if (!message || !this.messageHasAttachmentPhotos(message)) { return null; }

        return this.getMessageAttachmentPhoto(message, (attachment, data) => {

            let metadata = null;
            if (attachment.name && attachment.name.match(/\.png$/i)) {
                const rawmetadata = pngextract(data)
                    .filter(chunk => chunk.name === "tEXt" || chunk.name === "iTXt")
                    .map(chunk => chunk.name === "tEXt" ? this.pngDecodetEXt(chunk.data) : this.pngDecodeiTXt(chunk.data))
                    .find(text => text.keyword === "Description");
                if (rawmetadata) {
                    metadata = this.lfsMetadataToObject(rawmetadata.text);
                    if (!metadata) { metadata = this.vrcxMetadataToObject(rawmetadata.text); }
                } else if (!this.param("embedwithoutmeta")) {
                    this._index[message.id] = message;
                    return;
                }
            }

            const originalContent = message.content;

            return message.delete()
                .then(() => this.bakePicture(attachment.name || "photo.png", data, message.member, metadata, originalContent))
                .then((message) => { this._index[message.id] = message; })
                .catch((e) => {  });
        });
    }

    async downloadMessagePhoto(message, targetpath, onEnd, onFail) {
        if (!message || !this.messageHasPhotos(message) || !targetpath) { return null; }

        const handleDownloadedPhoto = async (filename, data) => {
            let metadata = null;
            if (filename && filename.match(/\.png$/i)) {
                let rawmetadata;
                try {
                    rawmetadata = pngextract(data)
                        .filter(chunk => chunk.name === "tEXt" || chunk.name === "iTXt")
                        .map(chunk => chunk.name === "tEXt" ? this.pngDecodetEXt(chunk.data) : this.pngDecodeiTXt(chunk.data))
                        .find(text => text.keyword === "Description");
                } catch (e) { /* Intentionally ignored. */ }
                if (rawmetadata) {
                    metadata = this.lfsMetadataToObject(rawmetadata.text);
                    if (!metadata) { metadata = this.vrcxMetadataToObject(rawmetadata.text); }
                }
            }

            let targetfile = targetpath + "/vrcp_" + moment(message.createdTimestamp).format("Y-MM-DD_HH-mm");
            if (metadata) {
                targetfile += "_" + metadata.author.name + "_" + metadata.world.name;
            } else {
                const owners = await this.extractOwnersFromPicture(message);
                const ownerName = await this.denv.idToDisplayName(owners.author || owners.sharedBy || "");
                targetfile += "_" + ownerName + "_";
            }
            targetfile += "_" + message.id;

            const ext = filename.match(/\.[a-z0-9]+$/i);
            if (ext) {
                targetfile += ext[0];
            }
            
            fs.writeFile(targetfile, data, () => { if (onEnd) { onEnd(targetfile); } });
        }

        if (this.messageHasAttachmentPhotos(message)) {
            return this.getMessageAttachmentPhoto(message, (attachment, data) => {
                handleDownloadedPhoto(attachment.name, data);
            }, onFail);
        } else {
            return this.getMessageEmbedPhoto(message, (embedimage, data) => {
                handleDownloadedPhoto(embedimage.url.split("/").pop(), data);
            }, onFail);
        }

    }

    
    //Picture metadata

    async bakePicture(name, data, member, metadata, optionaltext) {
        if (!name || !data || !data.length || !member) { return null; }

        let sharedBy = await this.denv.idToDisplayName(member.id);

        const emb = new EmbedBuilder();

        if (metadata) {
            const sbperson = await this.vrchat.getPerson(member.id);
            if (this.param("usewebhook") || sbperson && metadata.author.id === sbperson.vrc) {
                sharedBy = null;
            }

            let people = metadata.players
                .sort((a, b) => {
                    if (a.z && b.z) {
                        if (a.z > 0 && b.z < 0) { return -1; }
                        if (a.z < 0 && b.z > 0) { return 1; }
                    }
                    if (a.x === undefined || a.y === undefined || a.z === undefined
                            || b.x === undefined || b.y === undefined || b.z === undefined) { return 0; }
                    return a.x - b.x || a.y - b.y || a.z - b.z;
                });

            const converted = [];
            {
                const players = Array.from(people);
                const requests = [];
                for (const player of players) {
                    requests.push(this.vrchat.getUseridByVrc(player.id));
                }
                const userids = await Promise.all(requests);
                const urlRequests = [];
                for (const playeruserid of userids) {
                    urlRequests.push(playeruserid ? this.vrchat.getPersonMsgURL(playeruserid) : undefined);
                }
                const urls = await Promise.all(urlRequests);
                for (const [index, player] of players.entries()) {
                    let result = player.name.replace(/(_|\*|~|`|\||\\|<|>|:|!)/g, "\\$1");
                    if (player.id === metadata.author.id) { result = "__" + result + "__"; }
                    if (player.z < 0) { result = "*" + result + "*"; }
                    if (userids[index]) { result = "[" + result + "](" + urls[index] + ")"; }
                    converted.push(result);
                }
            }
            people = converted;

            if (people.length) {
                //Pack subjects into embed fields whose contents are safely <MAX_FIELDLEN long
                let fieldcount = 0;
                let val = people.shift();
                while (people) {
                    const person = people.shift();
                    if (!person) { break; }
                    const newval = val + ", " + person;
                    if (newval.length < MAX_FIELDLEN) {
                        val = newval;
                        continue;
                    }
                    emb.addFields({name: fieldcount ? ZWSP : "With", value: val});
                    fieldcount += 1;
                    val = person;
                }
                if (val) { emb.addFields({name: fieldcount ? ZWSP : "With", value: val}); }
            }

            emb.addFields({name: "Location", value: "[" + metadata.world.name + "](https://vrchat.com/home/world/" + metadata.world.id + ")", inline: true});
        }

        if (sharedBy) {
            const msgurl = await this.vrchat.getPersonMsgURL(member.id);
            if (msgurl) { sharedBy = "[" + sharedBy + "](" + msgurl + ")"; }
            emb.addFields({name: "Shared by", value: sharedBy, inline: true});
        }

        emb.setImage("attachment://" + encodeURI(name));

        try {
            const msgoptions = {embeds: [emb], files: [{name: name, attachment: data}]};
            if (optionaltext) {
                msgoptions.content = optionaltext;
            }
            if (this.param("usewebhook")) {
                return this.denv.getWebhook(this.photochan, member).then((webhook) => webhook.send(msgoptions));
            } else {
                return this.denv.msg(this.photochan, msgoptions);
            }
        } catch (e) {
            this.log("error",  "Failed to bake picture " + name + ": " + JSON.stringify(e));
        }
    }


    async extractOwnersFromPicture(message) {
        if (!message) { return null; }

        let emb = null;
        for (const checkembed of message.embeds) {
            if (checkembed.image) {
                emb = checkembed;
                break;
            }
        }
        
        if (!emb) {
            
            for (const attachment of message.attachments.values()) {
                if (attachment.width) {
                    return {
                        sharedBy: message.author?.id
                    }
                }
            }

            return null;
        }

        const results = {};
        {
            const matches = [];
            for (const field of emb.fields) {
                if (field.name.match(/^shared by$/i)) {
                    const extrs = field.value.match(/\[[^\]]+\]\(https:\/\/discord\.com\/channels\/[0-9]+\/[0-9]+\/([0-9]+)\)/);
                    if (extrs) { matches.push(["sharedBy", extrs[1]]); }
                }
                if (field.name.match(/^with$/i)) {
                    const extrs = field.value.match(/\[[^\]]*__[^\]]+__[^\]]*\]\(https:\/\/discord\.com\/channels\/[0-9]+\/[0-9]+\/([0-9]+)\)/);
                    if (extrs) { matches.push(["author", extrs[1]]); }
                }
            }
            const requests = [];
            for (const match of matches) {
                requests.push(this.vrchat.findPersonByMsg(match[1]));
            }
            const people = await Promise.all(requests);
            for (const [index, match] of matches.entries()) {
                if (people[index]) { results[match[0]] = people[index]; }
            }
        }

        return results;
    }

    extractParticipantNamesFromPicture(message) {
        if (!message) { return null; }

        let emb = null;
        for (const checkembed of message.embeds) {
            if (checkembed.image) {
                emb = checkembed;
                break;
            }
        }
        if (!emb) { return null; }

        const results = {};
        for (const field of emb.fields) {
            if (field.name.match(/^shared by$/i)) {
                const extrs = field.value.match(/^\[([^\]]+)\]/);
                if (extrs) { results.sharedBy = extrs[1]; }
                else { results.sharedBy = field.value; }
            }
            if (field.name.match(/^with$/i)) {
                const participants = [];
                for (let person of field.value.split(",")) {
                    person = person.trim();
                    let extr = person.match(/^\[([^\]]+)\]/);
                    if (extr) { person = extr[1]; }
                    extr = person.match(/^\*(.+)\*$/);
                    if (extr) { person = extr[1]; }
                    extr = person.match(/^__(.+)__$/);
                    if (extr) {
                        person = extr[1];
                        results.author = person;
                    }
                    participants.push(person);
                }
                results.with = participants;
            }
        }

        return results;
    }


    getPhotoMsgURL(msgid) {
        if (!msgid || !this.photochan) { return ""; }
        return "https://discord.com/channels/" + this.denv.server.id + "/" + this.photochan.id + "/" + msgid;
    }

    async getPhotoMsgFromURL(url) {
        if (!url || !this.photochan) { return null; }
        const match = url.match(/https:\/\/discord\.com\/channels\/([0-9]+)\/([0-9]+)\/([0-9]+)/);
        if (!match) { return null; }
        if (match[1] !== this.denv.server.id) { return null; }
        if (match[2] !== this.photochan.id) { return null; }
        return this.photochan.messages.fetch(match[3]);
    }

    randomPhoto(makefilter) {
        return this.randomEntry(this._index, makefilter ? makefilter(this._index) : undefined);
    }

    //Contest

    async bakeCandidate(member, owners, fields, messageurl, existing) {
        if (!member && !existing || !owners || !fields || Object.keys(owners).length < 1) { return null; }

        let nominate, label;
        if (owners.author) {
            nominate = owners.author;
            label = "Author";
        } else if (owners.sharedBy) {
            nominate = owners.sharedBy;
            label = "Shared by";
        }

        if (!nominate) { return null; }

        let emb;
        if (existing && existing.embeds?.length) {
            emb = EmbedBuilder.from(existing.embeds[0]);
        }

        let nominatedfield = null;
        if (emb) {
            nominatedfield = this.embedFieldByName(emb, "Nominated by");
        } else {
            emb = new EmbedBuilder();
        }

        emb.data.fields = [];

        let msgurl = await this.vrchat.getPersonMsgURL(nominate);
        if (msgurl) {
            emb.addFields({name: label, value: "[" + (await this.denv.idToDisplayName(nominate)) + "](" + msgurl + ")", inline: true});
        } else {
            emb.addFields({name: label, value: await this.denv.idToDisplayName(nominate), inline: true});
        }

        if (member) {
            msgurl = await this.vrchat.getPersonMsgURL(member.id);
            if (msgurl) {
                emb.addFields({name: "Nominated by", value: "[" + (await this.denv.idToDisplayName(member.id)) + "](" + msgurl + ")", inline: true});
            } else {
                emb.addFields({name: "Nominated by", value: await this.denv.idToDisplayName(member.id), inline: true});
            }
        } else if (nominatedfield) {
            emb.addFields({name: "Nominated by", value: nominatedfield.value, inline: true});
        }

        emb.setImage(fields.image);

        try {
            if (existing) {
                return await existing.edit(messageurl, {embeds: [emb]});
            } else {
                return await this.contestchan.send(messageurl, {embeds: [emb]});
            }
        } catch (e) {
            this.log("error", "Failed to bake candidate: " + JSON.stringify(e));
        }
    }



    async extractContestantFromPicture(message) {
        if (!message) { return null; }

        let emb = null;
        for (const checkembed of message.embeds) {
            if (checkembed.image) {
                emb = checkembed;
                break;
            }
        }
        if (!emb) { return null; }

        {
            const matches = [];
            for (const field of emb.fields) {
                if (field.name.match(/^nominated by$/i)) {
                    const extrs = field.value.match(/\[[^\]]+\]\(https:\/\/discord\.com\/channels\/[0-9]+\/[0-9]+\/([0-9]+)\)/);
                    if (extrs) { matches.push(extrs[1]); }
                }
            }
            const requests = [];
            for (const match of matches) {
                requests.push(this.vrchat.findPersonByMsg(match));
            }
            const people = await Promise.all(requests);
            for (const person of people) {
                if (person) { return person; }
            }
        }

        return null;
    }

    extractOriginalFromCandidatePicture(message) {
        if (!message || !message.content) { return null; }
        const extr = message.content.match(/https:\/\/discord\.com\/channels\/[0-9]+\/[0-9]+\/([0-9]+)/);
        if (extr) { return extr[1]; }
    }

    
    //Helpers

    testEnv(env) {
        return env.name === this.denv.name;
    }

    randomEntry(map, filter) {
        let keys = Object.keys(map);
        if (filter) { keys = keys.filter(filter); }
        if (!keys.length) { return null; }
        const key = keys[randomInt(keys.length)];
        return Object.assign({key: key}, map[key]);
    }

    embedFieldByName(emb, name) {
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

    lfsMetadataToObject(metadata) {
        if (!metadata) { return null; }
        const raw = metadata.match(/^lfs\|([0-9]+)\|(.*)$/u);
        if (!raw) { return null; }
        let result = null;
        if (raw[1] === "2") {
            result = {};
            for (const pair of raw[2].split("|")) {
                const kv = pair.split(":");
                if (kv[0] === "author") {
                    const values = kv[1].split(",");
                    result.author = {id: values[0], name: values[1]};
                }
                if (kv[0] === "world") {
                    const values = kv[1].split(",");
                    result.world = {id: values[0], instanceId: values[1], name: values[2]};
                }
                if (kv[0] === "pos") {
                    result.pos = kv[1].split(",");
                }
                if (kv[0] === "rq") {
                    result.rq = kv[1];
                }
                if (kv[0] === "players") {
                    result.players = kv[1].split(";").map(player => {
                        const values = player.split(",");
                        return {id: values[0], x: parseFloat(values[1]), y: parseFloat(values[2]), z: parseFloat(values[3]), name: values[4]};
                    });
                }
            }
        }
        return result;
    }
    
    vrcxMetadataToObject(metadata) {
        if (!metadata) { return null; }
        try {
            const json = JSON.parse(metadata);
            if (json.application !== "VRCX" || json.version !== 1) { return null; }
            const result = {};
            if (json.author) {
                result.author = {id: json.author.id, name: json.author.displayName};
            }
            if (json.world) {
                result.world = json.world;
            }
            if (json.players) {
                result.players = json.players.map(entry => ({id: entry.id, name: entry.displayName}));
            }
            return result;
        } catch (e) {
            return null;
        }
    }

    pngDecodetEXt(data) {
        if (data.data && data.name) {
            data = data.data;
        }

        data = Buffer.from(data);
          
        let name = '';
        let text = '';
        let i;

        for (i = 0; i < data.length; i++) {
            if (!data[i]) { break; }
            name += String.fromCharCode(data[i]);
        }

        text = data.toString('utf8', i + 1);
          
        return {
            keyword: name,
            text: text
        };
    }

    pngDecodeiTXt(data) {
        if (data.data && data.name) {
            data = data.data;
        }

        data = Buffer.from(data);

        let name = '';
        let text = '';
        let i;

        for (i = 0; i < data.length; i++) {
            if (!data[i]) { break; }
            name += String.fromCharCode(data[i]);
        }

        i += 3;
        while (data[i]) { i+= 1; }
        i += 1;
        while (data[i]) { i+= 1; }
        i += 1;

        text = data.toString('utf8', i);
          
        return {
            keyword: name,
            text: text
        };
    }

}
