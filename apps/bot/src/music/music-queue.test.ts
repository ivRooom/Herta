import { describe, expect, it } from 'vitest';
import { MusicQueue, type QueuedTrack } from './music-queue.js';

function track(encoded: string): QueuedTrack {
  return {
    encoded,
    title: `title-${encoded}`,
    author: 'author',
    durationMs: 180_000,
    uri: null,
    requesterId: 'user-1',
  };
}

describe('MusicQueue', () => {
  it('追加した順に取り出せる', () => {
    const queue = new MusicQueue(10);
    expect(queue.enqueue([track('a'), track('b')])).toBe(2);
    expect(queue.size).toBe(2);
    expect(queue.shift()?.encoded).toBe('a');
    expect(queue.peek()?.encoded).toBe('b');
    expect(queue.shift()?.encoded).toBe('b');
    expect(queue.shift()).toBeNull();
  });

  it('上限を超えた分は追加されず、追加できた件数だけ返す', () => {
    const queue = new MusicQueue(2);
    expect(queue.enqueue([track('a'), track('b'), track('c')])).toBe(2);
    expect(queue.remainingCapacity).toBe(0);
    expect(queue.enqueue([track('d')])).toBe(0);
    expect(queue.list().map((t) => t.encoded)).toEqual(['a', 'b']);
  });

  it('clear で空になる', () => {
    const queue = new MusicQueue(10);
    queue.enqueue([track('a')]);
    queue.clear();
    expect(queue.size).toBe(0);
    expect(queue.list()).toEqual([]);
  });

  it('list は limit で切り取れる', () => {
    const queue = new MusicQueue(10);
    queue.enqueue([track('a'), track('b'), track('c')]);
    expect(queue.list(2).map((t) => t.encoded)).toEqual(['a', 'b']);
  });
});
