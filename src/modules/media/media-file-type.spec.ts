import { execFileSync } from 'child_process';
import { ALLOWED_MIME_TYPES_REGEX } from './domain/media.types';

/**
 * FileTypeValidator sniffs content with the ESM-only `file-type` package, which
 * Jest's module runner cannot import(). It therefore runs in a plain Node
 * process, as it does in the app.
 */
const SCRIPT = `
const { FileTypeValidator } = require('@nestjs/common');
const sharp = require('sharp');
(async () => {
  const validator = new FileTypeValidator({ fileType: new RegExp(process.argv[1]) });
  const image = (format) =>
    sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } })[format]().toBuffer();
  const check = (mimetype, buffer) => validator.isValid({ mimetype, buffer });
  console.log(JSON.stringify({
    png: await check('image/png', await image('png')),
    jpeg: await check('image/jpeg', await image('jpeg')),
    webp: await check('image/webp', await image('webp')),
    spoofedPng: await check('image/png', Buffer.from('<script>alert(1)</script>')),
    disguisedGif: await check('image/png', Buffer.from('GIF89a\\x01\\x00\\x01\\x00\\x00\\x00\\x00;', 'latin1')),
  }));
})();
`;

describe('upload file type validation', () => {
  it('accepts real images and rejects content that only claims to be one', () => {
    const output = execFileSync(
      process.execPath,
      ['-e', SCRIPT, ALLOWED_MIME_TYPES_REGEX.source],
      { encoding: 'utf8' },
    );

    expect(JSON.parse(output)).toEqual({
      png: true,
      jpeg: true,
      webp: true,
      spoofedPng: false,
      disguisedGif: false,
    });
  }, 30000);
});
