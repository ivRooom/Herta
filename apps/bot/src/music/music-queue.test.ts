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

  it('removeAt は指定位置を取り除き、範囲外は null', () => {
    const queue = new MusicQueue(10);
    queue.enqueue([track('a'), track('b'), track('c')]);
    expect(queue.removeAt(1)?.encoded).toBe('b');
    expect(queue.list().map((t) => t.encoded)).toEqual(['a', 'c']);
    expect(queue.removeAt(2)).toBeNull();
    expect(queue.removeAt(-1)).toBeNull();
    expect(queue.removeAt(0.5)).toBeNull();
  });

  it('shuffle は要素の集合を保ったまま並び替える', () => {
    const queue = new MusicQueue(10);
    queue.enqueue([track('a'), track('b'), track('c'), track('d')]);
    // 常に 0 を返す乱数では Fisher–Yates で各要素が先頭と入れ替わる
    queue.shuffle(() => 0);
    const result = queue.list().map((t) => t.encoded);
    expect([...result].sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(result).toEqual(['b', 'c', 'd', 'a']);
  });

  it('shuffle は1件以下でも壊れない', () => {
    const queue = new MusicQueue(10);
    queue.shuffle();
    queue.enqueue([track('a')]);
    queue.shuffle();
    expect(queue.list().map((t) => t.encoded)).toEqual(['a']);
  });
});
