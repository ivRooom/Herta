import { describe, expect, it } from 'vitest';
import {
  idleGameSessionAction,
  isGameCountableStatus,
  isIdleStatus,
  shouldSeedGameSession,
} from './game-presence.js';

describe('game-presence (#1223 idle 除外)', () => {
  it('ゲームとして数える status は online / dnd のみ', () => {
    expect(isGameCountableStatus('online')).toBe(true);
    expect(isGameCountableStatus('dnd')).toBe(true);
    expect(isGameCountableStatus('idle')).toBe(false);
    expect(isGameCountableStatus('offline')).toBe(false);
    expect(isGameCountableStatus('invisible')).toBe(false);
    expect(isGameCountableStatus(undefined)).toBe(false);
    expect(isGameCountableStatus(null)).toBe(false);
  });

  it('isIdleStatus は idle のみ true', () => {
    expect(isIdleStatus('idle')).toBe(true);
    expect(isIdleStatus('online')).toBe(false);
    expect(isIdleStatus('dnd')).toBe(false);
    expect(isIdleStatus(undefined)).toBe(false);
  });

  it('(a) online / dnd から idle へ移るとセッションを締めて開始を抑止する', () => {
    expect(idleGameSessionAction('online', 'idle')).toBe('finish-and-suppress');
    expect(idleGameSessionAction('dnd', 'idle')).toBe('finish-and-suppress');
    // 旧 status が取れない場合も、idle 側へ倒して締める（加算は
    // finishGameSession 側でセッションが無ければ no-op）。
    expect(idleGameSessionAction(undefined, 'idle')).toBe('finish-and-suppress');
    expect(idleGameSessionAction('offline', 'idle')).toBe('finish-and-suppress');
  });

  it('(d) idle 継続中はゲームが変わっても開始しない', () => {
    expect(idleGameSessionAction('idle', 'idle')).toBe('suppress');
  });

  it('(b)(c) idle から復帰したら従来処理へ委ね、復帰時点のゲームで再開できる', () => {
    // 復帰は 'process'（従来の同一性比較＋ensure/start）。セッションは
    // idle 遷移で締められているため、同じゲームでも新規に張り直され、
    // idle 中に変わったゲームがあればそのゲームで開始される。
    expect(idleGameSessionAction('idle', 'online')).toBe('process');
    expect(idleGameSessionAction('idle', 'dnd')).toBe('process');
    expect(idleGameSessionAction('idle', 'offline')).toBe('process');
  });

  it('idle が絡まない遷移は従来処理のまま', () => {
    expect(idleGameSessionAction('online', 'online')).toBe('process');
    expect(idleGameSessionAction('online', 'dnd')).toBe('process');
    expect(idleGameSessionAction('dnd', 'online')).toBe('process');
    expect(idleGameSessionAction('online', 'offline')).toBe('process');
    expect(idleGameSessionAction(undefined, 'online')).toBe('process');
  });

  it('起動時の種まきは idle から開始しない', () => {
    expect(shouldSeedGameSession('online')).toBe(true);
    expect(shouldSeedGameSession('dnd')).toBe(true);
    expect(shouldSeedGameSession('idle')).toBe(false);
    expect(shouldSeedGameSession('offline')).toBe(false);
    expect(shouldSeedGameSession(undefined)).toBe(false);
  });
});
