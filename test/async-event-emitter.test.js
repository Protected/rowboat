import test from 'node:test';
import assert from 'node:assert/strict';

import AsyncEventEmitter from '../src/AsyncEventEmitter.js';

test('listeners receive one object with the original context', async () => {
    const emitter = new AsyncEventEmitter();
    const context = {};
    const data = {value: 42};
    let received;
    emitter.on('example', function({value}) {
        assert.equal(this, context);
        received = value;
    }, context);
    emitter.on('example', object => { assert.equal(object, data); });
    assert.equal(await emitter.emit('example', data), true);
    assert.equal(received, 42);
});

test('listeners are awaited in order and can interrupt propagation', async () => {
    const emitter = new AsyncEventEmitter();
    const order = [];
    emitter.on('example', async ({value}, {stopPropagation}) => {
        await Promise.resolve();
        order.push(value);
        assert.equal(stopPropagation(), undefined);
    });
    emitter.on('example', () => { order.push('unexpected'); });
    assert.equal(await emitter.emit('example', {value: 'first'}), false);
    assert.deepEqual(order, ['first']);
});

test('return values do not stop propagation', async () => {
    const emitter = new AsyncEventEmitter();
    const order = [];
    emitter.on('example', async () => { order.push('first'); return true; });
    emitter.on('example', () => { order.push('second'); });
    assert.equal(await emitter.emit('example'), true);
    assert.deepEqual(order, ['first', 'second']);
});

test('stopping a single listener reports interruption without affecting other emissions', async () => {
    const emitter = new AsyncEventEmitter();
    emitter.on('example', ({stop}, {stopPropagation}) => {
        if (stop) { stopPropagation(); }
    });
    assert.deepEqual(await Promise.all([
        emitter.emit('example', {stop: true}),
        emitter.emit('example', {stop: false})
    ]), [false, true]);
});

test('newListener exposes the event type and handler in an object', () => {
    const emitter = new AsyncEventEmitter();
    const handler = () => {};
    let registration;
    emitter.on('newListener', data => { registration = data; });
    emitter.on('example', handler);
    assert.deepEqual(registration, {type: 'example', handler});
});
