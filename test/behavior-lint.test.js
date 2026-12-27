import test from 'node:test';
import assert from 'node:assert/strict';
import Grabber from '../behavior/Grabber.js';
import DuckDuckGo from '../behavior/DuckDuckGo.js';
import DiscordReactionRoles from '../behavior/DiscordReactionRoles.js';
import VRChat from '../behavior/VRChat.js';
import VRChatPhotos from '../behavior/VRChatPhotos.js';

test('song offsets interpret the captured digits as numbers', () => {
    const grabber = Object.create(Grabber.prototype);
    grabber._sessionGrabs = [['first'], ['second']];
    assert.equal(grabber.parseHashArg('-'), 'first');
    assert.equal(grabber.parseHashArg('-0'), null);
    assert.equal(grabber.parseHashArg('-2'), 'second');
    assert.equal(grabber.parseHashArg('-3'), false);
});

test('empty search queries return the options object', () => {
    const search = Object.create(DuckDuckGo.prototype);
    search.param = () => 5;
    const options = search.parseQuery([]);
    assert.equal(options.query, '');
    assert.equal(options.count, 5);
});

test('roles blocked by a requirement are retried when it is granted', () => {
    const roles = Object.create(DiscordReactionRoles.prototype);
    const definitions = {
        root: {add: ['required', 'blocked']},
        required: {},
        blocked: {require: ['required']}
    };
    roles.getRole = id => definitions[id];
    const effects = roles.resolveGrantEffects('root', {roles: {cache: new Map()}});
    assert.deepEqual(Object.keys(effects.add).sort(), ['blocked', 'required', 'root']);
});

test('photo metadata recognizes the string version in the header', () => {
    const photos = Object.create(VRChatPhotos.prototype);
    assert.deepEqual(photos.lfsMetadataToObject('lfs|2|author:usr_1,Name|world:wrld_1,123,World'), {
        author: {id: 'usr_1', name: 'Name'},
        world: {id: 'wrld_1', instanceId: '123', name: 'World'}
    });
});

test('announcement updates for the same state run in order', async () => {
    const vrchat = Object.create(VRChat.prototype);
    const state = {};
    const events = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    vrchat.updateAnnStateStack = async id => {
        events.push('start ' + id);
        if (id === 'first') { await gate; }
        events.push('end ' + id);
        return id;
    };
    const first = vrchat.annStateStack('first', state);
    const second = vrchat.annStateStack('second', state);
    await Promise.resolve();
    release();
    assert.deepEqual(await Promise.all([first, second]), ['first', 'second']);
    assert.deepEqual(events, ['start first', 'end first', 'start second', 'end second']);
});
