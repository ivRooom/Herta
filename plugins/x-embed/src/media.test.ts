import { describe, expect, it, vi } from 'vitest';
import {
  MAX_ATTACHMENT_BYTES,
  buildAttachmentFileName,
  downloadMediaFile,
  isKnownTooLarge,
  pickMediaCandidates,
  type BinaryFetchLike,
} from './media.js';
import type { TweetMedia } from './service.js';

const MB = 1024 * 1024;

function videoMedia(overrides: Partial<TweetMedia> = {}): TweetMedia {
  return {
    type: 'video',
    imageUrl: 'https://pbs.twimg.com/media/thumb.jpg',
    fileUrl: 'https://video.twimg.com/high.mp4',
    fileSizeBytes: 30 * MB,
    renditions: [
      { url: 'https://video.twimg.com/mid.mp4', sizeBytes: 10 * MB },
      { url: 'https://video.twimg.com/low.mp4', sizeBytes: 3 * MB },
    ],
    ...overrides,
  };
}

describe('pickMediaCandidates', () => {
  it('上限に収まる最大の候補を先にする', () => {
    expect(pickMediaCandidates(videoMedia(), MAX_ATTACHMENT_BYTES)).toEqual([
      'https://video.twimg.com/mid.mp4',
      'https://video.twimg.com/low.mp4',
    ]);
  });

  it('サイズ不明の候補は最後に回す', () => {
    const media = videoMedia({ fileSizeBytes: null, renditions: [] });
    expect(pickMediaCandidates(media, MAX_ATTACHMENT_BYTES)).toEqual([
      'https://video.twimg.com/high.mp4',
    ]);
  });

  it('重複URLは後続候補の判明サイズを引き継ぐ', () => {
    const media = videoMedia({
      fileUrl: 'https://video.twimg.com/a.mp4',
      fileSizeBytes: null,
      renditions: [
        { url: 'https://video.twimg.com/a.mp4', sizeBytes: 10 * MB },
        { url: 'https://video.twimg.com/b.mp4', sizeBytes: 3 * MB },
      ],
    });
    // A のサイズ (10MiB) が引き継がれるため、サイズ不明扱いではなく最大の適合候補として先に来る
    expect(pickMediaCandidates(media, MAX_ATTACHMENT_BYTES)).toEqual([
      'https://video.twimg.com/a.mp4',
      'https://video.twimg.com/b.mp4',
    ]);
  });
});

describe('isKnownTooLarge', () => {
  it('全候補が上限超なら true、サイズ不明が混ざれば false', () => {
    expect(isKnownTooLarge(videoMedia({ renditions: [] }), MAX_ATTACHMENT_BYTES)).toBe(true);
    expect(isKnownTooLarge(videoMedia(), MAX_ATTACHMENT_BYTES)).toBe(false);
    expect(
      isKnownTooLarge(videoMedia({ fileSizeBytes: null, renditions: [] }), MAX_ATTACHMENT_BYTES),
    ).toBe(false);
  });
});

function binaryResponse(bytes: number, contentLength?: string): BinaryFetchLike {
  return vi.fn<BinaryFetchLike>(async () => ({
    ok: true,
    status: 200,
    headers: {
      get: (name: string) => (name === 'content-length' ? (contentLength ?? null) : null),
    },
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  }));
}

describe('downloadMediaFile', () => {
  it('上限に収まる候補をダウンロードする', async () => {
    const result = await downloadMediaFile(videoMedia(), '20', {
      fetchFn: binaryResponse(1024, '1024'),
    });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.file.sizeBytes).toBe(1024);
      expect(result.file.name).toBe('mid.mp4');
    }
  });

  it('全候補が上限超ならダウンロードせず too-large', async () => {
    const fetchFn = binaryResponse(10);
    const result = await downloadMediaFile(videoMedia({ renditions: [] }), '20', { fetchFn });
    expect(result).toEqual({ status: 'too-large' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('Content-Length が上限超なら本文を読まずに諦める', async () => {
    const media = videoMedia({ fileSizeBytes: null, renditions: [] });
    const result = await downloadMediaFile(media, '20', {
      fetchFn: binaryResponse(10, String(30 * MB)),
    });
    expect(result).toEqual({ status: 'too-large' });
  });

  it('取得失敗は unavailable', async () => {
    const fetchFn = vi.fn<BinaryFetchLike>(async () => ({
      ok: false,
      status: 404,
      arrayBuffer: async () => new ArrayBuffer(0),
    }));
    const media = videoMedia({ fileSizeBytes: null, renditions: [] });
    await expect(downloadMediaFile(media, '20', { fetchFn })).resolves.toEqual({
      status: 'unavailable',
    });
  });

  it('ストリーム読みでも上限を超えたらキャンセルして too-large', async () => {
    const cancel = vi.fn(async () => undefined);
    const chunks = [new Uint8Array(60), new Uint8Array(60), new Uint8Array(60)];
    const fetchFn = vi.fn<BinaryFetchLike>(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: {
        getReader: () => {
          let index = 0;
          return {
            read: async () =>
              index < chunks.length
                ? { done: false, value: chunks[index++] }
                : { done: true, value: undefined },
            cancel,
          };
        },
        cancel,
      },
      arrayBuffer: async () => new Uint8Array(180).buffer,
    }));
    const media = videoMedia({ fileSizeBytes: null, renditions: [] });
    const result = await downloadMediaFile(media, '20', { fetchFn, maxBytes: 100 });
    expect(result).toEqual({ status: 'too-large' });
    expect(cancel).toHaveBeenCalled();
  });

  it('破棄する応答本文はキャンセルする (エラー応答・Content-Length超過)', async () => {
    const media = videoMedia({ fileSizeBytes: null, renditions: [] });

    const errorCancel = vi.fn(async () => undefined);
    const errorFetch = vi.fn<BinaryFetchLike>(async () => ({
      ok: false,
      status: 500,
      body: {
        getReader: () => {
          throw new Error('not used');
        },
        cancel: errorCancel,
      },
      arrayBuffer: async () => new ArrayBuffer(0),
    }));
    await expect(downloadMediaFile(media, '20', { fetchFn: errorFetch })).resolves.toEqual({
      status: 'unavailable',
    });
    expect(errorCancel).toHaveBeenCalledTimes(1);

    const largeCancel = vi.fn(async () => undefined);
    const largeFetch = vi.fn<BinaryFetchLike>(async () => ({
      ok: true,
      status: 200,
      headers: { get: (name: string) => (name === 'content-length' ? String(30 * MB) : null) },
      body: {
        getReader: () => {
          throw new Error('not used');
        },
        cancel: largeCancel,
      },
      arrayBuffer: async () => new ArrayBuffer(0),
    }));
    await expect(downloadMediaFile(media, '20', { fetchFn: largeFetch })).resolves.toEqual({
      status: 'too-large',
    });
    expect(largeCancel).toHaveBeenCalledTimes(1);
  });
});

describe('buildAttachmentFileName', () => {
  it('URL末尾のファイル名を安全化して使う', () => {
    expect(
      buildAttachmentFileName(
        'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/1280x720/abc.mp4?tag=12',
        'video',
        '20',
      ),
    ).toBe('abc.mp4');
    expect(
      buildAttachmentFileName('https://pbs.twimg.com/media/XYZ.jpg?name=orig', 'photo', '20'),
    ).toBe('XYZ.jpg');
  });

  it('ファイル名が取れない場合は既定名を作る', () => {
    expect(buildAttachmentFileName('https://example.com/', 'video', '20')).toBe('x-media-20.mp4');
    expect(buildAttachmentFileName('not a url', 'photo', '20')).toBe('x-media-20.jpg');
  });
});
