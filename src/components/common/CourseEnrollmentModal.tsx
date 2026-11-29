import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  CheckCircle2,
  ShieldCheck,
  ArrowRight,
  BookOpen,
  AlertCircle,
  MapPin,
  UserCheck,
  IdCard,
  Loader2,
  Award,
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
import { ALL_INDIAN_STATES_AND_UTS } from '../../utils/pricingEngine';
import { GoogleSignInButton } from './GoogleSignInButton';
import { standaloneMockService } from '../../services/standaloneMockService';
import { storageService } from '../../services/storageService';
import { AdminCertificateContactCard } from './AdminCertificateContactCard';

interface CourseEnrollmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  course: MarketplaceCourse | null;
  onEnrolled?: (enrollment: CourseEnrollment) => void;
  skipAutoRedirect?: boolean;
}

export const CourseEnrollmentModal: React.FC<CourseEnrollmentModalProps> = ({
  isOpen,
  onClose,
  course,
  onEnrolled,
}) => {
  const { currentUser, studentProfile, lmsUser, refreshUserProfile } = useAuth();
  const { navigate } = useRouter();

  const [checkingExisting, setCheckingExisting] = useState(false);
  const [alreadyEnrolled, setAlreadyEnrolled] = useState<CourseEnrollment | null>(null);
  const [step, setStep] = useState<'details' | 'success'>('details');

  // Core Student Identity & Academic IDs
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [alternativeMobileNumber, setAlternativeMobileNumber] = useState('');
  const [studentIdNumber, setStudentIdNumber] = useState('');
  const [dob, setDob] = useState('');
  const [educationLevel, setEducationLevel] = useState<EducationCategoryCode>('G');
  const [degreeOrClass, setDegreeOrClass] = useState('');
  const [institution, setInstitution] = useState('');

  // Mandatory Residential KYC Address & State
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

  // Populate learner details from profile or standalone learner store
  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setStep('details');
    setCompletedEnrollment(null);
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

  // Check if learner is already enrolled in this course
  useEffect(() => {
    if (!isOpen || !course) {
      setAlreadyEnrolled(null);
      return;
    }
    let mounted = true;
    setCheckingExisting(true);
    lmsService
      .getStudentEnrollments(activeLearnerUid)
      .then((list) => {
        if (!mounted) return;
        const match =
          list.find(
            (e) =>
              e.courseId.toLowerCase() === course.id.toLowerCase() &&
              lmsService.isVerifiedPaidEnrollment(e)
          ) || null;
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

  const validateKycForm = (): string | null => {
    const cleanName = fullName.trim();
    const cleanEmail = email.trim();
    const cleanMobile = mobileNumber.replace(/\D/g, '');
    const cleanAltMobile = alternativeMobileNumber.replace(/\D/g, '');
    const cleanHome = homeAddress.trim();
    const cleanStreet = streetAddress.trim();
    const cleanCity = city.trim();
    const cleanState = stateName.trim();
    const cleanPin = pincode.replace(/\D/g, '');

    if (!cleanName || cleanName.length < 2) {
      return 'Please enter your full name as it should appear on your student record and certificate.';
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return 'Please enter a valid email address.';
    }
    if (cleanMobile.length !== 10) {
      return 'Please enter a valid 10-digit primary mobile number.';
    }
    if (cleanAltMobile.length > 0 && cleanAltMobile.length !== 10) {
      return 'Alternative mobile number must be 10 digits (or leave it blank).';
    }
    if (!cleanHome) {
      return 'Please enter your residential Home / Building Address.';
    }
    if (!cleanStreet) {
      return 'Please enter your Street / Area / Locality.';
    }
    if (!cleanCity) {
      return 'Please enter your City or Town.';
    }
    if (!cleanState) {
      return 'Please select your State / Union Territory.';
    }
    if (cleanPin.length !== 6) {
      return 'Please enter a valid 6-digit Pin Code.';
    }
    if (isMinor && (!parentName.trim() || parentMobile.replace(/\D/g, '').length < 10)) {
      return 'Guardian name and 10-digit guardian mobile number are required for learners under 18.';
    }
    if (!consentAccepted) {
      return 'Please accept the Student KYC enrollment and DPDP Act 2023 privacy policy checkbox.';
    }
    return null;
  };

  const handleSubmitKycEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const validationError = validateKycForm();
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setProcessing(true);
    try {
      const learner = currentUser
        ? {
            uid: currentUser.uid,
            fullName: fullName.trim(),
            email: email.trim(),
          }
        : standaloneMockService.saveUserData(activeLearnerUid, {
            fullName: fullName.trim(),
            email: email.trim(),
            phone: mobileNumber.replace(/\D/g, '').slice(0, 10),
          });

      const cleanMobile = mobileNumber.replace(/\D/g, '').slice(0, 10);
      const cleanAltMobile = alternativeMobileNumber.replace(/\D/g, '').slice(0, 10);
      const cleanPin = pincode.replace(/\D/g, '').slice(0, 6);
      const regNo =
        studentProfile?.registrationNumber ||
        `OF-STU-${learner.uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase() || Math.floor(100000 + Math.random() * 900000)}`;

      try {
        cacheYouTubeCourse(course);
      } catch {
        // non-blocking cache
      }

      const { enrollment } = await lmsService.enrollStudentInCourse(
        course,
        {
          uid: learner.uid,
          fullName: fullName.trim(),
          email: email.trim(),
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
        'Complimentary',
        0
      );

      // Mirror locally into storageService for instant Admin dashboard visibility
      storageService.saveStudentRegistration({
        fullName: fullName.trim(),
        mobileNumber: cleanMobile,
        alternativeMobileNumber: cleanAltMobile || undefined,
        emailAddress: email.trim(),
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

      setCompletedEnrollment(enrollment);
      setStep('success');
      if (onEnrolled) {
        onEnrolled(enrollment);
      }
    } catch (err: any) {
      setErrorMsg(
        err?.message || 'Unable to save your Student KYC enrollment right now. Please try again.'
      );
    } finally {
      setProcessing(false);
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
              <UserCheck className="w-3.5 h-3.5" />
              <span>Student KYC Enrollment · Direct Course Access</span>
            </div>
            <h2 className="text-lg sm:text-xl font-bold leading-snug mt-1 text-white truncate">
              {course.title}
            </h2>
            <p className="text-xs text-emerald-100/90 mt-1">
              Submit your Student KYC details below to unlock full course learning immediately. Contact the Admin directly whenever you want your official certificate.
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
            <span>Step 1: Student KYC Details</span>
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
            <span>Step 2: Learn &amp; Contact Admin for Certificate</span>
          </div>
        </div>

        <div className="p-6 max-h-[75vh] overflow-y-auto space-y-5">
          {checkingExisting ? (
            <div className="py-12 text-center space-y-2">
              <Loader2 className="w-7 h-7 animate-spin text-[#123D32] mx-auto" />
              <div className="text-xs font-semibold text-slate-600">
                Checking your existing student enrollment record...
              </div>
            </div>
          ) : alreadyEnrolled && step !== 'success' ? (
            <div className="space-y-5">
              <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-2">
                <div className="flex items-center gap-2 text-emerald-900 font-bold text-sm">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                  <span>You Are Already Enrolled in This Course</span>
                </div>
                <p className="text-xs text-emerald-800 leading-relaxed">
                  Student Registration ID:{' '}
                  <strong className="font-mono">{alreadyEnrolled.registrationNumber}</strong>
                  {alreadyEnrolled.studentIdNumber && (
                    <>
                      {' '}
                      · Institution ID:{' '}
                      <strong className="font-mono">{alreadyEnrolled.studentIdNumber}</strong>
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
              {/* Success Banner */}
              <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-base font-bold text-emerald-950">
                      Student KYC Saved &amp; Course Unlocked!
                    </h3>
                    <p className="text-xs text-emerald-800 leading-relaxed">
                      Your Student ID and KYC details have been recorded in the OpenFrame database. You can start studying all modules and lessons immediately.
                    </p>
                  </div>
                </div>

                {/* Recorded KYC Summary */}
                <div className="bg-white rounded-xl border border-emerald-200/80 p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Student Registration ID
                    </span>
                    <span className="font-mono font-bold text-[#123D32]">
                      {completedEnrollment.registrationNumber}
                    </span>
                  </div>
                  {completedEnrollment.studentIdNumber && (
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                        Institution / Roll ID
                      </span>
                      <span className="font-mono font-bold text-slate-800">
                        {completedEnrollment.studentIdNumber}
                      </span>
                    </div>
                  )}
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Student Name
                    </span>
                    <span className="font-semibold text-slate-900">
                      {completedEnrollment.studentName}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Mobile Number
                    </span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {completedEnrollment.mobileNumber}
                    </span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Address &amp; State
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

              {/* Direct Admin Contact for Certificate */}
              <AdminCertificateContactCard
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
            <form onSubmit={handleSubmitKycEnrollment} className="space-y-5 text-xs">
              {/* Optional Sign-In Sync Banner */}
              {!currentUser && (
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="font-bold text-slate-900">
                      Sign in with Google (Optional for Cloud Sync)
                    </div>
                    <p className="text-[11px] text-slate-600">
                      Sign in to sync course progress across devices, or simply fill in your Student KYC form below to enroll right away.
                    </p>
                  </div>
                  <div className="shrink-0">
                    <GoogleSignInButton variant="compact" label="Sign in with Google" />
                  </div>
                </div>
              )}

              {/* Direct Enrollment & Admin Certificate Info Notice */}
              <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200/80 flex items-start gap-3">
                <Award className="w-5 h-5 text-[#123D32] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-bold text-[#123D32]">
                    Direct KYC Enrollment · No Online Payment Required
                  </div>
                  <p className="text-[11px] text-slate-700 leading-relaxed">
                    Enter your complete Student KYC details (Name, ID, Mobile Number, Full Address &amp; State) to unlock the course immediately. After completing the course, contact the OpenFrame Admin directly to verify your record and receive your official certificate.
                  </p>
                </div>
              </div>

              {errorMsg && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-medium flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {/* Section 1: Student Identity & Academic IDs */}
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200 pb-1.5">
                  <IdCard className="w-3.5 h-3.5 text-[#123D32]" />
                  <span>1. Student Identity &amp; Contact Details</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Full Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Full legal name for certificate"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Email Address *
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="student@example.com"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Mobile Number (10 Digits) *
                    </label>
                    <input
                      type="tel"
                      required
                      inputMode="numeric"
                      maxLength={10}
                      value={mobileNumber}
                      onChange={(e) =>
                        setMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10))
                      }
                      placeholder="e.g., 9876543210"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Alternative Mobile Number (Optional)
                    </label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      value={alternativeMobileNumber}
                      onChange={(e) =>
                        setAlternativeMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10))
                      }
                      placeholder="10-digit alternate / guardian mobile"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Student / College / Roll ID (Optional)
                    </label>
                    <input
                      type="text"
                      value={studentIdNumber}
                      onChange={(e) => setStudentIdNumber(e.target.value)}
                      placeholder="e.g., USN / Roll No. / College ID"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Date of Birth (Optional)
                    </label>
                    <input
                      type="date"
                      value={dob}
                      onChange={(e) => setDob(e.target.value)}
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* Section 2: Residential Address & State (KYC) */}
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200 pb-1.5">
                  <MapPin className="w-3.5 h-3.5 text-[#123D32]" />
                  <span>2. Residential Address &amp; State (Student KYC)</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Home / Building Address *
                    </label>
                    <input
                      type="text"
                      required
                      value={homeAddress}
                      onChange={(e) => setHomeAddress(e.target.value)}
                      placeholder="House / Building Name & Locality"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Flat / Door / House Number
                    </label>
                    <input
                      type="text"
                      value={flatNumber}
                      onChange={(e) => setFlatNumber(e.target.value)}
                      placeholder="e.g., Flat 204 / Door No. 12"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block font-bold text-slate-700 mb-1">
                      Street Address / Area / Landmark *
                    </label>
                    <input
                      type="text"
                      required
                      value={streetAddress}
                      onChange={(e) => setStreetAddress(e.target.value)}
                      placeholder="Street / Main Road / Cross / Landmark"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      City / Town *
                    </label>
                    <input
                      type="text"
                      required
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      placeholder="e.g., Bengaluru"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      State / Union Territory *
                    </label>
                    <select
                      required
                      value={stateName}
                      onChange={(e) => setStateName(e.target.value)}
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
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
                    <label className="block font-bold text-slate-700 mb-1">
                      Pin Code (6 Digits) *
                    </label>
                    <input
                      type="text"
                      required
                      inputMode="numeric"
                      maxLength={6}
                      value={pincode}
                      onChange={(e) =>
                        setPincode(e.target.value.replace(/\D/g, '').slice(0, 6))
                      }
                      placeholder="e.g., 560001"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      School / College / Organization
                    </label>
                    <input
                      type="text"
                      value={institution}
                      onChange={(e) => setInstitution(e.target.value)}
                      placeholder="Institution or Company Name"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* Academic Track (Compact) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Education Level
                  </label>
                  <select
                    value={educationLevel}
                    onChange={(e) => {
                      setEducationLevel(e.target.value as EducationCategoryCode);
                      setDegreeOrClass('');
                    }}
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                  >
                    {EDUCATION_CLASSIFICATION_CATEGORIES.map((cat) => (
                      <option key={cat.code} value={cat.code}>
                        {cat.code} · {cat.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Class / Degree / Track
                  </label>
                  <input
                    type="text"
                    list="kyc-degree-options"
                    value={degreeOrClass}
                    onChange={(e) => setDegreeOrClass(e.target.value)}
                    placeholder="e.g., Class 12, B.Tech, BCA, Working Professional"
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                  />
                  <datalist id="kyc-degree-options">
                    {programmeOptions.slice(0, 40).map((prog) => (
                      <option key={prog} value={prog} />
                    ))}
                  </datalist>
                </div>
              </div>

              {/* Guardian Details if Minor */}
              {isMinor && (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 space-y-3">
                  <div className="font-bold text-amber-900">
                    Parent / Guardian Details (Required for Learners Under 18)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">
                        Parent / Guardian Name *
                      </label>
                      <input
                        type="text"
                        required
                        value={parentName}
                        onChange={(e) => setParentName(e.target.value)}
                        placeholder="Guardian full name"
                        className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">
                        Guardian Mobile Number *
                      </label>
                      <input
                        type="tel"
                        required
                        inputMode="numeric"
                        maxLength={10}
                        value={parentMobile}
                        onChange={(e) =>
                          setParentMobile(e.target.value.replace(/\D/g, '').slice(0, 10))
                        }
                        placeholder="10-digit guardian mobile"
                        className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-slate-900 tabular-nums"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Consent Checkbox */}
              <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentAccepted}
                  onChange={(e) => setConsentAccepted(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#123D32] focus:ring-[#123D32]"
                />
                <span className="text-[11px] text-slate-700 leading-relaxed">
                  I confirm that the Student KYC details above are accurate and consent to OpenFrame Education storing my enrollment record under the DPDP Act 2023. I understand that course access unlocks immediately, and to obtain an official certificate I will contact the Admin directly.
                </span>
              </label>

              {/* Submit Button */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  <ShieldCheck className="w-4 h-4 text-[#123D32] shrink-0" />
                  <span>Saved directly to OpenFrame Student Database</span>
                </div>
                <button
                  type="submit"
                  disabled={processing}
                  className="px-6 py-3 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white font-bold text-xs inline-flex items-center justify-center gap-2 shadow-md transition-all cursor-pointer disabled:opacity-60"
                >
                  {processing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Saving Student KYC &amp; Unlocking...</span>
                    </>
                  ) : (
                    <>
                      <UserCheck className="w-4 h-4 text-emerald-300" />
                      <span>Submit Student KYC &amp; Unlock Course</span>
                      <ArrowRight className="w-3.5 h-3.5" />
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
