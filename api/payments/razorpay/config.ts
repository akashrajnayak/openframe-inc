import {
  checkRazorpayCredentialsLiveHealth,
  getActiveRazorpayCredentials,
  getRazorpayEnvDiagnostics,
  sendJson,
  type VercelApiRequest,
  type VercelApiResponse,
} from '../../_razorpay.js';

export default async function handler(req: VercelApiRequest, res: VercelApiResponse) {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
  }

  const creds = await getActiveRazorpayCredentials();
  const diag = getRazorpayEnvDiagnostics();
  const health = creds.configured
    ? await checkRazorpayCredentialsLiveHealth(creds)
    : { authVerified: false, authFailed: false, error: '' };
  const effectiveConfigured = Boolean(creds.configured && !health.authFailed);

  let unconfiguredNote =
    'Razorpay credentials not detected on Vercel Production. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Vercel → Project Settings → Environment Variables (check Production), save, and click Redeploy.';
  if (diag.hasKeyId && !diag.hasKeySecret) {
    unconfiguredNote = `Found ${diag.keyIdEnvName || 'RAZORPAY_KEY_ID'}, but RAZORPAY_KEY_SECRET is missing in Vercel Environment Variables (Production). Add RAZORPAY_KEY_SECRET and click Redeploy.`;
  } else if (!diag.hasKeyId && diag.hasKeySecret) {
    unconfiguredNote = `Found ${diag.keySecretEnvName || 'RAZORPAY_KEY_SECRET'}, but RAZORPAY_KEY_ID is missing in Vercel Environment Variables (Production). Add RAZORPAY_KEY_ID and click Redeploy.`;
  }

  return sendJson(res, 200, {
    ok: true,
    gateway: 'razorpay',
    configured: effectiveConfigured,
    hasSavedKeys: creds.configured,
    authVerified: health.authVerified,
    authFailed: health.authFailed,
    keyId: creds.keyId || null,
    keyIdPrefix: creds.keyId ? creds.keyId.slice(0, 14) : null,
    mode: creds.mode,
    source: creds.source,
    hasDatabase: diag.hasDatabase,
    detectedEnvNames: diag.detectedEnvNames,
    currency: 'INR',
    note: health.authFailed
      ? health.error
      : effectiveConfigured
      ? `Razorpay ${creds.mode.toUpperCase()} server-side verification active.`
      : creds.source === 'super_admin_disabled'
      ? 'Razorpay online checkout is currently paused by Super Admin.'
      : unconfiguredNote,
  });
}
