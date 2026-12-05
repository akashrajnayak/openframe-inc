import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  GraduationCap,
  Phone,
  Mail,
  User,
  MapPin,
  Calendar,
  CheckCircle2,
  ShieldCheck,
  ArrowRight,
  AlertCircle,
  IdCard,
  BookOpen,
  Loader2,
  CreditCard,
  ExternalLink,
  RefreshCw,
  KeyRound,
  Lock,
} from 'lucide-react';
import { useRouter } from '../../router/RouterContext';
import { useAuth } from '../../context/AuthContext';
import { submitStudentRegistration } from '../../services/firebase';
import { lmsService } from '../../services/lmsService';
import { marketplaceService, cacheYouTubeCourse } from '../../services/marketplaceService';
import { standaloneMockService } from '../../services/standaloneMockService';
import { storageService } from '../../services/storageService';
import { SUPPORTED_MULTILINGUAL_SEARCH_LANGUAGES } from '../../utils/searchIntelligence';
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
  isRunningInEmbeddedIframe,
  type LiveRazorpayConfig,
  type HostedRazorpayPaymentLink,
} from '../../services/razorpayCheckoutService';
import { GoogleSignInButton } from './GoogleSignInButton';
import { RazorpayKeyPromptModal } from './RazorpayKeyPromptModal';
import { AdminCertificateContactCard } from './AdminCertificateContactCard';

interface StudentRegistrationModalProps {
  isOpen: boolean;
  onClose: () => void;
  courseTitle?: string;
  courseId?: string;
  videoId?: string;
  courseCategory?: string;
}

export const StudentRegistrationModal: React.FC<StudentRegistrationModalProps> = ({
  isOpen,
  onClose,
  courseTitle = 'General IT & Technology Programme',
  courseId = '',
  videoId = '',
  courseCategory = 'Information Technology',
}) => {
  const { navigate } = useRouter();
  const { currentUser, studentProfile, isSuperAdmin } = useAuth();

  // Razorpay state
  const [razorpayConfig, setRazorpayConfig] = useState<LiveRazorpayConfig | null>(null);
  const [loadingGateway, setLoadingGateway] = useState(false);
  const [hostedLink, setHostedLink] = useState<HostedRazorpayPaymentLink | null>(null);
  const [creatingLink, setCreatingLink] = useState(false);
  const [checkingLinkStatus, setCheckingLinkStatus] = useState(false);
  const [keySetupOpen, setKeySetupOpen] = useState(false);
  const [verifiedPaymentId, setVerifiedPaymentId] = useState('');
  const pollTimerRef = useRef<number | null>(null);
  const embeddedIframe = useMemo(() => isRunningInEmbeddedIframe(), []);

  // Student KYC Form fields
  const [fullName, setFullName] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [alternativeMobileNumber, setAlternativeMobileNumber] = useState('');
  const [emailAddress, setEmailAddress] = useState('');
  const [studentIdNumber, setStudentIdNumber] = useState('');
  const [dob, setDob] = useState('');
  const [state, setState] = useState('Karnataka');
  const [district, setDistrict] = useState('');
  const [city, setCity] = useState('');
  const [homeAddress, setHomeAddress] = useState('');
  const [houseNumber, setHouseNumber] = useState('');
  const [streetAddress, setStreetAddress] = useState('');
  const [pincode, setPincode] = useState('');
  const [preferredLanguage, setPreferredLanguage] = useState('English');
  const [parentName, setParentName] = useState('');
  const [parentMobile, setParentMobile] = useState('');
  const [guardianConsentAccepted, setGuardianConsentAccepted] = useState(false);
  const [currentQualification, setCurrentQualification] = useState('College / Engineering Student');
  const [schoolCollegeName, setSchoolCollegeName] = useState('');
  const [preferredLearningMode, setPreferredLearningMode] = useState<
    'Online Live Classes' | 'Recorded Lessons' | 'Hybrid / Practical Labs'
  >('Hybrid / Practical Labs');
  const [consentAccepted, setConsentAccepted] = useState(true);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [resolvedRegId, setResolvedRegId] = useState('');
  const [unlockedCourseId, setUnlockedCourseId] = useState('');

  const pricing = useMemo(
    () =>
      compute90PercentCoursePricing({
        id: courseId || undefined,
        title: courseTitle,
        category: courseCategory,
      }),
    [courseId, courseTitle, courseCategory]
  );

  const loadRazorpayGateway = async () => {
    setLoadingGateway(true);
    try {
      const cfg = await fetchLiveRazorpayConfig();
      setRazorpayConfig(cfg);
    } finally {
      setLoadingGateway(false);
    }
  };

  useEffect(() => {
    if (!isOpen) {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }
    setErrorMsg('');
    setIsSubmitted(false);
    setHostedLink(null);
    setVerifiedPaymentId('');
    void loadRazorpayGateway();

    const activeUid = currentUser?.uid || standaloneMockService.getActiveLearner().uid;
    const localProfile = standaloneMockService.getUserData(activeUid);
    setFullName(studentProfile?.fullName || currentUser?.displayName || localProfile?.fullName || '');
    setEmailAddress(studentProfile?.email || currentUser?.email || localProfile?.email || '');
    setMobileNumber(studentProfile?.mobileNumber || localProfile?.phone || '');
    setAlternativeMobileNumber(studentProfile?.alternativeMobileNumber || '');
    setStudentIdNumber(studentProfile?.studentIdNumber || '');
    setDob(studentProfile?.dob || '');
    setState(studentProfile?.state || 'Karnataka');
    setDistrict(studentProfile?.district || '');
    setCity(studentProfile?.city || '');
    setHomeAddress(studentProfile?.homeAddress || '');
    setHouseNumber(studentProfile?.flatNumber || studentProfile?.houseNumber || '');
    setStreetAddress(studentProfile?.streetAddress || '');
    setPincode(studentProfile?.pincode || '');
    setSchoolCollegeName(studentProfile?.institution || '');
  }, [isOpen, currentUser, studentProfile]);

  useEffect(() => {
    if (!isOpen || !hostedLink || isSubmitted) {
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
          await finalizePaidRegistration({
            orderId: status.orderId || hostedLink.paymentLinkId,
            paymentId: status.paymentId,
            amountInr: status.amountPaidInr || hostedLink.amountInr || pricing.finalPriceInr,
            verifiedAt: status.verifiedAt || new Date().toISOString(),
          });
        }
      } catch {
        // transient poll error
      }
    }, 5000);
    return () => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, hostedLink, isSubmitted]);

  const computeAge = (dateStr: string): number | null => {
    if (!dateStr) return null;
    const birth = new Date(dateStr);
    if (Number.isNaN(birth.getTime())) return null;
    const today = new Date();
    let age = today.getFullYear() - birth.getFullYear();
    const m = today.getMonth() - birth.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
    return age >= 0 && age < 120 ? age : null;
  };

  const age = computeAge(dob);
  const isMinor = age !== null && age < 18;

  if (!isOpen) return null;

  const validateForm = (): string | null => {
    const cleanEmail = emailAddress.trim();
    const cleanMobile = mobileNumber.replace(/\D/g, '');
    const cleanAltMobile = alternativeMobileNumber.replace(/\D/g, '');
    const cleanPin = pincode.replace(/\D/g, '');
    const cleanParentMobile = parentMobile.replace(/\D/g, '');

    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return 'Please enter a valid email address (or leave it blank).';
    }
    if (cleanMobile.length > 0 && cleanMobile.length !== 10) {
      return 'Primary mobile number must be 10 digits (or leave it blank).';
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
      return 'Please accept the Razorpay checkout and DPDP Act 2023 consent checkbox.';
    }
    if (!razorpayConfig?.configured) {
      return (
        razorpayConfig?.note ||
        'Razorpay payment gateway is not configured yet. Ask the Super Admin to insert Razorpay API keys.'
      );
    }
    return null;
  };

  const finalizePaidRegistration = async (receipt: {
    orderId: string;
    paymentId: string;
    amountInr: number;
    verifiedAt: string;
  }) => {
    setIsSubmitting(true);
    try {
      const cleanName =
        fullName.trim() || currentUser?.displayName || studentProfile?.fullName || 'OpenFrame Learner';
      const cleanEmail = emailAddress.trim() || currentUser?.email || studentProfile?.email || '';
      const cleanMobile = mobileNumber.replace(/\D/g, '').slice(0, 10);
      const cleanAltMobile = alternativeMobileNumber.replace(/\D/g, '').slice(0, 10);
      const cleanPin = pincode.replace(/\D/g, '').slice(0, 6);

      const learnerUid = currentUser?.uid || standaloneMockService.getActiveLearner().uid;
      const regNo =
        studentProfile?.registrationNumber ||
        `OF-STU-${learnerUid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase() || Math.floor(100000 + Math.random() * 900000)}`;

      const registrationPayload = {
        fullName: cleanName,
        mobileNumber: cleanMobile,
        alternativeMobileNumber: cleanAltMobile || undefined,
        whatsappNumber: cleanMobile,
        emailAddress: cleanEmail,
        dob: dob || '',
        country: 'India',
        state: state.trim(),
        district: (district || city).trim(),
        city: city.trim(),
        homeAddress: homeAddress.trim(),
        houseNumber: houseNumber.trim() || undefined,
        streetAddress: streetAddress.trim(),
        pincode: cleanPin,
        studentIdNumber: studentIdNumber.trim() || undefined,
        registrationNumber: regNo,
        schoolCollegeName: schoolCollegeName.trim() || 'OpenFrame Academy Learner',
        currentClassQualification: currentQualification || 'Learner',
        interestedCourse: courseTitle,
        preferredLanguage,
        parentName: parentName.trim() || undefined,
        parentMobile: parentMobile.replace(/\D/g, '').slice(0, 10) || undefined,
        isMinor,
        guardianConsentAccepted: isMinor ? guardianConsentAccepted : undefined,
        preferredLearningMode,
        consentAccepted: true,
      };

      storageService.saveStudentRegistration(registrationPayload);
      await submitStudentRegistration({
        ...registrationPayload,
        registeredAt: new Date().toISOString(),
        status: 'Enrolled',
      }).catch(() => {});

      let targetCourse = courseId ? await marketplaceService.getCourseById(courseId).catch(() => null) : null;
      if (!targetCourse) {
        const safeId =
          courseId ||
          (videoId ? `yt-${videoId}` : `rzp-${courseTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`);
        targetCourse = {
          id: safeId,
          title: courseTitle,
          category: courseCategory,
          categories: [courseCategory],
          categoryGroup: 'Technology',
          subcategory: courseCategory,
          level: 'Beginner',
          duration: 'Self-Paced',
          estimatedHours: 6,
          pricingTier: pricing.pricingTier,
          price: receipt.amountInr,
          marketBenchmarkPrice: pricing.marketBenchmarkPriceInr,
          discountPercent: pricing.discountPercent,
          isFree: false,
          status: 'Published',
          courseType: videoId ? 'youtube_video' : 'structured_course',
          contentType: 'Full course',
          instructorName: 'OpenFrame Education Faculty',
          youtubeVideoId: videoId || undefined,
          youtubeUrl: videoId ? `https://www.youtube.com/watch?v=${videoId}` : undefined,
          language: preferredLanguage,
          rating: 4.8,
          enrolledCount: 1,
          certificateEligibility: true,
          thumbnailUrl: videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '',
          imageUrl: videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '',
          shortDesc: `Razorpay verified course: ${courseTitle}`,
          description: `Structured learning workspace for ${courseTitle}.`,
          learningObjectives: ['Complete guided modules', 'Pass verification quiz', 'Earn official certificate'],
          targetAudience: 'Students and self-paced learners',
          skillsAcquired: [courseCategory],
          practicalProjects: [`Applied Project: ${courseTitle}`],
          assessmentMethod: 'Modules + Verification Quiz + Admin Certification Review',
          certificateNote: 'Eligible for OpenFrame QR-verified certificate upon completion.',
          updatedAt: new Date().toISOString(),
          modules: [
            {
              moduleNumber: 1,
              title: courseTitle,
              duration: '2 Hours',
              lessons: ['Core Lecture & Concepts', 'Applied Practice', 'Verification Assessment'],
              videoIds: videoId ? [videoId] : [],
            },
          ],
        } as any;
        try {
          cacheYouTubeCourse(targetCourse as any);
        } catch {
          // non-blocking
        }
      }

      if (targetCourse) {
        const { enrollment } = await lmsService.enrollStudentInCourse(
          targetCourse,
          {
            uid: learnerUid,
            fullName: cleanName,
            email: cleanEmail,
            registrationNumber: regNo,
            studentIdNumber: studentIdNumber.trim() || undefined,
            dob: dob || undefined,
            city: city.trim(),
            district: (district || city).trim(),
            institution: schoolCollegeName.trim() || undefined,
            degreeOrClass: currentQualification,
            parentName: parentName.trim() || undefined,
            parentMobile: parentMobile.replace(/\D/g, '').slice(0, 10) || undefined,
            consentAccepted: true,
            addressDetails: {
              homeAddress: homeAddress.trim(),
              flatNumber: houseNumber.trim() || undefined,
              streetAddress: streetAddress.trim(),
              pincode: cleanPin,
              mobileNumber: cleanMobile,
              alternativeMobileNumber: cleanAltMobile || undefined,
              state: state.trim(),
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
        setResolvedRegId(enrollment.registrationNumber || regNo);
        setUnlockedCourseId(targetCourse.id);
      } else {
        setResolvedRegId(regNo);
      }

      setVerifiedPaymentId(receipt.paymentId);
      setHostedLink(null);
      setIsSubmitted(true);
    } catch (err: any) {
      setErrorMsg(
        err?.message ||
          `Payment ${receipt.paymentId} succeeded, but finalizing registration failed. Contact Admin with your Payment ID.`
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePayAndRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const validationError = validateForm();
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setIsSubmitting(true);
    try {
      const learnerUid = currentUser?.uid || standaloneMockService.getActiveLearner().uid;
      const cleanMobile = mobileNumber.replace(/\D/g, '').slice(0, 10);
      const verified = await launchLiveRazorpayPayment({
        amountInr: pricing.finalPriceInr,
        courseId: courseId || undefined,
        courseTitle,
        userId: learnerUid,
        purpose: `Course Registration: ${courseTitle}`,
        description: `OpenFrame Education — ${courseTitle}`,
        customerName: fullName.trim(),
        customerEmail: emailAddress.trim(),
        customerPhone: cleanMobile,
        notes: {
          courseTitle: courseTitle.slice(0, 120),
          studentName: fullName.trim().slice(0, 100),
          state: state.trim().slice(0, 60),
        },
      });

      await finalizePaidRegistration({
        orderId: verified.orderId,
        paymentId: verified.paymentId,
        amountInr: pricing.finalPriceInr,
        verifiedAt: verified.verifiedAt,
      });
    } catch (err: any) {
      if (err?.code === 'PAYMENT_CANCELLED') {
        setErrorMsg(
          'Razorpay checkout was closed before payment completed. Retry or use the Official Razorpay Payment Page button below.'
        );
      } else {
        setErrorMsg(
          err?.message ||
            'Unable to open Razorpay Checkout. Try the Official Razorpay Payment Link option below.'
        );
      }
      setIsSubmitting(false);
    }
  };

  const handleCreateHostedLink = async () => {
    setErrorMsg('');
    const validationError = validateForm();
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setCreatingLink(true);
    try {
      const learnerUid = currentUser?.uid || standaloneMockService.getActiveLearner().uid;
      const cleanMobile = mobileNumber.replace(/\D/g, '').slice(0, 10);
      const link = await createRazorpayPaymentLink({
        amountInr: pricing.finalPriceInr,
        courseId: courseId || undefined,
        courseTitle,
        userId: learnerUid,
        purpose: `Course Registration: ${courseTitle}`,
        description: `OpenFrame Education — ${courseTitle}`,
        customerName: fullName.trim(),
        customerEmail: emailAddress.trim(),
        customerPhone: cleanMobile,
        notes: {
          courseTitle: courseTitle.slice(0, 120),
          studentName: fullName.trim().slice(0, 100),
          state: state.trim().slice(0, 60),
        },
      });
      setHostedLink(link);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to generate Razorpay Payment Link.');
    } finally {
      setCreatingLink(false);
    }
  };

  const handleVerifyHostedLink = async () => {
    if (!hostedLink) return;
    setErrorMsg('');
    setCheckingLinkStatus(true);
    try {
      const status = await checkRazorpayPaymentLinkStatus(hostedLink.paymentLinkId);
      if (status.paid && status.paymentId) {
        await finalizePaidRegistration({
          orderId: status.orderId || hostedLink.paymentLinkId,
          paymentId: status.paymentId,
          amountInr: status.amountPaidInr || hostedLink.amountInr || pricing.finalPriceInr,
          verifiedAt: status.verifiedAt || new Date().toISOString(),
        });
      } else {
        setErrorMsg(
          `Payment status is currently "${status.status}". Complete payment on Razorpay and click Verify again.`
        );
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to check Razorpay payment status.');
    } finally {
      setCheckingLinkStatus(false);
    }
  };

  const fullAddressSummary = [houseNumber, homeAddress, streetAddress, city, state, pincode]
    .map((s) => (s || '').trim())
    .filter(Boolean)
    .join(', ');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto">
      <div
        className="relative w-full max-w-2xl bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden my-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-5 bg-[#123D32] text-white flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-200">
              <GraduationCap className="w-4 h-4" />
              <span>OpenFrame Student Enrollment · Verified Razorpay Checkout</span>
            </div>
            <h2 className="text-lg sm:text-xl font-bold mt-1 text-white truncate">
              {courseTitle}
            </h2>
            <p className="text-xs text-emerald-100/90 mt-1">
              Complete your Student KYC details and pay {formatInr(pricing.finalPriceInr)} via Razorpay (90% OpenFrame Grant) to unlock your course immediately.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer shrink-0"
            aria-label="Close registration modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 max-h-[78vh] overflow-y-auto">
          {isSubmitted ? (
            <div className="space-y-5">
              <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-base font-bold text-emerald-950">
                      Razorpay Payment Verified &amp; Enrollment Active!
                    </h3>
                    <p className="text-xs text-emerald-800 leading-relaxed">
                      Your Razorpay payment and Student KYC details have been verified and recorded. Your course is now unlocked.
                    </p>
                  </div>
                </div>

                <div className="bg-white rounded-xl border border-emerald-200/80 p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Razorpay Payment ID
                    </span>
                    <span className="font-mono font-bold text-emerald-800">{verifiedPaymentId}</span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Student Registration ID
                    </span>
                    <span className="font-mono font-bold text-[#123D32]">{resolvedRegId}</span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Student Name
                    </span>
                    <span className="font-semibold text-slate-900">{fullName}</span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Mobile Number
                    </span>
                    <span className="font-semibold text-slate-900 tabular-nums">{mobileNumber}</span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Address &amp; State
                    </span>
                    <span className="text-slate-700">{fullAddressSummary}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  {unlockedCourseId && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        navigate(`/learn/${encodeURIComponent(unlockedCourseId)}?autoplay=1`);
                      }}
                      className="px-5 py-2.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                    >
                      <BookOpen className="w-4 h-4" />
                      <span>Start Learning Now</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      navigate('/student/dashboard');
                    }}
                    className="px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-semibold cursor-pointer"
                  >
                    Open Student Dashboard
                  </button>
                </div>
              </div>

              <AdminCertificateContactCard
                compact
                context={{
                  studentName: fullName,
                  studentEmail: emailAddress,
                  registrationNumber: resolvedRegId,
                  studentIdNumber: studentIdNumber.trim() || undefined,
                  mobileNumber,
                  address: fullAddressSummary,
                  state,
                  pincode,
                  courseTitle,
                  courseId: unlockedCourseId || courseId,
                }}
              />
            </div>
          ) : (
            <form onSubmit={handlePayAndRegister} className="space-y-5 text-xs">
              {/* Fee & Razorpay Gateway Status Banner */}
              <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-50/90 to-blue-50/70 border border-emerald-200/80 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#123D32]">
                      {pricing.bandLabel} · Verified Razorpay Checkout
                    </div>
                    <div className="flex items-baseline gap-2 mt-0.5 tabular-nums">
                      <span className="text-2xl font-extrabold text-slate-900">
                        {formatInr(pricing.finalPriceInr)}
                      </span>
                      <span className="text-xs text-slate-400 line-through">
                        {formatInr(pricing.marketBenchmarkPriceInr)}
                      </span>
                      <span className="text-[11px] font-bold text-emerald-700">
                        90% Off Market
                      </span>
                    </div>
                  </div>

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
                            : 'Insert Keys'}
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

                {(razorpayConfig?.authFailed || (!loadingGateway && razorpayConfig && !razorpayConfig.configured)) && (
                  <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-900 space-y-2">
                    <div className="font-bold">
                      {razorpayConfig?.authFailed
                        ? 'Saved Razorpay API keys failed authentication (401 Unauthorized)'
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
                            {razorpayConfig?.authFailed ? 'Fix Razorpay Keys Now' : 'Insert Razorpay Keys'}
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
                )}
              </div>

              {errorMsg && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-medium flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {/* Section 1: Identity (Optional) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200 pb-1.5">
                  <div className="flex items-center gap-2">
                    <User className="w-3.5 h-3.5 text-[#123D32]" />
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
                      placeholder="Full legal name"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                      <Mail className="w-3 h-3 text-slate-400" />
                      <span>Email Address</span>
                    </label>
                    <input
                      type="email"
                      value={emailAddress}
                      onChange={(e) => setEmailAddress(e.target.value)}
                      placeholder="student@example.com"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                      <Phone className="w-3 h-3 text-slate-400" />
                      <span>Mobile Number (10 Digits)</span>
                    </label>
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
                      placeholder="10-digit alternate mobile"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                      <IdCard className="w-3 h-3 text-slate-400" />
                      <span>Student / Roll ID</span>
                    </label>
                    <input
                      type="text"
                      value={studentIdNumber}
                      onChange={(e) => setStudentIdNumber(e.target.value)}
                      placeholder="USN / Roll No. / College ID"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                      <Calendar className="w-3 h-3 text-slate-400" />
                      <span>Date of Birth</span>
                    </label>
                    <input
                      type="date"
                      value={dob}
                      onChange={(e) => setDob(e.target.value)}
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
                      value={houseNumber}
                      onChange={(e) => setHouseNumber(e.target.value)}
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
                    <label className="block font-bold text-slate-700 mb-1">District</label>
                    <input
                      type="text"
                      value={district}
                      onChange={(e) => setDistrict(e.target.value)}
                      placeholder="District"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">State / Union Territory</label>
                    <select
                      value={state}
                      onChange={(e) => setState(e.target.value)}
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

              {/* Section 3: Academic Preferences */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">School / College / Company</label>
                  <input
                    type="text"
                    value={schoolCollegeName}
                    onChange={(e) => setSchoolCollegeName(e.target.value)}
                    placeholder="Institution name"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Current Qualification / Class</label>
                  <input
                    type="text"
                    value={currentQualification}
                    onChange={(e) => setCurrentQualification(e.target.value)}
                    placeholder="e.g., B.Tech, Class 12, Graduate"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Preferred Language</label>
                  <select
                    value={preferredLanguage}
                    onChange={(e) => setPreferredLanguage(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                  >
                    {SUPPORTED_MULTILINGUAL_SEARCH_LANGUAGES.map((lang) => (
                      <option key={lang.code} value={lang.label}>
                        {lang.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Preferred Learning Mode</label>
                  <select
                    value={preferredLearningMode}
                    onChange={(e) =>
                      setPreferredLearningMode(
                        e.target.value as 'Online Live Classes' | 'Recorded Lessons' | 'Hybrid / Practical Labs'
                      )
                    }
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                  >
                    <option value="Hybrid / Practical Labs">Hybrid / Practical Labs</option>
                    <option value="Recorded Lessons">Recorded Lessons (Self-Paced)</option>
                    <option value="Online Live Classes">Online Live Classes</option>
                  </select>
                </div>
              </div>

              {isMinor && (
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 space-y-2.5">
                  <div className="font-bold text-amber-900">
                    Parent / Guardian Consent (Optional)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      value={parentName}
                      onChange={(e) => setParentName(e.target.value)}
                      placeholder="Guardian Full Name"
                      className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-slate-900"
                    />
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      value={parentMobile}
                      onChange={(e) => setParentMobile(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="Guardian 10-Digit Mobile"
                      className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-slate-900 tabular-nums"
                    />
                  </div>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={guardianConsentAccepted}
                      onChange={(e) => setGuardianConsentAccepted(e.target.checked)}
                      className="mt-0.5 rounded border-amber-400 text-[#123D32]"
                    />
                    <span className="text-[11px] text-amber-900">
                      I am the parent / legal guardian and approve this minor learner&apos;s enrollment.
                    </span>
                  </label>
                </div>
              )}

              <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentAccepted}
                  onChange={(e) => setConsentAccepted(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#123D32]"
                />
                <span className="text-[11px] text-slate-700 leading-relaxed">
                  I agree to complete secure Razorpay checkout ({formatInr(pricing.finalPriceInr)}) and store my Student KYC details for course access and certification under the DPDP Act 2023.
                </span>
              </label>

              {/* Hosted Razorpay Link Block */}
              {hostedLink && (
                <div className="p-4 rounded-2xl bg-blue-50 border border-blue-200 space-y-3">
                  <div>
                    <div className="text-xs font-bold text-blue-950">
                      Official Razorpay Payment Page Ready ({formatInr(hostedLink.amountInr)})
                    </div>
                    <p className="text-[11px] text-blue-800 mt-0.5">
                      Open the Razorpay payment page in a new tab. Once paid, your course unlocks automatically.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={hostedLink.shortUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open Razorpay Payment Page</span>
                    </a>
                    <button
                      type="button"
                      onClick={handleVerifyHostedLink}
                      disabled={checkingLinkStatus || isSubmitting}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white hover:bg-blue-100 border border-blue-300 text-blue-900 font-bold text-xs cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${checkingLinkStatus ? 'animate-spin' : ''}`} />
                      <span>{checkingLinkStatus ? 'Verifying...' : 'Verify Payment Status'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="space-y-2.5 pt-1">
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                  <button
                    type="submit"
                    disabled={isSubmitting || creatingLink || !razorpayConfig?.configured}
                    className="flex-1 px-5 py-3.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white font-bold text-xs inline-flex items-center justify-center gap-2 shadow-md cursor-pointer disabled:opacity-50"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Processing Razorpay Checkout...</span>
                      </>
                    ) : (
                      <>
                        <CreditCard className="w-4 h-4 text-emerald-300" />
                        <span>Pay {formatInr(pricing.finalPriceInr)} via Razorpay &amp; Enroll</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleCreateHostedLink}
                    disabled={isSubmitting || creatingLink || !razorpayConfig?.configured}
                    className="px-4 py-3.5 rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-900 font-bold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {creatingLink ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Creating Link...</span>
                      </>
                    ) : (
                      <>
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{embeddedIframe ? 'Razorpay Payment Page' : 'Payment Link'}</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-[#123D32]" />
                  <span>Verified Server-Side via Razorpay HMAC-SHA256</span>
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
