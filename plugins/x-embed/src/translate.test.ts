import { describe, expect, it, vi } from 'vitest';
import {
  isJapaneseLanguage,
  parseTranslateResponse,
  translateText,
  type HttpFetchLike,
} from './translate.js';

// 2026-12-19 に実エンドポイントで確認した形式のフィクスチャ
const gtxPayload = [
  [
    ['私のお気に入り\n', 'My favorites\n', null, null, 3],
    ['自由にリストを作成してください', 'Feel free to make your list', null, null, 3],
  ],
  null,
  'en',
];

describe('parseTranslateResponse', () => {
  it('セグメントを連結し、検出言語を返す', () => {
    expect(parseTranslateResponse(gtxPayload)).toEqual({
      translatedText: '私のお気に入り\n自由にリストを作成してください',
      detectedLanguage: 'en',
    });
  });

  it('想定外の形式は null', () => {
    expect(parseTranslateResponse(null)).toBeNull();
    expect(parseTranslateResponse({})).toBeNull();
    expect(parseTranslateResponse([[]])).toBeNull();
    expect(parseTranslateResponse([[[]]])).toBeNull();
  });
});

describe('translateText', () => {
  it('gtx エンドポイントを叩いて翻訳する', async () => {
    const fetchFn = vi.fn<HttpFetchLike>(async () => ({
      ok: true,
      status: 200,
      json: async () => gtxPayload,
    }));
    const result = await translateText('My favorites', { fetchFn });
    expect(result?.translatedText).toContain('私のお気に入り');
    const url = fetchFn.mock.calls[0]?.[0] ?? '';
    expect(url).toContain('translate.googleapis.com/translate_a/single');
    expect(url).toContain('tl=ja');
  });

  it('HTTP失敗時は応答本文をキャンセルして null', async () => {
    const cancel = vi.fn(async () => undefined);
    const ngFetch = vi.fn<HttpFetchLike>(async () => ({
      ok: false,
      status: 500,
      body: { cancel },
      json: async () => null,
    }));
    await expect(translateText('hello', { fetchFn: ngFetch })).resolves.toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('HTTP失敗・例外時は null (fail-soft)', async () => {
    const ngFetch = vi.fn<HttpFetchLike>(async () => ({
      ok: false,
      status: 429,
      json: async () => null,
    }));
    await expect(translateText('hello', { fetchFn: ngFetch })).resolves.toBeNull();
    const throwFetch = vi.fn<HttpFetchLike>(async () => {
      throw new Error('network down');
    });
    await expect(translateText('hello', { fetchFn: throwFetch })).resolves.toBeNull();
    await expect(translateText('   ', { fetchFn: ngFetch })).resolves.toBeNull();
  });
});

describe('isJapaneseLanguage', () => {
  it('ja / ja-JP を日本語と判定する', () => {
    expect(isJapaneseLanguage('ja')).toBe(true);
    expect(isJapaneseLanguage('ja-JP')).toBe(true);
    expect(isJapaneseLanguage('en')).toBe(false);
    expect(isJapaneseLanguage(null)).toBe(false);
    expect(isJapaneseLanguage(undefined)).toBe(false);
  });
});
