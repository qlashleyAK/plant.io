import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CameraRecord,
  DEFAULT_INTERVAL_SECONDS,
  MAX_INTERVAL_SECONDS,
  MIN_INTERVAL_SECONDS,
  clampIntervalSeconds,
  computeBackoffMs,
  formatFilenameTimestamp,
  formatSqliteUtc,
  isValidJpeg,
  sanitizeFilenameSegment,
  validateCaptureCamera,
} from '../src/validation';
import { loadConfig } from '../src/index';

function makeCamera(overrides: Partial<CameraRecord> = {}): CameraRecord {
  return {
    id: 'cam-test-1',
    name: 'Test Camera',
    type: 'ip',
    url: 'http://camera-plants:8080/snapshot.jpg',
    device_index: null,
    resolution_w: null,
    resolution_h: null,
    enabled: 1,
    ...overrides,
  };
}

function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const previous = new Map<string, string | undefined>();
  for (const key of Object.keys(vars)) {
    previous.set(key, process.env[key]);
    const nextValue = vars[key];
    if (nextValue === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = nextValue;
    }
  }

  try {
    fn();
  } finally {
    for (const [key, prevValue] of previous.entries()) {
      if (prevValue === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prevValue;
      }
    }
  }
}

describe('validateCaptureCamera', () => {
  describe('USB cameras', () => {
    it('accepts valid device_index (0..64) and resolution bounds (160..7680 x 120..4320)', () => {
      const minCase = validateCaptureCamera(
        makeCamera({
          type: 'usb',
          url: null,
          device_index: 0,
          resolution_w: 160,
          resolution_h: 120,
        }),
        undefined,
      );
      assert.deepEqual(minCase, {
        ok: true,
        source: {
          type: 'usb',
          devicePath: '/dev/video0',
          deviceIndex: 0,
          resolutionW: 160,
          resolutionH: 120,
        },
      });

      const typicalCase = validateCaptureCamera(
        makeCamera({
          type: 'usb',
          url: null,
          device_index: 2,
          resolution_w: 1920,
          resolution_h: 1080,
        }),
        undefined,
      );
      assert.deepEqual(typicalCase, {
        ok: true,
        source: {
          type: 'usb',
          devicePath: '/dev/video2',
          deviceIndex: 2,
          resolutionW: 1920,
          resolutionH: 1080,
        },
      });

      const maxCase = validateCaptureCamera(
        makeCamera({
          type: 'usb',
          url: null,
          device_index: 64,
          resolution_w: 7680,
          resolution_h: 4320,
        }),
        undefined,
      );
      assert.deepEqual(maxCase, {
        ok: true,
        source: {
          type: 'usb',
          devicePath: '/dev/video64',
          deviceIndex: 64,
          resolutionW: 7680,
          resolutionH: 4320,
        },
      });
    });

    it('rejects invalid device_index (negative, fractional, string, null, NaN, out-of-range)', () => {
      const invalidIndices: unknown[] = [
        -1,
        -100,
        65,
        1024,
        0.5,
        2.1,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        '0',
        '2',
        null,
        undefined,
      ];

      for (const badIndex of invalidIndices) {
        const result = validateCaptureCamera(
          makeCamera({
            type: 'usb',
            device_index: badIndex as number | null | undefined,
            resolution_w: 1280,
            resolution_h: 720,
          }),
          undefined,
        );
        assert.equal(result.ok, false, `Expected device_index=${String(badIndex)} to fail`);
        if (!result.ok) {
          assert.match(result.error, /device_index/i);
        }
      }
    });

    it('rejects invalid resolution_w (below 160, above 7680, fractional, negative, string, null)', () => {
      const invalidWidths: unknown[] = [
        -640,
        0,
        159,
        7681,
        640.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        '1920',
        null,
        undefined,
      ];

      for (const badW of invalidWidths) {
        const result = validateCaptureCamera(
          makeCamera({
            type: 'usb',
            device_index: 0,
            resolution_w: badW as number | null | undefined,
            resolution_h: 720,
          }),
          undefined,
        );
        assert.equal(result.ok, false, `Expected resolution_w=${String(badW)} to fail`);
        if (!result.ok) {
          assert.match(result.error, /resolution_w/i);
        }
      }
    });

    it('rejects invalid resolution_h (below 120, above 4320, fractional, negative, string, null)', () => {
      const invalidHeights: unknown[] = [
        -480,
        0,
        119,
        4321,
        1080.25,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        '1080',
        null,
        undefined,
      ];

      for (const badH of invalidHeights) {
        const result = validateCaptureCamera(
          makeCamera({
            type: 'usb',
            device_index: 0,
            resolution_w: 1280,
            resolution_h: badH as number | null | undefined,
          }),
          undefined,
        );
        assert.equal(result.ok, false, `Expected resolution_h=${String(badH)} to fail`);
        if (!result.ok) {
          assert.match(result.error, /resolution_h/i);
        }
      }
    });
  });

  describe('IP and MJPEG cameras', () => {
    const httpTypes = ['ip', 'mjpeg'] as const;

    it('allows valid http and https URLs including camera-plants and camera-roots', () => {
      const validUrls = [
        'http://camera-plants/snapshot.jpg',
        'http://camera-plants:8080/mjpeg?quality=90',
        'https://camera-roots/capture.jpg',
        'https://camera-roots:8443/stream/video.mjpg',
        'http://198.51.100.25:8081/snap.jpg',
        'https://cam.example.test/api/v1/frame',
        '  http://camera-plants/trimmed.jpg  ',
      ];

      for (const camType of httpTypes) {
        for (const url of validUrls) {
          const result = validateCaptureCamera(makeCamera({ type: camType, url }), undefined);
          assert.equal(result.ok, true, `Expected ${camType} URL "${url}" to be valid`);
          if (result.ok) {
            assert.equal(result.source.type, camType);
            if (result.source.type === 'ip' || result.source.type === 'mjpeg') {
              assert.equal(result.source.url, new URL(url.trim()).href);
            }
          }
        }
      }
    });

    it('blocks non-HTTP(S) schemes such as file://, gopher://, rtsp://, and rtsps://', () => {
      const disallowedSchemeUrls = [
        'file:///etc/passwd',
        'file://camera-plants/etc/passwd',
        'gopher://camera-plants:70/_GET',
        'rtsp://camera-plants:554/stream1',
        'rtsps://camera-roots:322/stream1',
        'ftp://camera-plants/image.jpg',
        'data:image/jpeg;base64,/9j/4AAQ',
      ];

      for (const camType of httpTypes) {
        for (const url of disallowedSchemeUrls) {
          const result = validateCaptureCamera(makeCamera({ type: camType, url }), undefined);
          assert.equal(result.ok, false, `Expected ${camType} to reject "${url}"`);
          if (!result.ok) {
            assert.match(result.error, /protocol/i);
          }
        }
      }
    });

    it('blocks leading "-" CLI argument injection and control characters', () => {
      const injectionInputs = [
        '-i /etc/passwd',
        '-http://camera-plants/snap.jpg',
        '   -protocol_whitelist file',
        'http://camera-plants/snap.jpg\n',
        'http://camera-plants/snap.jpg\r\nX-Injected: 1',
        'http://camera-plants/\u0000snap.jpg',
        'http://camera-plants/snap\u007f.jpg',
      ];

      for (const camType of httpTypes) {
        for (const url of injectionInputs) {
          const result = validateCaptureCamera(makeCamera({ type: camType, url }), undefined);
          assert.equal(result.ok, false, `Expected ${camType} to reject injected URL "${JSON.stringify(url)}"`);
        }
      }
    });

    it('blocks loopback, unspecified, link-local, and cloud metadata addresses', () => {
      const blockedNetworkUrls = [
        'http://127.0.0.1/snap.jpg',
        'http://127.0.0.2:8080/snap.jpg',
        'http://127.255.255.254/snap.jpg',
        'http://127.1/snap.jpg',
        'http://0x7f000001/snap.jpg',
        'http://2130706433/snap.jpg',
        'http://0177.0.0.1/snap.jpg',
        'http://[::1]/snap.jpg',
        'http://[::1]:8080/snap.jpg',
        'http://[::]/snap.jpg',
        'http://[::ffff:127.0.0.1]/snap.jpg',
        'http://[::ffff:7f00:1]/snap.jpg',
        'http://[::ffff:0.0.0.0]/snap.jpg',
        'http://[::ffff:169.254.169.254]/latest/meta-data/',
        'http://[fe80::1]/snap.jpg',
        'http://localhost/snap.jpg',
        'http://LOCALHOST./snap.jpg',
        'http://cam.localhost/snap.jpg',
        'http://0.0.0.0/snap.jpg',
        'http://0.1.2.3/snap.jpg',
        'http://169.254.169.254/latest/meta-data/',
        'http://169.254.0.1/snap.jpg',
        'http://metadata/computeMetadata/v1/',
        'http://metadata.google.internal/computeMetadata/v1/',
      ];

      for (const camType of httpTypes) {
        for (const url of blockedNetworkUrls) {
          const result = validateCaptureCamera(makeCamera({ type: camType, url }), undefined);
          assert.equal(result.ok, false, `Expected ${camType} to block "${url}"`);
          if (!result.ok) {
            assert.match(result.error, /blocked by security policy/i);
          }
        }
      }
    });

    it('blocks Docker internal service hostnames (and pio-* aliases)', () => {
      const internalServices = [
        'minio',
        'api',
        'nodered',
        'mosquitto',
        'web',
        'cloudflared',
        'capture',
        'pio-minio',
        'pio-api',
        'pio-nodered',
        'pio-mosquitto',
        'pio-web',
        'pio-cloudflared',
        'pio-capture',
        'MINIO',
        'api.',
      ];

      for (const camType of httpTypes) {
        for (const host of internalServices) {
          const url = `http://${host}:9000/secret`;
          const result = validateCaptureCamera(makeCamera({ type: camType, url }), undefined);
          assert.equal(result.ok, false, `Expected ${camType} to block Docker service "${host}"`);
          if (!result.ok) {
            assert.match(result.error, /blocked by security policy/i);
          }
        }
      }
    });
  });

  describe('RTSP cameras', () => {
    it('allows rtsp:// and rtsps:// URLs to permitted hosts', () => {
      const validRtspUrls = [
        'rtsp://camera-plants:554/stream1',
        'rtsps://camera-roots:322/live',
        'rtsp://198.51.100.42:554/h264',
        'rtsps://cam.example.test/channel/1',
      ];

      for (const url of validRtspUrls) {
        const result = validateCaptureCamera(makeCamera({ type: 'rtsp', url }), undefined);
        assert.equal(result.ok, true, `Expected RTSP URL "${url}" to be valid`);
        if (result.ok) {
          assert.equal(result.source.type, 'rtsp');
          if (result.source.type === 'rtsp') {
            assert.equal(result.source.url, new URL(url).href);
          }
        }
      }
    });

    it('blocks non-RTSP protocols and leading "-" CLI arg injection', () => {
      const invalidInputs = [
        'http://camera-plants/stream',
        'https://camera-plants/stream',
        'file:///etc/passwd',
        'gopher://camera-plants:70/',
        '-i /etc/passwd',
        '-rtsp://camera-plants:554/stream',
        'rtsp://camera-plants:554/stream\n',
      ];

      for (const url of invalidInputs) {
        const result = validateCaptureCamera(makeCamera({ type: 'rtsp', url }), undefined);
        assert.equal(result.ok, false, `Expected RTSP to reject "${JSON.stringify(url)}"`);
      }
    });

    it('blocks internal services and loopback canonicalization bypasses under rtsp:// and rtsps://', () => {
      const blockedRtspUrls = [
        'rtsp://minio:9000/stream',
        'rtsp://api:3000/stream',
        'rtsp://nodered:1880/stream',
        'rtsp://mosquitto:1883/stream',
        'rtsp://web:80/stream',
        'rtsp://cloudflared/stream',
        'rtsp://capture/stream',
        'rtsp://pio-api:3000/stream',
        'rtsp://127.0.0.1:554/stream',
        'rtsp://127.1:554/stream',
        'rtsp://0x7f000001:554/stream',
        'rtsp://2130706433:554/stream',
        'rtsp://0177.0.0.1:554/stream',
        'rtsp://[::1]:554/stream',
        'rtsp://[::ffff:127.0.0.1]:554/stream',
        'rtsp://[::ffff:7f00:1]:554/stream',
        'rtsp://localhost:554/stream',
        'rtsp://sub.localhost:554/stream',
        'rtsp://0.0.0.0:554/stream',
        'rtsp://169.254.169.254:554/stream',
        'rtsps://127.1:322/stream',
        'rtsps://0x7f000001/stream',
        'rtsps://[::ffff:127.0.0.1]:322/stream',
      ];

      for (const url of blockedRtspUrls) {
        const result = validateCaptureCamera(makeCamera({ type: 'rtsp', url }), undefined);
        assert.equal(result.ok, false, `Expected RTSP to block "${url}"`);
        if (!result.ok) {
          assert.match(result.error, /blocked by security policy/i);
        }
      }
    });
  });

  describe('ALLOWED_CAMERA_HOSTS override', () => {
    it('allows explicitly whitelisted hosts via allowedHostsEnv while still blocking non-whitelisted hosts', () => {
      const allowList = ' LocalHost , [::1] , 127.0.0.1. , minio ';

      assert.equal(
        validateCaptureCamera(
          makeCamera({ type: 'ip', url: 'http://localhost:8080/snap.jpg' }),
          allowList,
        ).ok,
        true,
      );
      assert.equal(
        validateCaptureCamera(
          makeCamera({ type: 'mjpeg', url: 'http://[::1]:8080/mjpeg' }),
          allowList,
        ).ok,
        true,
      );
      assert.equal(
        validateCaptureCamera(
          makeCamera({ type: 'rtsp', url: 'rtsp://127.1:554/live' }),
          allowList,
        ).ok,
        true,
      );
      assert.equal(
        validateCaptureCamera(
          makeCamera({ type: 'ip', url: 'http://minio:9000/test.jpg' }),
          allowList,
        ).ok,
        true,
      );

      // Non-whitelisted blocked hosts must remain blocked
      assert.equal(
        validateCaptureCamera(
          makeCamera({ type: 'ip', url: 'http://api:3000/health' }),
          allowList,
        ).ok,
        false,
      );
      assert.equal(
        validateCaptureCamera(
          makeCamera({ type: 'ip', url: 'http://169.254.169.254/latest/meta-data/' }),
          allowList,
        ).ok,
        false,
      );

      // Protocol restrictions still apply even for whitelisted hosts
      assert.equal(
        validateCaptureCamera(
          makeCamera({ type: 'ip', url: 'file://localhost/etc/passwd' }),
          allowList,
        ).ok,
        false,
      );
      assert.equal(
        validateCaptureCamera(
          makeCamera({ type: 'rtsp', url: 'http://localhost:8080/stream' }),
          allowList,
        ).ok,
        false,
      );
    });

    it('reads ALLOWED_CAMERA_HOSTS from process.env when second argument is omitted', () => {
      withEnv({ ALLOWED_CAMERA_HOSTS: 'localhost,127.0.0.1' }, () => {
        const allowedRes = validateCaptureCamera(
          makeCamera({ type: 'ip', url: 'http://localhost:8080/snapshot.jpg' }),
        );
        assert.equal(allowedRes.ok, true);

        const stillBlockedRes = validateCaptureCamera(
          makeCamera({ type: 'ip', url: 'http://nodered:1880/admin' }),
        );
        assert.equal(stillBlockedRes.ok, false);
      });
    });
  });

  describe('Unknown camera types and missing/invalid URLs', () => {
    it('rejects unknown camera types and non-object camera records', () => {
      for (const unknownType of ['ftp', 'hls', 'webrtc', '', 'USB']) {
        const result = validateCaptureCamera(makeCamera({ type: unknownType }), undefined);
        assert.equal(result.ok, false, `Expected unknown type "${unknownType}" to fail`);
        if (!result.ok) {
          assert.match(result.error, /unsupported camera type/i);
        }
      }

      const nullCam = validateCaptureCamera(null as unknown as CameraRecord, undefined);
      assert.equal(nullCam.ok, false);

      const undefCam = validateCaptureCamera(undefined as unknown as CameraRecord, undefined);
      assert.equal(undefCam.ok, false);
    });

    it('rejects missing, null, empty, whitespace, malformed, and hostless URLs across network camera types', () => {
      const badUrls: Array<string | null | undefined> = [
        undefined,
        null,
        '',
        '   ',
        'not-a-valid-url',
        'http://',
        'rtsp:///no-host',
      ];

      for (const camType of ['ip', 'mjpeg', 'rtsp'] as const) {
        for (const badUrl of badUrls) {
          const result = validateCaptureCamera(
            makeCamera({ type: camType, url: badUrl }),
            undefined,
          );
          assert.equal(
            result.ok,
            false,
            `Expected ${camType} with url=${JSON.stringify(badUrl)} to fail`,
          );
        }
      }
    });
  });
});

describe('isValidJpeg', () => {
  it('accepts buffers starting with valid JPEG magic bytes (FF D8 FF ...)', () => {
    assert.equal(isValidJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])), true); // JFIF
    assert.equal(isValidJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x08])), true); // Exif
    assert.equal(isValidJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xdb])), true); // 4-byte minimum
    assert.equal(isValidJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), true);
  });

  it('rejects HTML, text, PNG, SVG, truncated, empty, and non-Buffer payloads', () => {
    assert.equal(isValidJpeg(Buffer.alloc(0)), false);
    assert.equal(isValidJpeg(Buffer.from([0xff])), false);
    assert.equal(isValidJpeg(Buffer.from([0xff, 0xd8])), false);
    assert.equal(isValidJpeg(Buffer.from([0xff, 0xd8, 0xff])), false); // 3 bytes (truncated)
    assert.equal(isValidJpeg(Buffer.from([0xff, 0xd8, 0x00, 0xe0])), false);
    assert.equal(
      isValidJpeg(Buffer.from('<!DOCTYPE html><html><body>502 Bad Gateway</body></html>', 'utf8')),
      false,
    );
    assert.equal(isValidJpeg(Buffer.from('plain text error message', 'utf8')), false);
    assert.equal(
      isValidJpeg(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), // PNG
      false,
    );
    assert.equal(
      isValidJpeg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')),
      false,
    );
    assert.equal(isValidJpeg(null as unknown as Buffer), false);
    assert.equal(isValidJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) as unknown as Buffer), false);
  });
});

describe('sanitizeFilenameSegment', () => {
  it('preserves safe characters and collapses spaces/punctuation cleanly', () => {
    assert.equal(sanitizeFilenameSegment('Canopy Cam 1'), 'Canopy_Cam_1');
    assert.equal(sanitizeFilenameSegment('camera-plants_01.main'), 'camera-plants_01.main');
    assert.equal(sanitizeFilenameSegment('...___cam___...'), 'cam');
  });

  it('strips path traversal, slashes, quotes, and control characters', () => {
    const traversal = sanitizeFilenameSegment('../../etc/passwd');
    assert.equal(traversal, 'etc_passwd');
    assert.equal(traversal.includes('..'), false);
    assert.equal(traversal.includes('/'), false);

    const nestedTraversal = sanitizeFilenameSegment('foo/../../bar\\baz');
    assert.equal(nestedTraversal.includes('..'), false);
    assert.equal(nestedTraversal.includes('/'), false);
    assert.equal(nestedTraversal.includes('\\'), false);

    const quotesAndShell = sanitizeFilenameSegment('cam"1\'`$(id)`');
    assert.equal(/["'`$()]/.test(quotesAndShell), false);
    assert.equal(quotesAndShell, 'cam_1_id');

    const controlChars = sanitizeFilenameSegment('cam\u0000\r\n\t\u001f1\u007f');
    assert.equal(/[\u0000-\u001f\u007f]/.test(controlChars), false);
    assert.equal(controlChars, 'cam_1');
  });

  it('caps output length at 64 characters without trailing dots or underscores', () => {
    const longName = 'a'.repeat(100);
    const sanitized = sanitizeFilenameSegment(longName);
    assert.equal(sanitized.length, 64);
    assert.equal(sanitized, 'a'.repeat(64));

    const trailingSepAtBoundary = `${'b'.repeat(63)}_overflow`;
    const boundaryResult = sanitizeFilenameSegment(trailingSepAtBoundary);
    assert.equal(boundaryResult.length, 63);
    assert.equal(boundaryResult, 'b'.repeat(63));
  });

  it('falls back to "camera" when no safe characters remain', () => {
    const emptyLikeInputs: unknown[] = [
      '',
      '   ',
      '...',
      '../../../',
      '///\\\\\\',
      '___',
      '"\'`',
      '\u0000\r\n',
      null,
      undefined,
    ];

    for (const input of emptyLikeInputs) {
      assert.equal(sanitizeFilenameSegment(input as string), 'camera');
    }
  });
});

describe('computeBackoffMs', () => {
  it('grows exponentially from 30s and caps at 30s * 2^6 (1,920,000 ms)', () => {
    const expected = [
      [1, 30_000],
      [2, 60_000],
      [3, 120_000],
      [4, 240_000],
      [5, 480_000],
      [6, 960_000],
      [7, 1_920_000],
      [8, 1_920_000],
      [20, 1_920_000],
    ] as const;

    for (const [failures, expectedMs] of expected) {
      assert.equal(
        computeBackoffMs(failures, 3600),
        expectedMs,
        `Expected backoff for failures=${failures} to be ${expectedMs}ms`,
      );
    }
  });

  it('clamps backoff to intervalSeconds (with a 30s minimum floor)', () => {
    assert.equal(computeBackoffMs(1, 90), 30_000);
    assert.equal(computeBackoffMs(2, 90), 60_000);
    assert.equal(computeBackoffMs(3, 90), 90_000);
    assert.equal(computeBackoffMs(10, 90), 90_000);

    // Intervals smaller than 30s floor the cap at 30_000ms
    assert.equal(computeBackoffMs(1, 10), 30_000);
    assert.equal(computeBackoffMs(5, 10), 30_000);
    assert.equal(computeBackoffMs(5, 0), 30_000);
  });

  it('handles non-positive, fractional, and non-finite inputs safely', () => {
    assert.equal(computeBackoffMs(0, 3600), 30_000);
    assert.equal(computeBackoffMs(-5, 3600), 30_000);
    assert.equal(computeBackoffMs(Number.NaN, 3600), 30_000);
    assert.equal(computeBackoffMs(Number.POSITIVE_INFINITY, 3600), 30_000);
    assert.equal(computeBackoffMs(2.9, 3600), 60_000);
    assert.equal(computeBackoffMs(5, Number.NaN), 30_000);
  });
});

describe('clampIntervalSeconds', () => {
  it('clamps values below MIN_INTERVAL_SECONDS (10) up to 10', () => {
    assert.equal(MIN_INTERVAL_SECONDS, 10);
    assert.equal(clampIntervalSeconds(9), 10);
    assert.equal(clampIntervalSeconds(9.9), 10);
    assert.equal(clampIntervalSeconds(0), 10);
    assert.equal(clampIntervalSeconds(-500), 10);
    assert.equal(clampIntervalSeconds('5'), 10);
  });

  it('clamps values above MAX_INTERVAL_SECONDS (30 days) down to 30 days', () => {
    const thirtyDays = 86_400 * 30;
    assert.equal(MAX_INTERVAL_SECONDS, thirtyDays);
    assert.equal(clampIntervalSeconds(thirtyDays + 1), thirtyDays);
    assert.equal(clampIntervalSeconds(10_000_000), thirtyDays);
    assert.equal(clampIntervalSeconds(String(thirtyDays * 2)), thirtyDays);
  });

  it('preserves valid integer bounds and floors fractional numeric values', () => {
    assert.equal(clampIntervalSeconds(10), 10);
    assert.equal(clampIntervalSeconds(60), 60);
    assert.equal(clampIntervalSeconds(45.9), 45);
    assert.equal(clampIntervalSeconds('300'), 300);
    assert.equal(clampIntervalSeconds('  900  '), 900);
    assert.equal(clampIntervalSeconds(MAX_INTERVAL_SECONDS), MAX_INTERVAL_SECONDS);
  });

  it('falls back to DEFAULT_INTERVAL_SECONDS (3600) for NaN, null, non-numeric strings, and objects', () => {
    assert.equal(DEFAULT_INTERVAL_SECONDS, 3600);
    const fallbacks: unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      null,
      undefined,
      '',
      '   ',
      'hourly',
      '10s',
      {},
      [],
      true,
      false,
    ];

    for (const raw of fallbacks) {
      assert.equal(
        clampIntervalSeconds(raw),
        3600,
        `Expected clampIntervalSeconds(${JSON.stringify(raw)}) to fall back to 3600`,
      );
    }
  });
});

describe('formatSqliteUtc and formatFilenameTimestamp', () => {
  it('formats exact UTC timestamps for SQLite and filenames without colons or spaces', () => {
    const sample = new Date('2026-03-05T07:08:09.987Z');
    assert.equal(formatSqliteUtc(sample), '2026-03-05 07:08:09');

    const filenameTs = formatFilenameTimestamp(sample);
    assert.equal(filenameTs, '2026-03-05_07-08-09');
    assert.equal(filenameTs.includes(':'), false);
    assert.equal(filenameTs.includes(' '), false);
    assert.match(filenameTs, /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/);
  });

  it('converts timezone-offset dates to UTC and pads boundary timestamps accurately', () => {
    const offsetDate = new Date('2026-06-15T22:30:45-04:00');
    assert.equal(formatSqliteUtc(offsetDate), '2026-06-16 02:30:45');
    assert.equal(formatFilenameTimestamp(offsetDate), '2026-06-16_02-30-45');

    const newYear = new Date('2026-01-01T00:00:00.000Z');
    assert.equal(formatSqliteUtc(newYear), '2026-01-01 00:00:00');
    assert.equal(formatFilenameTimestamp(newYear), '2026-01-01_00-00-00');

    const yearEnd = new Date('2026-12-31T23:59:59.000Z');
    assert.equal(formatSqliteUtc(yearEnd), '2026-12-31 23:59:59');
    assert.equal(formatFilenameTimestamp(yearEnd), '2026-12-31_23-59-59');
  });
});

describe('loadConfig', () => {
  it('fails fast when S3_SECRET_KEY is missing, empty, "change-me", or a redacted placeholder', () => {
    const redactedPlaceholder = ['REDACTED', 'MINIO', 'PASSWORD'].join('_');
    const invalidSecrets: Array<string | undefined> = [
      undefined,
      '',
      '   ',
      'change-me',
      '  change-me  ',
      redactedPlaceholder,
      `  ${redactedPlaceholder}  `,
    ];

    for (const badSecret of invalidSecrets) {
      withEnv({ S3_SECRET_KEY: badSecret }, () => {
        assert.throws(
          () => loadConfig(),
          /S3_SECRET_KEY must be set to a strong non-placeholder secret/,
          `Expected loadConfig() to throw for S3_SECRET_KEY=${JSON.stringify(badSecret)}`,
        );
      });
    }
  });

  it('succeeds with a real secret key and applies sensible defaults and overrides', () => {
    withEnv(
      {
        S3_SECRET_KEY: '  test-strong-secret-key-9f8e7d6c5b4a  ',
        DATABASE_PATH: undefined,
        MQTT_BROKER: undefined,
        MQTT_USERNAME: '   ',
        MQTT_PASSWORD: '',
        S3_ENDPOINT: undefined,
        S3_ACCESS_KEY: undefined,
        S3_BUCKET: undefined,
        S3_REGION: undefined,
        MAX_CONCURRENT_CAPTURES: undefined,
      },
      () => {
        const cfg = loadConfig();
        assert.equal(cfg.s3SecretKey, 'test-strong-secret-key-9f8e7d6c5b4a');
        assert.equal(cfg.dbPath, '/app/data/plantio.db');
        assert.equal(cfg.mqttBroker, 'mqtt://localhost:1883');
        assert.equal(cfg.mqttUsername, undefined);
        assert.equal(cfg.mqttPassword, undefined);
        assert.equal(cfg.s3Endpoint, 'http://localhost:9000');
        assert.equal(cfg.s3AccessKey, 'plantio');
        assert.equal(cfg.s3Bucket, 'plantio-media');
        assert.equal(cfg.s3Region, 'us-east-1');
        assert.equal(cfg.maxConcurrentCaptures, 3);
      },
    );

    withEnv(
      {
        S3_SECRET_KEY: 'test-another-strong-secret-0123456789',
        DATABASE_PATH: '/tmp/test-plantio.db',
        MQTT_BROKER: 'mqtt://broker.example.test:1883',
        MQTT_USERNAME: '  capture-user  ',
        MQTT_PASSWORD: '  capture-pass  ',
        S3_ENDPOINT: 'http://s3.example.test:9000',
        S3_ACCESS_KEY: 'custom-access',
        S3_BUCKET: 'custom-bucket',
        S3_REGION: 'eu-west-1',
        MAX_CONCURRENT_CAPTURES: '8',
      },
      () => {
        const cfg = loadConfig();
        assert.deepEqual(cfg, {
          dbPath: '/tmp/test-plantio.db',
          mqttBroker: 'mqtt://broker.example.test:1883',
          mqttUsername: 'capture-user',
          mqttPassword: 'capture-pass',
          s3Endpoint: 'http://s3.example.test:9000',
          s3AccessKey: 'custom-access',
          s3SecretKey: 'test-another-strong-secret-0123456789',
          s3Bucket: 'custom-bucket',
          s3Region: 'eu-west-1',
          maxConcurrentCaptures: 8,
        });
      },
    );
  });

  it('falls back to default concurrency (3) when MAX_CONCURRENT_CAPTURES is out of bounds or invalid', () => {
    for (const invalidConcurrency of ['0', '-2', '17', 'abc']) {
      withEnv(
        {
          S3_SECRET_KEY: 'test-valid-secret-key-for-concurrency',
          MAX_CONCURRENT_CAPTURES: invalidConcurrency,
        },
        () => {
          assert.equal(loadConfig().maxConcurrentCaptures, 3);
        },
      );
    }

    withEnv(
      {
        S3_SECRET_KEY: 'test-valid-secret-key-for-concurrency',
        MAX_CONCURRENT_CAPTURES: '1',
      },
      () => {
        assert.equal(loadConfig().maxConcurrentCaptures, 1);
      },
    );

    withEnv(
      {
        S3_SECRET_KEY: 'test-valid-secret-key-for-concurrency',
        MAX_CONCURRENT_CAPTURES: '16',
      },
      () => {
        assert.equal(loadConfig().maxConcurrentCaptures, 16);
      },
    );
  });
});
