import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Filter,
  MapPin,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
  BookOpen,
  GraduationCap,
  KeyRound,
  UserPlus,
  Phone,
  MessageCircle,
  Loader2,
  Copy,
  Check,
  Link2,
} from 'lucide-react';
import { collection, limit, onSnapshot, query } from 'firebase/firestore';
import { db } from '../../services/firebase';
import { useAuth } from '../../context/AuthContext';
import { lmsService } from '../../services/lmsService';
import { marketplaceService } from '../../services/marketplaceService';
import { useRouter } from '../../router/RouterContext';
import {
  buildCourseAccessUrl,
  buildStudentAccessGrantWhatsAppMessage,
  buildStudentAccessGrantWhatsAppUrl,
} from '../../utils/adminContact';
import type {
  CertificateType,
  CourseAccessLink,
  CourseApprovalQueueItem,
  CourseEnrollment,
  MarketplaceCourse,
} from '../../types';

interface AdminCourseApprovalPanelProps {
  adminEmail: string;
  onNotify: (msg: string) => void;
  onLogActivity?: (
    action: string,
    collectionName: string,
    recordId: string,
    details?: string
  ) => Promise<void>;
  onQueueUpdated?: (pendingCount: number) => void;
}

type PanelMode = 'access_requests' | 'certificates';
type AccessFilter = 'pending' | 'approved' | 'rejected' | 'all';
type ApprovalFilter =
  | 'pending'
  | 'ready'
  | 'issued'
  | 'revision_revoked'
  | 'all';

const CERTIFICATE_TYPE_OPTIONS: CertificateType[] = [
  'Course Completion Certificate',
  'Skill Development Certificate',
  'Practical Training Certificate',
  'Assessment Certificate',
  'Professional Development Certificate',
];

export const AdminCourseApprovalPanel: React.FC<AdminCourseApprovalPanelProps> = ({
  adminEmail,
  onNotify,
  onLogActivity,
  onQueueUpdated,
}) => {
  const { navigate } = useRouter();
  const { currentUser, adminBearerToken } = useAuth();
  const [panelMode, setPanelMode] = useState<PanelMode>('access_requests');

  // Course Access Requests state
  const [accessBuckets, setAccessBuckets] = useState<{
    pending: CourseEnrollment[];
    approved: CourseEnrollment[];
    rejected: CourseEnrollment[];
    all: CourseEnrollment[];
  }>({ pending: [], approved: [], rejected: [], all: [] });
  const [accessFilter, setAccessFilter] = useState<AccessFilter>('pending');
  const [accessSearch, setAccessSearch] = useState('');
  const [processingEnrollmentId, setProcessingEnrollmentId] = useState<string | null>(null);

  // Manual Grant Access form state
  const [showManualGrant, setShowManualGrant] = useState(false);
  const [catalogCourses, setCatalogCourses] = useState<MarketplaceCourse[]>([]);
  const [grantStudentName, setGrantStudentName] = useState('');
  const [grantStudentEmail, setGrantStudentEmail] = useState('');
  const [grantMobile, setGrantMobile] = useState('');
  const [grantCourseId, setGrantCourseId] = useState('');
  const [grantCourseTitle, setGrantCourseTitle] = useState('');
  const [grantNote, setGrantNote] = useState('Verified by Admin · WhatsApp Access Link');
  const [grantingManual, setGrantingManual] = useState(false);

  // Single-use WhatsApp course access link state
  const [accessLinksByToken, setAccessLinksByToken] = useState<Record<string, CourseAccessLink>>({});
  const [readyWhatsAppLink, setReadyWhatsAppLink] = useState<{
    studentName: string;
    studentEmail?: string;
    studentMobile?: string;
    registrationNumber?: string;
    courseId: string;
    courseTitle: string;
    tokenId: string;
    accessUrl: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Certificate Approval Queue state
  const [items, setItems] = useState<CourseApprovalQueueItem[]>([]);
  const [counts, setCounts] = useState({
    pending: 0,
    readyToApprove: 0,
    approved: 0,
    revisionOrRevoked: 0,
    total: 0,
  });
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<ApprovalFilter>('pending');
  const [searchTerm, setSearchTerm] = useState('');

  // Certificate Inspection / Review modal state
  const [selectedItem, setSelectedItem] = useState<CourseApprovalQueueItem | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [certificateType, setCertificateType] = useState<CertificateType>('Course Completion Certificate');
  const [submittingAction, setSubmittingAction] = useState<'approve' | 'revision' | 'revoke' | null>(null);
  const [modalError, setModalError] = useState('');

  const copyToClipboard = async (text: string, idKey: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(idKey);
      setTimeout(() => setCopiedId((prev) => (prev === idKey ? null : prev)), 2200);
    } catch {
      onNotify('Unable to copy automatically — please copy the link manually.');
    }
  };

  const loadAllQueues = async () => {
    setLoading(true);
    try {
      const [accessRes, certRes, linksList] = await Promise.all([
        lmsService.getCourseAccessRequests().catch(() => ({
          pending: [],
          approved: [],
          rejected: [],
          all: [],
        })),
        lmsService.getCourseApprovalQueue().catch(() => ({
          items: [],
          counts: {
            pending: 0,
            readyToApprove: 0,
            approved: 0,
            revisionOrRevoked: 0,
            total: 0,
          },
        })),
        lmsService.getCourseAccessLinks().catch(() => [] as CourseAccessLink[]),
      ]);
      setAccessBuckets(accessRes);
      setItems(certRes.items);
      setCounts(certRes.counts);
      const linkMap: Record<string, CourseAccessLink> = {};
      for (const lnk of linksList) {
        if (lnk?.tokenId) linkMap[lnk.tokenId] = lnk;
      }
      setAccessLinksByToken(linkMap);
      onQueueUpdated?.(
        accessRes.pending.length + certRes.counts.pending + certRes.counts.readyToApprove
      );
    } catch {
      onNotify('Unable to load course access and approval queues right now.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAllQueues();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.uid, adminBearerToken]);

  useEffect(() => {
    const onFocus = () => {
      void loadAllQueues();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.uid, adminBearerToken]);

  useEffect(() => {
    marketplaceService
      .filterCourses({ page: 1, pageSize: 120 })
      .then((res) => setCatalogCourses(res.courses || []))
      .catch(() => {});
  }, []);

  // Real-time Firestore sync so new student course access requests show up automatically
  useEffect(() => {
    if (!currentUser) return;
    const q = query(collection(db, 'course_enrollments'), limit(200));
    const unsubscribe = onSnapshot(
      q,
      () => {
        void loadAllQueues();
      },
      () => {
        // non-blocking if permissions are still establishing
      }
    );
    return () => unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.uid]);

  const filteredAccessRequests = useMemo(() => {
    const source =
      accessFilter === 'pending'
        ? accessBuckets.pending
        : accessFilter === 'approved'
        ? accessBuckets.approved
        : accessFilter === 'rejected'
        ? accessBuckets.rejected
        : accessBuckets.all;
    const q = accessSearch.trim().toLowerCase();
    if (!q) return source;
    return source.filter(
      (en) =>
        (en.studentName || '').toLowerCase().includes(q) ||
        (en.studentEmail || '').toLowerCase().includes(q) ||
        (en.mobileNumber || en.studentPhone || '').toLowerCase().includes(q) ||
        (en.courseTitle || '').toLowerCase().includes(q) ||
        (en.courseId || '').toLowerCase().includes(q) ||
        (en.registrationNumber || '').toLowerCase().includes(q)
    );
  }, [accessBuckets, accessFilter, accessSearch]);

  const handleApproveCourseAccess = async (en: CourseEnrollment) => {
    setProcessingEnrollmentId(en.id);
    try {
      const result = await lmsService.approveCourseAccessByAdmin({
        enrollmentId: en.id,
        studentId: en.studentId,
        studentName: en.studentName || 'OpenFrame Student',
        studentEmail: en.studentEmail || '',
        mobileNumber: en.mobileNumber || en.studentPhone,
        registrationNumber: en.registrationNumber,
        courseId: en.courseId,
        courseTitle: en.courseTitle || en.courseId,
        feeAmount: en.feeAmount,
        adminEmail,
        reviewNote: 'Course access verified by Admin · Single-use WhatsApp link issued',
      });
      setReadyWhatsAppLink({
        studentName: result.enrollment.studentName,
        studentEmail: result.enrollment.studentEmail,
        studentMobile: result.enrollment.mobileNumber || result.enrollment.studentPhone,
        registrationNumber: result.enrollment.registrationNumber,
        courseId: result.enrollment.courseId,
        courseTitle: result.enrollment.courseTitle,
        tokenId: result.accessLink.tokenId,
        accessUrl: result.accessUrl,
      });
      if (onLogActivity) {
        await onLogActivity(
          'Approved Course Access & Generated Link',
          'course_access_links',
          result.accessLink.tokenId,
          `Issued single-use WhatsApp link for ${en.studentName} (${en.studentEmail || en.studentId}) on "${en.courseTitle || en.courseId}"`
        );
      }
      onNotify(`Single-use course access link ready for ${en.studentName}! Send it on WhatsApp now.`);
      await loadAllQueues();
    } catch (err: any) {
      onNotify(err?.message || 'Unable to approve course access right now.');
    } finally {
      setProcessingEnrollmentId(null);
    }
  };

  const handleRegenerateAccessLink = async (en: CourseEnrollment) => {
    setProcessingEnrollmentId(en.id);
    try {
      const result = await lmsService.regenerateCourseAccessLinkByAdmin(en, adminEmail);
      setReadyWhatsAppLink({
        studentName: result.enrollment.studentName,
        studentEmail: result.enrollment.studentEmail,
        studentMobile: result.enrollment.mobileNumber || result.enrollment.studentPhone,
        registrationNumber: result.enrollment.registrationNumber,
        courseId: result.enrollment.courseId,
        courseTitle: result.enrollment.courseTitle,
        tokenId: result.accessLink.tokenId,
        accessUrl: result.accessUrl,
      });
      if (onLogActivity) {
        await onLogActivity(
          'Regenerated Single-Use Course Link',
          'course_access_links',
          result.accessLink.tokenId,
          `Regenerated WhatsApp course link for ${en.studentName} ("${en.courseTitle || en.courseId}")`
        );
      }
      onNotify(`Fresh single-use WhatsApp access link generated for ${en.studentName}. Previous link revoked.`);
      await loadAllQueues();
    } catch (err: any) {
      onNotify(err?.message || 'Unable to regenerate access link right now.');
    } finally {
      setProcessingEnrollmentId(null);
    }
  };

  const handleDeclineOrRevokeAccess = async (en: CourseEnrollment) => {
    setProcessingEnrollmentId(en.id);
    try {
      await lmsService.rejectOrRevokeCourseAccessByAdmin({
        enrollmentId: en.id,
        accessLinkToken: en.accessLinkToken,
        studentId: en.studentId,
        studentEmail: en.studentEmail,
        courseTitle: en.courseTitle || en.courseId,
        adminEmail,
        reviewNote: 'Course access & link revoked by Admin',
      });
      if (onLogActivity) {
        await onLogActivity(
          'Declined / Revoked Course Access',
          'course_enrollments',
          en.id,
          `Revoked course access and link for ${en.studentName} (${en.courseTitle || en.courseId})`
        );
      }
      onNotify(`Access and link revoked for ${en.studentName}.`);
      await loadAllQueues();
    } catch (err: any) {
      onNotify(err?.message || 'Unable to update course access status.');
    } finally {
      setProcessingEnrollmentId(null);
    }
  };

  const handleManualGrantSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = grantStudentEmail.trim().toLowerCase();
    const cleanMobile = grantMobile.replace(/\D/g, '').slice(0, 12);
    const cleanName = grantStudentName.trim();
    const cleanCourseId = grantCourseId.trim();
    if (!cleanCourseId) {
      onNotify('Please select or enter a Course ID.');
      return;
    }
    if (!cleanEmail && !cleanMobile && !cleanName) {
      onNotify('Please enter at least the student Name, Email, or WhatsApp Mobile number.');
      return;
    }
    const matchedCourse = catalogCourses.find((c) => c.id === cleanCourseId);
    const resolvedTitle = grantCourseTitle.trim() || matchedCourse?.title || cleanCourseId;

    setGrantingManual(true);
    try {
      const result = await lmsService.approveCourseAccessByAdmin({
        studentName: cleanName || (cleanEmail ? cleanEmail.split('@')[0] : 'OpenFrame Student'),
        studentEmail: cleanEmail,
        mobileNumber: cleanMobile || undefined,
        courseId: cleanCourseId,
        courseTitle: resolvedTitle,
        feeAmount: matchedCourse?.price,
        adminEmail,
        reviewNote: grantNote.trim() || 'Manually verified by Admin · WhatsApp Access Link',
      });
      setReadyWhatsAppLink({
        studentName: result.enrollment.studentName,
        studentEmail: result.enrollment.studentEmail,
        studentMobile: result.enrollment.mobileNumber || result.enrollment.studentPhone,
        registrationNumber: result.enrollment.registrationNumber,
        courseId: result.enrollment.courseId,
        courseTitle: result.enrollment.courseTitle,
        tokenId: result.accessLink.tokenId,
        accessUrl: result.accessUrl,
      });
      if (onLogActivity) {
        await onLogActivity(
          'Manually Granted Course Access & Link',
          'course_access_links',
          result.accessLink.tokenId,
          `Issued single-use WhatsApp link for "${resolvedTitle}" to ${cleanEmail || cleanMobile || cleanName}`
        );
      }
      onNotify(`Single-use course access link created for "${resolvedTitle}"! Send it on WhatsApp below.`);
      setGrantStudentName('');
      setGrantStudentEmail('');
      setGrantMobile('');
      setGrantCourseId('');
      setGrantCourseTitle('');
      setShowManualGrant(false);
      await loadAllQueues();
    } catch (err: any) {
      onNotify(err?.message || 'Unable to grant manual course access right now.');
    } finally {
      setGrantingManual(false);
    }
  };

  const filteredItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return items.filter((item) => {
      if (filter === 'pending' && item.approvalState !== 'Pending Admin Approval') return false;
      if (filter === 'ready' && item.approvalState !== 'Ready for Approval') return false;
      if (filter === 'issued' && item.approvalState !== 'Issued') return false;
      if (
        filter === 'revision_revoked' &&
        item.approvalState !== 'Revision Requested' &&
        item.approvalState !== 'Revoked'
      ) {
        return false;
      }

      if (!q) return true;
      return (
        item.studentName.toLowerCase().includes(q) ||
        item.studentEmail.toLowerCase().includes(q) ||
        item.courseTitle.toLowerCase().includes(q) ||
        item.courseId.toLowerCase().includes(q) ||
        (item.registrationNumber || '').toLowerCase().includes(q) ||
        (item.certificate?.certificateId || '').toLowerCase().includes(q)
      );
    });
  }, [items, filter, searchTerm]);

  const openReviewModal = (item: CourseApprovalQueueItem) => {
    setSelectedItem(item);
    setReviewNote(item.adminReviewNote || '');
    setCertificateType(item.certificate?.certificateType || 'Course Completion Certificate');
    setModalError('');
  };

  const handleApproveAndIssue = async () => {
    if (!selectedItem) return;
    setModalError('');
    setSubmittingAction('approve');
    try {
      let issuedCertId = selectedItem.certificate?.certificateId || '';
      if (selectedItem.certificate) {
        const updated = await lmsService.approveCertificateByAdmin(
          selectedItem.certificate.certificateId,
          adminEmail,
          { reviewNote, certificateType }
        );
        issuedCertId = updated.certificateId;
      } else if (selectedItem.progress) {
        const issued = await lmsService.approveCompletedCourseProgressDirectly({
          progress: selectedItem.progress,
          enrollment: selectedItem.enrollment,
          adminEmail,
          reviewNote,
          certificateType,
        });
        issuedCertId = issued.certificateId;
      } else {
        throw new Error('Missing student progress or certificate record for approval.');
      }

      if (onLogActivity) {
        await onLogActivity(
          'Approved Course & Issued Certificate',
          'certificates',
          issuedCertId,
          `Approved ${selectedItem.studentName} (${selectedItem.studentEmail || selectedItem.studentId}) for "${selectedItem.courseTitle}" · ${certificateType}`
        );
      }
      onNotify(`Course approved & official certificate issued (${issuedCertId}) for ${selectedItem.studentName}.`);
      setSelectedItem(null);
      await loadAllQueues();
    } catch (err: any) {
      setModalError(err?.message || 'Unable to approve course right now. Please try again.');
    } finally {
      setSubmittingAction(null);
    }
  };

  const handleRequestRevision = async () => {
    if (!selectedItem?.certificate) {
      setModalError('A student submission record is required before requesting revisions.');
      return;
    }
    if (!reviewNote.trim()) {
      setModalError('Please add a clear note explaining what the student should complete or update.');
      return;
    }
    setModalError('');
    setSubmittingAction('revision');
    try {
      await lmsService.requestCertificateRevisionByAdmin(
        selectedItem.certificate.certificateId,
        adminEmail,
        reviewNote.trim()
      );
      if (onLogActivity) {
        await onLogActivity(
          'Requested Course Certificate Revision',
          'certificates',
          selectedItem.certificate.certificateId,
          `Requested revision from ${selectedItem.studentName} for "${selectedItem.courseTitle}": ${reviewNote.trim()}`
        );
      }
      onNotify(`Revision feedback sent to ${selectedItem.studentName}.`);
      setSelectedItem(null);
      await loadAllQueues();
    } catch (err: any) {
      setModalError(err?.message || 'Unable to send revision request.');
    } finally {
      setSubmittingAction(null);
    }
  };

  const handleRevokeCertificate = async () => {
    if (!selectedItem?.certificate) return;
    if (!reviewNote.trim()) {
      setModalError('Please enter a reason for revoking this certificate.');
      return;
    }
    setModalError('');
    setSubmittingAction('revoke');
    try {
      await lmsService.revokeCertificate(
        selectedItem.certificate.certificateId,
        adminEmail,
        reviewNote.trim()
      );
      if (onLogActivity) {
        await onLogActivity(
          'Revoked Course Certificate',
          'certificates',
          selectedItem.certificate.certificateId,
          `Revoked certificate ${selectedItem.certificate.certificateId} for ${selectedItem.studentName}: ${reviewNote.trim()}`
        );
      }
      onNotify(`Certificate ${selectedItem.certificate.certificateId} has been revoked.`);
      setSelectedItem(null);
      await loadAllQueues();
    } catch (err: any) {
      setModalError(err?.message || 'Unable to revoke certificate.');
    } finally {
      setSubmittingAction(null);
    }
  };

  const renderStatusBadge = (state: CourseApprovalQueueItem['approvalState']) => {
    switch (state) {
      case 'Pending Admin Approval':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
            <Clock className="w-3 h-3" />
            Pending Admin Approval
          </span>
        );
      case 'Ready for Approval':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-blue-50 border border-blue-200 text-blue-800 text-[11px] font-bold">
            <GraduationCap className="w-3 h-3" />
            Completed · Ready to Approve
          </span>
        );
      case 'Issued':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold">
            <ShieldCheck className="w-3 h-3" />
            Approved &amp; Certified
          </span>
        );
      case 'Revision Requested':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-orange-50 border border-orange-200 text-orange-800 text-[11px] font-bold">
            <RotateCcw className="w-3 h-3" />
            Revision Requested
          </span>
        );
      case 'Revoked':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-bold">
            <XCircle className="w-3 h-3" />
            Revoked
          </span>
        );
    }
  };

  const pendingCertsTotal = counts.pending + counts.readyToApprove;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-[#123D32] text-white flex items-center justify-center shrink-0 shadow-sm">
            {panelMode === 'access_requests' ? (
              <KeyRound className="w-5 h-5" />
            ) : (
              <Award className="w-5 h-5" />
            )}
          </div>
          <div>
            <h2 className="text-lg font-heading font-bold text-slate-900">
              Course Access Requests &amp; Certification Approvals
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">
              Approve incoming student Course Access requests with 1 click to unlock their learning workspace immediately, grant manual access by email, or review completed courses for official certification.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {panelMode === 'access_requests' && (
            <button
              type="button"
              onClick={() => setShowManualGrant((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>{showManualGrant ? 'Close Manual Grant' : 'Grant Access Manually'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadAllQueues()}
            disabled={loading}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'Refreshing...' : 'Refresh All'}</span>
          </button>
        </div>
      </div>

      {/* Mode Switcher Tabs: Course Access Requests vs Certificate Approvals */}
      <div className="flex flex-wrap items-center gap-2 bg-white p-2 rounded-2xl border border-slate-200 shadow-xs">
        <button
          type="button"
          onClick={() => setPanelMode('access_requests')}
          className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            panelMode === 'access_requests'
              ? 'bg-[#123D32] text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <KeyRound className="w-4 h-4" />
          <span>Course Access Requests</span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${
              panelMode === 'access_requests'
                ? 'bg-amber-400 text-slate-950'
                : accessBuckets.pending.length > 0
                ? 'bg-amber-100 text-amber-900'
                : 'bg-slate-200 text-slate-600'
            }`}
          >
            {accessBuckets.pending.length} Pending
          </span>
        </button>

        <button
          type="button"
          onClick={() => setPanelMode('certificates')}
          className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            panelMode === 'certificates'
              ? 'bg-[#123D32] text-white shadow-sm'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <Award className="w-4 h-4" />
          <span>Certificate Approvals</span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${
              panelMode === 'certificates'
                ? 'bg-white/20 text-white'
                : pendingCertsTotal > 0
                ? 'bg-blue-100 text-blue-900'
                : 'bg-slate-200 text-slate-600'
            }`}
          >
            {pendingCertsTotal} Pending
          </span>
        </button>
      </div>

      {/* TAB 1: COURSE ACCESS REQUESTS */}
      {panelMode === 'access_requests' && (
        <div className="space-y-5">
          {/* Ready-to-Send WhatsApp Course Access Link Card */}
          {readyWhatsAppLink && (
            <div className="bg-emerald-950 text-white rounded-3xl p-5 sm:p-6 border border-emerald-700/60 shadow-lg space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center shrink-0">
                    <Link2 className="w-5 h-5 text-emerald-300" />
                  </div>
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                      Single-Use Course Access Link Ready
                    </div>
                    <h3 className="text-base font-bold text-white mt-0.5">
                      {readyWhatsAppLink.courseTitle}
                    </h3>
                    <p className="text-xs text-emerald-100/80 mt-0.5">
                      For <span className="font-semibold text-white">{readyWhatsAppLink.studentName}</span>
                      {readyWhatsAppLink.studentEmail ? ` · ${readyWhatsAppLink.studentEmail}` : ''}
                      {readyWhatsAppLink.studentMobile ? ` · ${readyWhatsAppLink.studentMobile}` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setReadyWhatsAppLink(null)}
                  className="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                  aria-label="Close access link card"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="bg-slate-950/60 border border-emerald-500/30 rounded-2xl p-3 flex flex-col sm:flex-row sm:items-center gap-2.5">
                <code className="text-[11px] font-mono text-emerald-200 break-all flex-1 select-all">
                  {readyWhatsAppLink.accessUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void copyToClipboard(readyWhatsAppLink.accessUrl, 'banner_url')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white text-slate-900 hover:bg-emerald-50 text-xs font-bold shrink-0 cursor-pointer"
                >
                  {copiedId === 'banner_url' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Copied Link</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Link</span>
                    </>
                  )}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <a
                  href={buildStudentAccessGrantWhatsAppUrl({
                    studentMobile: readyWhatsAppLink.studentMobile,
                    studentName: readyWhatsAppLink.studentName,
                    courseTitle: readyWhatsAppLink.courseTitle,
                    accessUrl: readyWhatsAppLink.accessUrl,
                    registrationNumber: readyWhatsAppLink.registrationNumber,
                    studentEmail: readyWhatsAppLink.studentEmail,
                  })}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#25D366] hover:bg-[#1ebe5d] text-slate-950 text-xs font-extrabold shadow-sm transition-colors"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>
                    {readyWhatsAppLink.studentMobile
                      ? `Send Course Link to ${readyWhatsAppLink.studentMobile} on WhatsApp`
                      : 'Send Course Link on WhatsApp'}
                  </span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>

                <button
                  type="button"
                  onClick={() =>
                    void copyToClipboard(
                      buildStudentAccessGrantWhatsAppMessage({
                        studentName: readyWhatsAppLink.studentName,
                        courseTitle: readyWhatsAppLink.courseTitle,
                        accessUrl: readyWhatsAppLink.accessUrl,
                        registrationNumber: readyWhatsAppLink.registrationNumber,
                        studentEmail: readyWhatsAppLink.studentEmail,
                      }),
                      'banner_msg'
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold cursor-pointer"
                >
                  {copiedId === 'banner_msg' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-300" />
                      <span>Message Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Full WhatsApp Message</span>
                    </>
                  )}
                </button>
              </div>

              <p className="text-[11px] text-emerald-200/80">
                Security: This single-use link activates lifetime course access on the student&apos;s Google account on first use and automatically blocks forwarding to anyone else.
              </p>
            </div>
          )}

          {/* Manual Grant Form */}
          {showManualGrant && (
            <form
              onSubmit={handleManualGrantSubmit}
              className="bg-emerald-50/70 border border-emerald-200 rounded-3xl p-5 space-y-4 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-emerald-950">
                    Generate Single-Use Course Access Link &amp; Send on WhatsApp
                  </h3>
                  <p className="text-[11px] text-emerald-800 mt-0.5">
                    After verifying a student offline or on WhatsApp, select their course below to mint a private single-use access link you can send directly to their WhatsApp.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowManualGrant(false)}
                  className="p-1.5 rounded-lg text-emerald-700 hover:bg-emerald-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Student Google Email (Locks link to email)</label>
                  <input
                    type="email"
                    value={grantStudentEmail}
                    onChange={(e) => setGrantStudentEmail(e.target.value)}
                    placeholder="student@gmail.com (optional)"
                    className="w-full px-3 py-2 bg-white border border-emerald-300 rounded-xl text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Student Full Name</label>
                  <input
                    type="text"
                    value={grantStudentName}
                    onChange={(e) => setGrantStudentName(e.target.value)}
                    placeholder="Student Name"
                    className="w-full px-3 py-2 bg-white border border-emerald-300 rounded-xl text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Student WhatsApp Mobile</label>
                  <input
                    type="tel"
                    maxLength={12}
                    value={grantMobile}
                    onChange={(e) => setGrantMobile(e.target.value.replace(/\D/g, '').slice(0, 12))}
                    placeholder="10-digit WhatsApp number"
                    className="w-full px-3 py-2 bg-white border border-emerald-300 rounded-xl text-slate-900 tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Select Course or Enter Course ID</label>
                  <input
                    type="text"
                    required
                    list="admin-grant-course-list"
                    value={grantCourseId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setGrantCourseId(val);
                      const found = catalogCourses.find((c) => c.id === val);
                      if (found) setGrantCourseTitle(found.title);
                    }}
                    placeholder="Pick from list or enter Course ID"
                    className="w-full px-3 py-2 bg-white border border-emerald-300 rounded-xl text-slate-900 font-mono"
                  />
                  <datalist id="admin-grant-course-list">
                    {catalogCourses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Course Title</label>
                  <input
                    type="text"
                    value={grantCourseTitle}
                    onChange={(e) => setGrantCourseTitle(e.target.value)}
                    placeholder="Auto-filled from course ID"
                    className="w-full px-3 py-2 bg-white border border-emerald-300 rounded-xl text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Admin Verification Note</label>
                  <input
                    type="text"
                    value={grantNote}
                    onChange={(e) => setGrantNote(e.target.value)}
                    placeholder="e.g., Fee verified on WhatsApp"
                    className="w-full px-3 py-2 bg-white border border-emerald-300 rounded-xl text-slate-900"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={grantingManual}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white font-bold text-xs cursor-pointer disabled:opacity-60"
                >
                  {grantingManual ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Link2 className="w-4 h-4" />
                  )}
                  <span>{grantingManual ? 'Generating Link...' : 'Approve & Generate WhatsApp Link'}</span>
                </button>
              </div>
            </form>
          )}

          {/* KPI Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <button
              type="button"
              onClick={() => setAccessFilter('pending')}
              className={`text-left p-5 rounded-2xl border transition-all cursor-pointer ${
                accessFilter === 'pending'
                  ? 'bg-amber-50 border-amber-300 ring-2 ring-amber-200'
                  : 'bg-white border-slate-200 hover:border-amber-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold text-amber-800">
                <span>Pending Requests</span>
                <Clock className="w-4 h-4 text-amber-600" />
              </div>
              <div className="text-2xl font-heading font-black text-slate-900 mt-2 tabular-nums">
                {accessBuckets.pending.length}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Waiting for your approval</div>
            </button>

            <button
              type="button"
              onClick={() => setAccessFilter('approved')}
              className={`text-left p-5 rounded-2xl border transition-all cursor-pointer ${
                accessFilter === 'approved'
                  ? 'bg-emerald-50 border-emerald-300 ring-2 ring-emerald-200'
                  : 'bg-white border-slate-200 hover:border-emerald-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold text-emerald-800">
                <span>Access Approved</span>
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="text-2xl font-heading font-black text-slate-900 mt-2 tabular-nums">
                {accessBuckets.approved.length}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Active unlocked courses</div>
            </button>

            <button
              type="button"
              onClick={() => setAccessFilter('rejected')}
              className={`text-left p-5 rounded-2xl border transition-all cursor-pointer ${
                accessFilter === 'rejected'
                  ? 'bg-rose-50 border-rose-300 ring-2 ring-rose-200'
                  : 'bg-white border-slate-200 hover:border-rose-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold text-rose-800">
                <span>Declined / Revoked</span>
                <XCircle className="w-4 h-4 text-rose-600" />
              </div>
              <div className="text-2xl font-heading font-black text-slate-900 mt-2 tabular-nums">
                {accessBuckets.rejected.length}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Access restricted</div>
            </button>

            <button
              type="button"
              onClick={() => setAccessFilter('all')}
              className={`text-left p-5 rounded-2xl border transition-all cursor-pointer ${
                accessFilter === 'all'
                  ? 'bg-blue-50 border-blue-300 ring-2 ring-blue-200'
                  : 'bg-white border-slate-200 hover:border-blue-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold text-blue-800">
                <span>Total Records</span>
                <BookOpen className="w-4 h-4 text-blue-600" />
              </div>
              <div className="text-2xl font-heading font-black text-slate-900 mt-2 tabular-nums">
                {accessBuckets.all.length}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">All enrollments &amp; requests</div>
            </button>
          </div>

          {/* Access Requests Table Card */}
          <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <Filter className="w-3.5 h-3.5 text-slate-400 mr-1" />
                {(
                  [
                    { id: 'pending', label: `Pending Requests (${accessBuckets.pending.length})` },
                    { id: 'approved', label: `Access Approved (${accessBuckets.approved.length})` },
                    { id: 'rejected', label: `Declined (${accessBuckets.rejected.length})` },
                    { id: 'all', label: `All (${accessBuckets.all.length})` },
                  ] as Array<{ id: AccessFilter; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setAccessFilter(tab.id)}
                    className={`px-3 py-1.5 rounded-xl font-bold transition-colors cursor-pointer ${
                      accessFilter === tab.id
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full md:w-72">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search student, email, phone, course..."
                  value={accessSearch}
                  onChange={(e) => setAccessSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              {loading ? (
                <div className="p-10 text-center text-xs text-slate-500">
                  Loading incoming student course access requests...
                </div>
              ) : filteredAccessRequests.length === 0 ? (
                <div className="p-12 text-center space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 mx-auto flex items-center justify-center">
                    <KeyRound className="w-6 h-6" />
                  </div>
                  <div className="text-sm font-bold text-slate-800">No course access requests in this filter</div>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    Whenever a student clicks "Contact Admin for Course Access" on any course, their request appears here immediately for 1-click approval.
                  </p>
                </div>
              ) : (
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-500 font-bold uppercase tracking-wider text-[10px] border-b border-slate-200">
                    <tr>
                      <th className="py-3.5 px-4">Student &amp; Contact</th>
                      <th className="py-3.5 px-4">Requested Course</th>
                      <th className="py-3.5 px-4">Student Note / KYC</th>
                      <th className="py-3.5 px-4">Status</th>
                      <th className="py-3.5 px-4 text-right">Admin Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredAccessRequests.map((en) => {
                      const isApproved = lmsService.hasVerifiedCourseAccess(en);
                      const isPending = lmsService.isPendingCourseAccessRequest(en);
                      const phoneDigits = String(en.mobileNumber || en.studentPhone || '').replace(/\D/g, '');
                      const busy = processingEnrollmentId === en.id;

                      return (
                        <tr key={en.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="py-3.5 px-4 align-top">
                            <div className="font-bold text-slate-900">{en.studentName || 'OpenFrame Student'}</div>
                            {en.studentEmail && (
                              <div className="text-[11px] text-slate-600 font-mono">{en.studentEmail}</div>
                            )}
                            {phoneDigits && (
                              <div className="flex items-center gap-2 mt-1">
                                <a
                                  href={`tel:+91${phoneDigits.slice(-10)}`}
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#123D32] hover:underline tabular-nums"
                                >
                                  <Phone className="w-3 h-3" />
                                  <span>{phoneDigits}</span>
                                </a>
                                <a
                                  href={`https://wa.me/91${phoneDigits.slice(-10)}?text=${encodeURIComponent(
                                    `Hello ${en.studentName || 'Student'}, regarding your OpenFrame course access request for "${en.courseTitle || en.courseId}".`
                                  )}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold hover:bg-emerald-100"
                                >
                                  <MessageCircle className="w-2.5 h-2.5" />
                                  <span>WhatsApp</span>
                                </a>
                              </div>
                            )}
                            {en.registrationNumber && (
                              <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                                Reg: {en.registrationNumber}
                              </div>
                            )}
                          </td>

                          <td className="py-3.5 px-4 align-top max-w-xs">
                            <div className="font-semibold text-slate-900 line-clamp-2">
                              {en.courseTitle || en.courseId}
                            </div>
                            <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                              {en.courseId}
                              {typeof en.feeAmount === 'number' && en.feeAmount > 0
                                ? ` · ₹${en.feeAmount.toLocaleString('en-IN')}`
                                : ''}
                            </div>
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              Requested:{' '}
                              {new Date(en.accessRequestedAt || en.enrolledAt || en.updatedAt || Date.now()).toLocaleString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </div>
                          </td>

                          <td className="py-3.5 px-4 align-top max-w-[220px]">
                            {en.accessRequestNote ? (
                              <div className="p-2 rounded-lg bg-amber-50/70 border border-amber-200/70 text-[11px] text-amber-950">
                                {en.accessRequestNote}
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-400">No note attached</span>
                            )}
                            {(en.state || en.address) && (
                              <div className="text-[10px] text-slate-500 mt-1 line-clamp-2">
                                {en.address || en.state}
                              </div>
                            )}
                          </td>

                          <td className="py-3.5 px-4 align-top">
                            {(() => {
                              const liveLink = en.accessLinkToken
                                ? accessLinksByToken[en.accessLinkToken]
                                : undefined;
                              const linkStatus = liveLink?.status || en.accessLinkStatus;

                              return isApproved ? (
                                <div className="space-y-1">
                                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold">
                                    <ShieldCheck className="w-3 h-3" />
                                    Access Approved
                                  </span>
                                  {linkStatus === 'redeemed' ? (
                                    <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100/80 text-emerald-900 text-[10px] font-semibold">
                                      <CheckCircle2 className="w-2.5 h-2.5" />
                                      <span>Activated by Student</span>
                                    </div>
                                  ) : linkStatus === 'active' ? (
                                    <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-blue-800 text-[10px] font-semibold">
                                      <Link2 className="w-2.5 h-2.5" />
                                      <span>Link Ready (Unused)</span>
                                    </div>
                                  ) : null}
                                  {liveLink?.redeemedByEmail && (
                                    <div className="text-[10px] text-slate-500 font-mono truncate max-w-[165px]">
                                      Locked: {liveLink.redeemedByEmail}
                                    </div>
                                  )}
                                  {en.adminApprovedBy && (
                                    <div className="text-[10px] text-emerald-700 truncate max-w-[160px]">
                                      By: {en.adminApprovedBy}
                                    </div>
                                  )}
                                </div>
                              ) : isPending ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
                                  <Clock className="w-3 h-3" />
                                  Pending Access
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-bold">
                                  <XCircle className="w-3 h-3" />
                                  {en.status || 'Revoked'}
                                </span>
                              );
                            })()}
                          </td>

                          <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                            {(() => {
                              const rowAccessUrl = en.accessLinkToken
                                ? buildCourseAccessUrl(en.courseId, en.accessLinkToken)
                                : '';
                              const liveLink = en.accessLinkToken
                                ? accessLinksByToken[en.accessLinkToken]
                                : undefined;
                              const linkStatus = liveLink?.status || en.accessLinkStatus;

                              return (
                                <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                  {!isApproved && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleApproveCourseAccess(en)}
                                      className="px-3 py-1.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white font-bold text-xs inline-flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
                                    >
                                      {busy ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <Link2 className="w-3.5 h-3.5" />
                                      )}
                                      <span>Approve &amp; Get Link</span>
                                    </button>
                                  )}

                                  {isApproved && rowAccessUrl && linkStatus !== 'revoked' && (
                                    <>
                                      <a
                                        href={buildStudentAccessGrantWhatsAppUrl({
                                          studentMobile: en.mobileNumber || en.studentPhone,
                                          studentName: en.studentName,
                                          courseTitle: en.courseTitle || en.courseId,
                                          accessUrl: rowAccessUrl,
                                          registrationNumber: en.registrationNumber,
                                          studentEmail: en.studentEmail,
                                        })}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="px-2.5 py-1.5 rounded-xl bg-[#25D366] hover:bg-[#1ebe5d] text-slate-950 font-bold text-xs inline-flex items-center gap-1"
                                        title="Send personal course access link on WhatsApp"
                                      >
                                        <MessageCircle className="w-3.5 h-3.5" />
                                        <span>Send on WhatsApp</span>
                                      </a>
                                      <button
                                        type="button"
                                        onClick={() => void copyToClipboard(rowAccessUrl, en.id)}
                                        className="px-2 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-bold text-xs inline-flex items-center gap-1 cursor-pointer"
                                        title="Copy single-use course access link"
                                      >
                                        {copiedId === en.id ? (
                                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                                        ) : (
                                          <Copy className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                    </>
                                  )}

                                  {isApproved && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleRegenerateAccessLink(en)}
                                      className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                      title="Revoke old link and generate a fresh single-use link"
                                    >
                                      <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
                                      <span>{en.accessLinkToken ? 'New Link' : 'Generate Link'}</span>
                                    </button>
                                  )}

                                  {en.status !== 'Rejected' && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleDeclineOrRevokeAccess(en)}
                                      className="px-2.5 py-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 font-bold text-xs cursor-pointer disabled:opacity-50"
                                    >
                                      {isApproved ? 'Revoke' : 'Decline'}
                                    </button>
                                  )}
                                </div>
                              );
                            })()}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: CERTIFICATE APPROVALS (EXISTING WORKFLOW) */}
      {panelMode === 'certificates' && (
        <div className="space-y-6">
          {/* KPI Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <button
              type="button"
              onClick={() => setFilter('pending')}
              className={`text-left p-5 rounded-2xl border transition-all cursor-pointer ${
                filter === 'pending'
                  ? 'bg-amber-50 border-amber-300 ring-2 ring-amber-200'
                  : 'bg-white border-slate-200 hover:border-amber-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold text-amber-800">
                <span>Pending Approval</span>
                <Clock className="w-4 h-4 text-amber-600" />
              </div>
              <div className="text-2xl font-heading font-black text-slate-900 mt-2 tabular-nums">
                {counts.pending}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Submitted by students</div>
            </button>

            <button
              type="button"
              onClick={() => setFilter('ready')}
              className={`text-left p-5 rounded-2xl border transition-all cursor-pointer ${
                filter === 'ready'
                  ? 'bg-blue-50 border-blue-300 ring-2 ring-blue-200'
                  : 'bg-white border-slate-200 hover:border-blue-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold text-blue-800">
                <span>Completed &amp; Ready</span>
                <BookOpen className="w-4 h-4 text-blue-600" />
              </div>
              <div className="text-2xl font-heading font-black text-slate-900 mt-2 tabular-nums">
                {counts.readyToApprove}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Eligible for direct approval</div>
            </button>

            <button
              type="button"
              onClick={() => setFilter('issued')}
              className={`text-left p-5 rounded-2xl border transition-all cursor-pointer ${
                filter === 'issued'
                  ? 'bg-emerald-50 border-emerald-300 ring-2 ring-emerald-200'
                  : 'bg-white border-slate-200 hover:border-emerald-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold text-emerald-800">
                <span>Approved &amp; Certified</span>
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="text-2xl font-heading font-black text-slate-900 mt-2 tabular-nums">
                {counts.approved}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Live QR certificates</div>
            </button>

            <button
              type="button"
              onClick={() => setFilter('revision_revoked')}
              className={`text-left p-5 rounded-2xl border transition-all cursor-pointer ${
                filter === 'revision_revoked'
                  ? 'bg-rose-50 border-rose-300 ring-2 ring-rose-200'
                  : 'bg-white border-slate-200 hover:border-rose-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold text-rose-800">
                <span>Revision / Revoked</span>
                <ShieldAlert className="w-4 h-4 text-rose-600" />
              </div>
              <div className="text-2xl font-heading font-black text-slate-900 mt-2 tabular-nums">
                {counts.revisionOrRevoked}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Returned or cancelled</div>
            </button>
          </div>

          {/* Filter Tabs + Search */}
          <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <Filter className="w-3.5 h-3.5 text-slate-400 mr-1" />
                {(
                  [
                    { id: 'pending', label: `Pending Approval (${counts.pending})` },
                    { id: 'ready', label: `Completed Courses (${counts.readyToApprove})` },
                    { id: 'issued', label: `Approved (${counts.approved})` },
                    { id: 'revision_revoked', label: `Revision / Revoked (${counts.revisionOrRevoked})` },
                    { id: 'all', label: `All (${counts.total})` },
                  ] as Array<{ id: ApprovalFilter; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id)}
                    className={`px-3 py-1.5 rounded-xl font-bold transition-colors cursor-pointer ${
                      filter === tab.id
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full md:w-72">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search student, email, course, serial..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
              </div>
            </div>

            {/* Queue Table */}
            <div className="overflow-x-auto">
              {loading ? (
                <div className="p-10 text-center text-xs text-slate-500">
                  Loading completed student courses and certification requests...
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="p-12 text-center space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 mx-auto flex items-center justify-center">
                    <Award className="w-6 h-6" />
                  </div>
                  <div className="text-sm font-bold text-slate-800">No records in this view</div>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    When students finish their course modules and verification quiz and submit for certification, their records will appear here for your approval.
                  </p>
                </div>
              ) : (
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-500 font-bold uppercase tracking-wider text-[10px] border-b border-slate-200">
                    <tr>
                      <th className="py-3.5 px-4">Student</th>
                      <th className="py-3.5 px-4">Course &amp; Serial</th>
                      <th className="py-3.5 px-4">Completion Metrics</th>
                      <th className="py-3.5 px-4">Approval Status</th>
                      <th className="py-3.5 px-4 text-right">Admin Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredItems.map((item) => (
                      <tr key={item.key} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-3.5 px-4 align-top">
                          <div className="font-bold text-slate-900">{item.studentName}</div>
                          {item.studentEmail && (
                            <div className="text-[11px] text-slate-500 font-mono">{item.studentEmail}</div>
                          )}
                          {item.registrationNumber && (
                            <div className="text-[10px] text-slate-400 mt-0.5">Reg: {item.registrationNumber}</div>
                          )}
                        </td>

                        <td className="py-3.5 px-4 align-top max-w-xs">
                          <div className="font-semibold text-slate-900 line-clamp-2">{item.courseTitle}</div>
                          <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                            {item.courseId}
                            {item.certificate?.certificateId ? ` · ${item.certificate.certificateId}` : ''}
                          </div>
                        </td>

                        <td className="py-3.5 px-4 align-top">
                          <div className="space-y-1.5 min-w-[175px]">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-slate-600">
                                Lessons: <strong className="text-slate-900 tabular-nums">{item.lessonsCompleted}/{item.totalLessons}</strong>
                              </span>
                              <span className="font-bold text-slate-900 tabular-nums">{item.overallProgressPercent}%</span>
                            </div>
                            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  item.overallProgressPercent >= 80 ? 'bg-emerald-500' : 'bg-blue-500'
                                }`}
                                style={{ width: `${Math.min(100, Math.max(5, item.overallProgressPercent))}%` }}
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[10px]">
                              <span
                                className={`px-1.5 py-0.5 rounded font-bold tabular-nums ${
                                  item.quizAveragePercent >= 70
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                Quiz: {Math.round(item.quizAveragePercent)}%
                              </span>
                              <span
                                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded font-semibold ${
                                  item.addressVerified
                                    ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                    : 'bg-slate-100 text-slate-500'
                                }`}
                              >
                                <MapPin className="w-2.5 h-2.5" />
                                {item.addressVerified ? 'Address Verified' : 'No Address'}
                              </span>
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 align-top">
                          <div className="space-y-1">
                            {renderStatusBadge(item.approvalState)}
                            {item.submittedAt && (
                              <div className="text-[10px] text-slate-400">
                                {item.approvalState === 'Issued' ? 'Approved' : 'Updated'}:{' '}
                                {new Date(item.reviewedAt || item.submittedAt).toLocaleDateString()}
                              </div>
                            )}
                            {item.adminApproverEmail && item.approvalState === 'Issued' && (
                              <div className="text-[10px] text-emerald-700 font-medium truncate max-w-[180px]">
                                By: {item.adminApproverEmail}
                              </div>
                            )}
                          </div>
                        </td>

                        <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openReviewModal(item)}
                              className={`px-3 py-1.5 rounded-xl font-bold text-xs transition-colors cursor-pointer ${
                                item.approvalState === 'Pending Admin Approval' ||
                                item.approvalState === 'Ready for Approval'
                                  ? 'bg-[#123D32] hover:bg-[#0D2E25] text-white shadow-xs'
                                  : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                              }`}
                            >
                              {item.approvalState === 'Pending Admin Approval' ||
                              item.approvalState === 'Ready for Approval'
                                ? 'Review & Approve'
                                : 'Inspect'}
                            </button>

                            {item.approvalState === 'Issued' && item.certificate && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void lmsService.downloadCertificatePdf(item.certificate!)}
                                  title="Download Official Certificate PDF"
                                  className="p-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => navigate(`/verify-certificate/${item.certificate!.certificateId}`)}
                                  title="Open Public QR Verification Page"
                                  className="p-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-blue-600 cursor-pointer"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Certificate Review & Approval Modal */}
      {selectedItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs overflow-y-auto"
          onClick={() => !submittingAction && setSelectedItem(null)}
        >
          <div
            className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-2xl overflow-hidden my-6"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#123D32]">
                  Admin Course Certification Review
                </div>
                <h3 className="text-base font-bold text-slate-900 mt-0.5">
                  {selectedItem.studentName} — {selectedItem.courseTitle}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => !submittingAction && setSelectedItem(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 space-y-5 text-xs max-h-[75vh] overflow-y-auto">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {renderStatusBadge(selectedItem.approvalState)}
                {selectedItem.certificate?.certificateId && (
                  <span className="font-mono text-[11px] px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-semibold">
                    Serial: {selectedItem.certificate.certificateId}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Student KYC Identity
                  </div>
                  <div className="font-bold text-slate-900">{selectedItem.studentName}</div>
                  <div className="text-slate-600 font-mono text-[11px]">
                    {selectedItem.studentEmail || 'No email recorded'}
                  </div>
                  {selectedItem.registrationNumber && (
                    <div className="text-slate-600 text-[11px]">
                      Reg ID: <span className="font-mono font-semibold">{selectedItem.registrationNumber}</span>
                    </div>
                  )}
                  {selectedItem.enrollment?.studentIdNumber && (
                    <div className="text-slate-600 text-[11px]">
                      Institution ID: <span className="font-mono font-semibold">{selectedItem.enrollment.studentIdNumber}</span>
                    </div>
                  )}
                  {selectedItem.enrollment?.state && (
                    <div className="text-slate-600 text-[11px]">
                      State: <span className="font-semibold">{selectedItem.enrollment.state}</span>
                    </div>
                  )}
                </div>

                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Academic Completion Metrics
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600">Modules / Lessons Completed</span>
                    <strong className="text-slate-900 tabular-nums">
                      {selectedItem.lessonsCompleted} / {selectedItem.totalLessons}
                    </strong>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600">Overall Course Progress</span>
                    <strong className="text-slate-900 tabular-nums">{selectedItem.overallProgressPercent}%</strong>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600">Verification Quiz Score</span>
                    <strong
                      className={`tabular-nums ${
                        selectedItem.quizAveragePercent >= 70 ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {Math.round(selectedItem.quizAveragePercent)}%
                    </strong>
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-1.5">
                <div className="flex items-center gap-1.5 font-bold text-slate-800">
                  <MapPin className="w-3.5 h-3.5 text-[#123D32]" />
                  <span>Student KYC Address &amp; Contact Record</span>
                </div>
                {selectedItem.addressSummary || selectedItem.enrollment?.address ? (
                  <p className="text-slate-700 leading-relaxed">
                    {selectedItem.addressSummary || selectedItem.enrollment?.address}
                  </p>
                ) : (
                  <p className="text-slate-500">
                    No residential KYC address recorded yet. You can still approve digital certification directly.
                  </p>
                )}
                {(selectedItem.certificate?.mobileNumber || selectedItem.enrollment?.mobileNumber) && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600 tabular-nums pt-0.5">
                    <span>
                      Mobile:{' '}
                      <a
                        href={`tel:${selectedItem.certificate?.mobileNumber || selectedItem.enrollment?.mobileNumber}`}
                        className="font-bold text-[#123D32] hover:underline"
                      >
                        {selectedItem.certificate?.mobileNumber || selectedItem.enrollment?.mobileNumber}
                      </a>
                    </span>
                    {(selectedItem.certificate?.alternativeMobileNumber ||
                      selectedItem.enrollment?.alternativeMobileNumber) && (
                      <span>
                        · Alt:{' '}
                        <strong>
                          {selectedItem.certificate?.alternativeMobileNumber ||
                            selectedItem.enrollment?.alternativeMobileNumber}
                        </strong>
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-3 pt-1">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Certificate Credential Type
                  </label>
                  <select
                    value={certificateType}
                    onChange={(e) => setCertificateType(e.target.value as CertificateType)}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32]"
                  >
                    {CERTIFICATE_TYPE_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Admin Approval Seal Note / Revision Feedback
                  </label>
                  <textarea
                    rows={3}
                    value={reviewNote}
                    onChange={(e) => setReviewNote(e.target.value)}
                    placeholder="Optional note when approving (or required feedback when requesting revision / revoking)..."
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] resize-none"
                  />
                </div>
              </div>

              {modalError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-medium">
                  {modalError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-t border-slate-100">
                <div className="flex flex-wrap items-center gap-2">
                  {selectedItem.certificate &&
                    selectedItem.approvalState !== 'Issued' &&
                    selectedItem.approvalState !== 'Revoked' && (
                      <button
                        type="button"
                        onClick={handleRequestRevision}
                        disabled={Boolean(submittingAction)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold text-xs cursor-pointer disabled:opacity-50"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>{submittingAction === 'revision' ? 'Sending...' : 'Request Revision'}</span>
                      </button>
                    )}

                  {selectedItem.certificate && selectedItem.approvalState === 'Issued' && (
                    <button
                      type="button"
                      onClick={handleRevokeCertificate}
                      disabled={Boolean(submittingAction)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-800 font-bold text-xs cursor-pointer disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>{submittingAction === 'revoke' ? 'Revoking...' : 'Revoke Certificate'}</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedItem.approvalState === 'Issued' && selectedItem.certificate ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void lmsService.downloadCertificatePdf(selectedItem.certificate!)}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download PDF</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedItem(null);
                          navigate(`/verify-certificate/${selectedItem.certificate!.certificateId}`);
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-bold text-xs cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Verify QR Page</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={handleApproveAndIssue}
                      disabled={Boolean(submittingAction)}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white font-bold text-xs shadow-sm cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        {submittingAction === 'approve'
                          ? 'Approving & Issuing Certificate...'
                          : 'Approve Course & Issue Certificate'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
