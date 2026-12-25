import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import type { ExportAuthorizeRequest } from '../../src/lib/exportAuthorization.ts';
import {
  BadJsonBodyError,
  PayloadTooLargeError,
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  issueExportAuthorization,
  readBoundedJsonBody,
  requireStudioAccessAuth,
  sendJsonError,
} from '../security.ts';

const MAX_EXPORT_AUTHORIZE_BODY_BYTES = 12 * 1024 * 1024;

export async function handleExportAuthRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (!req.url) return false;
  const url = new URL(req.url, 'http://127.0.0.1:3000');
  if (url.pathname !== '/api/export/authorize') {
    return false;
  }

  if (req.method !== 'POST') {
    sendJsonError(res, 405, 'Méthode non autorisée. Utilisez POST.');
    return true;
  }

  if (!requireStudioAccessAuth(req, res)) {
    return true;
  }

  const hourlyQuota = getConfiguredHourlyQuota('EXPORT_AUTH_RATE_LIMIT_PER_HOUR', 60);
  if (!enforcePerIpRateLimit(req, res, 'export-authorize', hourlyQuota)) {
    return true;
  }

  try {
    const body = await readBoundedJsonBody<ExportAuthorizeRequest>(
      req,
      MAX_EXPORT_AUTHORIZE_BODY_BYTES
    );
    const result = issueExportAuthorization(body);
    if (!result.ok) {
      sendJsonError(res, result.statusCode, result.error);
      return true;
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(
      JSON.stringify({
        success: true,
        authorization: result.authorization,
      })
    );
    return true;
  } catch (err) {
    if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError) {
      sendJsonError(res, err.statusCode, err.message);
      return true;
    }
    console.error(
      '[Export Auth Handler Error]:',
      err instanceof Error ? `${err.name}: ${err.message}` : String(err)
    );
    sendJsonError(res, 500, 'Erreur lors de la vérification d’autorisation d’export.');
    return true;
  }
}
