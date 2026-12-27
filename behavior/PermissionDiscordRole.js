//WARNING: Any user allowed to rename their own roles or to create and assign themselves roles will be able to give themselves permissions.

import { PermissionProvider } from "./Users.js";

export default class PermissionDiscordRole extends PermissionProvider {

    get description() { return "Permissions provider that turns Discord role names into permissions"; }

    constructor(name) {
        super('DiscordRole', name);
    }
    
    async permissionProvider({env, userid, permissions}) {
        if (env.type !== "Discord") { return []; }

        const member = env.server.members.cache.get(userid);
        if (!member) { return []; }

        const result = [];
    
        for (const permission of permissions) {
            const role = member.roles.cache.find(r => r.name === permission);
            if (role) { result.push(permission); }
        }
    
        return result;
    }

}
