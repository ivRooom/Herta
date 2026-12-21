import { describe, expect, it } from 'vitest';
import { countMora } from './mora.js';

describe('countMora (設計書 §3.2)', () => {
  it('通常のカナ 1 文字を 1 音と数える', () => {
    expect(countMora('カ')).toBe(1);
    expect(countMora('カクニン')).toBe(4);
  });

  it('促音「ッ」を 1 音と数える (ケッカ = 3)', () => {
    expect(countMora('ケッカ')).toBe(3);
    expect(countMora('ダッタ')).toBe(3);
  });

  it('撥音「ン」を 1 音と数える (コンナ = 3)', () => {
    expect(countMora('コンナ')).toBe(3);
  });

  it('長音「ー」を 1 音と数える (ラーメン = 4)', () => {
    expect(countMora('ラーメン')).toBe(4);
    expect(countMora('ケーキ')).toBe(3);
  });

  it('拗音は直前と合わせて 1 音と数える (チャ = 1、ガチャ = 2)', () => {
    expect(countMora('チャ')).toBe(1);
    expect(countMora('ガチャ')).toBe(2);
    expect(countMora('トウキョウ')).toBe(4);
  });

  it('小書き母音は直前と合わせて 1 音と数える (フォ = 1)', () => {
    expect(countMora('フォ')).toBe(1);
    expect(countMora('ストロベリー')).toBe(6);
  });
});
