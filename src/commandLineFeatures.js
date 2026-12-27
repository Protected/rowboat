import { registerDefaultFeatures, registerGroup, registerFeature } from './CommandLine.js';
import { ConfigFail } from './EditConfig.js';

//Command line features (expect context with config, core)

export default function registerCommandLineFeatures() {  //---


registerDefaultFeatures();

function editConfig(context) {
    if (!context.editConfig) {
        context.editConfig = context.config.loadEditConfig();
        context.editConfig.core = context.core;
    }
    return context.editConfig;
}

function cap(str) {
    return str[0].toUpperCase() + str.substring(1);
}

function genericFeedback(result, name, action, entity, obj) {
    if (result === ConfigFail.CONFIG_NOT_FOUND) {
        console.log(`${cap(action)} ${cap(entity)} ${obj}: ${cap(entity)} ${name} not found.`);
    } else if (result === ConfigFail.TYPE_NOT_FOUND) {
        console.log(`${cap(action)} ${cap(entity)} ${obj}: The type of ${name} could not be loaded.`);
    } else {
        console.log(`${cap(action)}ed ${cap(entity)} ${obj} for ${name}.`);
    }
}

registerFeature("config", {
    description: "Use a custom config filename",
    args: ["filename"]
}, async ({filename}, context) => {
    context.config.setConfigFile(filename);
    if (!await context.config.loadMasterConfig(context.core)) {
        console.error("Unable to load master config.");
        process.exit(2);
    }
});

// === lists ===

registerGroup("lists", {
    label: "List modules",
    description: "Use these to list existing and loaded environments and behaviors",
    priority: 0
});

registerFeature("environments", {
    group: "lists",
    description: "List environment instances currently in the config file"
}, (data, context) => {
    context.stop = true;
    const allenvs = context.config.environments;
    if (!allenvs || !Object.keys(allenvs).length) {
        console.log("No Environments found.");
        return;
    }
    console.log("Environments ({NAME}):");
    for (const name in allenvs) {
        const thatenv = allenvs[name];
        console.log("  {" + name + "} - " + thatenv.type);
    }
});

registerFeature("behaviors", {
    group: "lists",
    description: "List behavior instances currently in the config file"
}, async (data, context) => {
    context.stop = true;
    const allbes = context.config.behaviors;
    if (!allbes || !Object.keys(allbes).length) {
        console.log("No Behaviors found.");
        return;
    }

    const display = {};
    const imi = {};
    const promises = [];
    for (const name in allbes) {
        const thatbe = allbes[name];
        if (!display[thatbe.type]) {
            display[thatbe.type] = [];
        }
        display[thatbe.type].push(thatbe);

        const prom = editConfig(context).getBehaviorInstance(name, thatbe.type)
            .then((be) => {
                imi[thatbe.type] = be.isMultiInstanceable;
            });
        promises.push(prom);
    }

    await Promise.all(promises);
    
    console.log("Behaviors (|NAME|):");
    for (const type in display) {
        if (!imi[type]) {
            console.log("  |" + type + "|");
        } else {
            const line = [];
            for (const be of display[type]) {
                line.push("|" + be.name + "|");
            }
            console.log("  " + type + ": " + line.join(", "));
        }
    }
});

function listParameters(mod) {
    if (!mod._trueParams.length) { return; }
    const required = [], optional = [], key = {};
    for (const {n, d} of mod._trueParams) {
        const e = [];
        if (mod.requiredEnvironments?.[n]) {
            e.push("[Env->" + mod.requiredEnvironments[n] + "]");
            key.env = "[Env] Required environment";
        }
        if (mod.requiredBehaviors?.[n]) {
            e.push("[Be->" + mod.requiredBehaviors[n] + "]");
            key.be = "[Be] Required behavior";
        }
        if (mod.optionalBehaviors?.[n]) {
            e.push("[OptBe->" + mod.optionalBehaviors[n] + "]");
            key.optbe = "[OptBe] Optional behavior";
        }
        if (mod._trueDefaults[n] !== undefined) {
            optional.push({n, d, e});
        } else {
            required.push({n, d, e});
        }
    }
    if (required.length) {
        console.log("\nRequired parameters:");
        for (const {n, d, e} of required) {
            console.log("  " + n + (e.length ? " " + e.join(" ") : "") + " - " + d);
        }
    }
    if (optional.length) {
        console.log("\nOptional parameters:");
        for (const {n, d, e} of optional) {
            console.log("  " + n + (e.length ? " " + e.join(" ") : "") + " - " + d);
        }
    }
    if (Object.keys(key).length) {
        console.log("\n" + Object.values(key).join(" "));
    }
}

registerFeature("environmentTypes", {
    group: "lists",
    description: "List available environment types or information about a type",
    args: ["type"],
    minArgs: 0
}, async ({type}, context) => {
    context.stop = true;
    if (type) {
        const env = await context.core.createEnvironment(type, "Dummy");
        console.log("=== " + env.type + " ===");
        console.log(env.description + "." || "!! Description missing !!");
        if (env.sharedModules.length) {
            console.log("\nShared modules:");
            for (const sm of env.sharedModules) {
                console.log("  " + sm);
            }
        }
        listParameters(env);
    } else {
        console.log("Existing environment types:")

        await context.core.listEnvironmentTypes()
            .then((types) => Promise.all(types.map((type) => context.core.createEnvironment(type, "Dummy").catch(() => { /*do nothing*/ }))))
            .then((envs) => {
                for (const env of envs) {
                    if (!env) { continue; }
                    let description = "!! Description missing !!";
                    if (env.description) { description = env.description; }
                    console.log(env.type + " - " + description);
                }
            });
    }
});

registerFeature("behaviorTypes", {
    group: "lists",
    description: "List available behavior types or information about a type",
    args: ["type"],
    minArgs: 0
}, async ({type}, context) => {
    context.stop = true;
    if (type) {
        const be = await context.core.createBehavior(type, "Dummy");
        console.log("=== " + be.type + " ===");
        console.log(be.description + "." || "!! Description missing !!");
        console.log(be.isMultiInstanceable ? "Can have multiple instances" : "Single instance only");
        if (be.isCoreAccess) { console.log("Requests core access"); }
        listParameters(be);
    } else {
        console.log("Existing behavior types (* means multi-instanceable):")

        await context.core.listBehaviorTypes()
            .then((types) => Promise.all(types.map((type) => context.core.createBehavior(type, "Dummy").catch(() => { /*do nothing*/ }))))
            .then((bes) => {
                for (const be of bes) {
                    if (!be) { continue; }
                    let description = "!! Description missing !!";
                    if (be.description) { description = be.description; }
                    console.log(be.type + (be?.isMultiInstanceable ? "*" : "") + " - " + description);
                }
            });
    }
});

// === basic ===

registerGroup("basic", {
    label: "Add and remove modules",
    description: "Use these to manipulate the lists of environments and behaviors in the config file",
    priority: 1
});

registerFeature("addEnvironment", {
    group: "basic",
    description: "Add or replace an environment",
    args: ["name", "type"],
    minArgs: 1
}, async ({name, type}, context) => {
    if (!type) { type = name; }
    editConfig(context).addEnvironment(name, type);
    const result = await editConfig(context).addEnvironmentParameters(name, {required: true, missing: true});
    if (result === ConfigFail.TYPE_NOT_FOUND) {
        console.log(`Add Environment ${name}: Added, but ${type} type not found.`);
    } else {
        console.log(`Added Environment ${name}.`);
    }
});

registerFeature("addBehavior", {
    group: "basic",
    description: "Add or replace a behavior",
    args: ["name", "type"],
    minArgs: 1
}, async ({name, type}, context) => {
    if (!type) { type = name; }
    editConfig(context).addBehavior(name, type);
    const result = await editConfig(context).addBehaviorParameters(name, {required: true, missing: true});
    if (result === ConfigFail.TYPE_NOT_FOUND) {
        console.log(`Add Behavior ${name}: Added, but ${type} type not found.`);
    } else {
        console.log(`Added Behavior ${name}.`);
    }
});

registerFeature("insertBehavior", {
    group: "basic",
    description: "Insert a behavior before the one with the given BEFORE name or at the top of the list",
    args: ["name", "type", "before"],
    minArgs: 1
}, async ({name, type, before}, context) => {
    if (!type) { type = name; }
    if (editConfig(context).insertBehaviorBefore(name, type, before)) {
        const result = await editConfig(context).addBehaviorParameters(name, {required: true, missing: true});
        if (result === ConfigFail.TYPE_NOT_FOUND) {
            console.log(`Insert Behavior ${name}: Inserted before ${before}, but ${type} type not found.`);
        } else {
            console.log(`Inserted Behavior ${name} before ${before}.`);
        }
    } else {
        console.log(`Can't insert a Behavior before ${before}: There's no Behavior with that name.`);
    }
});

registerFeature("removeEnvironment", {
    group: "basic",
    description: "Remove an environment, including all associated parameters",
    args: ["name"]
}, ({name}, context) => {
    if (editConfig(context).removeEnvironment(name)) {
        console.log(`Removed Environment ${name}.`);
    } else {
        console.log(`Remove Environment ${name}: Environment not found.`);
    }
});

registerFeature("removeBehavior", {
    group: "basic",
    description: "Remove a behavior, including all associated parameters",
    args: ["name"]
}, ({name}, context) => {
    if (editConfig(context).removeBehavior(name)) {
        console.log(`Removed Behavior ${name}.`);
    } else {
        console.log(`Remove Behavior ${name}: Behavior not found.`);
    }
});

// === params ===

registerGroup("params", {
    label: "Add parameters to modules",
    description: "Use these to bootstrap the parameter maps of environments and behaviors in the config file",
    priority: 2
});

const paramsMode = {
    required: {required: true, missing: true},
    all: {required: false, missing: true},
    "overwrite-required": {required: true, missing: false},
    "overwrite-all": {required: false, missing: false}
};

registerFeature("addEnvironmentParams", {
    group: "params",
    description: "Add or replace environment parameters in the config file. MODE can be: required (missing mandatory parameters), all (all missing parameters, including optional), overwrite-required or overwrite-all (overwrites existing parameters)",
    args: ["name", "mode"],
    minArgs: 1
}, async ({name, mode}, context) => {
    if (!mode) { mode = "required"; }
    if (!paramsMode[mode]) {
        console.log("Add Environment parameters: MODE must be one of:", Object.keys(paramsMode).join(", "));
        return;
    }
    const result = await editConfig(context).addEnvironmentParameters(name, paramsMode[mode]);
    genericFeedback(result, name, "add", "environment", "parameters");
});

registerFeature("addBehaviorParams", {
    group: "params",
    description: "Add or replace behavior parameters in the config file. MODE can be: required (missing mandatory parameters), all (all missing parameters, including optional), overwrite-required or overwrite-all (overwrites existing parameters)",
    args: ["name", "mode"],
    minArgs: 1
}, async ({name, mode}, context) => {
    if (!mode) { mode = "required"; }
    if (!paramsMode[mode]) {
        console.log("Add Behavior parameters: MODE must be one of:", Object.keys(paramsMode).join(", "));
        return;
    }
    const result = await editConfig(context).addBehaviorParameters(name, paramsMode[mode]);
    genericFeedback(result, name, "add", "behavior", "parameters");
});

// === comments ===

registerGroup("comments", {
    label: "Add and remove comments",
    description: "Use these to add or remove default explanatory comments in the config file",
    priority: 3
});

const commentsMode = {
    description: {header: true, params: false},
    params: {header: false, params: true},
    both: {header: true, params: true}
};

registerFeature("addEnvironmentComments", {
    group: "comments",
    description: "Add comments to existing environment entries in the config file. MODE can be: 'description' (just the environment description), 'params' (just the parameters) or 'both'. Add 'overwrite' at the end to replace existing comments",
    args: ["name", "mode", "overwrite"],
    minArgs: 1
}, async ({name, mode, overwrite}, context) => {
    if (!mode) { mode = "both"; }
    if (!commentsMode[mode]) {
        console.log("Add Environment comments: MODE must be one of:", Object.keys(commentsMode).join(", "));
        return;
    }
    const options = Object.assign({unset: overwrite !== "overwrite"}, commentsMode[mode]);
    const result = await editConfig(context).addEnvironmentComments(name, options);
    genericFeedback(result, name, "add", "environment", "comments");
});

registerFeature("addBehaviorComments", {
    group: "comments",
    description: "Add comments to existing behavior entries in the config file. MODE can be: 'description' (just the behavior description), 'params' (just the parameters) or 'both'. Add 'overwrite' at the end to replace existing comments",
    args: ["name", "mode", "overwrite"],
    minArgs: 1
}, async ({name, mode, overwrite}, context) => {
    if (!mode) { mode = "both"; }
    if (!commentsMode[mode]) {
        console.log("Add Behavior comments: MODE must be one of:", Object.keys(commentsMode).join(", "));
        return;
    }
    const options = Object.assign({unset: overwrite !== "overwrite"}, commentsMode[mode]);
    const result = await editConfig(context).addBehaviorComments(name, options);
    genericFeedback(result, name, "add", "behavior", "comments");
});

registerFeature("removeEnvironmentComments", {
    group: "comments",
    description: "Remove comments from environment entries in the config file. MODE can be: 'description' (just the environment description), 'params' (just the parameters) or 'both'. Add 'always' to remove custom comments; by default only default comments are removed",
    args: ["name", "mode", "always"],
    minArgs: 1
}, async ({name, mode, always}, context) => {
    if (!mode) { mode = "both"; }
    if (!commentsMode[mode]) {
        console.log("Remove Environment comments: MODE must be one of:", Object.keys(commentsMode).join(", "));
        return;
    }
    const options = Object.assign({exact: always !== "always"}, commentsMode[mode]);
    const result = await editConfig(context).removeEnvironmentComments(name, options);
    genericFeedback(result, name, "remove", "environment", "comments");
});

registerFeature("removeBehaviorComments", {
    group: "comments",
    description: "Remove comments from behavior entries in the config file. MODE can be: 'description' (just the behavior description), 'params' (just the parameters) or 'both'. Add 'always' to remove custom comments; by default only default comments are removed",
    args: ["name", "mode", "always"],
    minArgs: 1
}, async ({name, mode, always}, context) => {
    if (!mode) { mode = "both"; }
    if (!commentsMode[mode]) {
        console.log("Remove Behavior comments: MODE must be one of:", Object.keys(commentsMode).join(", "));
        return;
    }
    const options = Object.assign({exact: always !== "always"}, commentsMode[mode]);
    const result = await editConfig(context).removeBehaviorComments(name, options);
    genericFeedback(result, name, "remove", "behavior", "comments");
});


} //---