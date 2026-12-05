import {
  getActiveRazorpayCredentials,
  isAuthenticRazorpayPaymentIdServer,
  sendJson,
  type VercelApiRequest,
  type VercelApiResponse,
} from '../../../_razorpay.js';

export default async function handler(req: VercelApiRequest, res: VercelApiResponse) {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { ok: false, authentic: false, paid: false, error: 'Method not allowed.' });
  }

  const rawId = req.query?.paymentId;
  const paymentId = String(Array.isArray(rawId) ? rawId[0] : rawId || '').trim();
  if (!isAuthenticRazorpayPaymentIdServer(paymentId)) {
    return sendJson(res, 200, {
      ok: true,
      authentic: false,
      paid: false,
      paymentId,
      reason: 'Invalid or non-Razorpay payment ID format.',
    });
  }

  const creds = await getActiveRazorpayCredentials();
  if (!creds.configured || !creds.keyId || !creds.keySecret) {
    return sendJson(res, 503, {
      ok: false,
      authentic: false,
      paid: false,
      error: 'Razorpay credentials are not configured on the server.',
    });
  }

  try {
    const authBasic = Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64');
    const rzpResp = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Basic ${authBasic}` },
        signal: AbortSignal.timeout(10000),
      }
    );
    if (rzpResp.status === 401) {
      return sendJson(res, 422, {
        ok: false,
        authentic: false,
        paid: false,
        authFailed: true,
        error: 'Razorpay API authentication failed (401). Update valid Razorpay keys.',
      });
    }
    if (rzpResp.status === 400 || rzpResp.status === 404) {
      return sendJson(res, 200, {
        ok: true,
        authentic: false,
        paid: false,
        paymentId,
        reason: 'Payment ID does not exist in Razorpay.',
      });
    }
    const data: any = await rzpResp.json().catch(() => null);
    if (!rzpResp.ok || !data?.id) {
      return sendJson(res, rzpResp.status || 502, {
        ok: false,
        authentic: false,
        paid: false,
        error: data?.error?.description || 'Unable to verify payment with Razorpay.',
      });
    }

    const status = String(data.status || '').toLowerCase();
    const isPaid = status === 'captured' || status === 'authorized';
    return sendJson(res, 200, {
      ok: true,
      authentic: isPaid,
      paid: isPaid,
      status,
      paymentId: String(data.id),
      orderId: data.order_id ? String(data.order_id) : null,
      amountInr: typeof data.amount === 'number' ? Math.round(data.amount / 100) : 0,
      currency: String(data.currency || 'INR'),
      method: data.method ? String(data.method) : null,
    });
  } catch (err: any) {
    return sendJson(res, 502, {
      ok: false,
      authentic: false,
      paid: false,
      error: err?.message || 'Unable to contact Razorpay API.',
    });
  }
}
