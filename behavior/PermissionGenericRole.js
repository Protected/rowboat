import { PermissionProvider } from "./Users.js";

export default class PermissionGenericRole extends PermissionProvider {

    get description() { return "Permissions provider that turns generic environment roles into permissions"; }

    constructor(name) {
        super('GenericRole', name);
    }
    
    async permissionProvider({env, userid, channelid, permissions}) {
        const roles = await env.listUserRoles(userid, channelid);
    
        const result = [];
    
        for (const permission of permissions) {
            if (roles.indexOf(permission) > -1) {
                result.push(permission);
            }
        }
    
        return result;
    }

}
