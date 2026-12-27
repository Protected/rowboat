import moment from 'moment-timezone';
import ct from 'countries-and-timezones';

import Behavior from '../src/Behavior.js';

const MAX_SAME_USERS = 20;
const DEFAULT_FORMAT = "dddd Y-MM-DD HH:mm:ss (Z)";

export default class Time extends Behavior {

    get description() { return "Adds a time command and timezone tracking"; }

    get params() { return [
        {n: 'formats', d: "Map of usable format string prefixes {NAME: FORMAT, ...}"}
    ]; }

    get defaults() { return {
        formats: {  //No spaces in keys
            sane: "dddd Y-MM-DD HH:mm:ss (Z)",
            american: "dddd MMM D, Y hh:mm a (Z)",
            short: "ddd HH:mm:ss (Z)",
            iso8601: "Y-MM-DDTHH:mm:ssZ"
        }
    }; }

    get requiredBehaviors() { return {
        Users: 'Users',
        Commands: 'Commands'
    }; }

    constructor(name) {
        super('Time', name);

        this._tzCallbacks = [];
    }
    
    initialize(opt) {
        if (!super.initialize(opt)) { return false; }

      
        //Register callbacks
        

        this.be("Commands").registerCommand(this, 'tz', {
            description: "Display or change your timezone.",
            details: [
                "The argument should be an IANA (tz) timezone denomination.",
                "Use '-' / 'default' / 'server' to unset your timezone and return to server time.",
                "You can find your timezone using this tool: http://www.timezoneconverter.com/cgi-bin/findzone.tzc",
                "A list of all timezones is available here: https://en.wikipedia.org/wiki/List_of_tz_database_time_zones"
            ],
            args: ["timezone"],
            minArgs: 0
        }, async ({env, userid, args, handle, reply}) => {
            
            if (!handle) {
                const user = await this.be("Users").getEnvUser(env.name, userid);
                if (!user) {
                    reply("Unfortunately I couldn't create or retrieve your account. Please ask an administrator for manual assistance.");
                    return true;
                }
                handle = user.handle;
            }

            if (!args.timezone) {
                const timezone = await this.be("Users").getMeta(handle, "timezone");
                if (!timezone) {
                    reply("Your timezone is not set.");
                } else {
                    const info = ct.getTimezone(timezone);
                    if (!info) {
                        reply("Your timezone is: " + timezone);
                    } else {
                        const cinfo = ct.getCountry(info.country);
                        reply("Your timezone is: " + timezone + " (" + info.utcOffsetStr + "). You are in " + cinfo.name + ".");
                    }
                }
                return true;
            }

            if (args.timezone.match(/^-|default|server$/i)) {
                await this.be("Users").delMeta(handle, "timezone");
                reply("Timezone unset.");
                return true;
            }

            if (!args.timezone.match(/^UTC|GMT|[A-Z][A-Za-z]+\/([A-Za-z_/]+|GMT([+-][0-9]+)?)$/)) {
                reply("Invalid timezone format. Timezone names must be Area/Location.");
                return true;
            }

            const info = ct.getTimezone(args.timezone);
            if (!info) {
                reply("Timezone not found.");
                return true;
            }

            await this.be("Users").setMeta(handle, "timezone", info.name);

            for (const func of this._tzCallbacks) {
                func(env.name, userid, handle, info);
            }

            reply("Your timezone is now set to " + info.name + " (" + info.utcOffsetStr + ").");
        
            return true;
        });


        this.be("Commands").registerCommand(this, 'tf', {
            description: "Change your clock format.",
            details: [
                "This will affect the output of !time when used by you only. The argument must be one of: " + Object.keys(this.param("formats")).join(", ") + ".",
                "Use '-' to unset your format override and return to the default."
            ],
            args: ["format"]
        }, async ({env, userid, args, handle, reply}) => {

            if (!handle) {
                const user = await this.be("Users").getEnvUser(env.name, userid);
                if (!user) {
                    reply("Unfortunately I couldn't create or retrieve your account. Please ask an administrator for manual assistance.");
                    return true;
                }
                handle = user.handle;
            }

            if (args.format === "-") {
                await this.be("Users").delMeta(handle, "timeformat");
                reply("Clock format unset.");
                return true;
            }

            if (!this.param("formats")[args.format]) {
                reply("Invalid format name. Please specify one of: " + Object.keys(this.param("formats")).join(", "));
                return true;
            }

            await this.be("Users").setMeta(handle, "timeformat", this.param("formats")[args.format]);
            reply("Your clock format was changed.");

            return true;
        });


        this.be("Commands").registerCommand(this, 'time', {
            description: "Retrieve the current time.",
            details: [
                "By default displays time in your timezone (if set) or in the server timezone.",
                "The argument can be:",
                "  '-' / 'default' / 'server': Force server time.",
                "  Any IANA (tz) timezone denomination: Use the given timezone (ex. Europe/London).",
                "  Offset: Use the given offset in relation to UTC (ex. -02:00).",
                "  USERNAME or =HANDLE: Use the timezone associated with a username or handle.",
                "Append <FORMAT to the end to change the format of the response (see `help tf` for more information)."
            ],
            args: [{name: "timezone", limit: false}],
            minArgs: 0
        }, async ({env, handle, reply, argWords}) => {
        
            let format = await this.be("Users").getMeta(handle, "timeformat") || DEFAULT_FORMAT;
            const timezoneWords = argWords("timezone");

            if (timezoneWords.length) {
                const extrf = timezoneWords[timezoneWords.length - 1].match(/<([a-z0-9-]+)/i);
                if (extrf) {
                    timezoneWords.pop();
                    if (this.param("formats")[extrf[1]]) {
                        format = this.param("formats")[extrf[1]];
                    } else {
                        reply("Invalid format name. Please specify one of: " + Object.keys(this.param("formats")).join(", "));
                        return true;
                    }
                }
            }

            const reqzone = timezoneWords.join(" ");
            let parsed = await this.parseTimezoneArgument(env, reqzone);

            if (parsed === false) {
                const timezone = await this.be("Users").getMeta(handle, "timezone");
                parsed = {timezone: timezone};
            } else if (parsed === null) {
                reply("User or timezone not found.");
                return true;
            }

            if (parsed.timezone) {
                const m = moment().tz(parsed.timezone);
                reply(m.format(format) + (m.isDST() ? " [DST]" : ""));
            } else if (parsed.offset) {
                const m = moment().utcOffset(parsed.offset);
                reply(m.format(format));
            } else {
                reply(moment().format(format.replace(/Z/, "[*-server-*]")));
            }
        
            return true;
        });


        this.be("Commands").registerCommand(this, 'sametime', {
            description: "Lists channel users known to currently have the same time offset as you.",
            details: [
                "Use the distance argument to specify a tolerance in minutes (defaults to 0)."
            ],
            args: ["distance"],
            minArgs: 0
        }, async ({env, userid, channelid, args, handle, reply}) => {

            const timezone = await this.be("Users").getMeta(handle, "timezone");
            if (!timezone) {
                reply("Your timezone is not set.");
                return true;
            }

            const myinfo = ct.getTimezone(timezone);
            if (!myinfo) { return true; }

            const mymoment = moment().tz(timezone);

            let distance = parseInt(args.distance);
            if (isNaN(distance)) { distance = 0; }

            let results = [], also = 0;
            {
                const targets = Array.from(env.listUserIds(channelid)).filter(targetid => userid !== targetid);
                const requests = [];
                for (const targetid of targets) {
                    requests.push((async () => {
                        const handles = await this.be("Users").getHandlesById(env.name, targetid);
                        if (!handles.length) { return null; }
                        const targetzone = await this.be("Users").getMeta(handles[0], "timezone");
                        if (!targetzone || !ct.getTimezone(targetzone)) { return null; }
                        if (Math.abs(moment().tz(targetzone).utcOffset() - mymoment.utcOffset()) <= distance) {
                            return {name: await env.idToDisplayName(targetid)};
                        }
                        return null;
                    })());
                }
                const matches = await Promise.all(requests);
                for (const match of matches) {
                    if (match) { results.push(match.name); }
                }
            }

            if (results.length > MAX_SAME_USERS) {
                also = results.length - MAX_SAME_USERS;
                results = results.slice(0, MAX_SAME_USERS);
            }

            if (!results.length) {
                reply("No users found.");
            } else {
                reply(results.join(", ") + (also ? "and " + also + " other user" + (also !== 1 ? "s" : "") : ""));
            }

            return true;
        });


        this.be("Commands").registerCommand(this, 'timediff', {
            description: "Shows the current difference between your timezone and another.",
            details: [
                "The argument can be:",
                "  '-' / 'default' / 'server': Use server time.",
                "  Any IANA (tz) timezone denomination: Use the given timezone (ex. Europe/London).",
                "  Offset: Use the given offset in relation to UTC (ex. -02:00).",
                "  USERNAME or =HANDLE: Use the timezone associated with a username or handle."
            ],
            args: [{name: "timezone", limit: false}],
            minArgs: 0
        }, async ({env, args, handle, reply}) => {

            const timezone = await this.be("Users").getMeta(handle, "timezone");
            if (!timezone) {
                reply("Your timezone is not set.");
                return true;
            }

            const reqzone = args.timezone;
            let parsed = await this.parseTimezoneArgument(env, reqzone);

            if (parsed === false) {
                parsed = {timezone: null, offset: null, owner: "*-server-*"};
            } else if (parsed === null) {
                reply("User or timezone not found.");
                return true;
            }

            let reqoffset;
            const myoffset = moment().tz(timezone).utcOffset();
            let reqdst;
            if (parsed.timezone) {
                reqoffset = moment().tz(parsed.timezone).utcOffset();
                reqdst = moment().tz(parsed.timezone).isDST();
            } else if (parsed.offset) {
                reqoffset = moment().utcOffset(parsed.offset).utcOffset();
                reqdst = false;
            } else {
                reqoffset = moment().utcOffset();
                reqdst = moment().isDST();
            }

            const diff = reqoffset - myoffset;
            if (diff === 0) {
                reply(parsed.owner + (reqdst ? " [DST]" : "") + " currently has the same clock time as you!");
            } else {
                let explain;
                if (diff > 0) { explain = "It's later there!"; }
                else { explain = "It's earlier there!"; }
                reply(parsed.owner + (reqdst ? " [DST]" : "") + " is " + moment().utcOffset(diff).format("Z") + " offset from you. " + explain);
            }

            return true;
        });

      
        return true;
    };
    
    
    // # Module code below this line #

    
    //Helpers

    async parseTimezoneArgument(env, reqzone) {
        if (!env || !reqzone) { return false; }  //Empty arguments

        let timezone = null;
        let offset = null;
        let owner = "*-server-*";  //Use only for display purposes

        if (!reqzone.match(/^-|default|server$/i)) {
            const info = ct.getTimezone(reqzone);
            if (info) {
                timezone = info.name;
                owner = timezone;
            } else if (reqzone.match(/^[+-][01][0-9]:[0-9]{2}$/)) {
                offset = reqzone;
                owner = offset;
            } else {
                const checkhandle = reqzone.match(/^=(.*)$/);
                if (checkhandle) {
                    timezone = await this.be("Users").getMeta(checkhandle[1], "timezone");
                    owner = checkhandle[1];
                } else {
                    const handles = await this.be("Users").getHandlesById(env.name, await env.displayNameToId(reqzone) || reqzone);
                    if (handles.length) {
                        timezone = await this.be("Users").getMeta(handles[0], "timezone");
                        owner = reqzone;
                    }
                }
                if (!timezone) { return null; }  //Invalid request
            }
        }

        return {timezone: timezone, offset: offset, owner: owner};  //If both are empty, use server time
    }


    //Register callbacks to be invoked when a user sets their timezone. Signature: (env.name, userid, handle, tzinfo)

    registerTimezoneCallback(func) {
        this._tzCallbacks.push(func);
    }


    //Return tz timezone names

    async getTimezoneByUserid(envname, userid) {
        const handles = await this.be("Users").getHandlesById(envname, userid);
        if (!handles.length) { return null; }
        return this.getTimezoneByHandle(handles[0]);
    }

    async getTimezoneByHandle(handle) {
        return await this.be("Users").getMeta(handle, "timezone");
    }

    //Return offset in minutes

    async getCurrentUtcOffsetByUserid(envname, userid) {
        const timezone = await this.getTimezoneByUserid(envname, userid);
        if (!timezone) { return null; }
        return moment().tz(timezone).utcOffset();
    }

    async getCurrentUtcOffsetByHandle(handle) {
        const timezone = await this.getTimezoneByHandle(handle);
        if (!timezone) { return null; }
        return moment().tz(timezone).utcOffset();
    }

    //Return moment.js instances

    async getCurrentMomentByUserid(envname, userid) {
        const timezone = await this.getTimezoneByUserid(envname, userid);
        if (!timezone) { return null; }
        return moment().tz(timezone);
    }

    async getCurrentMomentByHandle(handle) {
        const timezone = await this.getTimezoneByHandle(handle);
        if (!timezone) { return null; }
        return moment().tz(timezone);
    }


}
