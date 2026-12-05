import React, { useState } from 'react';
import {
  Award,
  Check,
  Copy,
  Mail,
  MessageCircle,
  Phone,
  ShieldCheck,
} from 'lucide-react';
import {
  buildAdminEmailUrl,
  buildAdminWhatsAppUrl,
  buildAdminAccessEmailUrl,
  buildAdminAccessWhatsAppUrl,
  buildCertificateRequestMessage,
  buildCourseAccessRequestMessage,
  getAdminContactInfo,
  type StudentCertificateContactContext,
} from '../../utils/adminContact';

interface AdminCertificateContactCardProps {
  context: StudentCertificateContactContext;
  mode?: 'certificate' | 'course_access';
  title?: string;
  subtitle?: string;
  compact?: boolean;
}

export const AdminCertificateContactCard: React.FC<AdminCertificateContactCardProps> = ({
  context,
  mode = 'certificate',
  title,
  subtitle,
  compact = false,
}) => {
  const [copied, setCopied] = useState(false);
  const isCourseAccess = mode === 'course_access';
  const resolvedTitle =
    title ||
    (isCourseAccess
      ? 'Contact OpenFrame Admin for Course Access'
      : 'Need Your Official Certificate? Contact Admin Directly');
  const resolvedSubtitle =
    subtitle ||
    (isCourseAccess
      ? 'Reach out to the OpenFrame Admin Desk via WhatsApp, Call, or Email with your course details. Once the Admin approves your request, this course unlocks immediately on your account.'
      : 'Once you complete your course modules and verification quiz and want your official certificate, reach out directly to the OpenFrame Admin Desk with your Student ID and KYC details.');

  const adminInfo = getAdminContactInfo();
  const whatsappUrl = isCourseAccess
    ? buildAdminAccessWhatsAppUrl(context)
    : buildAdminWhatsAppUrl(context);
  const emailUrl = isCourseAccess
    ? buildAdminAccessEmailUrl(context)
    : buildAdminEmailUrl(context);

  const handleCopyDetails = () => {
    const msg = isCourseAccess
      ? buildCourseAccessRequestMessage(context)
      : buildCertificateRequestMessage(context);
    navigator.clipboard?.writeText(msg).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  return (
    <div
      className={`rounded-2xl border border-amber-200/90 bg-gradient-to-br from-amber-50/90 via-white to-emerald-50/50 ${
        compact ? 'p-4 space-y-3' : 'p-5 space-y-4'
      } text-left`}
    >
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-[#123D32] text-amber-300 flex items-center justify-center shrink-0 shadow-xs">
          <Award className="w-5 h-5" />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-amber-800">
            <ShieldCheck className="w-3.5 h-3.5 text-[#123D32]" />
            <span>
              {isCourseAccess ? 'Direct Admin Course Access Desk' : 'Direct Admin Certification Support'}
            </span>
          </div>
          <h4 className="text-sm font-bold text-slate-900 leading-snug">{resolvedTitle}</h4>
          <p className="text-xs text-slate-600 leading-relaxed">{resolvedSubtitle}</p>
        </div>
      </div>

      {/* Contact summary strip (certificate mode only) */}
      {!isCourseAccess && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs bg-white/90 border border-slate-200/80 rounded-xl p-3">
          <div className="flex items-center gap-2 text-slate-700">
            <Phone className="w-3.5 h-3.5 text-[#123D32] shrink-0" />
            <div className="min-w-0">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Admin Phone &amp; WhatsApp
              </div>
              <div className="font-bold text-slate-900 tabular-nums">{adminInfo.phoneDisplay}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 text-slate-700">
            <Mail className="w-3.5 h-3.5 text-[#123D32] shrink-0" />
            <div className="min-w-0">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Admin Certification Email
              </div>
              <div className="font-bold text-slate-900 truncate">{adminInfo.email}</div>
            </div>
          </div>
        </div>
      )}

      {/* Direct action links */}
      <div className="flex flex-wrap items-center gap-2">
        {!isCourseAccess && (
          <>
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              <span>WhatsApp Admin for Certificate</span>
            </a>

            <a
              href={`tel:${adminInfo.phoneTel}`}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white font-bold text-xs shadow-xs transition-colors"
            >
              <Phone className="w-3.5 h-3.5" />
              <span>Call Admin ({adminInfo.phoneDisplay})</span>
            </a>
          </>
        )}

        <a
          href={emailUrl}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 font-bold text-xs transition-colors"
        >
          <Mail className="w-3.5 h-3.5 text-blue-600" />
          <span>Email Admin</span>
        </a>

        <button
          type="button"
          onClick={handleCopyDetails}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-600" />
              <span className="text-emerald-700">Details Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>Copy My Details</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};
