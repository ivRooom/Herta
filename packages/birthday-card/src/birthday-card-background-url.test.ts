import { BIRTHDAY_CARD_BACKGROUND_MAX_BYTES } from '@herta/shared';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchBirthdayCardBackgroundImage,
  isPublicIpAddress,
  type BirthdayCardBackgroundFetchDependencies,
} from './birthday-card-background-url.js';

const BACKGROUND_URL = 'https://media.example.invalid/birthday/background.png';
const PUBLIC_IP = '93.184.216.34';

const publicDns: BirthdayCardBackgroundFetchDependencies = {
  resolveHost: async () => [PUBLIC_IP],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchBirthdayCardBackgroundImage', () => {
  it('httpsの有効な画像を取得して背景bytesとして採用する', async () => {
    const png = await createSolidPng(12, 34, 56);
    stubFetch(async () => new Response(toBody(png), { status: 200 }));

    const result = await fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns);

    expect(result).not.toBeNull();
    expect(result?.equals(png)).toBe(true);
  });

  it('https以外のURLはfetchせずに拒否する', async () => {
    const fetchMock = stubFetch(async () => new Response(null, { status: 200 }));

    await expect(
      fetchBirthdayCardBackgroundImage(
        'http://media.example.invalid/birthday/background.png',
        publicDns,
      ),
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('URLとして解釈できない文字列は拒否する', async () => {
    const fetchMock = stubFetch(async () => new Response(null, { status: 200 }));

    await expect(fetchBirthdayCardBackgroundImage('not a url', publicDns)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('リダイレクト先がhttpsでなければ拒否する', async () => {
    const png = await createSolidPng(12, 34, 56);
    stubFetch(
      async () =>
        ({
          ok: true,
          status: 200,
          url: 'http://media.example.invalid/birthday/background.png',
          headers: new Headers(),
          body: new Response(toBody(png)).body,
        }) as unknown as Response,
    );

    await expect(fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns)).resolves.toBeNull();
  });

  it('通信に失敗したらnullを返してフォールバック可能にする', async () => {
    stubFetch(async () => {
      throw new Error('network down');
    });

    await expect(fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns)).resolves.toBeNull();
  });

  it('HTTPエラーならnullを返す', async () => {
    stubFetch(async () => new Response('not found', { status: 404 }));

    await expect(fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns)).resolves.toBeNull();
  });

  it('画像でないバイト列は採用しない', async () => {
    stubFetch(
      async () =>
        new Response(new TextEncoder().encode('<html>not an image</html>'), { status: 200 }),
    );

    await expect(fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns)).resolves.toBeNull();
  });

  it('headerだけ有効な切断PNGはsharpでdecodeできないため採用しない', async () => {
    const truncatedPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB', 'base64');
    stubFetch(async () => new Response(toBody(truncatedPng), { status: 200 }));

    await expect(fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns)).resolves.toBeNull();
  });

  it('宣言されたサイズが上限を超える場合は採用しない', async () => {
    const png = await createSolidPng(12, 34, 56);
    stubFetch(
      async () =>
        new Response(toBody(png), {
          status: 200,
          headers: { 'content-length': String(BIRTHDAY_CARD_BACKGROUND_MAX_BYTES + 1) },
        }),
    );

    await expect(fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns)).resolves.toBeNull();
  });

  it('実ボディが上限を超える場合は採用しない', async () => {
    const oversized = Buffer.alloc(BIRTHDAY_CARD_BACKGROUND_MAX_BYTES + 1, 1);
    stubFetch(async () => new Response(toBody(oversized), { status: 200 }));

    await expect(fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns)).resolves.toBeNull();
  });

  describe('SSRF 対策 (宛先検証とリダイレクト検証)', () => {
    it('プライベートIPリテラル宛先はfetchせずに拒否する', async () => {
      const fetchMock = stubFetch(async () => new Response(null, { status: 200 }));

      await expect(
        fetchBirthdayCardBackgroundImage('https://10.0.0.5/bg.png', publicDns),
      ).resolves.toBeNull();
      await expect(
        fetchBirthdayCardBackgroundImage('https://127.0.0.1/bg.png', publicDns),
      ).resolves.toBeNull();
      await expect(
        fetchBirthdayCardBackgroundImage('https://169.254.169.254/bg.png', publicDns),
      ).resolves.toBeNull();
      await expect(
        fetchBirthdayCardBackgroundImage('https://[::1]/bg.png', publicDns),
      ).resolves.toBeNull();
      await expect(
        fetchBirthdayCardBackgroundImage('https://[::ffff:10.0.0.5]/bg.png', publicDns),
      ).resolves.toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('localhost 宛先はfetchせずに拒否する', async () => {
      const fetchMock = stubFetch(async () => new Response(null, { status: 200 }));

      await expect(
        fetchBirthdayCardBackgroundImage('https://localhost/bg.png', publicDns),
      ).resolves.toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('ホスト名の解決先がプライベートなら拒否する', async () => {
      const fetchMock = stubFetch(async () => new Response(null, { status: 200 }));

      await expect(
        fetchBirthdayCardBackgroundImage(BACKGROUND_URL, {
          resolveHost: async () => ['192.168.1.10'],
        }),
      ).resolves.toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('解決先に公開とプライベートが混ざっていたら拒否する', async () => {
      const fetchMock = stubFetch(async () => new Response(null, { status: 200 }));

      await expect(
        fetchBirthdayCardBackgroundImage(BACKGROUND_URL, {
          resolveHost: async () => [PUBLIC_IP, '10.0.0.5'],
        }),
      ).resolves.toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('DNS解決に失敗したら拒否する (fail-closed)', async () => {
      const fetchMock = stubFetch(async () => new Response(null, { status: 200 }));

      await expect(
        fetchBirthdayCardBackgroundImage(BACKGROUND_URL, {
          resolveHost: async () => {
            throw new Error('ENOTFOUND');
          },
        }),
      ).resolves.toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('DNS解決が共有deadlineを超えたら待たずに拒否する', async () => {
      const fetchMock = stubFetch(async () => new Response(null, { status: 200 }));

      await expect(
        fetchBirthdayCardBackgroundImage(BACKGROUND_URL, {
          // 解決が終わらない resolver でも、signal の期限で打ち切る
          resolveHost: () => new Promise<string[]>(() => {}),
          signal: AbortSignal.timeout(50),
        }),
      ).resolves.toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('DNS解決には共有deadlineのsignalが渡る', async () => {
      const png = await createSolidPng(12, 34, 56);
      stubFetch(async () => new Response(toBody(png), { status: 200 }));
      const signal = AbortSignal.timeout(5_000);
      let receivedSignal: AbortSignal | undefined;
      const result = await fetchBirthdayCardBackgroundImage(BACKGROUND_URL, {
        resolveHost: async (_hostname, resolveSignal) => {
          receivedSignal = resolveSignal;
          return [PUBLIC_IP];
        },
        signal,
      });
      expect(result?.equals(png)).toBe(true);
      expect(receivedSignal).toBe(signal);
    });

    it('特殊用途IPv6リテラル宛先はfetchせずに拒否する', async () => {
      const fetchMock = stubFetch(async () => new Response(null, { status: 200 }));

      await expect(
        fetchBirthdayCardBackgroundImage('https://[fec0::1]/bg.png', publicDns),
      ).resolves.toBeNull();
      await expect(
        fetchBirthdayCardBackgroundImage('https://[2002:a00:5::]/bg.png', publicDns),
      ).resolves.toBeNull();
      await expect(
        fetchBirthdayCardBackgroundImage('https://[::a00:5]/bg.png', publicDns),
      ).resolves.toBeNull();
      await expect(
        fetchBirthdayCardBackgroundImage('https://[64:ff9b:1::a00:5]/bg.png', publicDns),
      ).resolves.toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('リダイレクト先がプライベート宛先なら、その先をfetchせずに拒否する', async () => {
      const fetchMock = stubFetch(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://10.0.0.5/bg.png' },
          }),
      );

      await expect(fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns)).resolves.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('リダイレクト先がhttpなら、その先をfetchせずに拒否する', async () => {
      const fetchMock = stubFetch(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://media.example.invalid/bg.png' },
          }),
      );

      await expect(fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns)).resolves.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('公開httpsへのリダイレクトは検証したうえで追従する', async () => {
      const png = await createSolidPng(12, 34, 56);
      let calls = 0;
      stubFetch(async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://cdn.example.invalid/bg.png' },
          });
        }
        return new Response(toBody(png), { status: 200 });
      });

      const result = await fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns);
      expect(result?.equals(png)).toBe(true);
      expect(calls).toBe(2);
    });

    it('リダイレクトが上限を超えたら拒否する', async () => {
      const fetchMock = stubFetch(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://media.example.invalid/loop.png' },
          }),
      );

      await expect(fetchBirthdayCardBackgroundImage(BACKGROUND_URL, publicDns)).resolves.toBeNull();
      // hop 0..MAX (inclusive) = MAX + 1 requests before the cap returns null
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });
  });
});

describe('isPublicIpAddress', () => {
  it('公開アドレスを受け付ける', () => {
    expect(isPublicIpAddress('93.184.216.34')).toBe(true);
    expect(isPublicIpAddress('8.8.8.8')).toBe(true);
    expect(isPublicIpAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(true);
    expect(isPublicIpAddress('::ffff:8.8.8.8')).toBe(true);
    // 6to4 (2002::/16) は埋め込み IPv4 が公開なら受け付ける
    expect(isPublicIpAddress('2002:808:808::')).toBe(true);
    // IPv4-compatible (::/96) も埋め込み IPv4 が公開なら受け付ける
    expect(isPublicIpAddress('::808:808')).toBe(true);
    // NAT64 well-known (64:ff9b::/96) も埋め込み IPv4 が公開なら受け付ける
    expect(isPublicIpAddress('64:ff9b::808:808')).toBe(true);
    // IPv4-translated (::ffff:0:0:0/96) も埋め込み IPv4 が公開なら受け付ける
    expect(isPublicIpAddress('::ffff:0:808:808')).toBe(true);
    // 特殊用途プレフィックスの境界の外側は受け付ける
    expect(isPublicIpAddress('2001:2:1::1')).toBe(true); // 2001:2::/48 の外
    expect(isPublicIpAddress('3fff:1000::1')).toBe(true); // 3fff::/20 の外
  });

  it('非公開・特殊用途アドレスを拒否する', () => {
    for (const address of [
      '0.0.0.0',
      '10.0.0.5',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.0.0.1',
      '192.0.2.1',
      '192.168.1.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      '::ffff:10.0.0.5',
      '::ffff:127.0.0.1',
      '64:ff9b::a00:5',
      '64:ff9b:1::a00:5',
      '64:ff9b:1::808:808',
      'fec0::1',
      '2002:a00:5::',
      '2002:7f00:1::',
      '::a00:5',
      '::7f00:1',
      '100::1',
      '2001:2::1',
      '2001:2:0:ffff::1',
      '3fff::1',
      '3fff:fff::1',
      '::ffff:0:a00:5',
      '::ffff:0:7f00:1',
      '2001:db8::1',
      '2001::1',
      'fc00::1',
      'fd00::1',
      'fe80::1',
      'ff02::1',
      'not-an-ip',
    ]) {
      expect(isPublicIpAddress(address), address).toBe(false);
    }
  });
});

function toBody(bytes: Buffer): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function stubFetch(impl: (input: unknown) => Promise<Response>) {
  const fetchMock = vi.fn(impl);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function createSolidPng(r: number, g: number, b: number): Promise<Buffer> {
  return sharp({
    create: { width: 100, height: 50, channels: 3, background: { r, g, b } },
  })
    .png()
    .toBuffer();
}
