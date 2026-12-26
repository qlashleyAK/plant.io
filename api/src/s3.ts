import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  HeadBucketCommand,
  CreateBucketCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

function isPlaceholderSecret(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower === 'change-me' ||
    lower === 'changeme' ||
    /^redacted_/i.test(trimmed)
  );
}

const S3_ENDPOINT = process.env.S3_ENDPOINT || 'http://localhost:9000';
const S3_PUBLIC_ENDPOINT = (process.env.S3_PUBLIC_ENDPOINT || '').trim();
const S3_ACCESS_KEY = process.env.S3_ACCESS_KEY || 'plantio';
const rawSecretKey = process.env.S3_SECRET_KEY;

if (process.env.NODE_ENV !== 'test' && isPlaceholderSecret(rawSecretKey)) {
  throw new Error(
    'S3_SECRET_KEY must be set to a non-placeholder value (see .env.example)',
  );
}

const S3_SECRET_KEY =
  rawSecretKey && !isPlaceholderSecret(rawSecretKey)
    ? rawSecretKey.trim()
    : 'test-s3-secret-key';

const S3_REGION = process.env.S3_REGION || 'us-east-1';
export const S3_BUCKET = process.env.S3_BUCKET || 'plantio-media';

const commonClientConfig = {
  region: S3_REGION,
  credentials: {
    accessKeyId: S3_ACCESS_KEY,
    secretAccessKey: S3_SECRET_KEY,
  },
  forcePathStyle: true,
  maxAttempts: 2,
  requestHandler: {
    connectionTimeout: 5_000,
    requestTimeout: 30_000,
  },
};

export const s3 = new S3Client({
  ...commonClientConfig,
  endpoint: S3_ENDPOINT,
});

const publicS3: S3Client | null = S3_PUBLIC_ENDPOINT
  ? new S3Client({
      ...commonClientConfig,
      endpoint: S3_PUBLIC_ENDPOINT,
    })
  : null;

export function hasPublicS3Endpoint(): boolean {
  return publicS3 !== null;
}

interface AwsServiceErrorLike {
  name?: string;
  Code?: string;
  $metadata?: { httpStatusCode?: number };
}

function isBucketNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as AwsServiceErrorLike;
  const status = candidate.$metadata?.httpStatusCode;
  const name = candidate.name || '';
  const code = candidate.Code || '';
  return (
    status === 404 ||
    name === 'NotFound' ||
    name === 'NoSuchBucket' ||
    code === 'NotFound' ||
    code === 'NoSuchBucket'
  );
}

export async function ensureBucket(): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: S3_BUCKET }));
  } catch (err) {
    if (!isBucketNotFoundError(err)) {
      throw err;
    }
    await s3.send(new CreateBucketCommand({ Bucket: S3_BUCKET }));
    console.log(`[S3] Created bucket: ${S3_BUCKET}`);
  }
}

export async function ensureBucketWithRetry(
  maxAttempts = 5,
  delayMs = 3_000,
): Promise<void> {
  const attempts = Math.max(1, Math.floor(maxAttempts));
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await ensureBucket();
      return;
    } catch (err) {
      lastError = err;
      if (attempt < attempts) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          `[S3] Bucket check attempt ${attempt}/${attempts} failed (${msg}); retrying in ${delayMs}ms`,
        );
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delayMs);
          timer.unref();
        });
      }
    }
  }

  throw lastError;
}

export async function uploadToS3(
  key: string,
  body: Buffer,
  contentType: string,
  bucket = S3_BUCKET,
): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
}

export async function getPresignedUrl(
  key: string,
  expiresIn = 3600,
  bucket = S3_BUCKET,
): Promise<string> {
  const signingClient = publicS3 || s3;
  return getSignedUrl(
    signingClient,
    new GetObjectCommand({ Bucket: bucket, Key: key }),
    { expiresIn },
  );
}

export async function deleteFromS3(
  key: string,
  bucket = S3_BUCKET,
): Promise<void> {
  await s3.send(
    new DeleteObjectCommand({ Bucket: bucket, Key: key }),
  );
}

export async function deleteManyFromS3(
  keys: string[],
  bucket = S3_BUCKET,
): Promise<{ deleted: string[]; failures: { key: string; error: string }[] }> {
  const deleted: string[] = [];
  const failures: { key: string; error: string }[] = [];

  if (keys.length === 0) {
    return { deleted, failures };
  }

  const CHUNK_SIZE = 1000;
  for (let i = 0; i < keys.length; i += CHUNK_SIZE) {
    const chunk = keys.slice(i, i + CHUNK_SIZE);
    try {
      const response = await s3.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: chunk.map((Key) => ({ Key })),
            Quiet: false,
          },
        }),
      );

      const errorKeys = new Set<string>();
      for (const errItem of response.Errors || []) {
        const errKey = errItem.Key || '';
        if (errKey) errorKeys.add(errKey);
        failures.push({
          key: errKey,
          error: errItem.Message || errItem.Code || 'S3 batch delete error',
        });
      }

      if (response.Deleted && response.Deleted.length > 0) {
        for (const delItem of response.Deleted) {
          if (delItem.Key && !errorKeys.has(delItem.Key)) {
            deleted.push(delItem.Key);
          }
        }
      } else {
        for (const key of chunk) {
          if (!errorKeys.has(key)) {
            deleted.push(key);
          }
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      for (const key of chunk) {
        failures.push({ key, error: message });
      }
    }
  }

  return { deleted, failures };
}

export async function getS3Object(
  key: string,
  bucket = S3_BUCKET,
  range?: string,
) {
  return s3.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ...(range ? { Range: range } : {}),
    }),
  );
}
