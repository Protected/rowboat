//Simple EventEmitter that:
//  Executes all listeners (handlers) for an event in an asynchronous context
//  Executes all listeners serially
//  Allows listeners to interrupt propagation with stopPropagation()
//  Tells the .emit caller if the listener chain was interrupted or not

import logger from './Logger.js';

export default class AsyncEventEmitter {

     AsyncEventEmitter() {
         this._events = null;
     }   


    _addListener(type, listener, prepend) {
        if (typeof listener !== 'function') {
            throw new TypeError('"listener" argument must be a function');
        }

        if (!this._events) {
            this._events = {};
        } else if (this._events.newListener) {
            this.emit('newListener', {type, handler: listener});
        }
        
        const existing = this._events[type];

        if (!existing) {
            this._events[type] = listener;
        } else if (typeof existing === 'function') {
            if (existing === listener) { return; }
            this._events[type] = prepend ? [listener, existing] : [existing, listener];
        } else {
            if (existing.indexOf(listener) > -1) { return; }
            if (prepend) {
                existing.unshift(listener);
            } else {
                existing.push(listener);
            }
        }
    }


    addListener(type, listener, self) {
        if (typeof listener === "function" && self) { listener.ctx = self; }
        this._addListener(type, listener, false);
    };
    
    prependListener(type, listener, self) {
        if (typeof listener === "function" && self) { listener.ctx = self; }
        this._addListener(type, listener, true);
    };
    
    on(type, listener, self) {
        this.addListener(type, listener, self);
    }

    removeListener(type, listener) {
        const existing = this._events?.[type];
        if (existing === listener) {
            delete this._events[type];
        } else if (Array.isArray(existing)) {
            const remaining = existing.filter(handler => handler !== listener);
            if (remaining.length === 1) { this._events[type] = remaining[0]; }
            else if (remaining.length) { this._events[type] = remaining; }
            else { delete this._events[type]; }
        }
    }


    async emit(type, data = {}) {
        //Run the asynchronous listeners in asynchronous context so we can chain them
        //True means the event was fully processed; false means it was interrupted

        if (!this._events) { return true; }

        const handler = this._events[type];
        if (!handler) { return true; }

        let self = this;
        let stopped = false;
        const control = {stopPropagation: () => { stopped = true; }};
        
        try {
            if (typeof handler === 'function') {
                if (handler.ctx) { self = handler.ctx; }
                //Forcefully promisify listener and execute it
                await handler.call(self, data, control);
            } else {
                for (const listener of handler.slice()) {
                    if (listener.ctx) { self = listener.ctx; }
                    //Listeners must finish in order before propagation can continue.
                    // eslint-disable-next-line no-await-in-loop
                    await listener.call(self, data, control);
                    if (stopped) { break; }
                }
            }
        } catch (e) {
            logger.error("Exception while processing event '" + type + "': " + e + " " + e.stack);
            return false;
        }

        return !stopped;
    }

}
