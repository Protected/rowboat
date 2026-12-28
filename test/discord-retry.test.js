import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, Collection } from 'discord.js';

import { makeDiscordRequest } from '../environment/DiscordClient.js';
import EnvDiscord from '../environment/EnvDiscord.js';

function dnsError(code = 'EAI_AGAIN') {
    return new TypeError('fetch failed', {cause: Object.assign(new Error('lookup failed'), {code})});
}

test('Discord REST retries transient DNS failures for safe requests', async () => {
    let attempts = 0;
    const response = {status: 429};
    const result = await makeDiscordRequest('url', {method: 'GET'}, async () => {
        if (++attempts < 3) { throw dnsError(); }
        return response;
    });
    assert.equal(result, response);
    assert.equal(attempts, 3);
});

test('Discord REST limits retries and propagates other failures', async () => {
    await Promise.all([['HEAD', 'EAI_AGAIN', 3], ['POST', 'EAI_AGAIN', 1], ['GET', 'ENOTFOUND', 1]].map(async ([method, code, expected]) => {
        let attempts = 0;
        const error = dnsError(code);
        await assert.rejects(makeDiscordRequest('url', {method}, async () => {
            attempts++;
            throw error;
        }), actual => actual === error);
        assert.equal(attempts, expected);
    }));
});

test('Discord REST cancels retry backoff when the request is aborted', async () => {
    const controller = new AbortController();
    let attempts = 0;
    const request = makeDiscordRequest('url', {method: 'GET', signal: controller.signal}, async () => {
        attempts++;
        throw dnsError();
    });
    await Promise.resolve();
    controller.abort();
    await assert.rejects(request, {name: 'AbortError'});
    assert.equal(attempts, 1);
});

function createChannelEnvironment(fetchActiveThreads) {
    const env = Object.create(EnvDiscord.prototype);
    env._channels = Object.create(null);
    env._server = {
        channels: {cache: new Collection(), fetchActiveThreads},
        members: {cache: new Collection()}
    };
    return env;
}

test('Discord channel lookup uses cached channels, members and objects without fetching', async () => {
    const env = createChannelEnvironment(() => { throw new Error('unexpected fetch'); });
    const channel = {id: 'c', name: 'general', type: ChannelType.GuildText};
    const member = {id: 'm'};
    env._server.channels.cache.set(channel.id, channel);
    env._server.members.cache.set(member.id, member);
    assert.equal(await env.getActualChanFromTarget(channel), channel);
    assert.equal(await env.getActualChanFromTarget('c'), channel);
    assert.equal(await env.getActualChanFromTarget('general'), channel);
    assert.equal(await env.getActualChanFromTarget('m'), member);
});

test('Discord channel lookup shares concurrent thread fetches and retries after failure', async () => {
    let calls = 0;
    const thread = {id: 't', name: 'thread', type: ChannelType.PublicThread};
    const env = createChannelEnvironment(async () => {
        if (++calls === 1) { throw new Error('fetch failed'); }
        env._server.channels.cache.set(thread.id, thread);
    });
    const failures = await Promise.allSettled([env.getActualChanFromTarget('t'), env.getActualChanFromTarget('thread')]);
    assert.deepEqual(failures.map(result => result.status), ['rejected', 'rejected']);
    assert.equal(calls, 1);
    const results = await Promise.all([env.getActualChanFromTarget('t'), env.getActualChanFromTarget('thread')]);
    assert.deepEqual(results, [thread, thread]);
    assert.equal(calls, 2);
});
