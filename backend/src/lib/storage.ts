import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Config } from '../config.js';

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/heic'] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

/** Private bucket; clients only ever get 5-minute signed links for one object. */
export class Storage {
  private s3: S3Client;
  constructor(private cfg: Config) {
    this.s3 = new S3Client({
      region: cfg.S3_REGION,
      endpoint: cfg.S3_ENDPOINT || undefined,
      forcePathStyle: cfg.S3_FORCE_PATH_STYLE,
      credentials:
        cfg.S3_ACCESS_KEY_ID && cfg.S3_SECRET_ACCESS_KEY
          ? { accessKeyId: cfg.S3_ACCESS_KEY_ID, secretAccessKey: cfg.S3_SECRET_ACCESS_KEY }
          : undefined, // falls back to the workload identity / instance role
    });
  }

  uploadUrl(key: string, contentType: PhotoType, contentLength: number) {
    if (contentLength > MAX_PHOTO_BYTES) throw new Error('Photo too large');
    return getSignedUrl(
      this.s3,
      new PutObjectCommand({ Bucket: this.cfg.S3_BUCKET, Key: key, ContentType: contentType, ContentLength: contentLength, ServerSideEncryption: 'AES256' }),
      { expiresIn: 300 },
    );
  }

  downloadUrl(key: string) {
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.cfg.S3_BUCKET, Key: key }), { expiresIn: 300 });
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.s3.send(new HeadObjectCommand({ Bucket: this.cfg.S3_BUCKET, Key: key }));
      return true;
    } catch {
      return false;
    }
  }
}

export const MAX_PHOTO_SIZE = MAX_PHOTO_BYTES;
