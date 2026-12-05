import { storageService } from '../services/storageService';

export interface AdminContactInfo {
  phoneDisplay: string;
  phoneTel: string;
  whatsappDigits: string;
  email: string;
  organizationName: string;
  headquartersCity: string;
}

export interface StudentCertificateContactContext {
  studentName?: string;
  studentEmail?: string;
  registrationNumber?: string;
  studentIdNumber?: string;
  mobileNumber?: string;
  address?: string;
  state?: string;
  pincode?: string;
  courseTitle?: string;
  courseId?: string;
  certificateId?: string;
  feeAmountInr?: number;
  note?: string;
}

const DEFAULT_ADMIN_PHONE = '+91-6362163070';
const DEFAULT_ADMIN_WHATSAPP = '916362163070';
const DEFAULT_ADMIN_EMAIL = 'contact@openframeitsolutions.com';

export const ADMIN_CONTACT_PHONE_DISPLAY = DEFAULT_ADMIN_PHONE;
export const ADMIN_CONTACT_TEL_HREF = `tel:+${DEFAULT_ADMIN_WHATSAPP}`;

export function getAdminContactInfo(): AdminContactInfo {
  const settings = storageService.getSiteSettings();
  const rawEmail = (settings?.contactEmail || DEFAULT_ADMIN_EMAIL).trim();
  const rawPhone = DEFAULT_ADMIN_PHONE;
  const digits = rawPhone.replace(/\D/g, '');
  const whatsappDigits = digits.length === 10 ? `91${digits}` : digits || DEFAULT_ADMIN_WHATSAPP;

  return {
    phoneDisplay: rawPhone,
    phoneTel: `+${whatsappDigits}`,
    whatsappDigits,
    email: rawEmail || DEFAULT_ADMIN_EMAIL,
    organizationName: 'OpenFrame Education Admin Desk',
    headquartersCity: settings?.headquartersCity || 'Bengaluru, Karnataka, India',
  };
}

export function buildCertificateRequestMessage(ctx: StudentCertificateContactContext): string {
  const lines = [
    'Hello OpenFrame Admin,',
    'I have enrolled in a course and would like to request my official certificate.',
    '',
    ctx.studentName ? `Student Name: ${ctx.studentName}` : null,
    ctx.registrationNumber ? `Student Registration ID: ${ctx.registrationNumber}` : null,
    ctx.studentIdNumber ? `Institution / Student ID: ${ctx.studentIdNumber}` : null,
    ctx.courseTitle ? `Course: ${ctx.courseTitle}` : null,
    ctx.mobileNumber ? `Mobile Number: ${ctx.mobileNumber}` : null,
    ctx.studentEmail ? `Email: ${ctx.studentEmail}` : null,
    ctx.address ? `Address: ${ctx.address}` : null,
    ctx.state ? `State: ${ctx.state}${ctx.pincode ? ` - ${ctx.pincode}` : ''}` : null,
    ctx.certificateId ? `Reference ID: ${ctx.certificateId}` : null,
    '',
    'Please guide me on verifying my completion and issuing my certificate. Thank you!',
  ].filter((line): line is string => line !== null);

  return lines.join('\n');
}

export function buildCourseAccessRequestMessage(ctx: StudentCertificateContactContext): string {
  const lines = [
    'Hello OpenFrame Admin,',
    'I would like to request Course Access approval for the following course:',
    '',
    ctx.courseTitle ? `Course: ${ctx.courseTitle}` : null,
    ctx.courseId ? `Course ID: ${ctx.courseId}` : null,
    typeof ctx.feeAmountInr === 'number' && ctx.feeAmountInr > 0
      ? `Course Fee (90% Grant): ₹${Math.round(ctx.feeAmountInr).toLocaleString('en-IN')}`
      : null,
    ctx.studentName ? `Student Name: ${ctx.studentName}` : null,
    ctx.studentEmail ? `Google / Account Email: ${ctx.studentEmail}` : null,
    ctx.mobileNumber ? `Mobile Number: ${ctx.mobileNumber}` : null,
    ctx.registrationNumber ? `Student Registration ID: ${ctx.registrationNumber}` : null,
    ctx.studentIdNumber ? `Institution / Student ID: ${ctx.studentIdNumber}` : null,
    ctx.address ? `Address: ${ctx.address}` : null,
    ctx.state ? `State: ${ctx.state}${ctx.pincode ? ` - ${ctx.pincode}` : ''}` : null,
    ctx.note ? `Note / Reference: ${ctx.note}` : null,
    '',
    'Please approve my course access in the OpenFrame Admin Console so I can start learning. Thank you!',
  ].filter((line): line is string => line !== null);

  return lines.join('\n');
}

export function buildAdminWhatsAppUrl(ctx: StudentCertificateContactContext): string {
  const info = getAdminContactInfo();
  const text = encodeURIComponent(buildCertificateRequestMessage(ctx));
  return `https://wa.me/${info.whatsappDigits}?text=${text}`;
}

export function buildAdminEmailUrl(ctx: StudentCertificateContactContext): string {
  const info = getAdminContactInfo();
  const subject = encodeURIComponent(
    `Certificate Request: ${ctx.courseTitle || 'OpenFrame Course'} — ${ctx.studentName || 'Student'}${
      ctx.registrationNumber ? ` (${ctx.registrationNumber})` : ''
    }`
  );
  const body = encodeURIComponent(buildCertificateRequestMessage(ctx));
  return `mailto:${info.email}?subject=${subject}&body=${body}`;
}

export function buildAdminAccessWhatsAppUrl(ctx: StudentCertificateContactContext): string {
  const info = getAdminContactInfo();
  const text = encodeURIComponent(buildCourseAccessRequestMessage(ctx));
  return `https://wa.me/${info.whatsappDigits}?text=${text}`;
}

export function buildAdminAccessEmailUrl(ctx: StudentCertificateContactContext): string {
  const info = getAdminContactInfo();
  const subject = encodeURIComponent(
    `Course Access Request: ${ctx.courseTitle || 'OpenFrame Course'} — ${ctx.studentName || 'Student'}${
      ctx.registrationNumber ? ` (${ctx.registrationNumber})` : ''
    }`
  );
  const body = encodeURIComponent(buildCourseAccessRequestMessage(ctx));
  return `mailto:${info.email}?subject=${subject}&body=${body}`;
}

export function buildCourseAccessUrl(courseId: string, tokenId: string): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://openframeinc.com';
  return `${origin}/learn/${encodeURIComponent(courseId)}?access=${encodeURIComponent(tokenId)}`;
}

export function formatStudentWhatsAppDigits(rawMobile?: string): string {
  const digits = String(rawMobile || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return digits;
  return '';
}

export function buildStudentAccessGrantWhatsAppMessage(params: {
  studentName?: string;
  courseTitle: string;
  accessUrl: string;
  registrationNumber?: string;
  studentEmail?: string;
}): string {
  const lines = [
    `Hello ${params.studentName?.trim() || 'Student'},`,
    '',
    'Your OpenFrame Education course access has been verified and approved by Admin!',
    '',
    `Course: ${params.courseTitle}`,
    params.registrationNumber ? `Student ID: ${params.registrationNumber}` : null,
    params.studentEmail ? `Assigned Account: ${params.studentEmail}` : null,
    '',
    'Your Personal Single-Use Course Access Link:',
    params.accessUrl,
    '',
    'How to unlock lifetime access:',
    '1. Tap the link above.',
    '2. Sign in with your Google account to activate your course.',
    '3. Once activated, this course stays unlocked permanently in your account.',
    '',
    'Note: This is a private single-use access link locked to your account. Please do not forward or share it with others.',
    '— OpenFrame Education Admin Desk',
  ].filter((line): line is string => line !== null);

  return lines.join('\n');
}

export function buildStudentAccessGrantWhatsAppUrl(params: {
  studentMobile?: string;
  studentName?: string;
  courseTitle: string;
  accessUrl: string;
  registrationNumber?: string;
  studentEmail?: string;
}): string {
  const digits = formatStudentWhatsAppDigits(params.studentMobile);
  const text = encodeURIComponent(buildStudentAccessGrantWhatsAppMessage(params));
  return digits ? `https://wa.me/${digits}?text=${text}` : `https://wa.me/?text=${text}`;
}

