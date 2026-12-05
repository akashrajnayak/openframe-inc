import crypto from 'crypto';
import {
  FAKE_RZP_ID_PREFIX_PATTERN,
  getActiveRazorpayCredentials,
  isAuthenticRazorpayPaymentIdServer,
  readJsonBody,
  sendJson,
  verifyFirebaseBearerToken,
  type VercelApiRequest,
  type VercelApiResponse,
} from '../../_razorpay.js';

export default async function handler(req: VercelApiRequest, res: VercelApiResponse) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { verified: false, error: 'Method not allowed.' });
  }

  const authHeader = String(req.headers?.authorization || '').trim();
  const caller = authHeader ? await verifyFirebaseBearerToken(req).catch(() => null) : null;

  const body = await readJsonBody(req);
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature, userId } = body;
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return sendJson(res, 400, {
      verified: false,
      error: 'razorpay_order_id, razorpay_payment_id, and razorpay_signature are required.',
    });
  }

  const cleanOrderId = String(razorpay_order_id).trim();
  const cleanPaymentId = String(razorpay_payment_id).trim();
  if (!isAuthenticRazorpayPaymentIdServer(cleanPaymentId) || FAKE_RZP_ID_PREFIX_PATTERN.test(cleanOrderId)) {
    return sendJson(res, 400, {
      verified: false,
      error: 'Invalid Razorpay order or payment ID format.',
    });
  }

  const creds = await getActiveRazorpayCredentials();
  if (!creds.configured || !creds.keyId || !creds.keySecret) {
    return sendJson(res, 503, {
      verified: false,
      error: 'Razorpay Key Secret is not configured on the server.',
    });
  }

  const expectedHex = crypto
    .createHmac('sha256', creds.keySecret)
    .update(`${cleanOrderId}|${cleanPaymentId}`)
    .digest('hex');

  const providedBuf = Buffer.from(String(razorpay_signature).toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const isMatch =
    providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf);

  if (!isMatch) {
    return sendJson(res, 400, {
      verified: false,
      error: 'Razorpay payment signature verification failed.',
    });
  }

  // Cross-verify the payment status directly with Razorpay Payments API
  try {
    const authBasic = Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64');
    const rzpPayResp = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(cleanPaymentId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Basic ${authBasic}` },
        signal: AbortSignal.timeout(10000),
      }
    );
    const rzpPayData: any = await rzpPayResp.json().catch(() => null);
    const payStatus = String(rzpPayData?.status || '').toLowerCase();
    if (!rzpPayResp.ok || !rzpPayData?.id || (payStatus !== 'captured' && payStatus !== 'authorized')) {
      return sendJson(res, 400, {
        verified: false,
        error: `Razorpay payment is not captured/authorized (status: ${payStatus || rzpPayResp.status}).`,
      });
    }
    if (rzpPayData.order_id && String(rzpPayData.order_id) !== cleanOrderId) {
      return sendJson(res, 400, {
        verified: false,
        error: 'Razorpay payment order ID mismatch.',
      });
    }
  } catch (err: any) {
    return sendJson(res, 502, {
      verified: false,
      error: err?.message || 'Unable to confirm payment status with Razorpay API.',
    });
  }

  const verifiedAt = new Date().toISOString();
  const effectiveUid =
    caller?.uid ||
    (typeof userId === 'string' && userId.trim() ? userId.trim().slice(0, 128) : 'guest_learner');
  const enrollmentVerificationToken = crypto
    .createHmac('sha256', creds.keySecret)
    .update(`${cleanOrderId}|${cleanPaymentId}|${effectiveUid}|${verifiedAt}`)
    .digest('hex');

  return sendJson(res, 200, {
    verified: true,
    orderId: cleanOrderId,
    paymentId: cleanPaymentId,
    verifiedByUid: effectiveUid,
    verifiedAt,
    enrollmentVerificationToken,
  });
}
