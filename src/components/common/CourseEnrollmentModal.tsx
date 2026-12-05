import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  CheckCircle2,
  ShieldCheck,
  ArrowRight,
  BookOpen,
  AlertCircle,
  MapPin,
  RefreshCw,
  Loader2,
  IdCard,
  MessageCircle,
  Phone,
  Clock,
  Send,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useRouter } from '../../router/RouterContext';
import {
  MarketplaceCourse,
  EducationCategoryCode,
  CourseEnrollment,
} from '../../types';
import {
  EDUCATION_CLASSIFICATION_CATEGORIES,
  getAllProgrammesForCategory,
} from '../../data/educationClassificationData';
import { lmsService } from '../../services/lmsService';
import { cacheYouTubeCourse } from '../../services/marketplaceService';
import {
  ALL_INDIAN_STATES_AND_UTS,
  compute90PercentCoursePricing,
  formatInr,
} from '../../utils/pricingEngine';
import {
  verifyRazorpayPaymentLive,
  isAuthenticRazorpayPaymentId,
} from '../../services/razorpayCheckoutService';
import {
  ADMIN_CONTACT_TEL_HREF,
  ADMIN_CONTACT_PHONE_DISPLAY,
  buildAdminAccessWhatsAppUrl,
} from '../../utils/adminContact';
import { GoogleSignInButton } from './GoogleSignInButton';
import { AdminCertificateContactCard } from './AdminCertificateContactCard';
import { standaloneMockService } from '../../services/standaloneMockService';
import { storageService } from '../../services/storageService';

interface CourseEnrollmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  course: MarketplaceCourse | null;
  onEnrolled?: (enrollment: CourseEnrollment) => void;
  onAccessRequested?: (enrollment: CourseEnrollment) => void;
  skipAutoRedirect?: boolean;
}

export const CourseEnrollmentModal: React.FC<CourseEnrollmentModalProps> = ({
  isOpen,
  onClose,
  course,
  onEnrolled,
  onAccessRequested,
}) => {
  const { currentUser, studentProfile, lmsUser, refreshUserProfile } = useAuth();
  const { navigate } = useRouter();

  const [checkingExisting, setCheckingExisting] = useState(false);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [alreadyEnrolled, setAlreadyEnrolled] = useState<CourseEnrollment | null>(null);
  const [pendingRequest, setPendingRequest] = useState<CourseEnrollment | null>(null);
  const [step, setStep] = useState<'details' | 'requested' | 'approved'>('details');

  // Core Student Identity & Academic IDs (Optional KYC)
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [alternativeMobileNumber, setAlternativeMobileNumber] = useState('');
  const [studentIdNumber, setStudentIdNumber] = useState('');
  const [dob, setDob] = useState('');
  const [educationLevel, setEducationLevel] = useState<EducationCategoryCode>('G');
  const [degreeOrClass, setDegreeOrClass] = useState('');
  const [institution, setInstitution] = useState('');

  // Residential Address & State (Optional KYC)
  const [homeAddress, setHomeAddress] = useState('');
  const [flatNumber, setFlatNumber] = useState('');
  const [streetAddress, setStreetAddress] = useState('');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('Karnataka');
  const [pincode, setPincode] = useState('');

  // Guardian fields (if minor), Note for Admin & Consent
  const [parentName, setParentName] = useState('');
  const [parentMobile, setParentMobile] = useState('');
  const [accessNote, setAccessNote] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(true);

  const [processing, setProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusNotice, setStatusNotice] = useState('');

  const activeLearnerUid = currentUser?.uid || standaloneMockService.getActiveLearner().uid;

  const pricing = useMemo(() => {
    if (!course) {
      return compute90PercentCoursePricing({ rawPrice: 499 });
    }
    return compute90PercentCoursePricing({
      id: course.id,
      title: course.title,
      category: course.category,
      categoryGroup: course.categoryGroup,
      level: course.level,
      educationLevels: course.educationLevels,
      rawPrice: course.price,
      pricingTier: course.pricingTier,
      estimatedHours: course.estimatedHours,
      board: course.board,
    });
  }, [course]);

  // Pre-fill learner KYC profile when modal opens
  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setStatusNotice('');
    setStep('details');
    setAccessNote('');

    const localProfile = standaloneMockService.getUserData(activeLearnerUid);
    setFullName(
      studentProfile?.fullName ||
        lmsUser?.displayName ||
        currentUser?.displayName ||
        localProfile?.fullName ||
        ''
    );
    setEmail(
      studentProfile?.email ||
        lmsUser?.email ||
        currentUser?.email ||
        localProfile?.email ||
        ''
    );
    setDob(studentProfile?.dob || '');
    setEducationLevel(studentProfile?.educationLevel || 'G');
    setDegreeOrClass(studentProfile?.degreeOrClass || '');
    setInstitution(studentProfile?.institution || '');
    setStudentIdNumber(studentProfile?.studentIdNumber || '');
    setCity(studentProfile?.city || '');
    setHomeAddress(studentProfile?.homeAddress || '');
    setFlatNumber(studentProfile?.flatNumber || studentProfile?.houseNumber || '');
    setStreetAddress(studentProfile?.streetAddress || '');
    setPincode(studentProfile?.pincode || '');
    setMobileNumber(studentProfile?.mobileNumber || localProfile?.phone || '');
    setAlternativeMobileNumber(studentProfile?.alternativeMobileNumber || '');
    setStateName(studentProfile?.state || 'Karnataka');
    setParentName(studentProfile?.parentName || '');
    setParentMobile(studentProfile?.parentMobile || '');
  }, [isOpen, currentUser, studentProfile, lmsUser, activeLearnerUid]);

  const checkEnrollmentStatus = async (isManualRefresh = false) => {
    if (!course) return;
    if (isManualRefresh) {
      setRefreshingStatus(true);
      setStatusNotice('');
      setErrorMsg('');
    } else {
      setCheckingExisting(true);
    }

    try {
      const lookupEmail = (email || currentUser?.email || studentProfile?.email || '').trim() || undefined;
      const list = await lmsService.getStudentEnrollments(activeLearnerUid, lookupEmail);

      const approvedMatch =
        list.find(
          (e) =>
            e.courseId.toLowerCase() === course.id.toLowerCase() &&
            lmsService.hasVerifiedCourseAccess(e)
        ) || null;

      if (approvedMatch) {
        if (
          approvedMatch.paymentStatus === 'Paid' &&
          !lmsService.isAdminApprovedCourseAccess(approvedMatch)
        ) {
          const pid = String((approvedMatch as any).razorpayPaymentId || '').trim();
          if (!isAuthenticRazorpayPaymentId(pid)) {
            lmsService.purgeInvalidLocalEnrollment(activeLearnerUid, course.id);
          } else {
            const liveCheck = await verifyRazorpayPaymentLive(pid);
            if (liveCheck.ok && !liveCheck.authentic) {
              lmsService.purgeInvalidLocalEnrollment(activeLearnerUid, course.id);
            } else {
              setAlreadyEnrolled(approvedMatch);
              setPendingRequest(null);
              setStep('approved');
              if (isManualRefresh && onEnrolled) {
                onEnrolled(approvedMatch);
              }
              return;
            }
          }
        } else {
          setAlreadyEnrolled(approvedMatch);
          setPendingRequest(null);
          setStep('approved');
          if (isManualRefresh && onEnrolled) {
            onEnrolled(approvedMatch);
          }
          return;
        }
      }

      const pendingMatch =
        list.find(
          (e) =>
            e.courseId.toLowerCase() === course.id.toLowerCase() &&
            lmsService.isPendingCourseAccessRequest(e)
        ) || null;

      setAlreadyEnrolled(null);
      if (pendingMatch) {
        setPendingRequest(pendingMatch);
        setStep('requested');
        if (isManualRefresh) {
          setStatusNotice(
            'Your request is still pending Admin approval. Contact Admin via WhatsApp or Call below for immediate activation, then check again.'
          );
        }
      } else {
        setPendingRequest(null);
        if (isManualRefresh) {
          setStatusNotice('No approved enrollment found yet. Submit a Course Access Request below to notify Admin.');
        }
      }
    } catch {
      if (isManualRefresh) {
        setErrorMsg('Could not refresh approval status right now. Please try again.');
      }
    } finally {
      setCheckingExisting(false);
      setRefreshingStatus(false);
    }
  };

  // Check if learner already has Admin-approved access or a pending access request
  useEffect(() => {
    if (!isOpen || !course) {
      setAlreadyEnrolled(null);
      setPendingRequest(null);
      return;
    }
    void checkEnrollmentStatus(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, course?.id, activeLearnerUid, currentUser?.email]);

  const computedAge = useMemo(() => {
    if (!dob) return undefined;
    const birth = new Date(dob);
    if (Number.isNaN(birth.getTime())) return undefined;
    const today = new Date();
    let a = today.getFullYear() - birth.getFullYear();
    const m = today.getMonth() - birth.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) a--;
    return a >= 0 && a < 120 ? a : undefined;
  }, [dob]);

  const isMinor = computedAge !== undefined && computedAge < 18;

  const programmeOptions = useMemo(
    () => getAllProgrammesForCategory(educationLevel),
    [educationLevel]
  );

  if (!isOpen || !course) return null;

  const validateOptionalFields = (): string | null => {
    const cleanEmail = email.trim();
    const cleanMobile = mobileNumber.replace(/\D/g, '');
    const cleanAltMobile = alternativeMobileNumber.replace(/\D/g, '');
    const cleanPin = pincode.replace(/\D/g, '');
    const cleanParentMobile = parentMobile.replace(/\D/g, '');

    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return 'Please enter a valid email address (or leave it blank).';
    }
    if (cleanMobile.length > 0 && cleanMobile.length !== 10) {
      return 'Mobile number must be 10 digits (or leave it blank).';
    }
    if (cleanAltMobile.length > 0 && cleanAltMobile.length !== 10) {
      return 'Alternative mobile number must be 10 digits (or leave it blank).';
    }
    if (cleanPin.length > 0 && cleanPin.length !== 6) {
      return 'Pin Code must be 6 digits (or leave it blank).';
    }
    if (isMinor && cleanParentMobile.length > 0 && cleanParentMobile.length !== 10) {
      return 'Guardian mobile number must be 10 digits (or leave it blank).';
    }
    if (!consentAccepted) {
      return 'Please confirm the DPDP Act 2023 learner consent checkbox.';
    }
    return null;
  };

  const handleRequestCourseAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusNotice('');

    const validationError = validateOptionalFields();
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setProcessing(true);
    try {
      const resolvedName =
        fullName.trim() || currentUser?.displayName || studentProfile?.fullName || 'OpenFrame Learner';
      const resolvedEmail = email.trim() || currentUser?.email || studentProfile?.email || '';
      const cleanMobile = mobileNumber.replace(/\D/g, '').slice(0, 10);
      const cleanAltMobile = alternativeMobileNumber.replace(/\D/g, '').slice(0, 10);
      const cleanPin = pincode.replace(/\D/g, '').slice(0, 6);

      const learner = currentUser
        ? {
            uid: currentUser.uid,
            fullName: resolvedName,
            email: resolvedEmail,
          }
        : standaloneMockService.saveUserData(activeLearnerUid, {
            fullName: resolvedName,
            email: resolvedEmail,
            phone: cleanMobile,
          });

      const regNo =
        studentProfile?.registrationNumber ||
        `OF-STU-${learner.uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase() || Math.floor(100000 + Math.random() * 900000)}`;

      try {
        cacheYouTubeCourse(course);
      } catch {
        // non-blocking
      }

      const { enrollment, alreadyApproved } = await lmsService.submitCourseAccessRequest(
        course,
        {
          uid: learner.uid,
          fullName: resolvedName,
          email: resolvedEmail,
          registrationNumber: regNo,
          studentIdNumber: studentIdNumber.trim() || undefined,
          dob: dob || undefined,
          city: city.trim() || undefined,
          district: city.trim() || undefined,
          institution: institution.trim() || undefined,
          educationLevel,
          degreeOrClass: degreeOrClass.trim() || undefined,
          parentName: parentName.trim() || undefined,
          parentMobile: parentMobile.replace(/\D/g, '').slice(0, 10) || undefined,
          consentAccepted: true,
          addressDetails: {
            homeAddress: homeAddress.trim() || undefined,
            flatNumber: flatNumber.trim() || undefined,
            streetAddress: streetAddress.trim() || undefined,
            pincode: cleanPin || undefined,
            mobileNumber: cleanMobile || undefined,
            alternativeMobileNumber: cleanAltMobile || undefined,
            state: stateName.trim() || undefined,
          },
        },
        accessNote.trim() || undefined
      );

      storageService.saveStudentRegistration({
        fullName: resolvedName,
        mobileNumber: cleanMobile,
        alternativeMobileNumber: cleanAltMobile || undefined,
        emailAddress: resolvedEmail,
        dob: dob || '',
        country: 'India',
        state: stateName.trim(),
        district: city.trim(),
        city: city.trim(),
        homeAddress: homeAddress.trim(),
        houseNumber: flatNumber.trim() || undefined,
        streetAddress: streetAddress.trim(),
        pincode: cleanPin,
        studentIdNumber: studentIdNumber.trim() || undefined,
        registrationNumber: enrollment.registrationNumber || regNo,
        schoolCollegeName: institution.trim() || 'OpenFrame Academy Learner',
        currentClassQualification: degreeOrClass.trim() || educationLevel || 'Learner',
        interestedCourse: course.title,
        parentName: parentName.trim() || undefined,
        parentMobile: parentMobile.replace(/\D/g, '').slice(0, 10) || undefined,
        isMinor,
        guardianConsentAccepted: isMinor ? true : undefined,
        preferredLearningMode: 'Hybrid / Practical Labs',
        consentAccepted: true,
      });

      if (currentUser) {
        await refreshUserProfile().catch(() => {});
      }

      if (alreadyApproved) {
        setAlreadyEnrolled(enrollment);
        setPendingRequest(null);
        setStep('approved');
        if (onEnrolled) onEnrolled(enrollment);
      } else {
        setPendingRequest(enrollment);
        setStep('requested');
        if (onAccessRequested) onAccessRequested(enrollment);
      }
    } catch (err: any) {
      setErrorMsg(
        err?.message ||
          'Unable to send your course access request right now. Please contact Admin directly via WhatsApp or Call.'
      );
    } finally {
      setProcessing(false);
    }
  };

  const openCourseWorkspace = () => {
    onClose();
    navigate(`/learn/${encodeURIComponent(course.id)}?autoplay=1`);
  };

  const activeEnrollment = alreadyEnrolled || pendingRequest;
  const formattedAddress = [
    flatNumber || activeEnrollment?.flatNumber,
    homeAddress || activeEnrollment?.homeAddress,
    streetAddress || activeEnrollment?.streetAddress,
    city || activeEnrollment?.city,
    stateName || activeEnrollment?.state,
    pincode || activeEnrollment?.pincode,
  ]
    .map((part) => (part || '').trim())
    .filter(Boolean)
    .join(', ');

  const contactContext = {
    studentName: fullName.trim() || activeEnrollment?.studentName || currentUser?.displayName || undefined,
    studentEmail: email.trim() || activeEnrollment?.studentEmail || currentUser?.email || undefined,
    registrationNumber: activeEnrollment?.registrationNumber || studentProfile?.registrationNumber || undefined,
    studentIdNumber: studentIdNumber.trim() || activeEnrollment?.studentIdNumber || undefined,
    mobileNumber: mobileNumber.trim() || activeEnrollment?.mobileNumber || activeEnrollment?.studentPhone || undefined,
    address: formattedAddress || undefined,
    state: stateName.trim() || activeEnrollment?.state || undefined,
    pincode: pincode.trim() || activeEnrollment?.pincode || undefined,
    courseTitle: course.title,
    courseId: course.id,
    feeAmountInr: pricing.finalPriceInr,
    note: accessNote.trim() || activeEnrollment?.accessRequestNote || undefined,
  };

  const directWhatsAppUrl = buildAdminAccessWhatsAppUrl(contactContext);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto">
      <div
        className="relative w-full max-w-2xl bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden my-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-6 py-5 bg-[#123D32] text-white flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-200">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>90% OpenFrame Grant · Contact Admin for Course Access</span>
            </div>
            <h2 className="text-lg sm:text-xl font-bold leading-snug mt-1 text-white truncate">
              {course.title}
            </h2>
            <p className="text-xs text-emerald-100/90 mt-1">
              Submit your course access request ({formatInr(pricing.finalPriceInr)}) to notify Admin directly. Once Admin approves, your full course workspace unlocks immediately.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer shrink-0"
            aria-label="Close enrollment modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Step Indicator */}
        <div className="px-6 py-3 bg-[#FAF7F2] border-b border-slate-200 flex items-center justify-between text-xs">
          <div className="flex items-center gap-2 font-bold text-[#123D32]">
            <span
              className={`w-5 h-5 rounded-full inline-flex items-center justify-center text-[11px] ${
                step === 'approved' || step === 'requested'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-[#123D32] text-white'
              }`}
            >
              {step === 'approved' || step === 'requested' ? '✓' : '1'}
            </span>
            <span>Step 1: Request &amp; Contact Admin</span>
          </div>
          <div className="h-px flex-1 mx-3 bg-slate-300" />
          <div
            className={`flex items-center gap-2 font-bold ${
              step === 'approved' ? 'text-[#123D32]' : step === 'requested' ? 'text-amber-700' : 'text-slate-400'
            }`}
          >
            <span
              className={`w-5 h-5 rounded-full inline-flex items-center justify-center text-[11px] ${
                step === 'approved'
                  ? 'bg-emerald-600 text-white'
                  : step === 'requested'
                  ? 'bg-amber-500 text-white'
                  : 'bg-slate-200 text-slate-500'
              }`}
            >
              {step === 'approved' ? '✓' : '2'}
            </span>
            <span>Step 2: Admin Unlocks Course</span>
          </div>
        </div>

        <div className="p-6 max-h-[76vh] overflow-y-auto space-y-5">
          {checkingExisting ? (
            <div className="py-12 text-center space-y-2">
              <Loader2 className="w-7 h-7 animate-spin text-[#123D32] mx-auto" />
              <div className="text-xs font-semibold text-slate-600">
                Checking your course access &amp; Admin approval status...
              </div>
            </div>
          ) : step === 'approved' && alreadyEnrolled ? (
            <div className="space-y-5">
              <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-3">
                <div className="flex items-center gap-2 text-emerald-900 font-bold text-sm">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                  <span>Course Access Approved &amp; Active</span>
                </div>
                <p className="text-xs text-emerald-800 leading-relaxed">
                  Student Registration ID:{' '}
                  <strong className="font-mono">{alreadyEnrolled.registrationNumber}</strong>
                  {alreadyEnrolled.adminApprovedBy ? (
                    <>
                      {' '}
                      · Approved by Admin: <strong>{alreadyEnrolled.adminApprovedBy}</strong>
                    </>
                  ) : (alreadyEnrolled as any).razorpayPaymentId ? (
                    <>
                      {' '}
                      · Payment ID:{' '}
                      <strong className="font-mono">{(alreadyEnrolled as any).razorpayPaymentId}</strong>
                    </>
                  ) : null}
                </p>
                <div className="pt-1 flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={openCourseWorkspace}
                    className="px-5 py-2.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer shadow-sm"
                  >
                    <BookOpen className="w-4 h-4" />
                    <span>Open Course Learning Workspace</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      navigate('/student/dashboard');
                    }}
                    className="px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-semibold cursor-pointer"
                  >
                    Go to Student Dashboard
                  </button>
                </div>
              </div>

              <AdminCertificateContactCard
                mode="certificate"
                compact
                context={contactContext}
              />
            </div>
          ) : step === 'requested' && pendingRequest ? (
            <div className="space-y-5">
              <div className="p-5 rounded-2xl bg-amber-50 border border-amber-200 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-600 text-white flex items-center justify-center shrink-0">
                    <Clock className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-base font-bold text-amber-950">
                      Course Access Request Sent to Admin!
                    </h3>
                    <p className="text-xs text-amber-900 leading-relaxed">
                      Admin has been notified of your request for <strong>{course.title}</strong>. Message or call Admin directly below to complete verification and unlock your course immediately.
                    </p>
                  </div>
                </div>

                {/* Request Summary */}
                <div className="bg-white rounded-xl border border-amber-200/80 p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Student Registration ID
                    </span>
                    <span className="font-mono font-bold text-[#123D32]">
                      {pendingRequest.registrationNumber}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Subsidized Course Fee
                    </span>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {formatInr(pendingRequest.feeAmount || pricing.finalPriceInr)} (90% Grant)
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Student Name &amp; Email
                    </span>
                    <span className="font-semibold text-slate-900 break-all">
                      {pendingRequest.studentName}
                      {pendingRequest.studentEmail ? ` · ${pendingRequest.studentEmail}` : ''}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Status
                    </span>
                    <span className="inline-flex items-center gap-1 font-bold text-amber-800">
                      <Clock className="w-3 h-3" />
                      <span>Pending Admin Approval</span>
                    </span>
                  </div>
                </div>

                {statusNotice && (
                  <div className="p-3 rounded-xl bg-white border border-amber-200 text-xs text-amber-900 font-medium">
                    {statusNotice}
                  </div>
                )}

                {errorMsg && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium">
                    {errorMsg}
                  </div>
                )}

                <div className="pt-1 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => checkEnrollmentStatus(true)}
                    disabled={refreshingStatus}
                    className="px-4 py-2.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    {refreshingStatus ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>Check Approval Status</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep('details')}
                    className="px-3.5 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    Update Details / Note
                  </button>
                </div>
              </div>

              <AdminCertificateContactCard
                mode="course_access"
                compact
                context={contactContext}
              />
            </div>
          ) : (
            <form onSubmit={handleRequestCourseAccess} className="space-y-5 text-xs">
              {/* Fee & Direct Admin Access Card */}
              <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-50/90 to-amber-50/60 border border-emerald-200/80 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#123D32]">
                      {pricing.bandLabel} · 90% Off Market Fee
                    </div>
                    <div className="flex items-baseline gap-2 mt-0.5 tabular-nums">
                      <span className="text-2xl font-extrabold text-slate-900">
                        {formatInr(pricing.finalPriceInr)}
                      </span>
                      <span className="text-xs text-slate-400 line-through">
                        {formatInr(pricing.marketBenchmarkPriceInr)}
                      </span>
                      <span className="text-[11px] font-bold text-emerald-700">
                        Save {formatInr(pricing.savingsInr)}
                      </span>
                    </div>
                  </div>

                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-100 border border-emerald-300 text-[11px] font-bold text-emerald-900">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Direct Admin Access Approval</span>
                  </span>
                </div>

                <p className="text-[11px] text-slate-700 leading-relaxed">
                  Click <strong>Request Course Access &amp; Notify Admin</strong> below to send an instant notification to the OpenFrame Admin Desk. You can also message or call Admin directly on WhatsApp ({ADMIN_CONTACT_PHONE_DISPLAY}) for fast course activation.
                </p>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <a
                    href={directWhatsAppUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition-colors"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>WhatsApp Admin</span>
                  </a>
                  <a
                    href={ADMIN_CONTACT_TEL_HREF}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-[11px] font-bold transition-colors"
                  >
                    <Phone className="w-3.5 h-3.5 text-[#123D32]" />
                    <span>Call {ADMIN_CONTACT_PHONE_DISPLAY}</span>
                  </a>
                </div>
              </div>

              {/* Optional Google Sign-In Banner */}
              {!currentUser && (
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="font-bold text-slate-900">
                      Sign in with Google (Recommended for Instant Auto-Unlock)
                    </div>
                    <p className="text-[11px] text-slate-600">
                      Sign in with Google so once Admin clicks Approve, this course unlocks automatically on your account across all devices.
                    </p>
                  </div>
                  <div className="shrink-0">
                    <GoogleSignInButton variant="compact" label="Sign in with Google" />
                  </div>
                </div>
              )}

              {errorMsg && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-medium flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {/* Section 1: Student Identity & Academic IDs (Optional) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200 pb-1.5">
                  <div className="flex items-center gap-2">
                    <IdCard className="w-3.5 h-3.5 text-[#123D32]" />
                    <span>1. Student KYC Identity &amp; Contact</span>
                  </div>
                  <span className="text-[10px] font-semibold normal-case text-slate-400">
                    Optional — helps Admin identify &amp; unlock your account faster
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Full Name</label>
                    <input
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Full name for course access & certificate"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Email Address</label>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="student@example.com"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Mobile / WhatsApp Number</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      value={mobileNumber}
                      onChange={(e) => setMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="10-digit mobile number"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Alternative Mobile</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      value={alternativeMobileNumber}
                      onChange={(e) =>
                        setAlternativeMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10))
                      }
                      placeholder="10-digit alternate / guardian mobile"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Student / Roll ID</label>
                    <input
                      type="text"
                      value={studentIdNumber}
                      onChange={(e) => setStudentIdNumber(e.target.value)}
                      placeholder="USN / Roll No. / College ID"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Date of Birth</label>
                    <input
                      type="date"
                      value={dob}
                      onChange={(e) => setDob(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Education Track</label>
                    <select
                      value={educationLevel}
                      onChange={(e) => {
                        setEducationLevel(e.target.value as EducationCategoryCode);
                        setDegreeOrClass('');
                      }}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    >
                      {EDUCATION_CLASSIFICATION_CATEGORIES.map((cat) => (
                        <option key={cat.code} value={cat.code}>
                          {cat.shortTitle}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Programme / Class</label>
                    <input
                      type="text"
                      list="course-enroll-programmes"
                      value={degreeOrClass}
                      onChange={(e) => setDegreeOrClass(e.target.value)}
                      placeholder="e.g., B.Tech CSE, Class 12, MCA"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                    <datalist id="course-enroll-programmes">
                      {programmeOptions.slice(0, 60).map((opt) => (
                        <option key={opt} value={opt} />
                      ))}
                    </datalist>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-bold text-slate-700 mb-1">School / College / Organization</label>
                    <input
                      type="text"
                      value={institution}
                      onChange={(e) => setInstitution(e.target.value)}
                      placeholder="Institution name"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* Section 2: Address & State (Optional) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200 pb-1.5">
                  <div className="flex items-center gap-2">
                    <MapPin className="w-3.5 h-3.5 text-[#123D32]" />
                    <span>2. Residential Address &amp; State</span>
                  </div>
                  <span className="text-[10px] font-semibold normal-case text-slate-400">
                    Optional
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Home / Building Address</label>
                    <input
                      type="text"
                      value={homeAddress}
                      onChange={(e) => setHomeAddress(e.target.value)}
                      placeholder="House / Building Name"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Flat / Door Number</label>
                    <input
                      type="text"
                      value={flatNumber}
                      onChange={(e) => setFlatNumber(e.target.value)}
                      placeholder="e.g., Flat 204 / Door No. 12"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-bold text-slate-700 mb-1">Street / Area / Landmark</label>
                    <input
                      type="text"
                      value={streetAddress}
                      onChange={(e) => setStreetAddress(e.target.value)}
                      placeholder="Street / Main Road / Landmark"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">City / Town</label>
                    <input
                      type="text"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      placeholder="e.g., Bengaluru"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">State / Union Territory</label>
                    <select
                      value={stateName}
                      onChange={(e) => setStateName(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    >
                      <option value="">Select Indian State / UT</option>
                      {ALL_INDIAN_STATES_AND_UTS.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Pin Code (6 Digits)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={pincode}
                      onChange={(e) => setPincode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="e.g., 560001"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                </div>
              </div>

              {isMinor && (
                <div className="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-200 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-amber-950 mb-1">Parent / Guardian Name</label>
                    <input
                      type="text"
                      value={parentName}
                      onChange={(e) => setParentName(e.target.value)}
                      placeholder="Parent or guardian name"
                      className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-amber-950 mb-1">Guardian Mobile</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      value={parentMobile}
                      onChange={(e) => setParentMobile(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="10-digit guardian mobile"
                      className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-slate-900 tabular-nums"
                    />
                  </div>
                </div>
              )}

              {/* Optional Note / Payment Reference for Admin */}
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Message / UPI Reference for Admin (Optional)
                </label>
                <textarea
                  rows={2}
                  value={accessNote}
                  onChange={(e) => setAccessNote(e.target.value)}
                  placeholder="Share any message, preferred callback time, or UPI/transfer reference for Admin..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white resize-none"
                />
              </div>

              {/* DPDP Consent */}
              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentAccepted}
                  onChange={(e) => setConsentAccepted(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#123D32] focus:ring-[#123D32]"
                />
                <span className="text-[11px] text-slate-600 leading-relaxed">
                  I agree to share this course access request with OpenFrame Admin (DPDP Act 2023 compliant) so Admin can verify and unlock my course workspace and certificate eligibility.
                </span>
              </label>

              {/* Submit + Direct WhatsApp CTA */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
                <button
                  type="submit"
                  disabled={processing}
                  className="flex-1 py-3.5 px-5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white font-bold text-xs inline-flex items-center justify-center gap-2 shadow-md transition-all cursor-pointer disabled:opacity-60"
                >
                  {processing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Sending Request to Admin...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4 text-emerald-300" />
                      <span>Request Course Access &amp; Notify Admin</span>
                    </>
                  )}
                </button>
                <a
                  href={directWhatsAppUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="py-3.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>WhatsApp Admin</span>
                </a>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
