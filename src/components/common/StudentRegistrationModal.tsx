import React, { useEffect, useMemo, useState } from 'react';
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
  Clock,
  RefreshCw,
  Send,
} from 'lucide-react';
import { useRouter } from '../../router/RouterContext';
import { useAuth } from '../../context/AuthContext';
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
import { GoogleSignInButton } from './GoogleSignInButton';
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
  const { currentUser, studentProfile } = useAuth();

  // Optional Student KYC Form fields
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
  const [accessNote, setAccessNote] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(true);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [checkingApproval, setCheckingApproval] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusNotice, setStatusNotice] = useState('');
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [isApproved, setIsApproved] = useState(false);
  const [resolvedRegId, setResolvedRegId] = useState('');
  const [resolvedCourseId, setResolvedCourseId] = useState('');

  const pricing = useMemo(
    () =>
      compute90PercentCoursePricing({
        id: courseId || undefined,
        title: courseTitle,
        category: courseCategory,
      }),
    [courseId, courseTitle, courseCategory]
  );

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setStatusNotice('');
    setIsSubmitted(false);
    setIsApproved(false);
    setAccessNote('');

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
    const cleanName = fullName.trim();
    const cleanEmail = emailAddress.trim();
    const cleanMobile = mobileNumber.replace(/\D/g, '');
    const cleanAltMobile = alternativeMobileNumber.replace(/\D/g, '');
    const cleanStudentId = studentIdNumber.trim();
    const cleanInstitution = schoolCollegeName.trim();
    const cleanPin = pincode.replace(/\D/g, '');
    const cleanParentMobile = parentMobile.replace(/\D/g, '');

    if (cleanName.length < 2) {
      return 'Full Name is compulsory. Please enter your full legal name.';
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return 'A valid Email Address is compulsory.';
    }
    if (cleanMobile.length !== 10) {
      return 'A 10-digit Mobile / WhatsApp Number is compulsory.';
    }
    if (cleanAltMobile.length > 0 && cleanAltMobile.length !== 10) {
      return 'Alternative mobile number must be 10 digits (or leave it blank).';
    }
    if (cleanStudentId.length < 2) {
      return 'Student / Roll ID (USN / Roll No. / School or College ID) is compulsory.';
    }
    if (!dob) {
      return 'Date of Birth is compulsory for Student KYC verification.';
    }
    if (cleanInstitution.length < 2) {
      return 'School / College / Company name is compulsory.';
    }
    if (cleanPin.length > 0 && cleanPin.length !== 6) {
      return 'Pin Code must be 6 digits (or leave it blank).';
    }
    if (isMinor) {
      if (parentName.trim().length < 2) {
        return 'Parent / Guardian Name is compulsory for learners under 18.';
      }
      if (cleanParentMobile.length !== 10) {
        return 'A 10-digit Guardian Mobile number is compulsory for learners under 18.';
      }
    }
    if (!consentAccepted) {
      return 'Please accept the DPDP Act 2023 consent checkbox.';
    }
    return null;
  };

  const handleSubmitAccessRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusNotice('');

    const validationError = validateForm();
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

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
        preferredLearningMode: 'Contact Admin Course Access' as const,
        consentAccepted: true,
      };

      storageService.saveStudentRegistration(registrationPayload as any);

      let targetCourse = courseId ? await marketplaceService.getCourseById(courseId).catch(() => null) : null;
      if (!targetCourse) {
        const safeId =
          courseId ||
          (videoId ? `yt-${videoId}` : `req-${courseTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`);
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
          price: pricing.finalPriceInr,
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
          shortDesc: `Admin-approved course: ${courseTitle}`,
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

      const { enrollment, alreadyApproved } = await lmsService.submitCourseAccessRequest(
        targetCourse as any,
        {
          uid: learnerUid,
          fullName: cleanName,
          email: cleanEmail,
          registrationNumber: regNo,
          studentIdNumber: studentIdNumber.trim() || undefined,
          dob: dob || undefined,
          city: city.trim() || undefined,
          district: (district || city).trim() || undefined,
          institution: schoolCollegeName.trim() || undefined,
          degreeOrClass: currentQualification,
          parentName: parentName.trim() || undefined,
          parentMobile: parentMobile.replace(/\D/g, '').slice(0, 10) || undefined,
          consentAccepted: true,
          addressDetails: {
            homeAddress: homeAddress.trim() || undefined,
            flatNumber: houseNumber.trim() || undefined,
            streetAddress: streetAddress.trim() || undefined,
            pincode: cleanPin || undefined,
            mobileNumber: cleanMobile || undefined,
            alternativeMobileNumber: cleanAltMobile || undefined,
            state: state.trim() || undefined,
          },
        },
        accessNote.trim() || undefined
      );

      setResolvedRegId(enrollment.registrationNumber || regNo);
      setResolvedCourseId(targetCourse?.id || courseId);
      setIsApproved(alreadyApproved);
      setIsSubmitted(true);
    } catch (err: any) {
      setErrorMsg(
        err?.message || 'Could not send your course access request right now. Please try again in a moment.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCheckApprovalStatus = async () => {
    setCheckingApproval(true);
    setStatusNotice('');
    try {
      const learnerUid = currentUser?.uid || standaloneMockService.getActiveLearner().uid;
      const lookupEmail = (emailAddress || currentUser?.email || studentProfile?.email || '').trim() || undefined;
      const list = await lmsService.getStudentEnrollments(learnerUid, lookupEmail);
      const targetId = (resolvedCourseId || courseId).toLowerCase();
      const approved = list.find(
        (e) => e.courseId.toLowerCase() === targetId && lmsService.hasVerifiedCourseAccess(e)
      );
      if (approved) {
        setIsApproved(true);
      } else {
        setStatusNotice('Your request is in the Admin Dashboard queue and awaiting approval. Please check back once Admin approves it.');
      }
    } catch {
      setStatusNotice('Unable to check status right now. Try again in a moment.');
    } finally {
      setCheckingApproval(false);
    }
  };

  const fullAddressSummary = [houseNumber, homeAddress, streetAddress, city, state, pincode]
    .map((s) => (s || '').trim())
    .filter(Boolean)
    .join(', ');

  const contactContext = {
    studentName: fullName.trim() || currentUser?.displayName || undefined,
    studentEmail: emailAddress.trim() || currentUser?.email || undefined,
    registrationNumber: resolvedRegId || studentProfile?.registrationNumber || undefined,
    studentIdNumber: studentIdNumber.trim() || undefined,
    mobileNumber: mobileNumber.trim() || undefined,
    address: fullAddressSummary || undefined,
    state: state.trim() || undefined,
    pincode: pincode.trim() || undefined,
    courseTitle,
    courseId: resolvedCourseId || courseId || undefined,
    feeAmountInr: pricing.finalPriceInr,
    note: accessNote.trim() || undefined,
  };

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
              <span>OpenFrame Course Access · Notify Admin</span>
            </div>
            <h2 className="text-lg sm:text-xl font-bold mt-1 text-white truncate">
              {courseTitle}
            </h2>
            <p className="text-xs text-emerald-100/90 mt-1">
              Submit your access request ({formatInr(pricing.finalPriceInr)} · 90% OpenFrame Grant) to notify Admin directly and unlock your course.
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
              <div
                className={`p-5 rounded-2xl border space-y-3 ${
                  isApproved ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-200'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`w-10 h-10 rounded-xl text-white flex items-center justify-center shrink-0 ${
                      isApproved ? 'bg-emerald-600' : 'bg-amber-600'
                    }`}
                  >
                    {isApproved ? <CheckCircle2 className="w-6 h-6" /> : <Clock className="w-5 h-5" />}
                  </div>
                  <div className="space-y-1">
                    <h3
                      className={`text-base font-bold ${
                        isApproved ? 'text-emerald-950' : 'text-amber-950'
                      }`}
                    >
                      {isApproved
                        ? 'Course Access Approved & Active!'
                        : 'Course Access Request Sent to Admin!'}
                    </h3>
                    <p
                      className={`text-xs leading-relaxed ${
                        isApproved ? 'text-emerald-800' : 'text-amber-900'
                      }`}
                    >
                      {isApproved
                        ? 'Admin has approved your course access. Open your Course Learning Workspace now.'
                        : 'Your request has been sent directly to the OpenFrame Admin Dashboard for approval. Once Admin approves your request, your course unlocks automatically and Admin will share your personal course access link.'}
                    </p>
                  </div>
                </div>

                <div className="bg-white rounded-xl border border-slate-200/80 p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Student Registration ID
                    </span>
                    <span className="font-mono font-bold text-[#123D32]">{resolvedRegId}</span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Course Fee (90% Grant)
                    </span>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {formatInr(pricing.finalPriceInr)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Student Name
                    </span>
                    <span className="font-semibold text-slate-900">
                      {fullName || currentUser?.displayName || 'OpenFrame Learner'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Mobile Number
                    </span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {mobileNumber || 'Not provided'}
                    </span>
                  </div>
                </div>

                {statusNotice && (
                  <div className="p-3 rounded-xl bg-white border border-amber-200 text-xs text-amber-900 font-medium">
                    {statusNotice}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  {isApproved && resolvedCourseId ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        navigate(`/learn/${encodeURIComponent(resolvedCourseId)}?autoplay=1`);
                      }}
                      className="px-5 py-2.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                    >
                      <BookOpen className="w-4 h-4" />
                      <span>Start Learning Now</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleCheckApprovalStatus}
                      disabled={checkingApproval}
                      className="px-4 py-2.5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                    >
                      {checkingApproval ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>Check Approval Status</span>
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

              {isApproved && (
                <AdminCertificateContactCard
                  mode="certificate"
                  compact
                  context={contactContext}
                />
              )}
            </div>
          ) : (
            <form onSubmit={handleSubmitAccessRequest} className="space-y-5 text-xs">
              {/* Fee & Direct Admin Approval Banner */}
              <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-50/90 to-amber-50/60 border border-emerald-200/80 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#123D32]">
                      {pricing.bandLabel} · Direct Admin Course Approval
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
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-100 border border-emerald-300 text-[11px] font-bold text-emerald-900">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Direct Admin Approval</span>
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  Click <strong>Request Course Access &amp; Notify Admin</strong> below. Your request goes straight to the Admin Dashboard for approval.
                </p>
              </div>

              {!currentUser && (
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="font-bold text-slate-900">
                      Sign in with Google (Recommended)
                    </div>
                    <p className="text-[11px] text-slate-600">
                      Sign in so Admin approval unlocks this course automatically on your account.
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

              {/* Section 1: Student KYC Identity & Contact (Compulsory) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200 pb-1.5">
                  <div className="flex items-center gap-2">
                    <User className="w-3.5 h-3.5 text-[#123D32]" />
                    <span>1. Student KYC Identity &amp; Contact</span>
                  </div>
                  <span className="text-[10px] font-bold normal-case text-rose-600">
                    * Compulsory for Admin Verification
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Full Name <span className="text-rose-600">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Full legal name"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                      <Mail className="w-3 h-3 text-slate-400" />
                      <span>
                        Email Address <span className="text-rose-600">*</span>
                      </span>
                    </label>
                    <input
                      type="email"
                      required
                      value={emailAddress}
                      onChange={(e) => setEmailAddress(e.target.value)}
                      placeholder="student@example.com"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                      <Phone className="w-3 h-3 text-slate-400" />
                      <span>
                        Mobile / WhatsApp Number <span className="text-rose-600">*</span>
                      </span>
                    </label>
                    <input
                      type="tel"
                      required
                      inputMode="numeric"
                      maxLength={10}
                      value={mobileNumber}
                      onChange={(e) => setMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="10-digit mobile"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Alternative Mobile <span className="text-slate-400 font-normal">(Optional)</span>
                    </label>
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
                      <span>
                        Student / Roll ID <span className="text-rose-600">*</span>
                      </span>
                    </label>
                    <input
                      type="text"
                      required
                      value={studentIdNumber}
                      onChange={(e) => setStudentIdNumber(e.target.value)}
                      placeholder="USN / Roll No. / College ID"
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                      <Calendar className="w-3 h-3 text-slate-400" />
                      <span>
                        Date of Birth <span className="text-rose-600">*</span>
                      </span>
                    </label>
                    <input
                      type="date"
                      required
                      value={dob}
                      onChange={(e) => setDob(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Current Qualification</label>
                    <input
                      type="text"
                      value={currentQualification}
                      onChange={(e) => setCurrentQualification(e.target.value)}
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
                  <div className="sm:col-span-2">
                    <label className="block font-bold text-slate-700 mb-1">
                      School / College / Company <span className="text-rose-600">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={schoolCollegeName}
                      onChange={(e) => setSchoolCollegeName(e.target.value)}
                      placeholder="Institution or workplace name"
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

              {isMinor && (
                <div className="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-bold text-amber-950 mb-1">
                        Parent / Guardian Name <span className="text-rose-600">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={parentName}
                        onChange={(e) => setParentName(e.target.value)}
                        className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-amber-950 mb-1">
                        Guardian Mobile <span className="text-rose-600">*</span>
                      </label>
                      <input
                        type="tel"
                        required
                        inputMode="numeric"
                        maxLength={10}
                        value={parentMobile}
                        onChange={(e) => setParentMobile(e.target.value.replace(/\D/g, '').slice(0, 10))}
                        className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-slate-900 tabular-nums"
                      />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-[11px] text-amber-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={guardianConsentAccepted}
                      onChange={(e) => setGuardianConsentAccepted(e.target.checked)}
                      className="rounded border-amber-300"
                    />
                    <span>Parent / guardian approves enrollment for this learner.</span>
                  </label>
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Note / UPI Reference for Admin (Optional)
                </label>
                <textarea
                  rows={2}
                  value={accessNote}
                  onChange={(e) => setAccessNote(e.target.value)}
                  placeholder="Optional note or payment reference for Admin..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white resize-none"
                />
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentAccepted}
                  onChange={(e) => setConsentAccepted(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#123D32] focus:ring-[#123D32]"
                />
                <span className="text-[11px] text-slate-600 leading-relaxed">
                  I consent to sending my course access request to OpenFrame Admin (DPDP Act 2023 compliant) for course activation and certificate records.
                </span>
              </label>

              <div className="pt-1">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full py-3.5 px-5 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white font-bold text-xs inline-flex items-center justify-center gap-2 shadow-md transition-all cursor-pointer disabled:opacity-60"
                >
                  {isSubmitting ? (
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
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
