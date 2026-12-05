import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  CheckCircle2,
  ShieldCheck,
  ArrowRight,
  Lock,
  BookOpen,
  AlertCircle,
  MapPin,
  CreditCard,
  ExternalLink,
  RefreshCw,
  KeyRound,
  Loader2,
  IdCard,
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
  fetchLiveRazorpayConfig,
  launchLiveRazorpayPayment,
  createRazorpayPaymentLink,
  checkRazorpayPaymentLinkStatus,
  verifyRazorpayPaymentLive,
  isAuthenticRazorpayPaymentId,
  isRunningInEmbeddedIframe,
  type LiveRazorpayConfig,
  type HostedRazorpayPaymentLink,
} from '../../services/razorpayCheckoutService';
import { GoogleSignInButton } from './GoogleSignInButton';
import { RazorpayKeyPromptModal } from './RazorpayKeyPromptModal';
import { AdminCertificateContactCard } from './AdminCertificateContactCard';
import { standaloneMockService } from '../../services/standaloneMockService';
import { storageService } from '../../services/storageService';

interface CourseEnrollmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  course: MarketplaceCourse | null;
  onEnrolled?: (enrollment: CourseEnrollment) => void;
  skipAutoRedirect?: boolean;
}

interface VerifiedPaymentReceipt {
  orderId: string;
  paymentId: string;
  amountInr: number;
  verifiedAt: string;
}

export const CourseEnrollmentModal: React.FC<CourseEnrollmentModalProps> = ({
  isOpen,
  onClose,
  course,
  onEnrolled,
}) => {
  const { currentUser, studentProfile, lmsUser, isSuperAdmin, refreshUserProfile } = useAuth();
  const { navigate } = useRouter();

  const [checkingExisting, setCheckingExisting] = useState(false);
  const [alreadyEnrolled, setAlreadyEnrolled] = useState<CourseEnrollment | null>(null);
  const [step, setStep] = useState<'details' | 'success'>('details');

  // Razorpay live gateway state
  const [razorpayConfig, setRazorpayConfig] = useState<LiveRazorpayConfig | null>(null);
  const [loadingGateway, setLoadingGateway] = useState(false);
  const [hostedLink, setHostedLink] = useState<HostedRazorpayPaymentLink | null>(null);
  const [creatingLink, setCreatingLink] = useState(false);
  const [checkingLinkStatus, setCheckingLinkStatus] = useState(false);
  const [keySetupOpen, setKeySetupOpen] = useState(false);
  const [verifiedReceipt, setVerifiedReceipt] = useState<VerifiedPaymentReceipt | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  // Core Student Identity & Academic IDs (KYC)
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [alternativeMobileNumber, setAlternativeMobileNumber] = useState('');
  const [studentIdNumber, setStudentIdNumber] = useState('');
  const [dob, setDob] = useState('');
  const [educationLevel, setEducationLevel] = useState<EducationCategoryCode>('G');
  const [degreeOrClass, setDegreeOrClass] = useState('');
  const [institution, setInstitution] = useState('');

  // Residential Address & State (KYC)
  const [homeAddress, setHomeAddress] = useState('');
  const [flatNumber, setFlatNumber] = useState('');
  const [streetAddress, setStreetAddress] = useState('');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('Karnataka');
  const [pincode, setPincode] = useState('');

  // Guardian fields (if minor) & Consent
  const [parentName, setParentName] = useState('');
  const [parentMobile, setParentMobile] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(true);

  const [processing, setProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [completedEnrollment, setCompletedEnrollment] = useState<CourseEnrollment | null>(null);

  const activeLearnerUid = currentUser?.uid || standaloneMockService.getActiveLearner().uid;
  const embeddedIframe = useMemo(() => isRunningInEmbeddedIframe(), []);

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

  const loadRazorpayGateway = async () => {
    setLoadingGateway(true);
    try {
      const cfg = await fetchLiveRazorpayConfig();
      setRazorpayConfig(cfg);
    } finally {
      setLoadingGateway(false);
    }
  };

  // Load Razorpay config & pre-fill learner KYC profile when modal opens
  useEffect(() => {
    if (!isOpen) {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }
    setErrorMsg('');
    setStep('details');
    setCompletedEnrollment(null);
    setHostedLink(null);
    setVerifiedReceipt(null);
    void loadRazorpayGateway();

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

  // Check if learner already has an authentic, Razorpay-verified paid enrollment for this course
  useEffect(() => {
    if (!isOpen || !course) {
      setAlreadyEnrolled(null);
      return;
    }
    let mounted = true;
    setCheckingExisting(true);
    lmsService
      .getStudentEnrollments(activeLearnerUid)
      .then(async (list) => {
        if (!mounted) return;
        const match =
          list.find(
            (e) =>
              e.courseId.toLowerCase() === course.id.toLowerCase() &&
              lmsService.isVerifiedPaidEnrollment(e)
          ) || null;
        if (!match) {
          setAlreadyEnrolled(null);
          return;
        }
        // Admin Scholarships are valid without a Razorpay payment ID
        if (match.paymentStatus === 'Scholarship') {
          setAlreadyEnrolled(match);
          return;
        }
        const pid = String((match as any).razorpayPaymentId || '').trim();
        if (!isAuthenticRazorpayPaymentId(pid)) {
          lmsService.purgeInvalidLocalEnrollment(activeLearnerUid, course.id);
          setAlreadyEnrolled(null);
          return;
        }
        // Double-check payment authenticity directly against Razorpay API on server
        const liveCheck = await verifyRazorpayPaymentLive(pid);
        if (!mounted) return;
        if (liveCheck.ok && !liveCheck.authentic) {
          // Razorpay confirmed this payment ID does not exist or was never captured
          lmsService.purgeInvalidLocalEnrollment(activeLearnerUid, course.id);
          setAlreadyEnrolled(null);
          return;
        }
        setAlreadyEnrolled(match);
      })
      .catch(() => {
        if (mounted) setAlreadyEnrolled(null);
      })
      .finally(() => {
        if (mounted) setCheckingExisting(false);
      });
    return () => {
      mounted = false;
    };
  }, [isOpen, course, activeLearnerUid]);

  // Automatically poll Hosted Razorpay Payment Link status while active
  useEffect(() => {
    if (!isOpen || !hostedLink || step === 'success') {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }
    pollTimerRef.current = window.setInterval(async () => {
      try {
        const status = await checkRazorpayPaymentLinkStatus(hostedLink.paymentLinkId);
        if (status.paid && status.paymentId) {
          if (pollTimerRef.current) {
            window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          await finalizeVerifiedPaidEnrollment({
            orderId: status.orderId || hostedLink.paymentLinkId,
            paymentId: status.paymentId,
            amountInr: status.amountPaidInr || hostedLink.amountInr || pricing.finalPriceInr,
            verifiedAt: status.verifiedAt || new Date().toISOString(),
          });
        }
      } catch {
        // transient poll error; user can also click Verify button manually
      }
    }, 5000);

    return () => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, hostedLink, step]);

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

  const validateBeforeRazorpay = (): string | null => {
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
      return 'Please confirm the Razorpay checkout and DPDP Act 2023 learner policy checkbox.';
    }
    if (!razorpayConfig?.configured) {
      return (
        razorpayConfig?.note ||
        'Razorpay payment gateway is not configured yet. Ask the Super Admin to insert Razorpay API keys.'
      );
    }
    return null;
  };

  const finalizeVerifiedPaidEnrollment = async (receipt: VerifiedPaymentReceipt) => {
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

      const { enrollment } = await lmsService.enrollStudentInCourse(
        course,
        {
          uid: learner.uid,
          fullName: resolvedName,
          email: resolvedEmail,
          registrationNumber: regNo,
          studentIdNumber: studentIdNumber.trim() || undefined,
          dob: dob || undefined,
          city: city.trim(),
          district: city.trim(),
          institution: institution.trim() || undefined,
          educationLevel,
          degreeOrClass: degreeOrClass.trim() || undefined,
          parentName: parentName.trim() || undefined,
          parentMobile: parentMobile.replace(/\D/g, '').slice(0, 10) || undefined,
          consentAccepted: true,
          addressDetails: {
            homeAddress: homeAddress.trim(),
            flatNumber: flatNumber.trim() || undefined,
            streetAddress: streetAddress.trim(),
            pincode: cleanPin,
            mobileNumber: cleanMobile,
            alternativeMobileNumber: cleanAltMobile || undefined,
            state: stateName.trim(),
          },
        },
        'Paid',
        receipt.amountInr,
        {
          razorpayOrderId: receipt.orderId,
          razorpayPaymentId: receipt.paymentId,
          paymentGateway: 'Razorpay',
          verifiedAt: receipt.verifiedAt,
        }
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

      setVerifiedReceipt(receipt);
      setCompletedEnrollment(enrollment);
      setHostedLink(null);
      setStep('success');
      if (onEnrolled) {
        onEnrolled(enrollment);
      }
    } catch (err: any) {
      setErrorMsg(
        err?.message ||
          `Payment ${receipt.paymentId} succeeded, but saving enrollment encountered an issue. Please contact support with your Payment ID.`
      );
    } finally {
      setProcessing(false);
    }
  };

  const handlePayWithRazorpayCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const validationError = validateBeforeRazorpay();
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setProcessing(true);
    try {
      const cleanMobile = mobileNumber.replace(/\D/g, '').slice(0, 10);
      const verified = await launchLiveRazorpayPayment({
        amountInr: pricing.finalPriceInr,
        courseId: course.id,
        courseTitle: course.title,
        userId: activeLearnerUid,
        purpose: `Course Enrollment: ${course.title}`,
        description: `OpenFrame Education — ${course.title}`,
        customerName: fullName.trim(),
        customerEmail: email.trim(),
        customerPhone: cleanMobile,
        notes: {
          courseId: course.id,
          courseTitle: course.title.slice(0, 120),
          studentName: fullName.trim().slice(0, 100),
          studentEmail: email.trim().slice(0, 100),
          state: stateName.trim().slice(0, 60),
          pincode: pincode.replace(/\D/g, '').slice(0, 6),
        },
      });

      await finalizeVerifiedPaidEnrollment({
        orderId: verified.orderId,
        paymentId: verified.paymentId,
        amountInr: pricing.finalPriceInr,
        verifiedAt: verified.verifiedAt,
      });
    } catch (err: any) {
      if (err?.code === 'PAYMENT_CANCELLED') {
        setErrorMsg(
          'Razorpay checkout window was closed before completing payment. You can retry or use the Official Razorpay Hosted Payment Page option below.'
        );
      } else {
        setErrorMsg(
          err?.message ||
            'Unable to complete Razorpay checkout. Try the Official Razorpay Hosted Payment Page option below.'
        );
      }
      setProcessing(false);
    }
  };

  const handleCreateHostedPaymentLink = async () => {
    setErrorMsg('');
    const validationError = validateBeforeRazorpay();
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setCreatingLink(true);
    try {
      const cleanMobile = mobileNumber.replace(/\D/g, '').slice(0, 10);
      const link = await createRazorpayPaymentLink({
        amountInr: pricing.finalPriceInr,
        courseId: course.id,
        courseTitle: course.title,
        userId: activeLearnerUid,
        purpose: `Course Enrollment: ${course.title}`,
        description: `OpenFrame Education — ${course.title}`,
        customerName: fullName.trim(),
        customerEmail: email.trim(),
        customerPhone: cleanMobile,
        notes: {
          courseId: course.id,
          courseTitle: course.title.slice(0, 120),
          studentName: fullName.trim().slice(0, 100),
          studentEmail: email.trim().slice(0, 100),
          state: stateName.trim().slice(0, 60),
        },
      });
      setHostedLink(link);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to generate Razorpay Hosted Payment Link right now.');
    } finally {
      setCreatingLink(false);
    }
  };

  const handleManualVerifyHostedLink = async () => {
    if (!hostedLink) return;
    setErrorMsg('');
    setCheckingLinkStatus(true);
    try {
      const status = await checkRazorpayPaymentLinkStatus(hostedLink.paymentLinkId);
      if (status.paid && status.paymentId) {
        await finalizeVerifiedPaidEnrollment({
          orderId: status.orderId || hostedLink.paymentLinkId,
          paymentId: status.paymentId,
          amountInr: status.amountPaidInr || hostedLink.amountInr || pricing.finalPriceInr,
          verifiedAt: status.verifiedAt || new Date().toISOString(),
        });
      } else {
        setErrorMsg(
          `Payment status is currently "${status.status}". Complete payment on the Razorpay page and click Verify Payment Status again.`
        );
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to verify Razorpay payment link status.');
    } finally {
      setCheckingLinkStatus(false);
    }
  };

  const openCourseWorkspace = () => {
    onClose();
    navigate(`/learn/${encodeURIComponent(course.id)}?autoplay=1`);
  };

  const activeEnrollment = completedEnrollment || alreadyEnrolled;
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
              <span>90% OpenFrame Grant · Verified Razorpay Checkout</span>
            </div>
            <h2 className="text-lg sm:text-xl font-bold leading-snug mt-1 text-white truncate">
              {course.title}
            </h2>
            <p className="text-xs text-emerald-100/90 mt-1">
              Complete secure Razorpay checkout ({formatInr(pricing.finalPriceInr)}) to unlock instant course access. Student KYC details below are optional.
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
                step === 'success' || alreadyEnrolled
                  ? 'bg-emerald-600 text-white'
                  : 'bg-[#123D32] text-white'
              }`}
            >
              {step === 'success' || alreadyEnrolled ? '✓' : '1'}
            </span>
            <span>Step 1: Student KYC &amp; Razorpay Checkout ({formatInr(pricing.finalPriceInr)})</span>
          </div>
          <div className="h-px flex-1 mx-3 bg-slate-300" />
          <div
            className={`flex items-center gap-2 font-bold ${
              step === 'success' || alreadyEnrolled ? 'text-[#123D32]' : 'text-slate-400'
            }`}
          >
            <span
              className={`w-5 h-5 rounded-full inline-flex items-center justify-center text-[11px] ${
                step === 'success' || alreadyEnrolled
                  ? 'bg-[#123D32] text-white'
                  : 'bg-slate-200 text-slate-500'
              }`}
            >
              2
            </span>
            <span>Step 2: Verified Access &amp; Certification</span>
          </div>
        </div>

        <div className="p-6 max-h-[76vh] overflow-y-auto space-y-5">
          {checkingExisting ? (
            <div className="py-12 text-center space-y-2">
              <Loader2 className="w-7 h-7 animate-spin text-[#123D32] mx-auto" />
              <div className="text-xs font-semibold text-slate-600">
                Checking your verified Razorpay enrollment status...
              </div>
            </div>
          ) : alreadyEnrolled && step !== 'success' ? (
            <div className="space-y-5">
              <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-2">
                <div className="flex items-center gap-2 text-emerald-900 font-bold text-sm">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                  <span>Verified Paid Enrollment Active</span>
                </div>
                <p className="text-xs text-emerald-800 leading-relaxed">
                  Student Registration ID:{' '}
                  <strong className="font-mono">{alreadyEnrolled.registrationNumber}</strong>
                  {(alreadyEnrolled as any).razorpayPaymentId && (
                    <>
                      {' '}
                      · Payment ID:{' '}
                      <strong className="font-mono">{(alreadyEnrolled as any).razorpayPaymentId}</strong>
                    </>
                  )}
                </p>
                <div className="pt-2 flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={openCourseWorkspace}
                    className="px-5 py-2.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                  >
                    <BookOpen className="w-4 h-4" />
                    <span>Open Course Learning Workspace</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <AdminCertificateContactCard
                compact
                context={{
                  studentName: alreadyEnrolled.studentName,
                  studentEmail: alreadyEnrolled.studentEmail,
                  registrationNumber: alreadyEnrolled.registrationNumber,
                  studentIdNumber: alreadyEnrolled.studentIdNumber,
                  mobileNumber: alreadyEnrolled.mobileNumber || alreadyEnrolled.studentPhone,
                  address: formattedAddress,
                  state: alreadyEnrolled.state,
                  pincode: alreadyEnrolled.pincode,
                  courseTitle: course.title,
                  courseId: course.id,
                }}
              />
            </div>
          ) : step === 'success' && completedEnrollment ? (
            <div className="space-y-5">
              <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-base font-bold text-emerald-950">
                      Razorpay Payment Verified &amp; Course Unlocked!
                    </h3>
                    <p className="text-xs text-emerald-800 leading-relaxed">
                      Your Razorpay transaction and Student KYC details have been verified on the server and saved to your account.
                    </p>
                  </div>
                </div>

                {/* Payment Receipt + KYC Summary */}
                <div className="bg-white rounded-xl border border-emerald-200/80 p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Razorpay Payment ID
                    </span>
                    <span className="font-mono font-bold text-emerald-800">
                      {verifiedReceipt?.paymentId || (completedEnrollment as any).razorpayPaymentId}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Amount Paid
                    </span>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {formatInr(verifiedReceipt?.amountInr || completedEnrollment.feeAmount)} (Paid)
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Student Registration ID
                    </span>
                    <span className="font-mono font-bold text-[#123D32]">
                      {completedEnrollment.registrationNumber}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Student Name &amp; Mobile
                    </span>
                    <span className="font-semibold text-slate-900">
                      {completedEnrollment.studentName} · {completedEnrollment.mobileNumber}
                    </span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Verified KYC Address &amp; State
                    </span>
                    <span className="text-slate-700">{formattedAddress}</span>
                  </div>
                </div>

                <div className="pt-1 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={openCourseWorkspace}
                    className="px-5 py-3 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white text-xs font-bold inline-flex items-center gap-2 shadow-sm cursor-pointer"
                  >
                    <BookOpen className="w-4 h-4" />
                    <span>Start Learning Now</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      navigate('/student/dashboard');
                    }}
                    className="px-4 py-3 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-semibold cursor-pointer"
                  >
                    Go to Student Dashboard
                  </button>
                </div>
              </div>

              <AdminCertificateContactCard
                compact
                context={{
                  studentName: completedEnrollment.studentName,
                  studentEmail: completedEnrollment.studentEmail,
                  registrationNumber: completedEnrollment.registrationNumber,
                  studentIdNumber: completedEnrollment.studentIdNumber,
                  mobileNumber: completedEnrollment.mobileNumber,
                  address: formattedAddress,
                  state: completedEnrollment.state,
                  pincode: completedEnrollment.pincode,
                  courseTitle: course.title,
                  courseId: course.id,
                }}
              />
            </div>
          ) : (
            <form onSubmit={handlePayWithRazorpayCheckout} className="space-y-5 text-xs">
              {/* Fee Breakdown & Live Razorpay Gateway Status */}
              <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-50/90 to-blue-50/70 border border-emerald-200/80 space-y-2.5">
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

                  {/* Live Gateway Readiness Badge */}
                  <div className="flex items-center gap-2">
                    {loadingGateway ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-semibold text-slate-600">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>Checking Razorpay...</span>
                      </span>
                    ) : razorpayConfig?.authFailed ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-100 border border-rose-300 text-[11px] font-bold text-rose-900">
                        <AlertCircle className="w-3.5 h-3.5 text-rose-700" />
                        <span>Razorpay Auth Failed (401)</span>
                      </span>
                    ) : razorpayConfig?.configured && razorpayConfig?.authVerified ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-100 border border-emerald-300 text-[11px] font-bold text-emerald-900">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                        <span>
                          Razorpay {(razorpayConfig.mode || 'live').toUpperCase()} Verified
                        </span>
                      </span>
                    ) : razorpayConfig?.configured ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-100 border border-emerald-300 text-[11px] font-bold text-emerald-900">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                        <span>Razorpay Ready</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-100 border border-amber-300 text-[11px] font-bold text-amber-900">
                        <AlertCircle className="w-3.5 h-3.5 text-amber-700" />
                        <span>Keys Needed</span>
                      </span>
                    )}

                    {isSuperAdmin && (
                      <button
                        type="button"
                        onClick={() => setKeySetupOpen(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold cursor-pointer"
                      >
                        <KeyRound className="w-3 h-3 text-emerald-300" />
                        <span>
                          {razorpayConfig?.authFailed
                            ? 'Fix Razorpay Keys'
                            : razorpayConfig?.configured
                            ? 'Update Keys'
                            : 'Insert Razorpay Keys'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
                {/* Active Razorpay Public Key Readout */}
                {!loadingGateway && razorpayConfig && (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/90 border border-emerald-200/80 text-[11px]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <KeyRound className="w-3.5 h-3.5 text-[#123D32] shrink-0" />
                      <span className="font-semibold text-slate-600">Razorpay Payment Key:</span>
                      <span className="font-mono font-bold text-slate-900 truncate">
                        {razorpayConfig.keyId || 'Not configured'}
                      </span>
                    </div>
                    {razorpayConfig.keyId && (
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                          razorpayConfig.authFailed
                            ? 'bg-rose-100 text-rose-800'
                            : razorpayConfig.mode === 'test'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-emerald-100 text-emerald-800'
                        }`}
                      >
                        {(razorpayConfig.mode || 'live').toUpperCase()}
                      </span>
                    )}
                  </div>
                )}

                {razorpayConfig?.authFailed || (!loadingGateway && razorpayConfig && !razorpayConfig.configured) ? (
                  <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-900 space-y-2.5">
                    <div className="font-bold">
                      {razorpayConfig?.authFailed
                        ? 'Saved Razorpay API credentials were rejected by Razorpay (401 Unauthorized)'
                        : 'Razorpay Payment Gateway Keys Required'}
                    </div>
                    <p className="leading-relaxed">
                      {razorpayConfig?.authFailed ? (
                        <>
                          The configured Key ID{' '}
                          {razorpayConfig.keyId ? (
                            <span className="font-mono font-bold bg-rose-100 px-1.5 py-0.5 rounded">
                              {razorpayConfig.keyId}
                            </span>
                          ) : razorpayConfig.keyIdPrefix ? (
                            `(${razorpayConfig.keyIdPrefix}…)`
                          ) : null}{' '}
                          and its Key Secret do not match or were regenerated in Razorpay Dashboard.
                        </>
                      ) : (
                        razorpayConfig?.note ||
                        'Configure a valid Razorpay Key ID and Key Secret to enable live course checkout.'
                      )}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {isSuperAdmin ? (
                        <button
                          type="button"
                          onClick={() => setKeySetupOpen(true)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5 text-emerald-300" />
                          <span>
                            {razorpayConfig?.authFailed
                              ? 'Fix Razorpay Keys Now'
                              : 'Insert Razorpay Keys'}
                          </span>
                        </button>
                      ) : (
                        <>
                          <GoogleSignInButton
                            role="admin"
                            variant="compact"
                            label="Super Admin Sign In to Fix Keys"
                            onSuccess={() => setKeySetupOpen(true)}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              navigate('/admin/razorpay');
                            }}
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white hover:bg-rose-100/60 border border-rose-300 text-rose-900 text-[11px] font-bold cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>Open Admin Razorpay Setup</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    Pay securely via UPI, Debit/Credit Card, NetBanking, or Wallets powered by Razorpay. Unlocks all lessons, quizzes, practical projects, and Admin certification review immediately after real server-side Razorpay verification.
                  </p>
                )}
              </div>

              {/* Optional Sign-In Sync Banner */}
              {!currentUser && (
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="font-bold text-slate-900">
                      Sign in with Google (Recommended for Receipt &amp; Progress Sync)
                    </div>
                    <p className="text-[11px] text-slate-600">
                      Sign in so your Razorpay receipt, completed lessons, quiz scores, and certificate sync securely across devices.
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
                    Optional — you can proceed directly to Razorpay
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Full Name</label>
                    <input
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Full legal name for receipt & certificate"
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
                    <label className="block font-bold text-slate-700 mb-1">Mobile Number (10 Digits)</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      value={mobileNumber}
                      onChange={(e) => setMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="10-digit primary mobile"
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
                    <label className="block font-bold text-slate-700 mb-1">Student / College ID</label>
                    <input
                      type="text"
                      value={studentIdNumber}
                      onChange={(e) => setStudentIdNumber(e.target.value)}
                      placeholder="USN / Roll No. / Institution ID"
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
                </div>
              </div>

              {/* Section 2: Residential Address & State (Optional) */}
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
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">School / College / Company</label>
                    <input
                      type="text"
                      value={institution}
                      onChange={(e) => setInstitution(e.target.value)}
                      placeholder="Institution name"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Education Level</label>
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
                          {cat.code} · {cat.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Class / Degree / Track</label>
                    <input
                      type="text"
                      list="rzp-degree-options"
                      value={degreeOrClass}
                      onChange={(e) => setDegreeOrClass(e.target.value)}
                      placeholder="e.g., B.Tech, Class 12, BCA"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                    <datalist id="rzp-degree-options">
                      {programmeOptions.slice(0, 40).map((prog) => (
                        <option key={prog} value={prog} />
                      ))}
                    </datalist>
                  </div>
                </div>
              </div>

              {isMinor && (
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 space-y-2.5">
                  <div className="font-bold text-amber-900">
                    Parent / Guardian Details (Optional)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      value={parentName}
                      onChange={(e) => setParentName(e.target.value)}
                      placeholder="Guardian full name"
                      className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-slate-900"
                    />
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      value={parentMobile}
                      onChange={(e) => setParentMobile(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="Guardian 10-digit mobile"
                      className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-slate-900 tabular-nums"
                    />
                  </div>
                </div>
              )}

              {/* Consent Checkbox */}
              <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentAccepted}
                  onChange={(e) => setConsentAccepted(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#123D32]"
                />
                <span className="text-[11px] text-slate-700 leading-relaxed">
                  I agree to complete secure Razorpay checkout ({formatInr(pricing.finalPriceInr)}) for instant course access and Student KYC certification tracking under the DPDP Act 2023.
                </span>
              </label>

              {/* Active Hosted Razorpay Payment Link Card (Iframe / Mobile Safe) */}
              {hostedLink && (
                <div className="p-4 rounded-2xl bg-blue-50 border border-blue-200 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-blue-950">
                        Official Razorpay Payment Page Ready ({formatInr(hostedLink.amountInr)})
                      </div>
                      <p className="text-[11px] text-blue-800 mt-0.5">
                        Click below to open the official Razorpay payment page in a new tab. Once you complete payment, this window will automatically verify and unlock your course.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={hostedLink.shortUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-xs"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open Official Razorpay Payment Page</span>
                    </a>
                    <button
                      type="button"
                      onClick={handleManualVerifyHostedLink}
                      disabled={checkingLinkStatus || processing}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white hover:bg-blue-100 border border-blue-300 text-blue-900 font-bold text-xs cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${checkingLinkStatus ? 'animate-spin' : ''}`} />
                      <span>{checkingLinkStatus ? 'Verifying...' : 'I Paid — Verify Payment Status'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Razorpay Checkout Action Buttons */}
              <div className="space-y-2.5 pt-1">
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                  <button
                    type="submit"
                    disabled={processing || creatingLink || !razorpayConfig?.configured}
                    className="flex-1 px-5 py-3.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white font-bold text-xs inline-flex items-center justify-center gap-2 shadow-md transition-all cursor-pointer disabled:opacity-50"
                  >
                    {processing ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Processing Razorpay Checkout...</span>
                      </>
                    ) : (
                      <>
                        <CreditCard className="w-4 h-4 text-emerald-300" />
                        <span>Pay {formatInr(pricing.finalPriceInr)} via Razorpay &amp; Unlock</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleCreateHostedPaymentLink}
                    disabled={processing || creatingLink || !razorpayConfig?.configured}
                    className="px-4 py-3.5 rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-900 font-bold text-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {creatingLink ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Creating Link...</span>
                      </>
                    ) : (
                      <>
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{embeddedIframe ? 'Pay via Razorpay Page (Recommended)' : 'Razorpay Payment Link'}</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-[#123D32]" />
                  <span>256-bit Encrypted · Server-Side HMAC-SHA256 Verified Razorpay Checkout</span>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>

      {isSuperAdmin && (
        <RazorpayKeyPromptModal
          isOpen={keySetupOpen}
          onClose={() => setKeySetupOpen(false)}
          onSaved={() => {
            setKeySetupOpen(false);
            void loadRazorpayGateway();
          }}
        />
      )}
    </div>
  );
};
