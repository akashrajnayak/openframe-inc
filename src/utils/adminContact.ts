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
}

const DEFAULT_ADMIN_PHONE = '+91-6362163070';
const DEFAULT_ADMIN_WHATSAPP = '916362163070';
const DEFAULT_ADMIN_EMAIL = 'contact@openframeitsolutions.com';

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
