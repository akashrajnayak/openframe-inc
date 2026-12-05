import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { Express, Request, Response } from 'express';
import { verifyAdminBearerToken } from './adminAuthRouter.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, '../data');
const STORE_PATH = path.resolve(DATA_DIR, 'course-access-store.json');
const FIREBASE_CONFIG_PATH = path.resolve(__dirname, '../firebase-applet-config.json');

const SUPER_ADMIN_EMAILS = new Set([
  'akashrajnayak@gmail.com',
  'admin@openframeitsolutions.com',
]);

interface StoredEnrollment {
  id: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  studentPhone?: string;
  mobileNumber?: string;
  alternativeMobileNumber?: string;
  dob?: string;
  city?: string;
  district?: string;
  institution?: string;
  educationLevel?: string;
  degreeOrClass?: string;
  parentName?: string;
  parentMobile?: string;
  consentAccepted?: boolean;
  homeAddress?: string;
  flatNumber?: string;
  streetAddress?: string;
  address?: string;
  pincode?: string;
  state?: string;
  registrationNumber: string;
  studentIdNumber?: string;
  courseId: string;
  courseTitle: string;
  courseCategory?: string;
  status: string;
  paymentStatus: string;
  feeAmount: number;
  marketBenchmarkPrice?: number;
  discountPercent?: number;
  accessRequestNote?: string;
  accessRequestedAt: string;
  accessGrantMethod?: string;
  adminApprovedBy?: string;
  adminApprovedAt?: string;
  adminReviewNote?: string;
  accessLinkToken?: string;
  accessLinkStatus?: 'active' | 'redeemed' | 'revoked';
  accessLinkCreatedAt?: string;
  accessLinkRedeemedAt?: string;
  enrolledAt: string;
  updatedAt: string;
}

interface StoredAccessLink {
  tokenId: string;
  enrollmentId: string;
  courseId: string;
  courseTitle: string;
  studentId: string;
  studentName: string;
  studentEmail?: string;
  studentMobile?: string;
  registrationNumber?: string;
  feeAmount?: number;
  status: 'active' | 'redeemed' | 'revoked';
  singleUse: true;
  createdByAdmin: string;
  createdAt: string;
  redeemedByUid?: string;
  redeemedByEmail?: string;
  redeemedAt?: string;
  revokedAt?: string;
  reviewNote?: string;
}

interface CourseAccessStore {
  enrollments: Record<string, StoredEnrollment>;
  accessLinks: Record<string, StoredAccessLink>;
}

const requestRateByIp = new Map<string, { count: number; resetAt: number }>();
const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 40;

let cachedFirebaseApiKey: string | null = null;
function getFirebasePublicApiKey(): string | null {
  if (cachedFirebaseApiKey !== null) return cachedFirebaseApiKey || null;
  try {
    if (fs.existsSync(FIREBASE_CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(FIREBASE_CONFIG_PATH, 'utf8'));
      cachedFirebaseApiKey = typeof parsed?.apiKey === 'string' ? parsed.apiKey.trim() : '';
      return cachedFirebaseApiKey || null;
    }
  } catch {
    // ignore
  }
  cachedFirebaseApiKey = '';
  return null;
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function checkSubmitRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = requestRateByIp.get(ip);
  if (!entry || now >= entry.resetAt) {
    requestRateByIp.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= MAX_REQUESTS_PER_WINDOW) {
    return false;
  }
  entry.count += 1;
  return true;
}

function sanitizeId(raw: string, maxLen = 120): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, maxLen);
}

function cleanStr(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function ensureStorePathConfined(): boolean {
  return STORE_PATH.startsWith(DATA_DIR + path.sep);
}

function loadStore(): CourseAccessStore {
  if (!ensureStorePathConfined()) {
    return { enrollments: {}, accessLinks: {} };
  }
  try {
    if (!fs.existsSync(STORE_PATH)) {
      return { enrollments: {}, accessLinks: {} };
    }
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      enrollments:
        parsed && typeof parsed.enrollments === 'object' && parsed.enrollments !== null
          ? parsed.enrollments
          : {},
      accessLinks:
        parsed && typeof parsed.accessLinks === 'object' && parsed.accessLinks !== null
          ? parsed.accessLinks
          : {},
    };
  } catch {
    return { enrollments: {}, accessLinks: {} };
  }
}

function saveStore(store: CourseAccessStore): void {
  if (!ensureStorePathConfined()) return;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpPath = path.resolve(DATA_DIR, `course-access-store.${process.pid}.${Date.now()}.tmp`);
    if (!tmpPath.startsWith(DATA_DIR + path.sep)) return;
    fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmpPath, STORE_PATH);
  } catch (err) {
    console.warn('Unable to persist course-access-store.json:', err);
  }
}

async function verifyFirebaseSuperAdminIdToken(idToken: string): Promise<{ email: string } | null> {
  const apiKey = getFirebasePublicApiKey();
  if (!apiKey || !idToken || idToken.length < 40 || idToken.length > 4096) return null;
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: Array<{ email?: string; emailVerified?: boolean }>;
    };
    const user = data?.users?.[0];
    if (!user?.email || user.emailVerified !== true) return null;
    const emailLower = user.email.toLowerCase();
    if (!SUPER_ADMIN_EMAILS.has(emailLower)) return null;
    return { email: user.email };
  } catch {
    return null;
  }
}

async function requireAdminAuth(req: Request): Promise<{ email: string; actor: string } | null> {
  // 1. Server-verified Admin Username & Password Bearer token (akashrajnayak)
  const adminPayload = verifyAdminBearerToken(req.headers.authorization);
  if (adminPayload) {
    return { email: adminPayload.email, actor: adminPayload.email || adminPayload.username };
  }

  // 2. Firebase Super Admin ID token (Google Sign-In)
  const firebaseHeader = req.headers['x-firebase-id-token'];
  const rawToken =
    typeof firebaseHeader === 'string' && firebaseHeader.trim()
      ? firebaseHeader.trim()
      : req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : '';

  if (rawToken && rawToken.split('.').length === 3) {
    const fbAdmin = await verifyFirebaseSuperAdminIdToken(rawToken);
    if (fbAdmin) {
      return { email: fbAdmin.email, actor: fbAdmin.email };
    }
  }

  return null;
}

function isApprovedEnrollment(en: StoredEnrollment): boolean {
  return (
    en.status === 'Approved' ||
    en.status === 'Active' ||
    en.status === 'Completed' ||
    en.paymentStatus === 'Paid' ||
    en.paymentStatus === 'Complimentary' ||
    en.paymentStatus === 'Scholarship'
  );
}

export function registerCourseAccessRoutes(app: Express): void {
  // 1. Public Student Course Access Request Submission (works for signed-in AND guest learners)
  app.post('/api/course-access/requests', (req: Request, res: Response) => {
    const ip = getClientIp(req);
    if (!checkSubmitRateLimit(ip)) {
      return res.status(429).json({
        ok: false,
        error: 'Too many course requests from this network. Please wait a few minutes and try again.',
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const courseId = cleanStr(body.courseId, 128);
    const courseTitle = cleanStr(body.courseTitle, 300);
    const studentId = sanitizeId(cleanStr(body.studentId, 100) || `local_learner_${crypto.randomBytes(6).toString('hex')}`, 100);

    if (!courseId || courseId.length < 2 || !courseTitle || courseTitle.length < 2) {
      return res.status(400).json({
        ok: false,
        error: 'Valid courseId and courseTitle are required.',
      });
    }

    const store = loadStore();
    const rawId = cleanStr(body.id, 120);
    const enrollmentId = sanitizeId(rawId || `${studentId}_${courseId}`, 120);
    const existing =
      store.enrollments[enrollmentId] ||
      Object.values(store.enrollments).find(
        (e) =>
          e.studentId === studentId &&
          e.courseId.toLowerCase() === courseId.toLowerCase()
      );

    if (existing && isApprovedEnrollment(existing)) {
      return res.json({
        ok: true,
        alreadyApproved: true,
        enrollment: existing,
      });
    }

    const now = new Date().toISOString();
    const studentName = cleanStr(body.studentName, 120) || '';
    const studentEmail = (cleanStr(body.studentEmail, 120) || '').toLowerCase();
    const cleanMobileDigits = String(body.mobileNumber || body.studentPhone || '').replace(/\D/g, '').slice(0, 10);
    const studentIdNumber = cleanStr(body.studentIdNumber, 64) || '';
    const dob = cleanStr(body.dob, 30) || '';
    const institution = cleanStr(body.institution, 160) || '';

    if (studentName.length < 2) {
      return res.status(400).json({ ok: false, error: 'Full Name is compulsory for Student KYC.' });
    }
    if (!studentEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(studentEmail)) {
      return res.status(400).json({ ok: false, error: 'A valid Email Address is compulsory for Student KYC.' });
    }
    if (cleanMobileDigits.length !== 10) {
      return res.status(400).json({ ok: false, error: 'A 10-digit Mobile / WhatsApp Number is compulsory.' });
    }
    if (studentIdNumber.length < 2) {
      return res.status(400).json({ ok: false, error: 'Student / Roll ID is compulsory for Student KYC.' });
    }
    if (!dob) {
      return res.status(400).json({ ok: false, error: 'Date of Birth is compulsory for Student KYC.' });
    }
    if (institution.length < 2) {
      return res.status(400).json({ ok: false, error: 'School / College / Organization name is compulsory.' });
    }

    const feeRaw = Number(body.feeAmount);
    const feeAmount = Number.isFinite(feeRaw) && feeRaw >= 0 && feeRaw <= 500000 ? Math.round(feeRaw) : 300;
    const regNo =
      cleanStr(body.registrationNumber, 64) ||
      existing?.registrationNumber ||
      `OF-STU-${studentId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase()}`;

    // Strictly construct student-safe pending record (never accept admin/link/approved fields from public client)
    const enrollment: StoredEnrollment = {
      id: existing?.id || enrollmentId,
      studentId,
      studentName,
      studentEmail,
      studentPhone: cleanMobileDigits,
      mobileNumber: cleanMobileDigits,
      alternativeMobileNumber: cleanStr(body.alternativeMobileNumber, 24) || existing?.alternativeMobileNumber,
      dob,
      city: cleanStr(body.city, 80) || existing?.city,
      district: cleanStr(body.district, 80) || existing?.district,
      institution,
      educationLevel: cleanStr(body.educationLevel, 80) || existing?.educationLevel,
      degreeOrClass: cleanStr(body.degreeOrClass, 100) || existing?.degreeOrClass,
      parentName: cleanStr(body.parentName, 120) || existing?.parentName,
      parentMobile: cleanStr(body.parentMobile, 24) || existing?.parentMobile,
      consentAccepted: true,
      homeAddress: cleanStr(body.homeAddress, 300) || existing?.homeAddress,
      flatNumber: cleanStr(body.flatNumber, 60) || existing?.flatNumber,
      streetAddress: cleanStr(body.streetAddress, 240) || existing?.streetAddress,
      address: cleanStr(body.address, 400) || existing?.address,
      pincode: cleanStr(body.pincode, 12) || existing?.pincode,
      state: cleanStr(body.state, 80) || existing?.state,
      registrationNumber: regNo,
      studentIdNumber,
      courseId,
      courseTitle,
      courseCategory: cleanStr(body.courseCategory, 120) || existing?.courseCategory,
      status: 'Pending Verification',
      paymentStatus: 'Pending',
      feeAmount,
      marketBenchmarkPrice:
        Number.isFinite(Number(body.marketBenchmarkPrice)) ? Math.round(Number(body.marketBenchmarkPrice)) : undefined,
      discountPercent:
        Number.isFinite(Number(body.discountPercent)) ? Math.round(Number(body.discountPercent)) : undefined,
      accessRequestNote: cleanStr(body.accessRequestNote, 500) || existing?.accessRequestNote,
      accessRequestedAt: now,
      accessGrantMethod: 'admin_approval',
      enrolledAt: existing?.enrolledAt || now,
      updatedAt: now,
    };

    store.enrollments[enrollment.id] = enrollment;
    saveStore(store);

    return res.status(201).json({
      ok: true,
      alreadyApproved: false,
      enrollment,
    });
  });

  // 2. Student self-status lookup (returns only that exact student's enrollment statuses, never other users' data)
  app.get('/api/course-access/status', (req: Request, res: Response) => {
    const studentId = cleanStr(req.query.studentId, 100);
    const studentEmail = (cleanStr(req.query.email, 120) || '').toLowerCase();
    if (!studentId && !studentEmail) {
      return res.status(400).json({ ok: false, error: 'studentId or email is required.' });
    }

    const store = loadStore();
    const matches = Object.values(store.enrollments)
      .filter((en) => {
        if (studentId && en.studentId === studentId) return true;
        if (studentEmail && en.studentEmail && en.studentEmail.toLowerCase() === studentEmail) return true;
        return false;
      })
      .map((en) => ({
        id: en.id,
        studentId: en.studentId,
        studentName: en.studentName,
        studentEmail: en.studentEmail,
        registrationNumber: en.registrationNumber,
        courseId: en.courseId,
        courseTitle: en.courseTitle,
        courseCategory: en.courseCategory,
        status: en.status,
        paymentStatus: en.paymentStatus,
        feeAmount: en.feeAmount,
        accessGrantMethod: en.accessGrantMethod,
        adminApprovedBy: en.adminApprovedBy,
        adminApprovedAt: en.adminApprovedAt,
        accessRequestedAt: en.accessRequestedAt,
        enrolledAt: en.enrolledAt,
        updatedAt: en.updatedAt,
      }));

    return res.json({ ok: true, enrollments: matches });
  });

  // 3. Student single-use WhatsApp Course Access Link Redemption (server-atomic)
  app.post('/api/course-access/redeem', (req: Request, res: Response) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const tokenId = cleanStr(body.tokenId, 128);
    const studentUid = cleanStr(body.studentUid, 100);
    const studentEmail = (cleanStr(body.studentEmail, 120) || '').toLowerCase();
    const studentName = cleanStr(body.studentName, 120) || 'OpenFrame Student';

    if (!tokenId || !/^[a-zA-Z0-9_-]{8,128}$/.test(tokenId)) {
      return res.status(400).json({ ok: false, code: 'INVALID_LINK', error: 'Invalid course access link.' });
    }
    if (!studentUid) {
      return res.status(401).json({ ok: false, code: 'SIGN_IN_REQUIRED', error: 'Please sign in first to activate your course access link.' });
    }

    const store = loadStore();
    const link = store.accessLinks[tokenId];
    if (!link) {
      return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'Access link not found on server.' });
    }

    if (link.status === 'revoked') {
      return res.status(403).json({ ok: false, code: 'REVOKED', error: 'This course access link was revoked by Admin.' });
    }

    if (link.status === 'redeemed') {
      if (link.redeemedByUid === studentUid || (studentEmail && link.redeemedByEmail?.toLowerCase() === studentEmail)) {
        const existingEn =
          store.enrollments[sanitizeId(`${studentUid}_${link.courseId}`, 120)] ||
          store.enrollments[link.enrollmentId];
        return res.json({
          ok: true,
          alreadyRedeemedBySelf: true,
          accessLink: link,
          enrollment: existingEn || null,
        });
      }
      return res.status(409).json({
        ok: false,
        code: 'ALREADY_REDEEMED',
        error: 'This single-use course access link has already been activated on another student account.',
      });
    }

    if (link.studentEmail && link.studentEmail.trim() && studentEmail && link.studentEmail.toLowerCase() !== studentEmail) {
      return res.status(403).json({
        ok: false,
        code: 'EMAIL_MISMATCH',
        error: `This course access link was issued for ${link.studentEmail}. Please sign in with that Google account.`,
      });
    }

    const now = new Date().toISOString();
    link.status = 'redeemed';
    link.redeemedByUid = studentUid;
    link.redeemedByEmail = studentEmail || link.studentEmail;
    link.redeemedAt = now;
    store.accessLinks[tokenId] = link;

    const studentEnrollmentId = sanitizeId(`${studentUid}_${link.courseId}`, 120);
    const baseEn = store.enrollments[studentEnrollmentId] || store.enrollments[link.enrollmentId];
    const redeemedEnrollment: StoredEnrollment = {
      ...(baseEn || {}),
      id: studentEnrollmentId,
      studentId: studentUid,
      studentName: studentName || link.studentName,
      studentEmail: studentEmail || link.studentEmail || baseEn?.studentEmail || '',
      mobileNumber: baseEn?.mobileNumber || link.studentMobile,
      studentPhone: baseEn?.studentPhone || link.studentMobile,
      registrationNumber:
        baseEn?.registrationNumber ||
        link.registrationNumber ||
        `OF-STU-${studentUid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase()}`,
      courseId: link.courseId,
      courseTitle: link.courseTitle,
      status: 'Approved',
      paymentStatus: 'Paid',
      feeAmount: typeof link.feeAmount === 'number' ? link.feeAmount : baseEn?.feeAmount || 300,
      accessRequestedAt: baseEn?.accessRequestedAt || link.createdAt,
      accessGrantMethod: 'admin_whatsapp_link',
      adminApprovedBy: link.createdByAdmin,
      adminApprovedAt: link.createdAt,
      accessLinkToken: link.tokenId,
      accessLinkStatus: 'redeemed',
      accessLinkCreatedAt: link.createdAt,
      accessLinkRedeemedAt: now,
      enrolledAt: baseEn?.enrolledAt || now,
      updatedAt: now,
    };

    store.enrollments[studentEnrollmentId] = redeemedEnrollment;
    if (link.enrollmentId && store.enrollments[link.enrollmentId]) {
      store.enrollments[link.enrollmentId] = {
        ...store.enrollments[link.enrollmentId],
        status: 'Approved',
        paymentStatus: 'Paid',
        accessLinkStatus: 'redeemed',
        accessLinkRedeemedAt: now,
        updatedAt: now,
      };
    }

    saveStore(store);
    return res.json({
      ok: true,
      alreadyRedeemedBySelf: false,
      accessLink: link,
      enrollment: redeemedEnrollment,
    });
  });

  // 4. Protected Admin Endpoint: List ALL course access requests & single-use links
  app.get('/api/admin/course-access/requests', async (req: Request, res: Response) => {
    const admin = await requireAdminAuth(req);
    if (!admin) {
      return res.status(401).json({ ok: false, error: 'Admin authentication required.' });
    }

    const store = loadStore();
    const enrollments = Object.values(store.enrollments).sort((a, b) =>
      String(b.accessRequestedAt || b.updatedAt || b.enrolledAt || '').localeCompare(
        String(a.accessRequestedAt || a.updatedAt || a.enrolledAt || '')
      )
    );
    const accessLinks = Object.values(store.accessLinks).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );

    return res.json({
      ok: true,
      enrollments,
      accessLinks,
    });
  });

  // 5. Protected Admin Endpoint: Approve request & persist single-use course access link
  app.post('/api/admin/course-access/approve', async (req: Request, res: Response) => {
    const admin = await requireAdminAuth(req);
    if (!admin) {
      return res.status(401).json({ ok: false, error: 'Admin authentication required.' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const courseId = cleanStr(body.courseId, 128);
    const courseTitle = cleanStr(body.courseTitle, 300) || courseId;
    if (!courseId || !courseTitle) {
      return res.status(400).json({ ok: false, error: 'courseId and courseTitle are required.' });
    }

    const store = loadStore();
    const now = new Date().toISOString();
    const studentId = sanitizeId(
      cleanStr(body.studentId, 100) || `student_${crypto.randomBytes(6).toString('hex')}`,
      100
    );
    const enrollmentId = sanitizeId(cleanStr(body.enrollmentId, 120) || `${studentId}_${courseId}`, 120);
    const existing = store.enrollments[enrollmentId];

    const providedToken = cleanStr(body.tokenId, 128);
    const tokenId =
      providedToken && /^[a-zA-Z0-9_-]{12,128}$/.test(providedToken)
        ? providedToken
        : `of_lnk_${crypto.randomBytes(18).toString('hex')}`;

    const studentName = cleanStr(body.studentName, 120) || existing?.studentName || 'OpenFrame Student';
    const studentEmail = (cleanStr(body.studentEmail, 120) || existing?.studentEmail || '').toLowerCase();
    const mobileNumber = cleanStr(body.mobileNumber, 24) || existing?.mobileNumber || existing?.studentPhone;
    const regNo =
      cleanStr(body.registrationNumber, 64) ||
      existing?.registrationNumber ||
      `OF-STU-${studentId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase()}`;
    const feeRaw = Number(body.feeAmount ?? existing?.feeAmount ?? 300);
    const feeAmount = Number.isFinite(feeRaw) && feeRaw >= 0 ? Math.round(feeRaw) : 300;
    const reviewNote =
      cleanStr(body.reviewNote, 500) || 'Verified by Admin · Single-use WhatsApp course access link issued';

    // Revoke any previous active link for this enrollment if regenerating
    if (existing?.accessLinkToken && existing.accessLinkToken !== tokenId) {
      const oldLink = store.accessLinks[existing.accessLinkToken];
      if (oldLink && oldLink.status === 'active') {
        oldLink.status = 'revoked';
        oldLink.revokedAt = now;
      }
    }

    const accessLink: StoredAccessLink = {
      tokenId,
      enrollmentId,
      courseId,
      courseTitle,
      studentId,
      studentName,
      studentEmail: studentEmail || undefined,
      studentMobile: mobileNumber,
      registrationNumber: regNo,
      feeAmount,
      status: 'active',
      singleUse: true,
      createdByAdmin: admin.email,
      createdAt: now,
      reviewNote,
    };

    const enrollment: StoredEnrollment = {
      ...(existing || {}),
      id: enrollmentId,
      studentId,
      studentName,
      studentEmail,
      studentPhone: mobileNumber,
      mobileNumber,
      registrationNumber: regNo,
      courseId,
      courseTitle,
      status: 'Approved',
      paymentStatus: 'Paid',
      feeAmount,
      accessRequestedAt: existing?.accessRequestedAt || now,
      accessGrantMethod: 'admin_whatsapp_link',
      adminApprovedBy: admin.email,
      adminApprovedAt: now,
      adminReviewNote: reviewNote,
      accessLinkToken: tokenId,
      accessLinkStatus: 'active',
      accessLinkCreatedAt: now,
      enrolledAt: existing?.enrolledAt || now,
      updatedAt: now,
    };

    store.accessLinks[tokenId] = accessLink;
    store.enrollments[enrollmentId] = enrollment;
    saveStore(store);

    return res.json({ ok: true, enrollment, accessLink });
  });

  // 6. Protected Admin Endpoint: Reject a pending course access request
  app.post('/api/admin/course-access/reject', async (req: Request, res: Response) => {
    const admin = await requireAdminAuth(req);
    if (!admin) {
      return res.status(401).json({ ok: false, error: 'Admin authentication required.' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const enrollmentId = cleanStr(body.enrollmentId, 128);
    if (!enrollmentId) {
      return res.status(400).json({ ok: false, error: 'enrollmentId is required.' });
    }

    const store = loadStore();
    const existing = store.enrollments[enrollmentId];
    if (existing) {
      const now = new Date().toISOString();
      store.enrollments[enrollmentId] = {
        ...existing,
        status: 'Rejected',
        paymentStatus: 'Pending',
        adminReviewNote: cleanStr(body.reviewNote, 500) || 'Declined by Admin',
        updatedAt: now,
      };
      saveStore(store);
    }

    return res.json({ ok: true });
  });

  // 7. Protected Admin Endpoint: Revoke a single-use course access link
  app.post('/api/admin/course-access/revoke-link', async (req: Request, res: Response) => {
    const admin = await requireAdminAuth(req);
    if (!admin) {
      return res.status(401).json({ ok: false, error: 'Admin authentication required.' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const tokenId = cleanStr(body.tokenId, 128);
    if (!tokenId) {
      return res.status(400).json({ ok: false, error: 'tokenId is required.' });
    }

    const store = loadStore();
    const link = store.accessLinks[tokenId];
    if (link) {
      const now = new Date().toISOString();
      link.status = 'revoked';
      link.revokedAt = now;
      store.accessLinks[tokenId] = link;
      if (link.enrollmentId && store.enrollments[link.enrollmentId]) {
        store.enrollments[link.enrollmentId].accessLinkStatus = 'revoked';
        store.enrollments[link.enrollmentId].updatedAt = now;
      }
      saveStore(store);
    }

    return res.json({ ok: true });
  });
}
