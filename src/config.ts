import * as dotenv from 'dotenv';
import { install } from 'source-map-support';

// eslint-disable-next-line @typescript-eslint/no-unsafe-call
install({
  environment: 'node',
  handleUncaughtExceptions: true,
  hookRequire: true,
});

export interface Config {
  port: number;
  env: string;
  dbURL: string;
  natsURL: string;
  jwtSecretKey: string;
  jwtRefreshSecretKey: string;
  jwtExpire: string;
  redisHost: string;
  redisPort: number;
  saltRound: number;
  exportSwagger: string | undefined;
  r2: {
    accountId: string;
    accessKeyId: string;
    secretAccessKey: string;
    bucketName: string;
    publicUrl: string;
  };
  supabase: {
    url: string;
    key: string;
    bucket: string;
  };
  storageProvider: 'r2' | 'supabase';
  media: {
    maxFileSize: number;
    allowedMimeTypes: string[];
    tempFileExpirationHours: number;
  };
  mail: {
    provider: 'nodemailer' | 'sendgrid' | 'ses' | 'console';
    host: string;
    port: number;
    user: string;
    pass: string;
    from: string;
  };
  social: {
    google: {
      clientId: string;
      clientSecret: string;
      callbackUrl: string;
    };
    facebook: {
      appId: string;
      appSecret: string;
      callbackUrl: string;
    };
    frontendAppUrl: string;
  };
  sms: {
    /** Only 'console' (logs the OTP, for development) exists today. */
    provider: 'console' | '';
    /** Max OTP SMS sent per day across all numbers (cost guard). */
    dailyCap: number;
  };
  /** Cloudflare Turnstile secret. Empty = bot check disabled (dev). */
  turnstileSecret: string;
  sslcommerz: {
    storeId: string;
    storePassword: string;
    sandbox: boolean;
  };
}

dotenv.config();

const getConfig = (): Config => {
  const {
    DATABASE_URL: dbURL,
    PORT,
    NODE_ENV: env,
    JWT_SECRET_KEY: jwtSecretKey,
    JWT_REFRESH_SECRET_KEY: jwtRefreshSecretKey,
    JWT_EXPIRE_LIMIT: jwtExpire,
    REDIS_PORT: redisPort,
    REDIS_HOST: redisHost,
    NATS_URL: natsURL,
    SALT_ROUND: saltRound,
    R2_ACCOUNT_ID: r2AccountId,
    R2_ACCESS_KEY_ID: r2AccessKeyId,
    R2_SECRET_ACCESS_KEY: r2SecretAccessKey,
    R2_BUCKET_NAME: r2BucketName,
    R2_PUBLIC_URL: r2PublicUrl,
    SUPABASE_URL: supabaseUrl,
    SUPABASE_SERVICE_ROLE_KEY: supabaseKey,
    SUPABASE_BUCKET: supabaseBucket,
    STORAGE_PROVIDER: storageProvider,
    SMTP_HOST: smtpHost,
    SMTP_PORT: smtpPort,
    SMTP_USER: smtpUser,
    SMTP_PASS: smtpPass,
    SMTP_FROM: smtpFrom,
    MAIL_PROVIDER: mailProvider,
    GOOGLE_CLIENT_ID: googleClientId,
    GOOGLE_CLIENT_SECRET: googleClientSecret,
    GOOGLE_CALLBACK_URL: googleCallbackUrl,
    FACEBOOK_APP_ID: facebookAppId,
    FACEBOOK_APP_SECRET: facebookAppSecret,
    FACEBOOK_CALLBACK_URL: facebookCallbackUrl,
    FRONTEND_APP_URL: frontendAppUrl,
    EXPORT_SWAGGER: exportSwagger,
    SMS_PROVIDER: smsProvider,
    SSLCOMMERZ_STORE_ID: sslcommerzStoreId,
    SSLCOMMERZ_STORE_PASSWORD: sslcommerzStorePassword,
    SSLCOMMERZ_SANDBOX: sslcommerzSandbox,
  } = process.env;

  if (!dbURL) throw new Error('DataBase url is required');
  if (!env) throw new Error('ENV is required');
  if (!natsURL) throw new Error('NATS URL is required');
  if (!jwtSecretKey) throw new Error('jwtSecretKey is required');
  if (!jwtExpire) throw new Error('jwtExpire is required');
  if (!redisHost) throw new Error('Redis Host is missing');
  if (!redisPort) throw new Error('Redis Port is missing');

  if (
    !r2AccountId ||
    !r2AccessKeyId ||
    !r2SecretAccessKey ||
    !r2BucketName ||
    !r2PublicUrl
  ) {
    throw new Error('R2 configuration is incomplete');
  }

  return {
    dbURL,
    port: Number(PORT),
    env,
    natsURL,
    jwtSecretKey,
    // Optional: defaults to a key derived from JWT_SECRET_KEY so refresh
    // tokens never verify as access tokens.
    jwtRefreshSecretKey: jwtRefreshSecretKey || `${jwtSecretKey}:refresh`,
    exportSwagger,
    jwtExpire: jwtExpire || '1h',
    redisHost,
    redisPort: Number(redisPort),
    saltRound: Number(saltRound),
    r2: {
      accountId: r2AccountId,
      accessKeyId: r2AccessKeyId,
      secretAccessKey: r2SecretAccessKey,
      bucketName: r2BucketName,
      publicUrl: r2PublicUrl,
    },
    supabase: {
      url: supabaseUrl || '',
      key: supabaseKey || '',
      bucket: supabaseBucket || 'media-public',
    },
    storageProvider: (storageProvider as 'r2' | 'supabase') || 'r2',
    media: {
      maxFileSize: Number(process.env.MEDIA_MAX_FILE_SIZE) || 50 * 1024 * 1024, // 50MB
      tempFileExpirationHours:
        Number(process.env.MEDIA_TEMP_FILE_EXPIRATION_HOURS) || 24,
      allowedMimeTypes: process.env.MEDIA_ALLOWED_MIME_TYPES
        ? process.env.MEDIA_ALLOWED_MIME_TYPES.split(',')
        : [
            'image/jpeg',
            'image/jpg',
            'image/png',
            'image/webp',
            'video/mp4',
            'application/pdf',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'text/csv',
          ],
    },
    mail: {
      provider:
        (mailProvider as 'nodemailer' | 'sendgrid' | 'ses' | 'console') ||
        'nodemailer',
      host: smtpHost || '',
      port: Number(smtpPort) || 587,
      user: smtpUser || '',
      pass: smtpPass || '',
      from: smtpFrom || '"E-Commerce Support" <support@example.com>',
    },
    social: {
      google: {
        clientId: googleClientId || '',
        clientSecret: googleClientSecret || '',
        callbackUrl: googleCallbackUrl || '',
      },
      facebook: {
        appId: facebookAppId || '',
        appSecret: facebookAppSecret || '',
        callbackUrl: facebookCallbackUrl || '',
      },
      frontendAppUrl: frontendAppUrl || 'http://localhost:3001',
    },
    sms: {
      provider: smsProvider === 'console' ? 'console' : '',
      dailyCap: Number(process.env.SMS_DAILY_CAP) || 300,
    },
    turnstileSecret: process.env.TURNSTILE_SECRET_KEY || '',
    sslcommerz: {
      storeId: sslcommerzStoreId || '',
      storePassword: sslcommerzStorePassword || '',
      sandbox: sslcommerzSandbox !== 'false',
    },
  };
};

export const config = getConfig();
