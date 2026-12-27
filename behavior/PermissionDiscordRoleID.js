import { PermissionProvider } from "./Users.js";

export default class PermissionDiscordRoleID extends PermissionProvider {

    get description() { return "Permissions provider that turns Discord role IDs into permissions"; }

    constructor(name) {
        super('DiscordRoleID', name);
    }
    
    async permissionProvider({env, userid, permissions}) {
        if (env.type !== "Discord") { return []; }

        const member = env.server.members.cache.get(userid);
        if (!member) { return []; }
        
        const result = [];
    
        for (const permission of permissions) {
            const role = member.roles.cache.get(permission);
            if (role) { result.push(permission); }
        }
    
        return result;
    }

}
