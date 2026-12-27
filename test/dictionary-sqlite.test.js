import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

import DictionaryGame from '../behavior/DictionaryGame.js';

test('dictionary database creates, reads, and removes entries with SQLite', async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'rowboat-dictionary-'));
    const game = Object.create(DictionaryGame.prototype);
    game.dataPath = () => directory + sep;
    game.param = () => 'dictionary.db';
    game.log = () => {};
    t.after(async () => {
        if (game._db) {
            await new Promise((resolve, reject) => game._db.close(err => err ? reject(err) : resolve()));
        }
        await rm(directory, {recursive: true, force: true});
    });

    game._db = await game.connectDb();
    const entry = {userid: 42, language: 'en', category: 'test', left: "it's", right: 'it is'};
    assert.equal(await game.addToDictionary('chat', [entry]), 1);
    assert.deepEqual(await game.dictionaryList('chat', {}), [
        {userid: 42, language: 'en', category: 'test'}
    ]);
    assert.deepEqual(await game.dictionaryContents('chat', {category: 'test'}), [
        {category: 'test', left: "it's", right: 'it is'}
    ]);
    assert.equal(await game.removeFromDictionary('chat', [{userid: 42, left: "it's"}]), 1);
    assert.deepEqual(await game.dictionaryContents('chat', {}), []);
});
