import { redis } from '../../redis.ts';

export const orderChannel = (id: string) => `track:order:${id}`;
export const riderChannel = (id: string) => `track:rider:${id}`;

/** Call after the database commit. Streams also re-read every 15s, so a lost message heals. */
export const notifyOrder = (id: string) => redis.publish(orderChannel(id), '1').catch(() => {});

/** One Redis subscriber connection, shared by every open stream. */
export function createBus() {
  const sub = redis.duplicate();
  const listeners = new Map<string, Set<(message: string) => void>>();
  sub.on('error', (err) => console.error('Redis subscriber error', err.message));
  sub.on('message', (channel: string, message: string) => listeners.get(channel)?.forEach((fn) => fn(message)));

  return {
    async subscribe(channel: string, listener: (message: string) => void) {
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set.add(listener));
      await sub.subscribe(channel);
      return () => {
        set.delete(listener);
        if (!set.size && listeners.get(channel) === set) {
          listeners.delete(channel);
          sub.unsubscribe(channel).catch(() => {});
        }
      };
    },
    close: () => sub.disconnect(),
  };
}
