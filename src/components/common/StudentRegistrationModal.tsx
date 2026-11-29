import React, { useEffect, useState } from 'react';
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
} from 'lucide-react';
import { useRouter } from '../../router/RouterContext';
import { useAuth } from '../../context/AuthContext';
import { submitStudentRegistration } from '../../services/firebase';
import { lmsService } from '../../services/lmsService';
import { marketplaceService, cacheYouTubeCourse } from '../../services/marketplaceService';
import { standaloneMockService } from '../../services/standaloneMockService';
import { storageService } from '../../services/storageService';
import { SUPPORTED_MULTILINGUAL_SEARCH_LANGUAGES } from '../../utils/searchIntelligence';
import { ALL_INDIAN_STATES_AND_UTS } from '../../utils/pricingEngine';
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

  // Student KYC Form fields
  const [fullName, setFullName] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [alternativeMobileNumber, setAlternativeMobileNumber] = useState('');
  const [emailAddress, setEmailAddress] = useState('');
  const [studentIdNumber, setStudentIdNumber] = useState('');
  const [dob, setDob] = useState('');
  const [gender, setGender] = useState('');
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

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setIsSubmitted(false);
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const cleanName = fullName.trim();
    const cleanEmail = emailAddress.trim();
    const cleanMobile = mobileNumber.replace(/\D/g, '');
    const cleanAltMobile = alternativeMobileNumber.replace(/\D/g, '');
    const cleanPin = pincode.replace(/\D/g, '');

    if (!cleanName || cleanName.length < 2) {
      setErrorMsg('Please enter your full name.');
      return;
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }
    if (cleanMobile.length !== 10) {
      setErrorMsg('Please enter a valid 10-digit primary mobile number.');
      return;
    }
    if (cleanAltMobile.length > 0 && cleanAltMobile.length !== 10) {
      setErrorMsg('Alternative mobile number must be 10 digits or left blank.');
      return;
    }
    if (!homeAddress.trim() || !streetAddress.trim() || !city.trim()) {
      setErrorMsg('Please complete your Home Address, Street/Area, and City.');
      return;
    }
    if (!state.trim()) {
      setErrorMsg('Please select your State / Union Territory.');
      return;
    }
    if (cleanPin.length !== 6) {
      setErrorMsg('Please enter a valid 6-digit Pin Code.');
      return;
    }
    if (isMinor && (!parentName.trim() || parentMobile.replace(/\D/g, '').length < 10 || !guardianConsentAccepted)) {
      setErrorMsg('Guardian name, 10-digit mobile, and consent are required for students under 18.');
      return;
    }
    if (!consentAccepted) {
      setErrorMsg('Please accept the Student KYC enrollment & DPDP Act 2023 consent checkbox.');
      return;
    }

    setIsSubmitting(true);
    try {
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
        gender: gender || undefined,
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

      // 1. Save to Firestore student_registrations + local storage
      storageService.saveStudentRegistration(registrationPayload);
      await submitStudentRegistration({
        ...registrationPayload,
        registeredAt: new Date().toISOString(),
        status: 'Enrolled',
      }).catch(() => {});

      // 2. Resolve or construct course object and unlock direct KYC enrollment
      let targetCourse = courseId ? await marketplaceService.getCourseById(courseId).catch(() => null) : null;
      if (!targetCourse) {
        const safeId =
          courseId ||
          (videoId ? `yt-${videoId}` : `kyc-${courseTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`);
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
          pricingTier: 'Starter',
          price: 0,
          isFree: true,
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
          shortDesc: `Student KYC enrolled course: ${courseTitle}`,
          description: `Structured learning workspace for ${courseTitle}. Contact Admin directly after completion for official certification.`,
          learningObjectives: ['Complete guided modules', 'Pass verification quiz', 'Contact Admin for official certificate'],
          targetAudience: 'Students and self-paced learners',
          skillsAcquired: [courseCategory],
          practicalProjects: [`Applied Project: ${courseTitle}`],
          assessmentMethod: 'Modules + Verification Quiz + Admin Certification Review',
          certificateNote: 'Contact OpenFrame Admin directly upon completion to obtain your official certificate.',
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
          'Complimentary',
          0
        );
        setResolvedRegId(enrollment.registrationNumber || regNo);
        setUnlockedCourseId(targetCourse.id);
      } else {
        setResolvedRegId(regNo);
      }

      setIsSubmitted(true);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to complete Student KYC registration. Please try again.');
    } finally {
      setIsSubmitting(false);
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
              <span>OpenFrame Student KYC Registration &amp; Enrollment</span>
            </div>
            <h2 className="text-lg sm:text-xl font-bold mt-1 text-white truncate">
              {courseTitle}
            </h2>
            <p className="text-xs text-emerald-100/90 mt-1">
              Complete your Student KYC details (Name, ID, Mobile, Address &amp; State) to unlock the course directly. Contact the Admin directly when you are ready for your certificate.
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
                      Student KYC Registration Confirmed!
                    </h3>
                    <p className="text-xs text-emerald-800 leading-relaxed">
                      Your Student ID and residential KYC details have been saved to our database and your course access is active.
                    </p>
                  </div>
                </div>

                <div className="bg-white rounded-xl border border-emerald-200/80 p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Student Registration ID
                    </span>
                    <span className="font-mono font-bold text-[#123D32]">{resolvedRegId}</span>
                  </div>
                  {studentIdNumber.trim() && (
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                        Institution / Roll ID
                      </span>
                      <span className="font-mono font-bold text-slate-800">{studentIdNumber.trim()}</span>
                    </div>
                  )}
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
            <form onSubmit={handleSubmit} className="space-y-5 text-xs">
              {errorMsg && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-medium flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {/* Section 1: Identity */}
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200 pb-1.5">
                  <User className="w-3.5 h-3.5 text-[#123D32]" />
                  <span>1. Student Identity &amp; Contact</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Full Name *</label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Full legal name"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                      <Mail className="w-3 h-3 text-slate-400" />
                      <span>Email Address *</span>
                    </label>
                    <input
                      type="email"
                      required
                      value={emailAddress}
                      onChange={(e) => setEmailAddress(e.target.value)}
                      placeholder="student@example.com"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                      <Phone className="w-3 h-3 text-slate-400" />
                      <span>Mobile Number (10 Digits) *</span>
                    </label>
                    <input
                      type="tel"
                      required
                      inputMode="numeric"
                      maxLength={10}
                      value={mobileNumber}
                      onChange={(e) => setMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="10-digit primary mobile"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Alternative Mobile (Optional)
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
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                      <IdCard className="w-3 h-3 text-slate-400" />
                      <span>Student / Roll / College ID (Optional)</span>
                    </label>
                    <input
                      type="text"
                      value={studentIdNumber}
                      onChange={(e) => setStudentIdNumber(e.target.value)}
                      placeholder="USN / Roll No. / Institution ID"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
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
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* Section 2: Address & State */}
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-slate-200 pb-1.5">
                  <MapPin className="w-3.5 h-3.5 text-[#123D32]" />
                  <span>2. Residential Address &amp; State (KYC Database Record)</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Home / Building Address *</label>
                    <input
                      type="text"
                      required
                      value={homeAddress}
                      onChange={(e) => setHomeAddress(e.target.value)}
                      placeholder="House / Building Name"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Flat / Door Number</label>
                    <input
                      type="text"
                      value={houseNumber}
                      onChange={(e) => setHouseNumber(e.target.value)}
                      placeholder="e.g., Flat 204 / Door No. 12"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-bold text-slate-700 mb-1">Street / Area / Locality *</label>
                    <input
                      type="text"
                      required
                      value={streetAddress}
                      onChange={(e) => setStreetAddress(e.target.value)}
                      placeholder="Street / Main Road / Landmark"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">City / Town *</label>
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
                    <label className="block font-bold text-slate-700 mb-1">District</label>
                    <input
                      type="text"
                      value={district}
                      onChange={(e) => setDistrict(e.target.value)}
                      placeholder="District"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">State / Union Territory *</label>
                    <select
                      required
                      value={state}
                      onChange={(e) => setState(e.target.value)}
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
                    <label className="block font-bold text-slate-700 mb-1">Pin Code (6 Digits) *</label>
                    <input
                      type="text"
                      required
                      inputMode="numeric"
                      maxLength={6}
                      value={pincode}
                      onChange={(e) => setPincode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="e.g., 560001"
                      className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                    />
                  </div>
                </div>
              </div>

              {/* Section 3: Academic & Preferences */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">School / College / Company</label>
                  <input
                    type="text"
                    value={schoolCollegeName}
                    onChange={(e) => setSchoolCollegeName(e.target.value)}
                    placeholder="Institution name"
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Current Qualification / Class</label>
                  <input
                    type="text"
                    value={currentQualification}
                    onChange={(e) => setCurrentQualification(e.target.value)}
                    placeholder="e.g., B.Tech, Class 12, Graduate"
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Preferred Language</label>
                  <select
                    value={preferredLanguage}
                    onChange={(e) => setPreferredLanguage(e.target.value)}
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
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
                    className="w-full px-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#123D32] focus:bg-white"
                  >
                    <option value="Hybrid / Practical Labs">Hybrid / Practical Labs</option>
                    <option value="Recorded Lessons">Recorded Lessons (Self-Paced)</option>
                    <option value="Online Live Classes">Online Live Classes</option>
                  </select>
                </div>
              </div>

              {/* Minor Guardian Details */}
              {isMinor && (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 space-y-3">
                  <div className="font-bold text-amber-900">
                    Parent / Guardian Consent (Required for Students Under 18)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      required
                      value={parentName}
                      onChange={(e) => setParentName(e.target.value)}
                      placeholder="Guardian Full Name *"
                      className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-slate-900"
                    />
                    <input
                      type="tel"
                      required
                      inputMode="numeric"
                      maxLength={10}
                      value={parentMobile}
                      onChange={(e) => setParentMobile(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="Guardian 10-Digit Mobile *"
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
                      I am the parent / legal guardian and approve this minor learner&apos;s KYC enrollment.
                    </span>
                  </label>
                </div>
              )}

              {/* Consent */}
              <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentAccepted}
                  onChange={(e) => setConsentAccepted(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#123D32]"
                />
                <span className="text-[11px] text-slate-700 leading-relaxed">
                  I agree to store my Student KYC details in the OpenFrame database for course access and Admin certification verification under the DPDP Act 2023. I understand I can contact the Admin directly after completing the course to obtain my certificate.
                </span>
              </label>

              {/* Submit */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  <ShieldCheck className="w-4 h-4 text-[#123D32] shrink-0" />
                  <span>Direct KYC Access · Contact Admin for Certificate</span>
                </div>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-6 py-3 rounded-xl bg-[#123D32] hover:bg-[#0D2E25] text-white font-bold text-xs inline-flex items-center justify-center gap-2 shadow-md cursor-pointer disabled:opacity-60"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Submitting Student KYC...</span>
                    </>
                  ) : (
                    <>
                      <span>Complete KYC &amp; Unlock Course</span>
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
