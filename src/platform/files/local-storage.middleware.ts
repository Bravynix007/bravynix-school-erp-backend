import Busboy from 'busboy';
import type { NextFunction, Request, Response } from 'express';
import { sniffImageType } from './file-signature.js';
import { PUBLIC_KEY_PREFIX, contentDisposition } from './object-storage.js';
import {
  LOCAL_STORAGE_PATH,
  type LocalGrant,
  type LocalObjectStorage,
} from './local-object-storage.js';

const ADDRESS = new RegExp(`^/v1${LOCAL_STORAGE_PATH}/([^/?#]+)$`);
/** Keys are made of IDs and numbers, so a dot, and with it a `..` that climbs out of `public/`, never matches. */
const PUBLIC_ADDRESS = new RegExp(
  `^/v1${LOCAL_STORAGE_PATH}/(${PUBLIC_KEY_PREFIX.slice(0, -1)}(?:/[\\w-]+)+)$`,
);

function refuse(response: Response, status: number, code: string): void {
  response.status(status).json({ code });
}

/** Runs an async answer; if it throws, the caller gets a plain 500 instead of a hung request. */
function sendOrFail(response: Response, work: () => Promise<void>): void {
  work().catch(() => refuse(response, 500, 'INTERNAL_ERROR'));
}

function receive(
  storage: LocalObjectStorage,
  grant: LocalGrant,
  request: Request,
  response: Response,
): void {
  let busboy: Busboy.Busboy;
  try {
    busboy = Busboy({
      headers: request.headers,
      limits: { files: 1, fileSize: grant.maxBytes + 1, fields: 20 },
    });
  } catch {
    // Not a multipart form: JSON, or no body at all.
    return refuse(response, 400, 'BAD_UPLOAD');
  }
  const chunks: Buffer[] = [];
  let answered = false;
  /** Busboy can report a broken form more than once (the form, then its file): the caller gets one answer. */
  const answer = (status: number, code: string): void => {
    if (answered) return;
    answered = true;
    refuse(response, status, code);
  };
  let stored = false;
  let tooLarge = false;
  let wrongType = false;
  busboy.on('file', (_name, file, info) => {
    stored = true;
    wrongType = info.mimeType !== grant.contentType;
    file.on('data', (chunk: Buffer) => chunks.push(chunk));
    // A form cut off mid-file errors its file stream too; unheard, that error ends the process.
    file.on('error', () => answer(400, 'BAD_UPLOAD'));
    file.on('limit', () => {
      tooLarge = true;
    });
  });
  busboy.on('close', () => {
    if (answered) return;
    if (!stored || wrongType) return answer(400, 'BAD_UPLOAD');
    if (tooLarge) return answer(413, 'PAYLOAD_TOO_LARGE');
    answered = true;
    sendOrFail(response, async () => {
      if (!(await storage.write(grant.key, Buffer.concat(chunks)))) {
        return refuse(response, 409, 'ALREADY_UPLOADED');
      }
      response.status(204).end();
    });
  });
  busboy.on('error', () => answer(400, 'BAD_UPLOAD'));
  request.pipe(busboy);
}

/** A public object, read with no signature, as the image it is; nothing else is ever public. */
function servePublic(
  storage: LocalObjectStorage,
  key: string,
  request: Request,
  response: Response,
): void {
  if (request.method !== 'GET') return refuse(response, 405, 'METHOD_NOT_ALLOWED');
  sendOrFail(response, async () => {
    const bytes = await storage.read(key);
    const type = bytes && sniffImageType(bytes);
    if (!bytes || !type) return refuse(response, 404, 'NOT_FOUND');
    response
      .status(200)
      .set({
        'Content-Type': type,
        'Cache-Control': 'public, max-age=31536000, immutable',
      })
      .end(bytes);
  });
}

/**
 * The address the local driver hands out, standing in for S3 (API design 15.1): `POST` takes one multipart
 * file the way a presigned POST does, `GET` serves one object as an attachment, or in place for a preview. It runs as plain middleware,
 * outside the API's guards and envelope, because the real store has none of them either: the signed address
 * is the only permission.
 */
export function localStorageMiddleware(storage: LocalObjectStorage) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const publicKey = PUBLIC_ADDRESS.exec(request.path)?.[1];
    if (publicKey) return servePublic(storage, publicKey, request, response);
    const token = ADDRESS.exec(request.path)?.[1];
    if (!token) return next();
    const grant = storage.verify(token);
    if (!grant) return refuse(response, 403, 'LINK_EXPIRED');
    if (request.method === 'POST' && grant.op === 'put')
      return receive(storage, grant, request, response);
    if (request.method === 'GET' && grant.op === 'get') {
      sendOrFail(response, async () => {
        const bytes = await storage.read(grant.key);
        if (!bytes) return refuse(response, 404, 'NOT_FOUND');
        if (grant.inline) {
          // A preview is shown inside the console, which is another origin; the real store sends neither header.
          response.removeHeader('X-Frame-Options');
          response.removeHeader('Content-Security-Policy');
        }
        response
          .status(200)
          .set({
            'Content-Type': grant.contentType,
            'Content-Disposition': contentDisposition(grant.fileName, grant.inline),
            'Cache-Control': 'private, no-store',
          })
          .end(bytes);
      });
      return;
    }
    refuse(response, 405, 'METHOD_NOT_ALLOWED');
  };
}
