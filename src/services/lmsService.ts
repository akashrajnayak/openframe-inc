import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  runTransaction
} from 'firebase/firestore';
import QRCode from 'qrcode';
import { jsPDF } from 'jspdf';
import { auth, db, handleFirestoreError, OperationType, uploadDocumentToStorage, stripUndefinedDeep } from './firebase';
import { getActiveAdminBearerToken } from '../context/AuthContext';
import { standaloneMockService, standaloneApiFetch } from './standaloneMockService';
import { buildCourseAccessUrl } from '../utils/adminContact';
import {
  StudentProgressRecord,
  VideoLearningSession,
  QuizAttempt,
  QuizConfigDoc,
  PracticalProjectDefinition,
  ProjectSubmission,
  StudentPresentation,
  TeacherEvaluation,
  IssuedCertificate,
  LmsNotification,
  LmsLesson,
  CourseModuleDoc,
  CourseEnrollment,
  CourseAccessLink,
  CertificateEligibilityStatus,
  LmsGlobalSettings,
  CertificateTemplate,
  ParentStudentLink,
  StudentProfile,
  TeacherProfile,
  MarketplaceCourse,
  LearningStage,
  CertificateType,
  CourseApprovalQueueItem,
  StudentLessonNote,
  StudentLessonBookmark,
  SearchHistoryEntry,
  ConsentRecord,
  AiLearningPath,
  ContentReport,
  ApiUsageTelemetry,
  QaSavedRecord,
  RecommendationAnalyticsEvent,
  AdminStudentRecord,
  AdminStudentNotification,
  AdminStudentIntelligenceReport,
  LearningAbilityTier,
  StudentRegistration,
} from '../types';
import { quinnAiService } from './quinnAiService';
import { aiPathToMarketplaceCourse, cacheModeledCourse } from './marketplaceService';
import {
  compute90PercentCoursePricing,
  validateCertificateAddressDetails,
  type CertificateAddressDetails,
} from '../utils/pricingEngine';

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
}

const DEFAULT_GLOBAL_SETTINGS: LmsGlobalSettings = {
  id: 'global',
  quinnPersona: 'Socratic Mentor & Technical Architect',
  defaultBasicCount: 5,
  defaultIntermediateCount: 5,
  defaultAdvancedCount: 5,
  defaultPassingScore: 70,
  defaultMaxRetakes: 5,
  requireVideoCompletionConfirmation: true,
  youtubePreferredChannels: 'MIT OpenCourseWare, Stanford Online, freeCodeCamp.org, DeepLearning.AI, Harvard CS50, 3Blue1Brown',
  youtubeMaxRecommendations: 3,
  youtubeSafeSearch: 'strict',
  requireAdminCertApproval: true,
  updatedAt: new Date().toISOString(),
};

const DEFAULT_CERT_TEMPLATE: CertificateTemplate = {
  id: 'default_2026',
  name: 'OpenFrame Academic Distinction Seal',
  accreditationLine: 'OpenFrame IT Solutions Private Limited in association with HopeNest Global Foundation',
  credentialTitle: 'Certificate of Applied Mastery',
  authorizedSignatoryName: 'Academic Director & CTO',
  authorizedSignatoryTitle: 'OpenFrame Education Council',
  requireAdminApprovalBeforeIssue: true,
  accentColor: '#1d4ed8',
  updatedAt: new Date().toISOString(),
};

export class LmsService {
  // -------------------------------------------------------------
  // 1. Course Enrollment & Progress (8-Stage Tracking)
  // -------------------------------------------------------------
  async updateStudentProfile(uid: string, partial: Partial<StudentProfile>): Promise<StudentProfile | null> {
    if (!uid) return null;
    const now = new Date().toISOString();
    try {
      await setDoc(
        doc(db, 'student_profiles', uid),
        stripUndefinedDeep({ ...partial, uid, updatedAt: now }),
        { merge: true }
      );
      const snap = await getDoc(doc(db, 'student_profiles', uid));
      return snap.exists() ? ({ id: snap.id, ...(snap.data() as any) } as StudentProfile) : null;
    } catch {
      return null;
    }
  }

  async enrollStudentInCourse(
    course: MarketplaceCourse,
    student: {
      uid: string;
      fullName: string;
      email: string;
      registrationNumber?: string;
      studentIdNumber?: string;
      dob?: string;
      city?: string;
      district?: string;
      institution?: string;
      educationLevel?: string;
      degreeOrClass?: string;
      parentName?: string;
      parentMobile?: string;
      consentAccepted?: boolean;
      addressDetails?: Partial<CertificateAddressDetails>;
    },
    paymentStatusOverride?: CourseEnrollment['paymentStatus'],
    feeAmountOverride?: number
  ): Promise<{ enrollment: CourseEnrollment; progress: StudentProgressRecord }> {
    const now = new Date().toISOString();
    const enrollmentId = sanitizeId(`${student.uid}_${course.id}`);
    const regNo = student.registrationNumber || `OF-STU-${student.uid.slice(0, 6).toUpperCase()}`;
    const priced = compute90PercentCoursePricing({
      rawPrice: feeAmountOverride !== undefined ? feeAmountOverride : course.price,
      category: course.category,
      categoryGroup: course.categoryGroup,
      title: course.title,
      level: course.level,
      pricingTier: course.pricingTier,
    });
    const resolvedFee =
      feeAmountOverride !== undefined && Number(feeAmountOverride) > 0
        ? Math.round(Number(feeAmountOverride))
        : course.price > 0
        ? Math.round(Number(course.price))
        : priced.finalPriceInr;

    const isEntryVerifiedPaid = (e?: CourseEnrollment | null): boolean =>
      this.isVerifiedPaidEnrollment(e);

    // Local write-through cache helper so admin-approved course unlock is instant even if Firestore lags
    const readCachedEnrollments = (uid: string): CourseEnrollment[] => {
      if (typeof window === 'undefined' || !uid) return [];
      try {
        const raw = localStorage.getItem(`openframe_verified_enrollments_v1_${uid}`);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };
    const writeCachedEnrollment = (uid: string, entry: CourseEnrollment) => {
      if (typeof window === 'undefined' || !uid) return;
      try {
        const list = readCachedEnrollments(uid);
        const idx = list.findIndex((e) => e.courseId.toLowerCase() === entry.courseId.toLowerCase() || e.id === entry.id);
        if (idx >= 0) {
          const prev = list[idx];
          const keepApproved = isEntryVerifiedPaid(prev) && !isEntryVerifiedPaid(entry);
          list[idx] = {
            ...prev,
            ...entry,
            status: keepApproved ? prev.status : entry.status,
            paymentStatus: keepApproved ? prev.paymentStatus : entry.paymentStatus,
            adminApprovedBy: keepApproved ? prev.adminApprovedBy : entry.adminApprovedBy,
            adminApprovedAt: keepApproved ? prev.adminApprovedAt : entry.adminApprovedAt,
            accessGrantMethod: keepApproved ? prev.accessGrantMethod : entry.accessGrantMethod,
            accessLinkToken: keepApproved ? prev.accessLinkToken : entry.accessLinkToken,
            accessLinkStatus: keepApproved ? prev.accessLinkStatus : entry.accessLinkStatus,
          } as CourseEnrollment;
        } else {
          list.unshift(entry);
        }
        localStorage.setItem(`openframe_verified_enrollments_v1_${uid}`, JSON.stringify(list.slice(0, 100)));
      } catch {
        // ignore storage quota errors
      }
    };

    // Check existing enrollment or student profile for assigned teacher
    let assignedTeacherId = '';
    let assignedTeacherName = '';
    try {
      const stuSnap = await getDoc(doc(db, 'student_profiles', student.uid));
      const existingData = stuSnap.exists() ? (stuSnap.data() as StudentProfile) : undefined;
      if (existingData) {
        assignedTeacherId = existingData.assignedTeacherId || '';
        assignedTeacherName = existingData.assignedTeacherName || '';
      }
      const existingCourses = new Set(existingData?.enrolledCourseIds || []);
      existingCourses.add(course.id);
      const profileUpdate: Record<string, any> = {
        uid: student.uid,
        studentId: student.uid,
        registrationNumber: regNo,
        fullName: student.fullName,
        email: student.email,
        enrolledCourseIds: Array.from(existingCourses),
        updatedAt: now,
      };
      if (student.studentIdNumber?.trim()) profileUpdate.studentIdNumber = student.studentIdNumber.trim();
      if (student.dob?.trim()) profileUpdate.dob = student.dob.trim();
      if (student.city?.trim()) profileUpdate.city = student.city.trim();
      if (student.district?.trim()) profileUpdate.district = student.district.trim();
      if (student.institution?.trim()) profileUpdate.institution = student.institution.trim();
      if (student.educationLevel?.trim()) profileUpdate.educationLevel = student.educationLevel.trim();
      if (student.degreeOrClass?.trim()) profileUpdate.degreeOrClass = student.degreeOrClass.trim();
      if (student.parentName?.trim()) profileUpdate.parentName = student.parentName.trim();
      if (student.parentMobile?.trim()) profileUpdate.parentMobile = student.parentMobile.trim();
      if (student.addressDetails) {
        const ad = student.addressDetails;
        if (ad.homeAddress) profileUpdate.homeAddress = ad.homeAddress.trim();
        if (ad.flatNumber) {
          profileUpdate.flatNumber = ad.flatNumber.trim();
          profileUpdate.houseNumber = ad.flatNumber.trim();
        }
        if (ad.streetAddress) profileUpdate.streetAddress = ad.streetAddress.trim();
        if (ad.pincode) profileUpdate.pincode = ad.pincode.trim();
        if (ad.mobileNumber) profileUpdate.mobileNumber = ad.mobileNumber.trim();
        if (ad.alternativeMobileNumber) profileUpdate.alternativeMobileNumber = ad.alternativeMobileNumber.trim();
        if (ad.state) profileUpdate.state = ad.state.trim();
      }
      await setDoc(doc(db, 'student_profiles', student.uid), stripUndefinedDeep(profileUpdate), { merge: true });
    } catch {
      // Non-blocking if profile read/write restricted
    }

    // Preserve any existing Paid/Scholarship status rather than downgrading to Pending
    let existingEnrollment: CourseEnrollment | null =
      readCachedEnrollments(student.uid).find((e) => e.courseId.toLowerCase() === course.id.toLowerCase() || e.id === enrollmentId) || null;
    try {
      const existingSnap = await getDoc(doc(db, 'course_enrollments', enrollmentId));
      if (existingSnap.exists()) {
        existingEnrollment = { id: existingSnap.id, ...(existingSnap.data() as any) } as CourseEnrollment;
      }
    } catch {
      // Fall back to cached enrollment if Firestore read is temporarily unavailable
    }

    const existingIsVerified = isEntryVerifiedPaid(existingEnrollment);
    const effectivePaymentStatus: CourseEnrollment['paymentStatus'] = (() => {
      if (paymentStatusOverride === 'Scholarship') {
        return 'Scholarship';
      }
      if (existingIsVerified && existingEnrollment) {
        return existingEnrollment.paymentStatus;
      }
      return 'Pending';
    })();

    const ad = student.addressDetails || {};
    const combinedAddress = [ad.flatNumber, ad.homeAddress, ad.streetAddress, student.city, ad.state, ad.pincode]
      .map((s) => (s || '').trim())
      .filter(Boolean)
      .join(', ');

    const enrollment: CourseEnrollment = {
      ...(existingEnrollment || {}),
      id: enrollmentId,
      studentId: student.uid,
      studentName: student.fullName,
      studentEmail: student.email,
      studentPhone: ad.mobileNumber || existingEnrollment?.studentPhone || undefined,
      mobileNumber: ad.mobileNumber || existingEnrollment?.mobileNumber || undefined,
      alternativeMobileNumber: ad.alternativeMobileNumber || existingEnrollment?.alternativeMobileNumber || undefined,
      dob: student.dob || existingEnrollment?.dob || undefined,
      city: student.city || existingEnrollment?.city || undefined,
      district: student.district || existingEnrollment?.district || undefined,
      institution: student.institution || existingEnrollment?.institution || undefined,
      educationLevel: student.educationLevel || existingEnrollment?.educationLevel || undefined,
      degreeOrClass: student.degreeOrClass || existingEnrollment?.degreeOrClass || undefined,
      parentName: student.parentName || existingEnrollment?.parentName || undefined,
      parentMobile: student.parentMobile || existingEnrollment?.parentMobile || undefined,
      consentAccepted: student.consentAccepted ?? existingEnrollment?.consentAccepted ?? true,
      homeAddress: ad.homeAddress || existingEnrollment?.homeAddress || undefined,
      flatNumber: ad.flatNumber || existingEnrollment?.flatNumber || undefined,
      streetAddress: ad.streetAddress || existingEnrollment?.streetAddress || undefined,
      address: combinedAddress || existingEnrollment?.address || undefined,
      pincode: ad.pincode || existingEnrollment?.pincode || undefined,
      state: ad.state || existingEnrollment?.state || undefined,
      registrationNumber: regNo,
      studentIdNumber: student.studentIdNumber?.trim() || existingEnrollment?.studentIdNumber || undefined,
      courseId: course.id,
      courseTitle: course.title,
      courseCategory: course.category || existingEnrollment?.courseCategory || undefined,
      teacherId: assignedTeacherId || existingEnrollment?.teacherId || undefined,
      teacherName: assignedTeacherName || existingEnrollment?.teacherName || undefined,
      status: existingIsVerified
        ? existingEnrollment!.status
        : effectivePaymentStatus === 'Scholarship'
        ? 'Active'
        : 'Pending Verification',
      paymentStatus: effectivePaymentStatus,
      feeAmount: resolvedFee,
      marketBenchmarkPrice: priced.marketBenchmarkPrice,
      discountPercent: priced.discountPercent,
      enrolledAt: existingEnrollment?.enrolledAt || now,
      updatedAt: now,
    } as CourseEnrollment;

    // Immediately store in localStorage (standalone mock store + write-through cache)
    writeCachedEnrollment(student.uid, enrollment);
    standaloneMockService.saveEnrollment(enrollment);
    standaloneMockService.saveUserData(student.uid, {
      fullName: student.fullName,
      email: student.email,
      phone: ad.mobileNumber || undefined,
    });

    try {
      const shouldWriteDoc =
        !existingEnrollment ||
        Boolean(ad.homeAddress || ad.mobileNumber || ad.state);

      if (shouldWriteDoc && !student.uid.startsWith('local_learner_')) {
        try {
          const safeDoc: Record<string, any> = { ...enrollment };
          if (!existingIsVerified) {
            delete safeDoc.adminApprovedBy;
            delete safeDoc.adminApprovedAt;
            delete safeDoc.adminReviewNote;
            delete safeDoc.accessLinkToken;
            delete safeDoc.accessLinkStatus;
          }
          await setDoc(doc(db, 'course_enrollments', enrollmentId), stripUndefinedDeep(safeDoc), { merge: true });
        } catch (writeErr) {
          console.warn('Firestore enrollment mirror skipped (saved locally):', writeErr);
        }
        if (!existingEnrollment) {
          await this.createNotification({
            id: `notif_${Date.now()}_enr`,
            recipientId: student.uid,
            recipientEmail: student.email,
            recipientRole: 'STUDENT',
            type: 'new_lesson',
            title: `Course Access Requested: ${course.title}`,
            message:
              'Contact OpenFrame Admin (+91-6362163070) to verify your enrollment and receive your personal WhatsApp Course Access Link.',
            actionUrl: `/learn/${encodeURIComponent(course.id)}`,
            createdAt: now,
            read: false,
          }).catch(() => {});
        }
      }

      // Also record a student_registrations KYC entry so Admin receives every enrolled student's full KYC details (even guest/standalone learners)
      if (student.fullName && student.email) {
        const kycRegId = sanitizeId(`kyc_${enrollmentId}_${Date.now().toString(36)}`);
        await setDoc(
          doc(db, 'student_registrations', kycRegId),
          stripUndefinedDeep({
            id: kycRegId,
            fullName: student.fullName.trim(),
            mobileNumber: (ad.mobileNumber || '').trim(),
            alternativeMobileNumber: (ad.alternativeMobileNumber || '').trim() || undefined,
            emailAddress: student.email.trim(),
            dob: (student.dob || '').trim(),
            country: 'India',
            state: (ad.state || '').trim(),
            district: (student.district || student.city || '').trim(),
            city: (student.city || '').trim(),
            homeAddress: (ad.homeAddress || '').trim() || undefined,
            houseNumber: (ad.flatNumber || '').trim() || undefined,
            streetAddress: (ad.streetAddress || '').trim() || undefined,
            pincode: (ad.pincode || '').trim() || undefined,
            studentIdNumber: student.studentIdNumber?.trim() || undefined,
            registrationNumber: regNo,
            schoolCollegeName: (student.institution || 'OpenFrame Academy Learner').trim(),
            currentClassQualification: (student.degreeOrClass || student.educationLevel || 'Learner').trim(),
            interestedCourse: course.title,
            parentName: student.parentName?.trim() || undefined,
            parentMobile: student.parentMobile?.trim() || undefined,
            preferredLearningMode: 'Hybrid / Practical Labs',
            consentAccepted: true,
            registeredAt: now,
            status: 'Enrolled',
          })
        ).catch(() => {
          // Non-blocking if offline
        });
      }
    } catch (err) {
      console.warn('Enrollment saved locally in browser storage; remote sync skipped:', err);
    }

    const totalMandatoryLessons = Math.max(
      1,
      course.modules?.reduce((acc, m) => acc + Math.max(1, m.lessons?.length || 1), 0) || 3
    );

    const progress = await this.getStudentProgress(course.id, student.uid, {
      fullName: student.fullName,
      email: student.email,
      registrationNumber: regNo,
      courseTitle: course.title,
      courseDuration: course.duration,
      totalMandatoryLessons,
    });

    return { enrollment, progress };
  }

  async getStudentEnrollments(studentUid: string, studentEmail?: string): Promise<CourseEnrollment[]> {
    const isVerifiedPaid = (e?: CourseEnrollment | null) =>
      this.isVerifiedPaidEnrollment(e);
    let cached: CourseEnrollment[] = [];
    if (typeof window !== 'undefined' && studentUid) {
      const cacheKey = `openframe_verified_enrollments_v1_${studentUid}`;
      try {
        const raw = localStorage.getItem(cacheKey);
        const parsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed)) {
          const cleaned = parsed.filter((item: CourseEnrollment) => {
            if (!item) return false;
            if (item.paymentStatus === 'Paid' && !this.isVerifiedPaidEnrollment(item)) return false;
            return true;
          });
          if (cleaned.length !== parsed.length) {
            localStorage.setItem(cacheKey, JSON.stringify(cleaned));
          }
          cached = cleaned;
        }
      } catch {
        cached = [];
      }
      const standaloneList = standaloneMockService.getEnrollments(studentUid);
      if (standaloneList.length > 0) {
        cached = [...standaloneList, ...cached];
      }
    }

    let remote: CourseEnrollment[] = [];
    const cleanEmail = (studentEmail || '').trim();

    // Always check server-backed course access status (covers both guest & signed-in approvals)
    try {
      const params = new URLSearchParams();
      if (studentUid) params.set('studentId', studentUid);
      if (cleanEmail) params.set('email', cleanEmail);
      const statusRes = await fetch(`/api/course-access/status?${params.toString()}`);
      if (statusRes.ok) {
        const statusData = await statusRes.json().catch(() => null);
        if (statusData?.ok && Array.isArray(statusData.enrollments)) {
          remote = [...(statusData.enrollments as CourseEnrollment[]), ...remote];
        }
      }
    } catch {
      // non-blocking
    }

    if (!studentUid.startsWith('local_learner_')) {
      try {
        const queriesToRun = [
          getDocs(
            query(
              collection(db, 'course_enrollments'),
              where('studentId', '==', studentUid),
              limit(100)
            )
          ).catch(() => null),
        ];
        if (cleanEmail) {
          queriesToRun.push(
            getDocs(
              query(
                collection(db, 'course_enrollments'),
                where('studentEmail', '==', cleanEmail),
                limit(100)
              )
            ).catch(() => null)
          );
          if (cleanEmail.toLowerCase() !== cleanEmail) {
            queriesToRun.push(
              getDocs(
                query(
                  collection(db, 'course_enrollments'),
                  where('studentEmail', '==', cleanEmail.toLowerCase()),
                  limit(100)
                )
              ).catch(() => null)
            );
          }
        }
        const snaps = await Promise.all(queriesToRun);
        const seenDocIds = new Set<string>();
        const collected: CourseEnrollment[] = [];
        for (const snap of snaps) {
          if (!snap) continue;
          for (const d of snap.docs) {
            if (seenDocIds.has(d.id)) continue;
            seenDocIds.add(d.id);
            collected.push({ id: d.id, ...(d.data() as any) } as CourseEnrollment);
          }
        }
        remote = collected.filter((item) => {
          if (!item) return false;
          if (item.paymentStatus === 'Paid' && !this.isVerifiedPaidEnrollment(item)) return false;
          return true;
        });
      } catch (err) {
        console.warn('Using local enrollment records (remote unavailable):', err);
      }
    }

    // Merge remote & local cache, preferring Admin-approved / verified Scholarship records
    const mergedByCourse = new Map<string, CourseEnrollment>();
    for (const item of [...cached, ...remote]) {
      if (!item?.courseId) continue;
      const key = item.courseId.toLowerCase();
      const prev = mergedByCourse.get(key);
      if (!prev) {
        mergedByCourse.set(key, item);
      } else {
        const prevPaid = isVerifiedPaid(prev);
        const currPaid = isVerifiedPaid(item);
        if (currPaid && !prevPaid) {
          mergedByCourse.set(key, item);
        } else if (prevPaid && !currPaid) {
          // If remote explicitly rejected/suspended a previously cached record, honor remote status
          if (['Rejected', 'Suspended', 'Cancelled'].includes(String(item.status || ''))) {
            mergedByCourse.set(key, item);
          } else {
            mergedByCourse.set(key, {
              ...item,
              status: prev.status,
              paymentStatus: prev.paymentStatus,
              adminApprovedBy: prev.adminApprovedBy,
              adminApprovedAt: prev.adminApprovedAt,
              adminReviewNote: prev.adminReviewNote,
              accessGrantMethod: prev.accessGrantMethod,
              accessLinkToken: prev.accessLinkToken,
              accessLinkStatus: prev.accessLinkStatus,
              accessLinkCreatedAt: prev.accessLinkCreatedAt,
              accessLinkRedeemedAt: prev.accessLinkRedeemedAt,
            } as CourseEnrollment);
          }
        } else {
          mergedByCourse.set(key, item);
        }
      }
    }

    return Array.from(mergedByCourse.values());
  }

  public purgeInvalidLocalEnrollment(studentUid: string, courseId: string): void {
    if (typeof window === 'undefined' || !studentUid || !courseId) return;
    const targetCourse = courseId.toLowerCase();
    try {
      const cacheKey = `openframe_verified_enrollments_v1_${studentUid}`;
      const raw = localStorage.getItem(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const filtered = parsed.filter(
            (e: any) => String(e?.courseId || '').toLowerCase() !== targetCourse
          );
          localStorage.setItem(cacheKey, JSON.stringify(filtered));
        }
      }
    } catch {
      // ignore storage errors
    }
    try {
      const storeKey = `openframe_enrollments_v1_${studentUid}`;
      const raw = localStorage.getItem(storeKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const filtered = parsed.filter(
            (e: any) => String(e?.courseId || '').toLowerCase() !== targetCourse
          );
          localStorage.setItem(storeKey, JSON.stringify(filtered));
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  public isAdminApprovedCourseAccess(enrollment?: CourseEnrollment | null): boolean {
    if (!enrollment) return false;
    const status = String(enrollment.status || '');
    if (['Suspended', 'Rejected', 'Cancelled'].includes(status)) return false;
    if (enrollment.accessLinkStatus === 'revoked') return false;
    return (
      (status === 'Approved' || status === 'Active') &&
      Boolean(enrollment.adminApprovedBy && String(enrollment.adminApprovedBy).trim()) &&
      Boolean(enrollment.adminApprovedAt && String(enrollment.adminApprovedAt).trim())
    );
  }

  public isPendingCourseAccessRequest(enrollment?: CourseEnrollment | null): boolean {
    if (!enrollment) return false;
    if (this.isVerifiedPaidEnrollment(enrollment)) return false;
    const status = String(enrollment.status || '');
    return status === 'Pending Verification' || status === 'Submitted' || status === 'Pending Payment';
  }

  public isVerifiedPaidEnrollment(enrollment?: CourseEnrollment | null): boolean {
    if (!enrollment) return false;
    const blockedStatuses = ['Suspended', 'Rejected', 'Cancelled'];
    if (blockedStatuses.includes(String(enrollment.status || ''))) return false;
    if (enrollment.accessLinkStatus === 'revoked') return false;
    if (this.isAdminApprovedCourseAccess(enrollment)) {
      return true;
    }
    if (enrollment.paymentStatus === 'Scholarship') {
      return true;
    }
    return false;
  }

  public hasVerifiedCourseAccess(enrollment?: CourseEnrollment | null): boolean {
    return this.isVerifiedPaidEnrollment(enrollment);
  }

  async submitCourseAccessRequest(
    course: MarketplaceCourse,
    student: {
      uid: string;
      fullName: string;
      email: string;
      registrationNumber?: string;
      studentIdNumber?: string;
      dob?: string;
      city?: string;
      district?: string;
      institution?: string;
      educationLevel?: string;
      degreeOrClass?: string;
      parentName?: string;
      parentMobile?: string;
      consentAccepted?: boolean;
      addressDetails?: Partial<CertificateAddressDetails>;
    },
    accessRequestNote?: string
  ): Promise<{ enrollment: CourseEnrollment; alreadyApproved: boolean }> {
    const now = new Date().toISOString();
    const enrollmentId = sanitizeId(`${student.uid}_${course.id}`);
    const regNo =
      student.registrationNumber ||
      `OF-STU-${student.uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase() || Math.floor(100000 + Math.random() * 900000)}`;
    const priced = compute90PercentCoursePricing({
      rawPrice: course.price,
      category: course.category,
      categoryGroup: course.categoryGroup,
      title: course.title,
      level: course.level,
      pricingTier: course.pricingTier,
    });
    const resolvedFee = course.price > 0 ? Math.round(Number(course.price)) : priced.finalPriceInr;

    const existingList = await this.getStudentEnrollments(student.uid, student.email);
    const existing =
      existingList.find(
        (e) => e.courseId.toLowerCase() === course.id.toLowerCase() || e.id === enrollmentId
      ) || null;

    if (existing && this.isVerifiedPaidEnrollment(existing)) {
      return { enrollment: existing, alreadyApproved: true };
    }

    const ad = student.addressDetails || {};
    const combinedAddress = [ad.flatNumber, ad.homeAddress, ad.streetAddress, student.city, ad.state, ad.pincode]
      .map((s) => (s || '').trim())
      .filter(Boolean)
      .join(', ');
    const cleanNote = (accessRequestNote || '').trim().slice(0, 500) || undefined;
    const cleanEmail = (student.email || '').trim().toLowerCase();
    const cleanName = (student.fullName || 'OpenFrame Learner').trim();

    const enrollment: CourseEnrollment = {
      ...(existing || {}),
      id: enrollmentId,
      studentId: student.uid,
      studentName: cleanName,
      studentEmail: cleanEmail,
      studentPhone: ad.mobileNumber || existing?.studentPhone || undefined,
      mobileNumber: ad.mobileNumber || existing?.mobileNumber || undefined,
      alternativeMobileNumber: ad.alternativeMobileNumber || existing?.alternativeMobileNumber || undefined,
      dob: student.dob || existing?.dob || undefined,
      city: student.city || existing?.city || undefined,
      district: student.district || existing?.district || undefined,
      institution: student.institution || existing?.institution || undefined,
      educationLevel: student.educationLevel || existing?.educationLevel || undefined,
      degreeOrClass: student.degreeOrClass || existing?.degreeOrClass || undefined,
      parentName: student.parentName || existing?.parentName || undefined,
      parentMobile: student.parentMobile || existing?.parentMobile || undefined,
      consentAccepted: student.consentAccepted ?? true,
      homeAddress: ad.homeAddress || existing?.homeAddress || undefined,
      flatNumber: ad.flatNumber || existing?.flatNumber || undefined,
      streetAddress: ad.streetAddress || existing?.streetAddress || undefined,
      address: combinedAddress || existing?.address || undefined,
      pincode: ad.pincode || existing?.pincode || undefined,
      state: ad.state || existing?.state || undefined,
      registrationNumber: regNo,
      studentIdNumber: student.studentIdNumber?.trim() || existing?.studentIdNumber || undefined,
      courseId: course.id,
      courseTitle: course.title,
      courseCategory: course.category || existing?.courseCategory || undefined,
      status: 'Pending Verification',
      paymentStatus: 'Pending',
      feeAmount: resolvedFee,
      marketBenchmarkPrice: priced.marketBenchmarkPrice,
      discountPercent: priced.discountPercent,
      accessRequestNote: cleanNote,
      accessRequestedAt: now,
      accessGrantMethod: 'admin_approval',
      enrolledAt: existing?.enrolledAt || now,
      updatedAt: now,
    } as CourseEnrollment;

    // Save locally so the learner immediately sees Pending Verification state
    try {
      if (typeof window !== 'undefined' && student.uid) {
        const cacheKey = `openframe_verified_enrollments_v1_${student.uid}`;
        const raw = localStorage.getItem(cacheKey);
        const list: CourseEnrollment[] = raw ? JSON.parse(raw) : [];
        const idx = list.findIndex((e) => e.courseId.toLowerCase() === course.id.toLowerCase() || e.id === enrollmentId);
        if (idx >= 0) list[idx] = enrollment;
        else list.unshift(enrollment);
        localStorage.setItem(cacheKey, JSON.stringify(list.slice(0, 100)));
      }
      standaloneMockService.saveEnrollment(enrollment);
    } catch {
      // non-blocking
    }

    // Update student_profiles only when authenticated as this exact user
    const isAuthenticatedOwner = Boolean(
      auth.currentUser && auth.currentUser.uid === student.uid && !student.uid.startsWith('local_learner_')
    );
    if (isAuthenticatedOwner) {
      await setDoc(doc(db, 'student_profiles', student.uid), stripUndefinedDeep({
        uid: student.uid,
        studentId: student.uid,
        registrationNumber: regNo,
        fullName: cleanName,
        email: cleanEmail,
        mobileNumber: ad.mobileNumber || undefined,
        alternativeMobileNumber: ad.alternativeMobileNumber || undefined,
        homeAddress: ad.homeAddress || undefined,
        flatNumber: ad.flatNumber || undefined,
        streetAddress: ad.streetAddress || undefined,
        city: student.city || undefined,
        state: ad.state || undefined,
        pincode: ad.pincode || undefined,
        studentIdNumber: student.studentIdNumber?.trim() || undefined,
        updatedAt: now,
      }), { merge: true }).catch(() => {});
    }

    // ALWAYS persist to the Express backend server API so Admin Dashboard receives every
    // student course access request immediately across devices and for both Google & Username/Password Admin logins
    try {
      const serverPayload: Record<string, any> = { ...enrollment };
      delete serverPayload.adminApprovedBy;
      delete serverPayload.adminApprovedAt;
      delete serverPayload.adminReviewNote;
      delete serverPayload.accessLinkToken;
      delete serverPayload.accessLinkStatus;
      delete serverPayload.accessLinkCreatedAt;
      delete serverPayload.accessLinkRedeemedAt;
      delete serverPayload.verifiedServerSide;
      const serverRes = await fetch('/api/course-access/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(serverPayload),
      });
      if (serverRes.ok) {
        const serverData = await serverRes.json().catch(() => null);
        if (serverData?.alreadyApproved && serverData?.enrollment) {
          return { enrollment: serverData.enrollment as CourseEnrollment, alreadyApproved: true };
        }
      }
    } catch (err) {
      console.warn('Server course access request sync warning:', err);
    }

    // ALSO write to Firestore course_enrollments & notifications for BOTH signed-in AND guest learners
    // so Admin Dashboard receives every course access request live in real time.
    try {
      const studentSafePayload: Record<string, any> = { ...enrollment };
      delete studentSafePayload.adminApprovedBy;
      delete studentSafePayload.adminApprovedAt;
      delete studentSafePayload.adminReviewNote;
      delete studentSafePayload.accessLinkToken;
      delete studentSafePayload.accessLinkStatus;
      delete studentSafePayload.accessLinkCreatedAt;
      delete studentSafePayload.accessLinkRedeemedAt;
      delete studentSafePayload.verifiedServerSide;
      const cleanEnrollmentDoc = stripUndefinedDeep(studentSafePayload);

      try {
        await setDoc(doc(db, 'course_enrollments', enrollmentId), cleanEnrollmentDoc, { merge: isAuthenticatedOwner });
      } catch (firstWriteErr) {
        // Guest learners can only create new docs (not overwrite existing docs); fallback to a fresh unique doc ID
        if (!isAuthenticatedOwner) {
          const freshReqId = sanitizeId(`${enrollmentId}_${Date.now().toString(36)}`);
          await setDoc(doc(db, 'course_enrollments', freshReqId), {
            ...cleanEnrollmentDoc,
            id: freshReqId,
          });
        } else {
          throw firstWriteErr;
        }
      }

      // Notify Super Admin (akashrajnayak@gmail.com) in Firestore notifications collection
      const notifId = sanitizeId(`access_req_${enrollmentId}_${Date.now().toString(36)}`);
      await this.createNotification({
        id: notifId,
        recipientId: 'akashrajnayak@gmail.com',
        recipientEmail: 'akashrajnayak@gmail.com',
        recipientRole: 'ADMIN',
        type: 'course_access_request',
        title: `Course Access Request: ${cleanName} — ${course.title}`.slice(0, 195),
        message: `${cleanName}${cleanEmail ? ` (${cleanEmail})` : ''}${
          ad.mobileNumber ? ` · Mobile: ${ad.mobileNumber}` : ''
        } requested course access for "${course.title}" (₹${resolvedFee}).${
          cleanNote ? ` Note: ${cleanNote}` : ''
        } Open Admin → Course Approvals to approve and generate access link.`,
        actionUrl: '/admin/course-approvals',
        createdAt: now,
        read: false,
      });
    } catch (err) {
      console.warn('Firestore course access request write warning:', err);
    }

    // Also record in student_registrations (backup audit record)
    try {
      const kycRegId = sanitizeId(`access_${enrollmentId}_${Date.now().toString(36)}`);
      await setDoc(
        doc(db, 'student_registrations', kycRegId),
        stripUndefinedDeep({
          id: kycRegId,
          fullName: cleanName,
          mobileNumber: (ad.mobileNumber || '').trim(),
          alternativeMobileNumber: (ad.alternativeMobileNumber || '').trim() || undefined,
          emailAddress: cleanEmail || 'guest@openframe.learner',
          dob: (student.dob || '').trim(),
          country: 'India',
          state: (ad.state || '').trim(),
          district: (student.district || student.city || '').trim(),
          city: (student.city || '').trim(),
          homeAddress: (ad.homeAddress || '').trim() || undefined,
          houseNumber: (ad.flatNumber || '').trim() || undefined,
          streetAddress: (ad.streetAddress || '').trim() || undefined,
          pincode: (ad.pincode || '').trim() || undefined,
          studentIdNumber: student.studentIdNumber?.trim() || undefined,
          registrationNumber: regNo,
          schoolCollegeName: (student.institution || 'OpenFrame Academy Learner').trim(),
          currentClassQualification: (student.degreeOrClass || student.educationLevel || 'Learner').trim(),
          interestedCourse: course.title,
          courseId: course.id,
          feeAmount: resolvedFee,
          preferredLearningMode: 'Direct Admin Course Approval',
          adminNotes: cleanNote || `Course Access Request (${course.id})`,
          consentAccepted: true,
          registeredAt: now,
          status: 'Course Access Requested',
        })
      ).catch(() => {});
    } catch {
      // non-blocking
    }

    return { enrollment, alreadyApproved: false };
  }

  private async getAdminApiAuthHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const bearer = getActiveAdminBearerToken();
    if (bearer) {
      headers['Authorization'] = `Bearer ${bearer}`;
    }
    if (auth.currentUser) {
      try {
        const idToken = await auth.currentUser.getIdToken();
        if (idToken) {
          headers['X-Firebase-Id-Token'] = idToken;
          if (!headers['Authorization']) {
            headers['Authorization'] = `Bearer ${idToken}`;
          }
        }
      } catch {
        // non-blocking
      }
    }
    return headers;
  }

  async getCourseAccessRequests(): Promise<{
    pending: CourseEnrollment[];
    approved: CourseEnrollment[];
    rejected: CourseEnrollment[];
    all: CourseEnrollment[];
  }> {
    const byKey = new Map<string, CourseEnrollment>();
    const putRecord = (en: CourseEnrollment) => {
      if (!en || !en.courseId) return;
      const dedupeKey = en.id || `${en.studentId}_${en.courseId}`.toLowerCase();
      const prev = byKey.get(dedupeKey);
      if (!prev) {
        byKey.set(dedupeKey, en);
        return;
      }
      // Prefer Approved/Rejected over Pending, or newer updatedAt timestamp
      const prevFinal = this.isVerifiedPaidEnrollment(prev) || prev.status === 'Rejected';
      const nextFinal = this.isVerifiedPaidEnrollment(en) || en.status === 'Rejected';
      if (nextFinal && !prevFinal) {
        byKey.set(dedupeKey, en);
      } else if (prevFinal === nextFinal) {
        const prevTs = String(prev.updatedAt || prev.accessRequestedAt || prev.enrolledAt || '');
        const nextTs = String(en.updatedAt || en.accessRequestedAt || en.enrolledAt || '');
        if (nextTs > prevTs) {
          byKey.set(dedupeKey, en);
        }
      }
    };

    // 1. Server-backed course access requests (works for BOTH Username/Password AND Google Super Admin sessions)
    try {
      const headers = await this.getAdminApiAuthHeaders();
      if (headers['Authorization'] || headers['X-Firebase-Id-Token']) {
        const res = await fetch('/api/admin/course-access/requests', { headers });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.ok && Array.isArray(data.enrollments)) {
            (data.enrollments as CourseEnrollment[]).forEach((en) => putRecord(en));
          }
        }
      }
    } catch (err) {
      console.warn('Unable to read course access requests from server:', err);
    }

    // 2. Firestore course_enrollments (live cloud database when signed in via Google)
    try {
      const snap = await getDocs(query(collection(db, 'course_enrollments'), limit(500)));
      snap.docs.forEach((d) => putRecord({ id: d.id, ...(d.data() as any) } as CourseEnrollment));
    } catch (err) {
      console.warn('Unable to read course_enrollments from Firestore:', err);
    }

    // Fallback merge: include any legacy guest course access requests saved only in student_registrations
    try {
      const regSnap = await getDocs(query(collection(db, 'student_registrations'), limit(300)));
      const existingEmailCourseKeys = new Set(
        Array.from(byKey.values()).map((e) =>
          `${(e.studentEmail || e.registrationNumber || e.studentId || '').toLowerCase()}::${(e.courseTitle || e.courseId || '').toLowerCase()}`
        )
      );
      regSnap.docs.forEach((d) => {
        const reg = { id: d.id, ...(d.data() as any) } as any;
        if (reg.status !== 'Course Access Requested') return;
        const emailOrReg = String(reg.emailAddress && reg.emailAddress !== 'guest@openframe.learner' ? reg.emailAddress : reg.registrationNumber || reg.id).toLowerCase();
        const courseTitle = String(reg.interestedCourse || 'OpenFrame Course');
        const matchCourseId =
          String(reg.courseId || '').trim() ||
          (String(reg.adminNotes || '').match(/\(([^)]+)\)/)?.[1] || `OF-REQ-${reg.id.slice(0, 8)}`);
        const checkKey = `${emailOrReg}::${courseTitle.toLowerCase()}`;
        if (existingEmailCourseKeys.has(checkKey)) return;
        existingEmailCourseKeys.add(checkKey);
        putRecord({
          id: sanitizeId(`regreq_${reg.id}`),
          studentId: sanitizeId(`local_learner_${reg.registrationNumber || reg.id}`),
          studentName: reg.fullName || 'OpenFrame Student',
          studentEmail: reg.emailAddress === 'guest@openframe.learner' ? '' : (reg.emailAddress || ''),
          studentPhone: reg.mobileNumber || undefined,
          mobileNumber: reg.mobileNumber || undefined,
          alternativeMobileNumber: reg.alternativeMobileNumber || undefined,
          registrationNumber: reg.registrationNumber || reg.id,
          courseId: matchCourseId,
          courseTitle,
          status: 'Pending Verification',
          paymentStatus: 'Pending',
          feeAmount: typeof reg.feeAmount === 'number' ? reg.feeAmount : 300,
          accessRequestNote: reg.adminNotes || undefined,
          accessRequestedAt: reg.registeredAt || new Date().toISOString(),
          enrolledAt: reg.registeredAt || new Date().toISOString(),
          updatedAt: reg.registeredAt || new Date().toISOString(),
        } as CourseEnrollment);
      });
    } catch {
      // non-blocking
    }

    // Same-browser local cache merge (helpful when testing on the same device)
    try {
      const localEnrollments = standaloneMockService.getEnrollments();
      localEnrollments.forEach((en) => {
        if (this.isPendingCourseAccessRequest(en)) {
          putRecord(en);
        }
      });
    } catch {
      // non-blocking
    }

    const sorted = Array.from(byKey.values()).sort((a, b) =>
      String(b.accessRequestedAt || b.updatedAt || b.enrolledAt || '').localeCompare(
        String(a.accessRequestedAt || a.updatedAt || a.enrolledAt || '')
      )
    );

    const pending = sorted.filter((e) => this.isPendingCourseAccessRequest(e));
    const approved = sorted.filter((e) => this.isVerifiedPaidEnrollment(e));
    const rejected = sorted.filter((e) =>
      ['Rejected', 'Suspended', 'Cancelled'].includes(String(e.status || ''))
    );

    return { pending, approved, rejected, all: sorted };
  }

  async getAdminNotifications(adminEmail?: string): Promise<LmsNotification[]> {
    try {
      const snap = await getDocs(query(collection(db, 'notifications'), limit(100)));
      const cleanAdmin = (adminEmail || '').trim().toLowerCase();
      return snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as any) } as LmsNotification))
        .filter((n) => {
          const role = String(n.recipientRole || '').toUpperCase();
          const rec = String(n.recipientId || '').toLowerCase();
          return (
            role === 'ADMIN' ||
            n.type === 'course_access_request' ||
            rec === 'akashrajnayak@gmail.com' ||
            rec === 'admin@openframeitsolutions.com' ||
            (cleanAdmin && rec === cleanAdmin)
          );
        })
        .sort((a, b) =>
          String(b.createdAt || b.timestamp || '').localeCompare(String(a.createdAt || a.timestamp || ''))
        );
    } catch (err) {
      console.warn('Unable to fetch Admin notifications:', err);
      return [];
    }
  }

  private generateSecureAccessToken(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const bytes = new Uint8Array(28);
    if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    let body = '';
    for (let i = 0; i < bytes.length; i++) {
      body += alphabet[bytes[i] % alphabet.length];
    }
    return `ofk_${body}`;
  }

  private maskEmailHint(email?: string): string | undefined {
    const clean = (email || '').trim().toLowerCase();
    const at = clean.indexOf('@');
    if (at <= 1) return undefined;
    const local = clean.slice(0, at);
    const domain = clean.slice(at + 1);
    return `${local[0]}${'*'.repeat(Math.min(5, Math.max(2, local.length - 1)))}${local.slice(-1)}@${domain}`;
  }

  async getCourseAccessLinks(): Promise<CourseAccessLink[]> {
    const byToken = new Map<string, CourseAccessLink>();
    try {
      const headers = await this.getAdminApiAuthHeaders();
      if (headers['Authorization'] || headers['X-Firebase-Id-Token']) {
        const res = await fetch('/api/admin/course-access/requests', { headers });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.ok && Array.isArray(data.accessLinks)) {
            (data.accessLinks as CourseAccessLink[]).forEach((lnk) => {
              if (lnk?.tokenId) byToken.set(lnk.tokenId, lnk);
            });
          }
        }
      }
    } catch {
      // non-blocking
    }
    try {
      const snap = await getDocs(query(collection(db, 'course_access_links'), limit(300)));
      snap.docs.forEach((d) => {
        const lnk = { tokenId: d.id, ...(d.data() as any) } as CourseAccessLink;
        if (lnk?.tokenId && !byToken.has(lnk.tokenId)) {
          byToken.set(lnk.tokenId, lnk);
        }
      });
    } catch (err) {
      console.warn('Unable to read course_access_links:', err);
    }
    return Array.from(byToken.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
  }

  async approveCourseAccessByAdmin(params: {
    enrollmentId?: string;
    studentId?: string;
    studentName: string;
    studentEmail: string;
    mobileNumber?: string;
    registrationNumber?: string;
    courseId: string;
    courseTitle: string;
    feeAmount?: number;
    adminEmail: string;
    reviewNote?: string;
  }): Promise<{
    enrollment: CourseEnrollment;
    accessLink: CourseAccessLink;
    accessUrl: string;
  }> {
    const now = new Date().toISOString();
    const cleanEmail = (params.studentEmail || '').trim().toLowerCase();
    let resolvedStudentId = (params.studentId || '').trim();

    // If Admin is granting manually by email, look up student's UID in student_profiles if available
    if (!resolvedStudentId && cleanEmail) {
      try {
        const profSnap = await getDocs(
          query(collection(db, 'student_profiles'), where('email', '==', cleanEmail), limit(1))
        );
        if (!profSnap.empty) {
          resolvedStudentId = String((profSnap.docs[0].data() as any).uid || profSnap.docs[0].id);
        }
      } catch {
        // fallback to email-derived ID (student locks to their real UID upon clicking WhatsApp access link)
      }
    }
    if (!resolvedStudentId) {
      resolvedStudentId = sanitizeId(`email_${cleanEmail || Date.now()}`);
    }

    const docId = sanitizeId(params.enrollmentId || `${resolvedStudentId}_${params.courseId}`);
    let existing: CourseEnrollment | null = null;
    try {
      const snap = await getDoc(doc(db, 'course_enrollments', docId));
      if (snap.exists()) {
        existing = { id: snap.id, ...(snap.data() as any) } as CourseEnrollment;
      }
    } catch {
      // proceed with new/merge write
    }

    // Revoke any previous single-use token if regenerating/re-approving
    if (existing?.accessLinkToken) {
      await updateDoc(doc(db, 'course_access_links', existing.accessLinkToken), {
        status: 'revoked',
        revokedByAdmin: params.adminEmail,
        revokedAt: now,
      }).catch(() => {});
    }

    const regNo =
      params.registrationNumber ||
      existing?.registrationNumber ||
      `OF-STU-${resolvedStudentId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase() || Math.floor(100000 + Math.random() * 900000)}`;

    const tokenId = this.generateSecureAccessToken();
    const cleanName = params.studentName.trim() || existing?.studentName || 'OpenFrame Student';
    const cleanMobile = (params.mobileNumber || existing?.mobileNumber || existing?.studentPhone || '').trim() || undefined;
    const resolvedFee = typeof params.feeAmount === 'number' ? Math.round(params.feeAmount) : (existing?.feeAmount ?? 0);
    const resolvedNote = (params.reviewNote || 'Course access verified by Admin · Single-use WhatsApp access link generated').trim().slice(0, 580);

    const accessLink: CourseAccessLink = {
      tokenId,
      enrollmentId: docId,
      courseId: params.courseId,
      courseTitle: params.courseTitle || existing?.courseTitle || params.courseId,
      studentId: existing?.studentId || resolvedStudentId,
      studentName: cleanName,
      studentEmail: cleanEmail || existing?.studentEmail || undefined,
      studentMobile: cleanMobile,
      registrationNumber: regNo,
      feeAmount: resolvedFee,
      status: 'active',
      singleUse: true,
      createdByAdmin: params.adminEmail,
      createdAt: now,
      adminNote: resolvedNote,
    };

    let serverApproved = false;
    try {
      const headers = await this.getAdminApiAuthHeaders();
      if (headers['Authorization'] || headers['X-Firebase-Id-Token']) {
        const res = await fetch('/api/admin/course-access/approve', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            enrollmentId: docId,
            tokenId,
            studentId: existing?.studentId || resolvedStudentId,
            studentName: cleanName,
            studentEmail: cleanEmail || existing?.studentEmail || '',
            mobileNumber: cleanMobile,
            registrationNumber: regNo,
            courseId: params.courseId,
            courseTitle: params.courseTitle || existing?.courseTitle || params.courseId,
            feeAmount: resolvedFee,
            reviewNote: resolvedNote,
          }),
        });
        if (res.ok) {
          serverApproved = true;
        }
      }
    } catch (err) {
      console.warn('Server approval sync warning:', err);
    }

    let firestoreApproved = false;
    try {
      await setDoc(doc(db, 'course_access_links', tokenId), stripUndefinedDeep(accessLink));
      firestoreApproved = true;
    } catch (err) {
      if (!serverApproved) {
        handleFirestoreError(err, OperationType.CREATE, `course_access_links/${tokenId}`);
      }
    }

    const updatedEnrollment: CourseEnrollment = {
      ...(existing || {}),
      id: docId,
      studentId: existing?.studentId || resolvedStudentId,
      studentName: cleanName,
      studentEmail: cleanEmail || existing?.studentEmail || '',
      studentPhone: cleanMobile,
      mobileNumber: cleanMobile,
      registrationNumber: regNo,
      courseId: params.courseId,
      courseTitle: params.courseTitle || existing?.courseTitle || params.courseId,
      status: 'Approved',
      paymentStatus: existing?.paymentStatus === 'Paid' ? 'Paid' : 'Complimentary',
      feeAmount: resolvedFee,
      accessGrantMethod: 'admin_whatsapp_link',
      accessLinkToken: tokenId,
      accessLinkStatus: 'active',
      accessLinkCreatedAt: now,
      adminApprovedBy: params.adminEmail,
      adminApprovedAt: now,
      adminReviewNote: resolvedNote,
      enrolledAt: existing?.enrolledAt || now,
      updatedAt: now,
    } as CourseEnrollment;

    try {
      await setDoc(doc(db, 'course_enrollments', docId), stripUndefinedDeep(updatedEnrollment), { merge: true });
      firestoreApproved = true;
    } catch (err) {
      if (!serverApproved && !firestoreApproved) {
        handleFirestoreError(err, OperationType.WRITE, `course_enrollments/${docId}`);
      }
    }

    try {
      standaloneMockService.saveEnrollment(updatedEnrollment);
    } catch {
      // non-blocking
    }

    const accessUrl = buildCourseAccessUrl(updatedEnrollment.courseId, tokenId);

    // Notify student in-app that their course access is approved & ready
    if (updatedEnrollment.studentId && !updatedEnrollment.studentId.startsWith('email_')) {
      await this.createNotification({
        id: sanitizeId(`access_approved_${docId}_${Date.now().toString(36)}`),
        recipientId: updatedEnrollment.studentId,
        recipientEmail: updatedEnrollment.studentEmail || undefined,
        recipientRole: 'STUDENT',
        type: 'course_access_approved',
        title: `Course Access Approved: ${updatedEnrollment.courseTitle}`.slice(0, 195),
        message: `Admin (${params.adminEmail}) has verified and approved your access to "${updatedEnrollment.courseTitle}". Open your course link to start learning with lifetime access!`,
        actionUrl: `/learn/${encodeURIComponent(updatedEnrollment.courseId)}`,
        createdAt: now,
        read: false,
      }).catch(() => {});
    }

    return { enrollment: updatedEnrollment, accessLink, accessUrl };
  }

  async regenerateCourseAccessLinkByAdmin(
    enrollment: CourseEnrollment,
    adminEmail: string
  ): Promise<{
    enrollment: CourseEnrollment;
    accessLink: CourseAccessLink;
    accessUrl: string;
  }> {
    return this.approveCourseAccessByAdmin({
      enrollmentId: enrollment.id,
      studentId: enrollment.studentId,
      studentName: enrollment.studentName,
      studentEmail: enrollment.studentEmail || '',
      mobileNumber: enrollment.mobileNumber || enrollment.studentPhone,
      registrationNumber: enrollment.registrationNumber,
      courseId: enrollment.courseId,
      courseTitle: enrollment.courseTitle,
      feeAmount: enrollment.feeAmount,
      adminEmail,
      reviewNote: 'Fresh single-use WhatsApp course access link regenerated by Admin (previous link revoked).',
    });
  }

  async redeemCourseAccessLink(params: {
    tokenId: string;
    courseId: string;
    user: { uid: string; email?: string | null; displayName?: string | null };
  }): Promise<
    | { ok: true; enrollment: CourseEnrollment; alreadyActivatedBySelf?: boolean }
    | {
        ok: false;
        code: 'INVALID' | 'REVOKED' | 'ALREADY_USED' | 'EMAIL_MISMATCH' | 'COURSE_MISMATCH' | 'ERROR';
        message: string;
        expectedEmailHint?: string;
      }
  > {
    const cleanToken = (params.tokenId || '').trim();
    const cleanCourseId = (params.courseId || '').trim();
    const userUid = (params.user?.uid || '').trim();
    const userEmail = (params.user?.email || '').trim().toLowerCase();
    const userName = (params.user?.displayName || '').trim() || 'OpenFrame Student';

    if (!cleanToken || !/^[a-zA-Z0-9_-]{8,128}$/.test(cleanToken) || !userUid) {
      return {
        ok: false,
        code: 'INVALID',
        message: 'This course access link is invalid or malformed. Please contact OpenFrame Admin for a valid WhatsApp link.',
      };
    }

    const now = new Date().toISOString();
    const linkRef = doc(db, 'course_access_links', cleanToken);

    try {
      const txResult = await runTransaction(db, async (tx) => {
        const snap = await tx.get(linkRef);
        if (!snap.exists()) {
          throw new Error('FIRESTORE_LINK_NOT_FOUND');
        }

        const link = { tokenId: snap.id, ...(snap.data() as any) } as CourseAccessLink;

        if (link.courseId.toLowerCase() !== cleanCourseId.toLowerCase()) {
          return {
            ok: false as const,
            code: 'COURSE_MISMATCH' as const,
            message: `This access link was issued for "${link.courseTitle}", not this course.`,
          };
        }

        if (link.status === 'revoked') {
          return {
            ok: false as const,
            code: 'REVOKED' as const,
            message: 'This course access link has been revoked by OpenFrame Admin. Please contact Admin on WhatsApp for assistance.',
          };
        }

        if (link.status === 'redeemed') {
          const sameUser =
            link.redeemedByUid === userUid ||
            (Boolean(userEmail) &&
              Boolean(link.redeemedByEmail) &&
              link.redeemedByEmail!.toLowerCase() === userEmail);
          if (sameUser) {
            return {
              ok: true as const,
              alreadyActivatedBySelf: true,
              link,
            };
          }
          return {
            ok: false as const,
            code: 'ALREADY_USED' as const,
            message:
              'This single-use course access link has already been activated by the assigned student and cannot be reused on another account.',
          };
        }

        // Token is active — enforce email lock if Admin specified a studentEmail
        const targetEmail = (link.studentEmail || '').trim().toLowerCase();
        if (targetEmail && targetEmail !== userEmail) {
          return {
            ok: false as const,
            code: 'EMAIL_MISMATCH' as const,
            expectedEmailHint: this.maskEmailHint(targetEmail),
            message: `This personal course access link is locked to ${this.maskEmailHint(targetEmail) || 'another Google account'}. Please sign in with that Google account to activate your course.`,
          };
        }

        // Atomically mark link as redeemed so no one else can ever reuse it
        tx.update(linkRef, {
          status: 'redeemed',
          redeemedByUid: userUid,
          redeemedByEmail: userEmail || '',
          redeemedAt: now,
        });

        return {
          ok: true as const,
          alreadyActivatedBySelf: false,
          link: {
            ...link,
            status: 'redeemed' as const,
            redeemedByUid: userUid,
            redeemedByEmail: userEmail || '',
            redeemedAt: now,
          },
        };
      });

      if (!txResult.ok) {
        return txResult;
      }

      const redeemedLink = txResult.link;
      const enrollmentDocId = sanitizeId(`${userUid}_${redeemedLink.courseId}`);
      const regNo =
        redeemedLink.registrationNumber ||
        `OF-STU-${userUid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase()}`;

      let existingEnr: CourseEnrollment | null = null;
      try {
        const enrSnap = await getDoc(doc(db, 'course_enrollments', enrollmentDocId));
        if (enrSnap.exists()) {
          existingEnr = { id: enrSnap.id, ...(enrSnap.data() as any) } as CourseEnrollment;
        }
      } catch {
        // proceed with fresh enrollment doc
      }

      const activatedEnrollment: CourseEnrollment = {
        ...(existingEnr || {}),
        id: enrollmentDocId,
        studentId: userUid,
        studentName: existingEnr?.studentName || redeemedLink.studentName || userName,
        studentEmail: userEmail || redeemedLink.studentEmail || existingEnr?.studentEmail || '',
        studentPhone: redeemedLink.studentMobile || existingEnr?.studentPhone || undefined,
        mobileNumber: redeemedLink.studentMobile || existingEnr?.mobileNumber || undefined,
        registrationNumber: regNo,
        courseId: redeemedLink.courseId,
        courseTitle: redeemedLink.courseTitle,
        status: 'Approved',
        paymentStatus: existingEnr?.paymentStatus === 'Paid' ? 'Paid' : 'Complimentary',
        feeAmount: typeof redeemedLink.feeAmount === 'number' ? redeemedLink.feeAmount : (existingEnr?.feeAmount ?? 0),
        accessGrantMethod: 'admin_whatsapp_link',
        accessLinkToken: redeemedLink.tokenId,
        accessLinkStatus: 'redeemed',
        accessLinkCreatedAt: redeemedLink.createdAt,
        accessLinkRedeemedAt: redeemedLink.redeemedAt || now,
        adminApprovedBy: redeemedLink.createdByAdmin,
        adminApprovedAt: redeemedLink.createdAt,
        adminReviewNote:
          redeemedLink.adminNote || 'Activated via Admin-verified single-use WhatsApp Course Access Link',
        enrolledAt: existingEnr?.enrolledAt || now,
        updatedAt: now,
      } as CourseEnrollment;

      // Persist permanent lifetime enrollment bound to the student's real UID
      await setDoc(
        doc(db, 'course_enrollments', enrollmentDocId),
        stripUndefinedDeep(activatedEnrollment),
        { merge: true }
      );

      // Update write-through local cache so the workspace unlocks immediately
      try {
        if (typeof window !== 'undefined') {
          const cacheKey = `openframe_verified_enrollments_v1_${userUid}`;
          const raw = localStorage.getItem(cacheKey);
          const list: CourseEnrollment[] = raw ? JSON.parse(raw) : [];
          const idx = list.findIndex(
            (e) =>
              e.courseId.toLowerCase() === activatedEnrollment.courseId.toLowerCase() ||
              e.id === enrollmentDocId
          );
          if (idx >= 0) list[idx] = activatedEnrollment;
          else list.unshift(activatedEnrollment);
          localStorage.setItem(cacheKey, JSON.stringify(list.slice(0, 100)));
        }
        standaloneMockService.saveEnrollment(activatedEnrollment);
      } catch {
        // non-blocking
      }

      // Also mark redeemed on Express server store to keep both stores consistent
      fetch('/api/course-access/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tokenId: cleanToken,
          studentUid: userUid,
          studentEmail: userEmail,
          studentName: userName,
        }),
      }).catch(() => {});

      return {
        ok: true,
        enrollment: activatedEnrollment,
        alreadyActivatedBySelf: txResult.alreadyActivatedBySelf,
      };
    } catch (err: any) {
      // Fallback: redeem against the Express server store (e.g. when Admin approved via Username/Password session)
      try {
        const srvRes = await fetch('/api/course-access/redeem', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tokenId: cleanToken,
            studentUid: userUid,
            studentEmail: userEmail,
            studentName: userName,
          }),
        });
        const srvData = await srvRes.json().catch(() => null);
        if (srvRes.ok && srvData?.ok && srvData?.enrollment) {
          const activatedEnrollment = srvData.enrollment as CourseEnrollment;
          try {
            if (typeof window !== 'undefined') {
              const cacheKey = `openframe_verified_enrollments_v1_${userUid}`;
              const raw = localStorage.getItem(cacheKey);
              const list: CourseEnrollment[] = raw ? JSON.parse(raw) : [];
              const idx = list.findIndex(
                (e) =>
                  e.courseId.toLowerCase() === activatedEnrollment.courseId.toLowerCase() ||
                  e.id === activatedEnrollment.id
              );
              if (idx >= 0) list[idx] = activatedEnrollment;
              else list.unshift(activatedEnrollment);
              localStorage.setItem(cacheKey, JSON.stringify(list.slice(0, 100)));
            }
            standaloneMockService.saveEnrollment(activatedEnrollment);
          } catch {
            // non-blocking
          }
          return {
            ok: true,
            enrollment: activatedEnrollment,
            alreadyActivatedBySelf: Boolean(srvData.alreadyRedeemedBySelf),
          };
        }
        if (srvData?.code === 'ALREADY_REDEEMED') {
          return {
            ok: false,
            code: 'ALREADY_USED',
            message: srvData.error || 'This single-use course access link has already been used.',
          };
        }
        if (srvData?.code === 'EMAIL_MISMATCH') {
          return {
            ok: false,
            code: 'EMAIL_MISMATCH',
            message: srvData.error || 'This access link was issued for a different email account.',
          };
        }
        if (srvData?.code === 'REVOKED') {
          return {
            ok: false,
            code: 'REVOKED',
            message: srvData.error || 'This access link was revoked by Admin.',
          };
        }
      } catch {
        // continue to standard error mapping
      }

      const code = String(err?.code || '');
      if (code === 'permission-denied') {
        return {
          ok: false,
          code: 'EMAIL_MISMATCH',
          message:
            'This access link is locked to a different verified Google account or has already been redeemed. Please sign in with the exact Google account you shared with Admin, or request your own course access.',
        };
      }
      console.error('Failed to redeem course access link:', err);
      return {
        ok: false,
        code: 'ERROR',
        message: 'Could not verify your course access link right now. Please try again.',
      };
    }
  }

  async rejectOrRevokeCourseAccessByAdmin(params: {
    enrollmentId: string;
    accessLinkToken?: string;
    studentId?: string;
    studentEmail?: string;
    courseTitle: string;
    adminEmail: string;
    reviewNote?: string;
  }): Promise<void> {
    const now = new Date().toISOString();
    const docId = sanitizeId(params.enrollmentId);
    let tokenToRevoke = params.accessLinkToken;

    if (!tokenToRevoke) {
      try {
        const snap = await getDoc(doc(db, 'course_enrollments', docId));
        if (snap.exists()) {
          tokenToRevoke = (snap.data() as any)?.accessLinkToken;
        }
      } catch {
        // non-blocking
      }
    }

    let serverRejected = false;
    try {
      const headers = await this.getAdminApiAuthHeaders();
      if (headers['Authorization'] || headers['X-Firebase-Id-Token']) {
        const res = await fetch('/api/admin/course-access/reject', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            enrollmentId: docId,
            reviewNote: (params.reviewNote || 'Course access revoked by Admin').trim().slice(0, 580),
          }),
        });
        if (res.ok) serverRejected = true;
        if (tokenToRevoke) {
          await fetch('/api/admin/course-access/revoke-link', {
            method: 'POST',
            headers,
            body: JSON.stringify({ tokenId: tokenToRevoke }),
          }).catch(() => {});
        }
      }
    } catch {
      // non-blocking
    }

    if (tokenToRevoke) {
      await updateDoc(doc(db, 'course_access_links', tokenToRevoke), {
        status: 'revoked',
        revokedByAdmin: params.adminEmail,
        revokedAt: now,
      }).catch(() => {});
    }

    try {
      await updateDoc(doc(db, 'course_enrollments', docId), {
        status: 'Rejected',
        accessLinkStatus: 'revoked',
        adminReviewNote: (params.reviewNote || 'Course access revoked by Admin').trim().slice(0, 580),
        updatedAt: now,
      });
    } catch (err) {
      if (!serverRejected) {
        handleFirestoreError(err, OperationType.UPDATE, `course_enrollments/${docId}`);
      }
    }

    if (params.studentId && !params.studentId.startsWith('email_')) {
      await this.createNotification({
        id: sanitizeId(`access_declined_${docId}_${Date.now().toString(36)}`),
        recipientId: params.studentId,
        recipientEmail: params.studentEmail || undefined,
        recipientRole: 'STUDENT',
        type: 'teacher_feedback',
        title: `Course Access Update: ${params.courseTitle}`.slice(0, 195),
        message: params.reviewNote
          ? `Admin update for "${params.courseTitle}": ${params.reviewNote}`
          : `Please contact OpenFrame Admin (+91-6362163070) regarding your course access request for "${params.courseTitle}".`,
        createdAt: now,
        read: false,
      }).catch(() => {});
    }
  }

  async getAllStudentProgress(studentUid: string): Promise<StudentProgressRecord[]> {
    try {
      const q = query(
        collection(db, 'student_progress'),
        where('studentId', '==', studentUid),
        limit(50)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
    } catch (err) {
      console.warn('Error fetching all student progress:', err);
      return [];
    }
  }

  async getStudentProgress(
    courseId: string,
    studentId: string,
    studentInfo?: {
      fullName?: string;
      email?: string;
      registrationNumber?: string;
      courseTitle?: string;
      courseDuration?: string;
      totalMandatoryLessons?: number;
    }
  ): Promise<StudentProgressRecord> {
    const docId = sanitizeId(`${studentId}_${courseId}`);
    try {
      const snap = await getDoc(doc(db, 'student_progress', docId));
      if (snap.exists()) {
        const data = snap.data() as StudentProgressRecord;
        return {
          ...data,
          id: snap.id,
          eligibilityChecklist: this.evaluateCertificateEligibility(data),
        };
      }
    } catch (err) {
      console.warn('Read student_progress error:', err);
    }

    const now = new Date().toISOString();
    const initialRecord: StudentProgressRecord = {
      id: docId,
      courseId,
      courseTitle: studentInfo?.courseTitle || courseId,
      courseDuration: studentInfo?.courseDuration || '8 Weeks',
      studentId,
      studentName: studentInfo?.fullName || 'OpenFrame Learner',
      studentEmail: studentInfo?.email || '',
      registrationNumber: studentInfo?.registrationNumber || `OF-STU-${studentId.slice(0, 6).toUpperCase()}`,
      enrollmentDate: now,
      currentStage: 'VIDEO_LEARNING',
      completedStages: ['COURSE_ENROLLMENT'],
      failedStages: [],
      completedLessonIds: [],
      totalMandatoryLessons: studentInfo?.totalMandatoryLessons || 3,
      overallProgressPercent: 12,
      quizAveragePercent: 0,
      videoSessionsCount: 0,
      quizzesPassed: 0,
      projectApproved: false,
      presentationCompleted: false,
      teacherApproved: false,
      certificateEligible: false,
      certificateIssued: false,
      lastActiveAt: now,
      updatedAt: now,
    };

    initialRecord.eligibilityChecklist = this.evaluateCertificateEligibility(initialRecord);

    try {
      await setDoc(doc(db, 'student_progress', docId), initialRecord, { merge: true });
    } catch (err) {
      console.warn('Initial student_progress creation deferred:', err);
    }

    return initialRecord;
  }

  async saveStudentProgress(record: StudentProgressRecord, allowApprovalFields = false): Promise<void> {
    const docId = sanitizeId(`${record.studentId}_${record.courseId}`);
    const now = new Date().toISOString();
    record.id = docId;
    record.lastActiveAt = now;
    record.updatedAt = now;

    const checklist = this.evaluateCertificateEligibility(record);
    record.eligibilityChecklist = checklist;
    record.certificateEligible = checklist.isEligible;

    // Strip approval-protected keys if non-educator client is updating own progress
    const payload: Record<string, any> = { ...record };
    if (!allowApprovalFields) {
      delete payload.teacherApproved;
      delete payload.adminCertificateApproved;
      delete payload.certificateIssued;
    }

    // Remove undefined keys for Firestore strictness
    Object.keys(payload).forEach((k) => {
      if (payload[k] === undefined) delete payload[k];
    });

    const cleanedPayload = stripUndefinedDeep(payload);

    try {
      await setDoc(doc(db, 'student_progress', docId), cleanedPayload, { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `student_progress/${docId}`);
    }
  }

  // -------------------------------------------------------------
  // 2. Course Curriculum (Modules & Lessons Organization)
  // -------------------------------------------------------------
  async getCourseCurriculum(course: MarketplaceCourse): Promise<{
    modules: CourseModuleDoc[];
    lessons: LmsLesson[];
  }> {
    let customModules: CourseModuleDoc[] = [];
    let customLessons: LmsLesson[] = [];

    try {
      const mSnap = await getDocs(
        query(collection(db, 'course_modules'), where('courseId', '==', course.id), limit(100))
      );
      customModules = mSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() as any) } as CourseModuleDoc))
        .sort((a, b) => a.moduleNumber - b.moduleNumber);

      const lSnap = await getDocs(
        query(collection(db, 'lessons'), where('courseId', '==', course.id), limit(250))
      );
      customLessons = lSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() as any) } as LmsLesson))
        .sort((a, b) => (a.moduleNumber || 1) - (b.moduleNumber || 1) || (a.lessonNumber || 1) - (b.lessonNumber || 1));
    } catch (err) {
      console.warn('Reading custom curriculum failed, synthesizing from course blueprint:', err);
    }

    if (customModules.length > 0 && customLessons.length > 0) {
      return { modules: customModules, lessons: customLessons };
    }

    // Synthesize structured modules & lessons cleanly from MarketplaceCourse blueprint
    const fallbackModules: CourseModuleDoc[] = [];
    const fallbackLessons: LmsLesson[] = [];
    const baseModules = course.modules && course.modules.length > 0
      ? course.modules
      : [
          {
            moduleNumber: 1,
            title: `${course.title} Foundations`,
            duration: '2 Weeks',
            lessons: ['Core Concepts & Architecture', 'Tooling & Practical Setup', 'Guided Walkthrough'],
          },
        ];

    const courseRecMap = new Map<string, any>();
    for (const rv of course.recommendedVideos || []) {
      const k = rv.videoId || rv.youtubeId || rv.id;
      if (k) courseRecMap.set(String(k), rv);
    }

    baseModules.forEach((mod, mIdx) => {
      const modId = sanitizeId(`${course.id}_mod_${mIdx + 1}`);
      const partPrefix = mod.partLabel ? `${mod.partLabel} — ` : '';
      const modVideos =
        mod.recommendedVideos && mod.recommendedVideos.length > 0
          ? mod.recommendedVideos
          : (mod.videoIds || [])
              .map((vid) => courseRecMap.get(vid))
              .filter(Boolean);
      const effectiveLessonVideos =
        modVideos.length > 0
          ? modVideos
          : course.recommendedVideos && course.recommendedVideos.length > 0
          ? [course.recommendedVideos[mIdx % course.recommendedVideos.length]]
          : undefined;

      fallbackModules.push({
        id: modId,
        courseId: course.id,
        moduleNumber: mod.moduleNumber || mIdx + 1,
        title: mod.partLabel ? `${mod.partLabel}: ${mod.title}` : mod.title,
        description: `${partPrefix}Module ${mod.moduleNumber || mIdx + 1} covering ${mod.title}`,
        duration: mod.duration || '1 Week',
        createdBy: 'system',
        updatedAt: new Date().toISOString(),
      });

      const lessonItems = mod.lessons && mod.lessons.length > 0
        ? mod.lessons
        : [`${mod.title} - Core Principles`];

      lessonItems.forEach((rawLesson: any, lIdx: number) => {
        const lessonTitle = typeof rawLesson === 'string' ? rawLesson : (rawLesson.title || rawLesson.topicName || `Lesson ${lIdx + 1}`);
        const lessonId = sanitizeId(`${course.id}_l_${mIdx + 1}_${lIdx + 1}`);
        fallbackLessons.push({
          id: lessonId,
          courseId: course.id,
          moduleId: modId,
          moduleNumber: mod.moduleNumber || mIdx + 1,
          moduleTitle: mod.title,
          lessonNumber: lIdx + 1,
          topicName: lessonTitle,
          title: lessonTitle,
          topics: [lessonTitle, ...(course.skillsAcquired || []).slice(0, 3)],
          durationMinutes: 45,
          mandatory: true,
          recommendedVideos: effectiveLessonVideos,
          learningObjectives: course.learningObjectives?.slice(0, 3) || [
            `Understand the foundational principles of ${lessonTitle}`,
            `Apply ${lessonTitle} in a structured practical exercise`,
          ],
          learningMaterials: `Study Guide for ${lessonTitle}: Focus on architectural concepts, measurable performance metrics, and reproducible implementation.`,
          resources: [
            { title: `${course.category} Reference Architecture Guide`, url: `/marketplace/${course.id}`, type: 'Guide' },
            { title: 'Structured Practical Worksheet', url: `/learn/${course.id}?tab=project`, type: 'Assignment' },
          ],
          practicalAssignment: {
            title: `Applied Exercise: ${lessonTitle}`,
            description: `Summarize core design trade-offs and produce a working sample applying ${lessonTitle}.`,
            expectedOutput: 'Short structured architecture note or prototype URL.',
          },
          practicalProject: {
            courseId: course.id,
            lessonId,
            title: `Capstone Project: ${course.title}`,
            description: course.practicalProjects?.[0] || `Deliver an end-to-end implementation for ${course.title}.`,
            objectives: course.learningObjectives?.slice(0, 3) || ['Design', 'Implement', 'Present'],
            instructions: ['Review module concepts', 'Design architecture', 'Implement & test', 'Present outcomes'],
            submissionDeadlineDays: 14,
            evaluationCriteria: [],
            maxMarks: 100,
            difficultyLevel: course.level === 'All Levels' ? 'Intermediate' : course.level,
          },
        });
      });
    });

    return {
      modules: customModules.length > 0 ? customModules : fallbackModules,
      lessons: customLessons.length > 0 ? customLessons : fallbackLessons,
    };
  }

  async saveCourseModule(mod: CourseModuleDoc): Promise<void> {
    const id = sanitizeId(mod.id || `${mod.courseId}_mod_${Date.now()}`);
    try {
      await setDoc(
        doc(db, 'course_modules', id),
        stripUndefinedDeep({ ...mod, id, updatedAt: new Date().toISOString() }),
        { merge: true }
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `course_modules/${id}`);
    }
  }

  async deleteCourseModule(moduleId: string): Promise<void> {
    try {
      await deleteDoc(doc(db, 'course_modules', moduleId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `course_modules/${moduleId}`);
    }
  }

  async saveLesson(lesson: LmsLesson): Promise<void> {
    const id = sanitizeId(lesson.id || `${lesson.courseId || 'course'}_l_${Date.now()}`);
    const payload = stripUndefinedDeep({ ...lesson, id, updatedAt: new Date().toISOString() });
    try {
      await setDoc(doc(db, 'lessons', id), payload, { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `lessons/${id}`);
    }
  }

  async deleteLesson(lessonId: string): Promise<void> {
    try {
      await deleteDoc(doc(db, 'lessons', lessonId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `lessons/${lessonId}`);
    }
  }

  // -------------------------------------------------------------
  // 3. YouTube Video Learning Sessions (Module 2 — Never Auto-Completed)
  // -------------------------------------------------------------
  async startVideoSession(params: {
    studentId: string;
    courseId: string;
    lessonId: string;
    videoId: string;
    videoTitle: string;
    totalDurationSeconds?: number;
  }): Promise<VideoLearningSession> {
    const now = new Date().toISOString();
    const sessionId = sanitizeId(`vses_${params.studentId}_${params.videoId}_${Date.now()}`);
    const session: VideoLearningSession = {
      id: sessionId,
      sessionId,
      studentId: params.studentId,
      courseId: params.courseId,
      lessonId: params.lessonId,
      videoId: params.videoId,
      videoTitle: params.videoTitle,
      openedAt: now,
      watchDurationSeconds: 0,
      totalDurationSeconds: params.totalDurationSeconds || 1200,
      playbackProgress: 0,
      completed: false,
    };

    try {
      await setDoc(doc(db, 'video_learning_sessions', sessionId), session);
    } catch (err) {
      console.warn('Video session create warning:', err);
    }

    return session;
  }

  async updateVideoPlaybackProgress(
    sessionId: string,
    watchDurationSeconds: number,
    playbackProgress: number
  ): Promise<void> {
    try {
      await updateDoc(doc(db, 'video_learning_sessions', sessionId), {
        watchDurationSeconds: Math.round(watchDurationSeconds),
        playbackProgress: Math.min(100, Math.round(playbackProgress)),
      });
    } catch {
      // ignore non-critical tick updates
    }
  }

  async confirmVideoCompletion(
    sessionId: string,
    studentId: string,
    courseId: string,
    lessonId: string,
    watchDurationSeconds: number,
    courseTitle?: string
  ): Promise<StudentProgressRecord> {
    const now = new Date().toISOString();
    try {
      await setDoc(
        doc(db, 'video_learning_sessions', sanitizeId(sessionId)),
        {
          id: sanitizeId(sessionId),
          sessionId: sanitizeId(sessionId),
          studentId,
          courseId,
          lessonId,
          watchDurationSeconds: Math.round(watchDurationSeconds),
          playbackProgress: 100,
          completed: true,
          completedAt: now,
        },
        { merge: true }
      );
    } catch (err) {
      console.warn('Video completion update warning:', err);
    }

    const completionId = sanitizeId(`${studentId}_${courseId}_${lessonId}`);
    try {
      await setDoc(
        doc(db, 'lesson_completions', completionId),
        {
          id: completionId,
          studentId,
          courseId,
          lessonId,
          videoCompleted: true,
          quizPassed: false,
          completedAt: now,
        },
        { merge: true }
      );
    } catch (err) {
      console.warn('Lesson completion write warning:', err);
    }

    const progress = await this.getStudentProgress(courseId, studentId, { courseTitle });
    if (!progress.completedLessonIds.includes(lessonId)) {
      progress.completedLessonIds = [...progress.completedLessonIds, lessonId];
    }
    progress.videoSessionsCount = (progress.videoSessionsCount || 0) + 1;
    if (!progress.completedStages.includes('VIDEO_LEARNING')) {
      progress.completedStages = [...progress.completedStages, 'VIDEO_LEARNING'];
    }
    if (progress.currentStage === 'COURSE_ENROLLMENT' || progress.currentStage === 'VIDEO_LEARNING') {
      progress.currentStage = 'QUIZ_COMPLETION';
    }
    progress.overallProgressPercent = Math.max(progress.overallProgressPercent || 0, 30);
    await this.saveStudentProgress(progress);
    return progress;
  }

  async completeLessonModule(
    studentId: string,
    courseId: string,
    lessonId: string,
    courseTitle?: string,
    totalMandatoryLessons = 3
  ): Promise<StudentProgressRecord> {
    const now = new Date().toISOString();
    const completionId = sanitizeId(`${studentId}_${courseId}_${lessonId}`);
    try {
      await setDoc(
        doc(db, 'lesson_completions', completionId),
        {
          id: completionId,
          studentId,
          courseId,
          lessonId,
          videoCompleted: true,
          quizPassed: false,
          completedAt: now,
        },
        { merge: true }
      );
    } catch {
      // non-blocking
    }

    const progress = await this.getStudentProgress(courseId, studentId, {
      courseTitle,
      totalMandatoryLessons,
    });
    const lessonSet = new Set(progress.completedLessonIds || []);
    lessonSet.add(lessonId);
    progress.completedLessonIds = Array.from(lessonSet);
    const stageSet = new Set<LearningStage>(progress.completedStages || []);
    stageSet.add('COURSE_ENROLLMENT');
    stageSet.add('VIDEO_LEARNING');
    progress.completedStages = Array.from(stageSet);
    if (progress.currentStage === 'COURSE_ENROLLMENT' || progress.currentStage === 'VIDEO_LEARNING') {
      progress.currentStage = 'QUIZ_COMPLETION';
    }
    const ratio = Math.min(1, progress.completedLessonIds.length / Math.max(1, totalMandatoryLessons));
    progress.overallProgressPercent = Math.max(progress.overallProgressPercent || 0, Math.round(15 + ratio * 35));
    await this.saveStudentProgress(progress);
    return progress;
  }

  async getVideoSessions(studentId: string, courseId: string): Promise<VideoLearningSession[]> {
    try {
      const q = query(
        collection(db, 'video_learning_sessions'),
        where('studentId', '==', studentId),
        where('courseId', '==', courseId),
        limit(50)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
    } catch {
      return [];
    }
  }

  // -------------------------------------------------------------
  // 4. AI Verification Quiz Config & Attempts (Module 3)
  // -------------------------------------------------------------
  async getQuizConfig(courseId: string, lessonId: string): Promise<QuizConfigDoc> {
    const configId = sanitizeId(`${courseId}_${lessonId}`);
    try {
      const snap = await getDoc(doc(db, 'quizzes', configId));
      if (snap.exists()) {
        return { id: snap.id, ...(snap.data() as any) } as QuizConfigDoc;
      }
    } catch {
      // fallback to global defaults
    }

    const global = await this.getLmsGlobalSettings();
    return {
      id: configId,
      courseId,
      lessonId,
      basicCount: global.defaultBasicCount,
      intermediateCount: global.defaultIntermediateCount,
      advancedCount: global.defaultAdvancedCount,
      passingScorePercent: global.defaultPassingScore,
      maxRetakes: global.defaultMaxRetakes,
      timeLimitMinutes: 30,
      updatedBy: 'system',
      updatedAt: new Date().toISOString(),
    };
  }

  async saveQuizConfig(config: QuizConfigDoc): Promise<void> {
    const id = sanitizeId(config.id || `${config.courseId}_${config.lessonId}`);
    try {
      await setDoc(
        doc(db, 'quizzes', id),
        stripUndefinedDeep({ ...config, id, updatedAt: new Date().toISOString() }),
        { merge: true }
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `quizzes/${id}`);
    }
  }

  async getQuizAttempts(studentId: string, courseId: string, lessonId?: string): Promise<QuizAttempt[]> {
    try {
      const q = query(
        collection(db, 'quiz_attempts'),
        where('studentId', '==', studentId),
        where('courseId', '==', courseId),
        limit(50)
      );
      const snap = await getDocs(q);
      const items = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as QuizAttempt));
      const filtered = lessonId ? items.filter((a) => a.lessonId === lessonId) : items;
      return filtered.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
    } catch {
      return [];
    }
  }

  async saveQuizAttempt(attempt: QuizAttempt, courseTitle?: string): Promise<StudentProgressRecord> {
    const attemptId = sanitizeId(attempt.attemptId || attempt.id || `att_${attempt.studentId}_${Date.now()}`);
    const normalizedAttempt: QuizAttempt = {
      ...attempt,
      id: attemptId,
      attemptId,
      percentageScore: Math.round(attempt.percentageScore ?? attempt.percentage ?? 0),
    };

    try {
      const { responses, ...attemptSummary } = normalizedAttempt;
      await setDoc(doc(db, 'quiz_attempts', attemptId), stripUndefinedDeep(attemptSummary));

      if (responses && responses.length > 0) {
        await setDoc(
          doc(db, 'quiz_responses', `resp_${attemptId}`),
          stripUndefinedDeep({
            id: `resp_${attemptId}`,
            attemptId,
            studentId: attempt.studentId,
            courseId: attempt.courseId,
            lessonId: attempt.lessonId,
            responses,
            createdAt: new Date().toISOString(),
          })
        );
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `quiz_attempts/${attemptId}`);
    }

    const progress = await this.getStudentProgress(attempt.courseId, attempt.studentId, { courseTitle });
    progress.quizAveragePercent = Math.max(progress.quizAveragePercent || 0, normalizedAttempt.percentageScore);

    if (normalizedAttempt.passed) {
      progress.quizzesPassed = (progress.quizzesPassed || 0) + 1;
      progress.failedStages = (progress.failedStages || []).filter((s) => s !== 'QUIZ_COMPLETION');
      const stageSet = new Set<LearningStage>(progress.completedStages);
      stageSet.add('QUIZ_COMPLETION');
      stageSet.add('PROJECT_ASSIGNMENT');
      progress.completedStages = Array.from(stageSet);
      progress.currentStage = 'PROJECT_SUBMISSION';
      progress.overallProgressPercent = Math.max(progress.overallProgressPercent || 0, 50);

      // Update lesson completion
      const completionId = sanitizeId(`${attempt.studentId}_${attempt.courseId}_${attempt.lessonId}`);
      try {
        await setDoc(
          doc(db, 'lesson_completions', completionId),
          {
            id: completionId,
            studentId: attempt.studentId,
            courseId: attempt.courseId,
            lessonId: attempt.lessonId,
            quizPassed: true,
            completedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      } catch {
        // non-blocking
      }

      await this.createNotification({
        id: `notif_${Date.now()}_quiz_pass`,
        recipientId: attempt.studentId,
        recipientEmail: progress.studentEmail,
        recipientRole: 'STUDENT',
        type: 'assessment_result',
        title: `Verification Quiz Passed (${normalizedAttempt.percentageScore}%)`,
        message: `You passed the verification quiz for ${courseTitle || attempt.courseId}. Your unique Practical Project is now unlocked!`,
        actionUrl: `/learn/${attempt.courseId}?tab=project`,
        createdAt: new Date().toISOString(),
        read: false,
      });
    } else {
      const failedSet = new Set<LearningStage>(progress.failedStages || []);
      failedSet.add('QUIZ_COMPLETION');
      progress.failedStages = Array.from(failedSet);
      await this.createNotification({
        id: `notif_${Date.now()}_quiz_fail`,
        recipientId: attempt.studentId,
        recipientEmail: progress.studentEmail,
        recipientRole: 'STUDENT',
        type: 'assessment_result',
        title: `Quiz Revision Needed (${normalizedAttempt.percentageScore}%)`,
        message: 'Review Quinn AI explanations and revisit recommended lesson topics before retaking.',
        actionUrl: `/learn/${attempt.courseId}?tab=quiz`,
        createdAt: new Date().toISOString(),
        read: false,
      });
    }

    await this.saveStudentProgress(progress);
    return progress;
  }

  // -------------------------------------------------------------
  // 5. Practical Project Generator & Submissions (Module 4)
  // -------------------------------------------------------------
  async getOrGenerateProjectBrief(
    course: MarketplaceCourse,
    lessonTopic: string,
    studentId: string,
    lessonId: string
  ): Promise<PracticalProjectDefinition> {
    const projectDocId = sanitizeId(`proj_${studentId}_${course.id}`);
    try {
      const snap = await getDoc(doc(db, 'projects', projectDocId));
      if (snap.exists()) {
        return { id: snap.id, ...(snap.data() as any) } as PracticalProjectDefinition;
      }
    } catch {
      // continue to generate
    }

    const generated = await quinnAiService.generatePracticalProject({
      courseId: course.id,
      courseTitle: course.title,
      lessonTopic,
      category: course.category,
      variationSeed: `${studentId}-${course.id}-${lessonTopic}`,
    });

    const deadlineDate = new Date(
      Date.now() + (generated.submissionDeadlineDays || 14) * 86400000
    ).toISOString();

    const record: PracticalProjectDefinition = {
      ...generated,
      id: projectDocId,
      projectId: projectDocId,
      courseId: course.id,
      lessonId,
      studentId,
      variationSeed: `${studentId.slice(0, 6)}-${course.id}`,
      deadlineDate,
    };

    try {
      await setDoc(doc(db, 'projects', projectDocId), stripUndefinedDeep(record), { merge: true });
    } catch {
      // non-blocking
    }

    return record;
  }

  async uploadDeliverableFile(
    file: File,
    folder: 'projects' | 'presentations' | 'student-photos'
  ): Promise<{ url: string; fileName: string; size: number }> {
    return uploadDocumentToStorage(file, folder);
  }

  async getProjectSubmissionsForStudent(
    studentId: string,
    courseId?: string
  ): Promise<ProjectSubmission[]> {
    try {
      const q = query(
        collection(db, 'project_submissions'),
        where('studentId', '==', studentId),
        limit(50)
      );
      const snap = await getDocs(q);
      const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as ProjectSubmission));
      return (courseId ? list.filter((s) => s.courseId === courseId) : list).sort((a, b) =>
        (b.submittedAt || b.submissionDate || '').localeCompare(a.submittedAt || a.submissionDate || '')
      );
    } catch {
      return [];
    }
  }

  async submitPracticalProject(submission: ProjectSubmission): Promise<StudentProgressRecord> {
    const subId = sanitizeId(submission.submissionId || submission.id || `sub_${submission.studentId}_${Date.now()}`);
    const now = new Date().toISOString();
    const record: ProjectSubmission = stripUndefinedDeep({
      ...submission,
      id: subId,
      submissionId: subId,
      submittedAt: submission.submittedAt || now,
      submissionDate: submission.submissionDate || now,
      status: 'Submitted',
    });

    try {
      await setDoc(doc(db, 'project_submissions', subId), record, { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `project_submissions/${subId}`);
    }

    const progress = await this.getStudentProgress(record.courseId, record.studentId, {
      fullName: record.studentName,
      courseTitle: record.courseTitle,
    });
    const stages = new Set<LearningStage>(progress.completedStages);
    stages.add('PROJECT_SUBMISSION');
    progress.completedStages = Array.from(stages);
    progress.failedStages = (progress.failedStages || []).filter((s) => s !== 'PROJECT_SUBMISSION');
    progress.currentStage = 'PRESENTATION';
    progress.projectSubmission = record;
    progress.overallProgressPercent = Math.max(progress.overallProgressPercent || 0, 70);
    await this.saveStudentProgress(progress);

    await this.createNotification({
      id: `notif_${Date.now()}_proj`,
      recipientId: record.studentId,
      recipientEmail: progress.studentEmail,
      recipientRole: 'STUDENT',
      type: 'project_assigned',
      title: 'Practical Project Submitted',
      message: 'Your practical project has been uploaded. Complete your Student Presentation next.',
      actionUrl: `/learn/${record.courseId}?tab=presentation`,
      createdAt: now,
      read: false,
    });

    if (progress.assignedTeacherId) {
      await this.createNotification({
        id: `notif_${Date.now()}_tch_proj`,
        recipientId: progress.assignedTeacherId,
        recipientRole: 'TEACHER',
        type: 'teacher_feedback',
        title: `New Project Submission: ${record.studentName}`,
        message: `${record.studentName} submitted "${record.projectTitle || record.courseId}" for evaluation.`,
        actionUrl: '/teacher/dashboard',
        createdAt: now,
        read: false,
      });
    }

    return progress;
  }

  // -------------------------------------------------------------
  // 6. Student Presentation System (Module 5)
  // -------------------------------------------------------------
  async getPresentationsForStudent(
    studentId: string,
    courseId?: string
  ): Promise<StudentPresentation[]> {
    try {
      const q = query(
        collection(db, 'presentations'),
        where('studentId', '==', studentId),
        limit(50)
      );
      const snap = await getDocs(q);
      const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StudentPresentation));
      return (courseId ? list.filter((p) => p.courseId === courseId) : list).sort((a, b) =>
        b.submittedAt.localeCompare(a.submittedAt)
      );
    } catch {
      return [];
    }
  }

  async submitPresentation(presentation: StudentPresentation): Promise<StudentProgressRecord> {
    const presId = sanitizeId(
      presentation.presentationId || presentation.id || `pres_${presentation.studentId}_${Date.now()}`
    );
    const now = new Date().toISOString();

    const isLive = presentation.presentationMethod === 'LIVE_SCHEDULE' || presentation.method === 'live_schedule';
    const record: StudentPresentation = stripUndefinedDeep({
      ...presentation,
      id: presId,
      presentationId: presId,
      submittedAt: presentation.submittedAt || now,
      status: isLive ? 'Scheduled' : 'Submitted',
      meetingLink: isLive
        ? presentation.meetingLink || `https://meet.jit.si/OpenFrame-Defense-${presId}`
        : undefined,
    });

    try {
      await setDoc(doc(db, 'presentations', presId), record, { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `presentations/${presId}`);
    }

    const progress = await this.getStudentProgress(record.courseId, record.studentId, {
      fullName: record.studentName,
      courseTitle: record.courseTitle,
    });
    const stages = new Set<LearningStage>(progress.completedStages);
    stages.add('PRESENTATION');
    progress.completedStages = Array.from(stages);
    progress.currentStage = 'TEACHER_EVALUATION';
    progress.presentation = record;
    progress.presentationCompleted = true;
    progress.overallProgressPercent = Math.max(progress.overallProgressPercent || 0, 85);
    await this.saveStudentProgress(progress);

    await this.createNotification({
      id: `notif_${Date.now()}_pres`,
      recipientId: record.studentId,
      recipientEmail: progress.studentEmail,
      recipientRole: 'STUDENT',
      type: 'presentation_schedule',
      title: isLive ? 'Live Presentation Defense Scheduled' : 'Presentation Submitted for Faculty Review',
      message: isLive
        ? `Scheduled for ${record.scheduledDate || record.scheduledTime}. Join room: ${record.meetingLink}`
        : 'Your presentation has been queued for your assigned faculty evaluator.',
      actionUrl: `/learn/${record.courseId}?tab=evaluation`,
      createdAt: now,
      read: false,
    });

    if (record.teacherId || progress.assignedTeacherId) {
      await this.createNotification({
        id: `notif_${Date.now()}_tch_pres`,
        recipientId: (record.teacherId || progress.assignedTeacherId)!,
        recipientRole: 'TEACHER',
        type: 'presentation_schedule',
        title: `Presentation Ready: ${record.studentName}`,
        message: `${record.studentName} submitted a presentation for ${record.courseTitle || record.courseId}.`,
        actionUrl: '/teacher/dashboard',
        createdAt: now,
        read: false,
      });
    }

    return progress;
  }

  // -------------------------------------------------------------
  // 7. Teacher Evaluation Queue, History & Rubric Grading (Module 6)
  // -------------------------------------------------------------
  async getPendingSubmissionsForTeacher(teacherUid?: string, isAdmin = false): Promise<Array<{
    submissionId: string;
    studentId: string;
    studentName: string;
    registrationNumber?: string;
    courseId: string;
    courseTitle: string;
    submittedAt: string;
    type: 'PROJECT' | 'PRESENTATION';
    status: string;
    projectData?: ProjectSubmission;
    presentationData?: StudentPresentation;
  }>> {
    const queue: Array<any> = [];
    let assignedCourses: string[] = [];
    let assignedStudents: string[] = [];

    if (teacherUid && !isAdmin) {
      try {
        const tchSnap = await getDoc(doc(db, 'teacher_profiles', teacherUid));
        if (tchSnap.exists()) {
          const tch = tchSnap.data() as TeacherProfile;
          assignedCourses = tch.assignedCourseIds || [];
          assignedStudents = tch.assignedStudentIds || [];
        }
      } catch {
        // ignore
      }
    }

    const matchesTeacherScope = (studentId: string, courseId: string, itemTeacherId?: string) => {
      if (isAdmin || !teacherUid) return true;
      if (itemTeacherId && itemTeacherId === teacherUid) return true;
      if (assignedCourses.length === 0 && assignedStudents.length === 0) return true;
      return assignedCourses.includes(courseId) || assignedStudents.includes(studentId);
    };

    try {
      const projSnap = await getDocs(query(collection(db, 'project_submissions'), limit(100)));
      projSnap.docs.forEach((d) => {
        const data = { id: d.id, ...(d.data() as any) } as ProjectSubmission;
        const st = (data.status || '').toLowerCase();
        if (st !== 'approved' && st !== 'rejected' && matchesTeacherScope(data.studentId, data.courseId, data.teacherId)) {
          queue.push({
            submissionId: data.submissionId || d.id,
            studentId: data.studentId,
            studentName: data.studentName || 'Student Learner',
            registrationNumber: data.registrationNumber,
            courseId: data.courseId,
            courseTitle: data.courseTitle || data.courseId,
            submittedAt: data.submittedAt || data.submissionDate || new Date().toISOString(),
            type: 'PROJECT',
            status: data.status || 'Submitted',
            projectData: data,
          });
        }
      });

      const presSnap = await getDocs(query(collection(db, 'presentations'), limit(100)));
      presSnap.docs.forEach((d) => {
        const data = { id: d.id, ...(d.data() as any) } as StudentPresentation;
        const st = (data.status || '').toLowerCase();
        if (st !== 'evaluated' && matchesTeacherScope(data.studentId, data.courseId, data.teacherId)) {
          queue.push({
            submissionId: data.presentationId || d.id,
            studentId: data.studentId,
            studentName: data.studentName || 'Student Learner',
            courseId: data.courseId,
            courseTitle: data.courseTitle || data.courseId,
            submittedAt: data.submittedAt || new Date().toISOString(),
            type: 'PRESENTATION',
            status: data.status || 'Submitted',
            presentationData: data,
          });
        }
      });
    } catch (err) {
      console.warn('Error fetching teacher review queue:', err);
    }

    return queue.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  }

  async getEvaluationsHistory(teacherUid?: string, isAdmin = false): Promise<TeacherEvaluation[]> {
    try {
      const snap = await getDocs(query(collection(db, 'teacher_evaluations'), limit(100)));
      const all = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as TeacherEvaluation));
      const filtered = isAdmin || !teacherUid ? all : all.filter((e) => !e.teacherId || e.teacherId === teacherUid || e.evaluatedBy === teacherUid);
      return filtered.sort((a, b) =>
        (b.evaluatedAt || b.evaluationDate || '').localeCompare(a.evaluatedAt || a.evaluationDate || '')
      );
    } catch {
      return [];
    }
  }

  async submitTeacherEvaluation(evalData: TeacherEvaluation): Promise<{
    evaluation: TeacherEvaluation;
    certificate?: IssuedCertificate;
    eligibility: CertificateEligibilityStatus;
  }> {
    const evalId = sanitizeId(evalData.evaluationId || evalData.id || `eval_${evalData.studentId}_${Date.now()}`);
    const now = new Date().toISOString();
    const decision = evalData.decision || evalData.status || (evalData.isApproved ? 'Approved' : 'Corrections Requested');
    const approved = decision === 'Approved' && evalData.totalScore >= 70;

    const record: TeacherEvaluation = stripUndefinedDeep({
      ...evalData,
      id: evalId,
      evaluationId: evalId,
      decision,
      status: decision,
      isApproved: approved,
      finalized: true,
      evaluatedAt: now,
      evaluationDate: now,
      history: [
        ...(evalData.history || []),
        {
          timestamp: now,
          teacherName: evalData.teacherName,
          totalScore: evalData.totalScore,
          decision,
          feedback: evalData.writtenFeedback,
        },
      ],
    });

    try {
      await setDoc(doc(db, 'teacher_evaluations', evalId), record, { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `teacher_evaluations/${evalId}`);
    }

    // Update associated project_submission or presentation status
    try {
      const projRef = doc(db, 'project_submissions', sanitizeId(evalData.submissionId));
      const projSnap = await getDoc(projRef);
      if (projSnap.exists()) {
        await updateDoc(projRef, {
          status: decision,
          evaluationId: evalId,
          reviewedBy: evalData.teacherName,
          reviewDate: now,
        });
      }
    } catch {
      // might be a presentation ID
    }

    try {
      const presRef = doc(db, 'presentations', sanitizeId(evalData.submissionId));
      const presSnap = await getDoc(presRef);
      if (presSnap.exists()) {
        await updateDoc(presRef, {
          status: decision === 'Reassessment Scheduled' ? 'Reassessment Scheduled' : 'Evaluated',
          marksAwarded: evalData.totalScore,
          feedback: evalData.writtenFeedback,
        });
      }
    } catch {
      // non-blocking
    }

    const progress = await this.getStudentProgress(evalData.courseId, evalData.studentId, {
      fullName: evalData.studentName,
      courseTitle: evalData.courseName,
    });

    progress.teacherEvaluation = record;
    progress.projectApproved = approved;
    progress.teacherApproved = approved;
    if (progress.presentation) {
      progress.presentationCompleted = true;
    }

    const stages = new Set<LearningStage>(progress.completedStages);
    if (approved) {
      stages.add('TEACHER_EVALUATION');
      progress.failedStages = (progress.failedStages || []).filter((s) => s !== 'TEACHER_EVALUATION');
    } else {
      const fails = new Set<LearningStage>(progress.failedStages || []);
      fails.add('TEACHER_EVALUATION');
      progress.failedStages = Array.from(fails);
      progress.currentStage = decision === 'Reassessment Scheduled' ? 'PRESENTATION' : 'PROJECT_SUBMISSION';
    }
    progress.completedStages = Array.from(stages);

    const eligibility = this.evaluateCertificateEligibility(progress);
    progress.eligibilityChecklist = eligibility;
    progress.certificateEligible = eligibility.isEligible;

    let certificate: IssuedCertificate | undefined;
    const settings = await this.getLmsGlobalSettings();

    if (eligibility.isEligible) {
      const requireAdmin = settings.requireAdminCertApproval;
      certificate = await this.issueCertificate({
        courseId: evalData.courseId,
        courseTitle: evalData.courseName || progress.courseTitle || evalData.courseId,
        courseDuration: progress.courseDuration,
        studentId: evalData.studentId,
        studentName: evalData.studentName || progress.studentName,
        registrationNumber: evalData.registrationNumber || progress.registrationNumber,
        score: evalData.totalScore,
        teacherId: evalData.teacherId,
        teacherName: evalData.teacherName,
        approvedByAdmin: !requireAdmin,
        certificateType: evalData.certificateType,
        status: requireAdmin ? 'Pending Admin Approval' : 'Issued',
      });
      progress.certificate = certificate;
      progress.certificateId = certificate.certificateId;
      progress.certificateIssued = !requireAdmin;
      progress.adminCertificateApproved = !requireAdmin;
      if (!requireAdmin) {
        stages.add('CERTIFICATE');
        progress.completedStages = Array.from(stages);
        progress.currentStage = 'CERTIFICATE';
        progress.overallProgressPercent = 100;
      } else {
        progress.overallProgressPercent = 95;
      }
    }

    await this.saveStudentProgress(progress, true);

    await this.createNotification({
      id: `notif_${Date.now()}_eval`,
      recipientId: evalData.studentId,
      recipientEmail: progress.studentEmail,
      recipientRole: 'STUDENT',
      type: certificate && certificate.status === 'Issued' ? 'certificate_ready' : 'teacher_feedback',
      title: approved
        ? `Evaluation Approved (${evalData.totalScore}/100)`
        : `Faculty Feedback: ${decision}`,
      message: approved
        ? certificate
          ? certificate.status === 'Issued'
            ? `Your evaluation was approved (${evalData.totalScore}/100). Certificate ${certificate.certificateId} is ready!`
            : `Evaluation approved (${evalData.totalScore}/100). Pending final administrator seal for certificate issuance.`
          : `Evaluation approved (${evalData.totalScore}/100). Complete remaining checklist items to unlock your certificate.`
        : `${decision}: ${evalData.actionItemsRequired || evalData.writtenFeedback}`,
      actionUrl: `/learn/${evalData.courseId}?tab=${certificate ? 'certificate' : 'evaluation'}`,
      createdAt: now,
      read: false,
    });

    return { evaluation: record, certificate, eligibility };
  }

  // -------------------------------------------------------------
  // 8. 6-Condition Certificate Eligibility, Issuance & PDF Verification
  // -------------------------------------------------------------
  evaluateCertificateEligibility(
    progress: StudentProgressRecord,
    passingScore = 70
  ): CertificateEligibilityStatus {
    const requiredLessons = Math.max(1, progress.totalMandatoryLessons || 1);
    const completedLessonsCount = progress.completedLessonIds?.length || 0;
    const allMandatoryLessonsCompleted =
      completedLessonsCount >= 1 &&
      (progress.completedStages.includes('VIDEO_LEARNING') || completedLessonsCount >= requiredLessons);

    const requiredAssessmentsCompleted =
      progress.completedStages.includes('QUIZ_COMPLETION') || (progress.quizzesPassed || 0) >= 1;

    const minimumQuizCriteriaMet = (progress.quizAveragePercent || 0) >= passingScore;

    const projectSubmittedAndApproved = Boolean(
      progress.completedStages.includes('PROJECT_SUBMISSION') &&
        (progress.projectApproved || progress.teacherEvaluation?.isApproved)
    );

    const presentationCompleted = Boolean(
      progress.completedStages.includes('PRESENTATION') || progress.presentationCompleted
    );

    const teacherFinalApprovalGranted = Boolean(
      progress.teacherApproved ||
        (progress.teacherEvaluation?.isApproved && (progress.teacherEvaluation?.totalScore || 0) >= passingScore)
    );

    const isEligible =
      allMandatoryLessonsCompleted &&
      requiredAssessmentsCompleted &&
      minimumQuizCriteriaMet &&
      projectSubmittedAndApproved &&
      presentationCompleted &&
      teacherFinalApprovalGranted;

    return {
      allMandatoryLessonsCompleted,
      requiredAssessmentsCompleted,
      minimumQuizCriteriaMet,
      projectSubmittedAndApproved,
      presentationCompleted,
      teacherFinalApprovalGranted,
      isEligible,
    };
  }

  async issueCertificate(params: {
    certificateId?: string;
    courseId: string;
    courseTitle: string;
    courseDuration?: string;
    studentId: string;
    studentName: string;
    studentEmail?: string;
    registrationNumber?: string;
    score: number;
    teacherId?: string;
    teacherName?: string;
    approvedByAdmin?: boolean;
    adminApproverEmail?: string;
    adminReviewNote?: string;
    reviewedAt?: string;
    submittedForApprovalAt?: string;
    lessonsCompleted?: number;
    totalLessons?: number;
    overallProgressPercent?: number;
    quizAveragePercent?: number;
    certificateType?: CertificateType;
    status?: IssuedCertificate['status'];
    addressDetails?: CertificateAddressDetails;
  }): Promise<IssuedCertificate> {
    const year = new Date().getFullYear();
    const uniqueSuffix = `${Date.now().toString(36).toUpperCase().slice(-4)}${Math.floor(100 + Math.random() * 900)}`;
    const certificateId = params.certificateId
      ? sanitizeId(params.certificateId).slice(0, 80)
      : `OF-CERT-${year}-${uniqueSuffix}`.slice(0, 80);
    const now = new Date().toISOString();

    let grade = 'B (Pass)';
    if (params.score >= 90) grade = 'A+ (Distinction)';
    else if (params.score >= 80) grade = 'A (Excellence)';
    else if (params.score >= 70) grade = 'B+ (Merit)';

    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://openframe.edu';
    const verificationUrl = `${origin}/verify-certificate/${certificateId}`;
    let qrDataUrl = '';
    try {
      qrDataUrl = await QRCode.toDataURL(verificationUrl, {
        width: 240,
        margin: 1,
        color: { dark: '#0f172a', light: '#ffffff' },
      });
    } catch (err) {
      console.warn('Local QR generation failed:', err);
    }

    const template = (await this.getCertificateTemplates())[0] || DEFAULT_CERT_TEMPLATE;
    const ad = params.addressDetails;
    const resolvedStatus: IssuedCertificate['status'] = params.status || 'Pending Admin Approval';
    const isOfficiallyIssued = resolvedStatus === 'Issued' || resolvedStatus === 'VERIFIED';

    const cert: IssuedCertificate = stripUndefinedDeep({
      id: certificateId,
      certificateId,
      certificateType: params.certificateType || 'Course Completion Certificate',
      studentId: params.studentId,
      studentName: params.studentName,
      studentEmail: params.studentEmail,
      registrationNumber: params.registrationNumber || `OF-STU-${params.studentId.slice(0, 6).toUpperCase()}`,
      courseId: params.courseId,
      courseName: params.courseTitle,
      courseTitle: params.courseTitle,
      courseDuration: params.courseDuration || '8 Weeks',
      issuedDate: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
      completionDate: now,
      issuedAt: now,
      finalScore: params.score,
      score: params.score,
      grade,
      teacherId: params.teacherId || 'FACULTY-BOARD',
      teacherName: params.teacherName || 'OpenFrame Academic Evaluator',
      teacherRole: 'Lead Faculty Evaluator',
      approvedByAdmin: isOfficiallyIssued ? (params.approvedByAdmin ?? true) : false,
      adminApproverEmail: params.adminApproverEmail,
      adminReviewNote: params.adminReviewNote,
      reviewedAt: params.reviewedAt,
      submittedForApprovalAt: params.submittedForApprovalAt || now,
      lessonsCompleted: params.lessonsCompleted,
      totalLessons: params.totalLessons,
      overallProgressPercent: params.overallProgressPercent,
      quizAveragePercent: params.quizAveragePercent,
      templateId: template.id,
      verificationUrl,
      qrVerificationUrl: verificationUrl,
      qrCodeUrl: qrDataUrl,
      accreditationBody: template.accreditationLine,
      authorizedSignatory: `${template.authorizedSignatoryName}, ${template.authorizedSignatoryTitle}`,
      homeAddress: ad?.homeAddress,
      flatNumber: ad?.flatNumber,
      streetAddress: ad?.streetAddress,
      pincode: ad?.pincode,
      mobileNumber: ad?.mobileNumber,
      alternativeMobileNumber: ad?.alternativeMobileNumber,
      state: ad?.state,
      addressVerifiedAt: ad ? now : undefined,
      status: resolvedStatus,
    });

    try {
      await setDoc(doc(db, 'certificates', certificateId), cert, { merge: true });
      // Only publish PII-free public QR verification records AFTER Admin approval / official issuance
      if (isOfficiallyIssued) {
        await setDoc(
          doc(db, 'certificate_verification', certificateId),
          stripUndefinedDeep({
            id: certificateId,
            certificateId,
            studentId: params.studentId,
            studentName: params.studentName,
            courseId: params.courseId,
            courseTitle: params.courseTitle,
            certificateType: cert.certificateType,
            grade,
            score: params.score,
            issueDate: cert.issuedDate,
            issuerName: cert.authorizedSignatory,
            status: 'Issued',
            verifiedAt: now,
          }),
          { merge: true }
        ).catch(() => {});
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `certificates/${certificateId}`);
    }

    return cert;
  }

  /**
   * Submits a completed student course (modules completed, Verification Quiz >=70%,
   * and mandatory 7-field address verified) for Admin Course Approval & Certification.
   * Certificates remain 'Pending Admin Approval' until manually approved by an Admin.
   */
  async claimVerifiedAssessmentCertificate(params: {
    course: MarketplaceCourse;
    studentId: string;
    studentName: string;
    studentEmail: string;
    registrationNumber?: string;
    progress: StudentProgressRecord;
    addressDetails: CertificateAddressDetails;
    existingCertificateId?: string;
  }): Promise<{ certificate: IssuedCertificate; progress: StudentProgressRecord }> {
    const validation = validateCertificateAddressDetails(params.addressDetails);
    if (!validation.valid) {
      throw new Error(validation.error || 'All 7 certificate address & mobile verification fields are required.');
    }

    const lessonsDone =
      (params.progress.completedLessonIds?.length || 0) >= 1 ||
      params.progress.completedStages.includes('VIDEO_LEARNING');
    if (!lessonsDone) {
      throw new Error('Please mark at least one module/lesson complete before submitting for Admin certification approval.');
    }

    const quizPassed =
      (params.progress.quizAveragePercent || 0) >= 70 ||
      params.progress.completedStages.includes('QUIZ_COMPLETION');
    if (!quizPassed) {
      throw new Error('Please pass the Verification Quiz (>= 70%) before submitting for Admin certification approval.');
    }

    const now = new Date().toISOString();
    const cleaned = validation.cleaned;
    await this.updateStudentProfile(params.studentId, {
      homeAddress: cleaned.homeAddress,
      flatNumber: cleaned.flatNumber,
      houseNumber: cleaned.flatNumber,
      streetAddress: cleaned.streetAddress,
      pincode: cleaned.pincode,
      mobileNumber: cleaned.mobileNumber,
      alternativeMobileNumber: cleaned.alternativeMobileNumber,
      state: cleaned.state,
    });

    const finalScore = Math.max(
      params.progress.teacherEvaluation?.totalScore || 0,
      params.progress.quizAveragePercent || 75
    );

    const lessonsCompletedCount = params.progress.completedLessonIds?.length || 1;
    const totalLessonsCount = Math.max(lessonsCompletedCount, params.progress.totalMandatoryLessons || lessonsCompletedCount);

    const certificate = await this.issueCertificate({
      certificateId: params.existingCertificateId,
      courseId: params.course.id,
      courseTitle: params.course.title,
      courseDuration: params.course.duration || 'Self-Paced',
      studentId: params.studentId,
      studentName: params.studentName,
      studentEmail: params.studentEmail,
      registrationNumber: params.registrationNumber || params.progress.registrationNumber,
      score: finalScore,
      teacherName: params.progress.assignedTeacherName || 'OpenFrame Assessment Board',
      approvedByAdmin: false,
      submittedForApprovalAt: now,
      lessonsCompleted: lessonsCompletedCount,
      totalLessons: totalLessonsCount,
      overallProgressPercent: Math.max(95, params.progress.overallProgressPercent || 95),
      quizAveragePercent: params.progress.quizAveragePercent || finalScore,
      certificateType: 'Course Completion Certificate',
      status: 'Pending Admin Approval',
      addressDetails: cleaned,
    });

    const enrollmentId = sanitizeId(`${params.studentId}_${params.course.id}`);
    try {
      await setDoc(
        doc(db, 'course_enrollments', enrollmentId),
        stripUndefinedDeep({
          id: enrollmentId,
          studentId: params.studentId,
          studentName: params.studentName,
          studentEmail: params.studentEmail,
          courseId: params.course.id,
          courseTitle: params.course.title,
          certificateApprovalStatus: 'Pending Admin Approval',
          certificateId: certificate.certificateId,
          homeAddress: cleaned.homeAddress,
          flatNumber: cleaned.flatNumber,
          streetAddress: cleaned.streetAddress,
          pincode: cleaned.pincode,
          mobileNumber: cleaned.mobileNumber,
          alternativeMobileNumber: cleaned.alternativeMobileNumber,
          state: cleaned.state,
          updatedAt: now,
        }),
        { merge: true }
      );
    } catch {
      // ignore non-blocking merge error
    }

    // Do NOT mutate admin-locked fields (adminCertificateApproved / certificateIssued / teacherApproved) from student context
    const updatedProgress: StudentProgressRecord = {
      ...params.progress,
      overallProgressPercent: Math.max(95, params.progress.overallProgressPercent || 95),
      certificate,
      certificateId: certificate.certificateId,
      certificateEligible: true,
    };

    await this.saveStudentProgress(updatedProgress, true);

    await this.createNotification({
      id: `notif_${Date.now()}_cert_submitted`,
      recipientId: params.studentId,
      recipientEmail: params.studentEmail,
      recipientRole: 'STUDENT',
      type: 'certificate_ready',
      title: `Course Submitted for Admin Approval (${certificate.certificateId})`,
      message: `Your completed course "${params.course.title}" has been sent to the OpenFrame Admin Council for certification approval.`,
      actionUrl: `/learn/${encodeURIComponent(params.course.id)}?tab=certificate`,
      createdAt: now,
      read: false,
    });

    return { certificate, progress: updatedProgress };
  }

  async approveCertificateByAdmin(
    certificateId: string,
    adminEmail: string,
    options?: { reviewNote?: string; certificateType?: CertificateType }
  ): Promise<IssuedCertificate> {
    const cleanCertId = sanitizeId(certificateId);
    const now = new Date().toISOString();
    const formattedDate = new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    try {
      const ref = doc(db, 'certificates', cleanCertId);
      const snap = await getDoc(ref);
      if (!snap.exists()) throw new Error('Certificate record not found.');
      const cert = snap.data() as IssuedCertificate;

      const updatedCert: IssuedCertificate = stripUndefinedDeep({
        ...cert,
        certificateType: options?.certificateType || cert.certificateType || 'Course Completion Certificate',
        status: 'Issued',
        approvedByAdmin: true,
        adminApproverEmail: adminEmail,
        adminReviewNote: options?.reviewNote?.trim() || cert.adminReviewNote || 'Approved by OpenFrame Admin Council.',
        reviewedAt: now,
        issuedAt: now,
        issuedDate: formattedDate,
      });

      await updateDoc(
        ref,
        stripUndefinedDeep({
          certificateType: updatedCert.certificateType,
          status: 'Issued',
          approvedByAdmin: true,
          adminApproverEmail: adminEmail,
          adminReviewNote: updatedCert.adminReviewNote,
          reviewedAt: now,
          issuedAt: now,
          issuedDate: formattedDate,
        })
      );

      // Publish strictly PII-free public QR verification record
      await setDoc(
        doc(db, 'certificate_verification', cleanCertId),
        stripUndefinedDeep({
          id: cleanCertId,
          certificateId: cert.certificateId || cleanCertId,
          studentId: cert.studentId,
          studentName: cert.studentName,
          courseId: cert.courseId,
          courseTitle: cert.courseTitle || cert.courseName || 'OpenFrame Certified Course',
          certificateType: updatedCert.certificateType,
          grade: cert.grade || 'Verified',
          score: cert.score ?? cert.finalScore ?? 85,
          issueDate: formattedDate,
          issuerName: cert.authorizedSignatory || 'OpenFrame Education Council',
          status: 'Issued',
          verifiedAt: now,
        }),
        { merge: true }
      );

      // Update student_progress record
      const progress = await this.getStudentProgress(cert.courseId, cert.studentId, {
        fullName: cert.studentName,
        email: cert.studentEmail,
        registrationNumber: cert.registrationNumber,
        courseTitle: cert.courseTitle || cert.courseName,
        courseDuration: cert.courseDuration,
      });
      progress.adminCertificateApproved = true;
      progress.certificateIssued = true;
      progress.certificateId = cert.certificateId || cleanCertId;
      progress.currentStage = 'CERTIFICATE';
      if (!progress.completedStages.includes('CERTIFICATE')) {
        progress.completedStages = [...progress.completedStages, 'CERTIFICATE'];
      }
      progress.overallProgressPercent = 100;
      progress.certificate = updatedCert;
      await this.saveStudentProgress(progress, true);

      // Update course_enrollments status to Completed & Approved
      const enrollmentId = sanitizeId(`${cert.studentId}_${cert.courseId}`);
      await setDoc(
        doc(db, 'course_enrollments', enrollmentId),
        stripUndefinedDeep({
          id: enrollmentId,
          studentId: cert.studentId,
          studentName: cert.studentName,
          studentEmail: cert.studentEmail || progress.studentEmail || '',
          courseId: cert.courseId,
          courseTitle: cert.courseTitle || cert.courseName || '',
          status: 'Completed',
          certificateApprovalStatus: 'Approved',
          certificateId: cert.certificateId || cleanCertId,
          adminApprovedBy: adminEmail,
          adminApprovedAt: now,
          adminReviewNote: updatedCert.adminReviewNote,
          updatedAt: now,
        }),
        { merge: true }
      ).catch(() => {});

      await this.createNotification({
        id: `notif_${Date.now()}_cert_admin`,
        recipientId: cert.studentId,
        recipientEmail: cert.studentEmail || progress.studentEmail,
        recipientRole: 'STUDENT',
        type: 'certificate_ready',
        title: `Course Approved & Certificate Issued (${cert.certificateId})`,
        message: `Admin approval granted for "${cert.courseTitle || cert.courseName}". Your official QR-verified PDF certificate is now unlocked for download.`,
        actionUrl: `/learn/${encodeURIComponent(cert.courseId)}?tab=certificate`,
        createdAt: now,
        read: false,
      });

      return updatedCert;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `certificates/${certificateId}`);
      throw err;
    }
  }

  async requestCertificateRevisionByAdmin(
    certificateId: string,
    adminEmail: string,
    reviewNote: string
  ): Promise<void> {
    const cleanCertId = sanitizeId(certificateId);
    const now = new Date().toISOString();
    const note = reviewNote.trim() || 'Please complete remaining course requirements and resubmit for certification approval.';

    try {
      const ref = doc(db, 'certificates', cleanCertId);
      const snap = await getDoc(ref);
      if (!snap.exists()) throw new Error('Certificate record not found.');
      const cert = snap.data() as IssuedCertificate;

      await updateDoc(ref, {
        status: 'Revision Requested',
        approvedByAdmin: false,
        adminApproverEmail: adminEmail,
        adminReviewNote: note,
        reviewedAt: now,
      });

      const progress = await this.getStudentProgress(cert.courseId, cert.studentId);
      progress.adminCertificateApproved = false;
      progress.certificateIssued = false;
      if (progress.certificate) {
        progress.certificate = {
          ...progress.certificate,
          status: 'Revision Requested',
          approvedByAdmin: false,
          adminApproverEmail: adminEmail,
          adminReviewNote: note,
          reviewedAt: now,
        };
      }
      await this.saveStudentProgress(progress, true);

      const enrollmentId = sanitizeId(`${cert.studentId}_${cert.courseId}`);
      await setDoc(
        doc(db, 'course_enrollments', enrollmentId),
        stripUndefinedDeep({
          id: enrollmentId,
          studentId: cert.studentId,
          courseId: cert.courseId,
          certificateApprovalStatus: 'Revision Requested',
          adminReviewNote: note,
          updatedAt: now,
        }),
        { merge: true }
      ).catch(() => {});

      await this.createNotification({
        id: `notif_${Date.now()}_cert_revision`,
        recipientId: cert.studentId,
        recipientEmail: cert.studentEmail || progress.studentEmail,
        recipientRole: 'STUDENT',
        type: 'certificate_ready',
        title: `Action Needed for Certificate (${cert.courseTitle || cert.courseId})`,
        message: `Admin reviewer note: ${note}`,
        actionUrl: `/learn/${encodeURIComponent(cert.courseId)}?tab=certificate`,
        createdAt: now,
        read: false,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `certificates/${certificateId}`);
      throw err;
    }
  }

  async revokeCertificate(certificateId: string, adminEmail: string, reason?: string): Promise<void> {
    const cleanCertId = sanitizeId(certificateId);
    const now = new Date().toISOString();
    const note = reason?.trim() || 'Certificate revoked by administrator.';

    try {
      const ref = doc(db, 'certificates', cleanCertId);
      const snap = await getDoc(ref);
      const cert = snap.exists() ? (snap.data() as IssuedCertificate) : null;

      await updateDoc(ref, {
        status: 'Revoked',
        approvedByAdmin: false,
        adminApproverEmail: adminEmail,
        adminReviewNote: note,
        reviewedAt: now,
      });

      await setDoc(
        doc(db, 'certificate_verification', cleanCertId),
        {
          id: cleanCertId,
          certificateId: cert?.certificateId || cleanCertId,
          status: 'Revoked',
          revocationReason: note,
          verifiedAt: now,
        },
        { merge: true }
      ).catch(() => {});

      if (cert) {
        const progress = await this.getStudentProgress(cert.courseId, cert.studentId);
        progress.adminCertificateApproved = false;
        progress.certificateIssued = false;
        if (progress.certificate) {
          progress.certificate = {
            ...progress.certificate,
            status: 'Revoked',
            approvedByAdmin: false,
            adminApproverEmail: adminEmail,
            adminReviewNote: note,
            reviewedAt: now,
          };
        }
        await this.saveStudentProgress(progress, true);

        const enrollmentId = sanitizeId(`${cert.studentId}_${cert.courseId}`);
        await setDoc(
          doc(db, 'course_enrollments', enrollmentId),
          stripUndefinedDeep({
            id: enrollmentId,
            studentId: cert.studentId,
            courseId: cert.courseId,
            certificateApprovalStatus: 'Revoked',
            adminReviewNote: note,
            updatedAt: now,
          }),
          { merge: true }
        ).catch(() => {});

        await this.createNotification({
          id: `notif_${Date.now()}_cert_revoked`,
          recipientId: cert.studentId,
          recipientEmail: cert.studentEmail || progress.studentEmail,
          recipientRole: 'STUDENT',
          type: 'certificate_ready',
          title: `Certificate Status Updated (${cert.certificateId})`,
          message: `Your certificate for "${cert.courseTitle || cert.courseName}" was revoked by an administrator. Note: ${note}`,
          actionUrl: `/learn/${encodeURIComponent(cert.courseId)}?tab=certificate`,
          createdAt: now,
          read: false,
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `certificates/${certificateId}`);
      throw err;
    }
  }

  /**
   * Allows an Admin to review any student who has completed course progress/quiz
   * and directly approve & issue an official QR-verified certificate in one click.
   */
  async approveCompletedCourseProgressDirectly(params: {
    progress: StudentProgressRecord;
    enrollment?: CourseEnrollment;
    adminEmail: string;
    reviewNote?: string;
    certificateType?: CertificateType;
  }): Promise<IssuedCertificate> {
    const now = new Date().toISOString();
    const p = params.progress;
    const enr = params.enrollment;
    const score = Math.max(
      p.teacherEvaluation?.totalScore || 0,
      p.quizAveragePercent || 0,
      p.overallProgressPercent || 80
    );

    const hasAddress = Boolean(
      enr?.homeAddress && enr?.flatNumber && enr?.streetAddress && enr?.pincode && enr?.mobileNumber && enr?.alternativeMobileNumber && enr?.state
    );

    const cert = await this.issueCertificate({
      courseId: p.courseId,
      courseTitle: p.courseTitle || enr?.courseTitle || p.courseId,
      courseDuration: p.courseDuration || 'Self-Paced',
      studentId: p.studentId,
      studentName: p.studentName || enr?.studentName || 'OpenFrame Learner',
      studentEmail: p.studentEmail || enr?.studentEmail,
      registrationNumber: p.registrationNumber || enr?.registrationNumber,
      score,
      teacherName: p.assignedTeacherName || 'OpenFrame Admin Council',
      approvedByAdmin: true,
      adminApproverEmail: params.adminEmail,
      adminReviewNote: params.reviewNote?.trim() || 'Directly verified and approved by Administrator.',
      reviewedAt: now,
      submittedForApprovalAt: p.updatedAt || now,
      lessonsCompleted: p.completedLessonIds?.length || 0,
      totalLessons: p.totalMandatoryLessons || Math.max(1, p.completedLessonIds?.length || 1),
      overallProgressPercent: 100,
      quizAveragePercent: p.quizAveragePercent || score,
      certificateType: params.certificateType || 'Course Completion Certificate',
      status: 'Issued',
      addressDetails: hasAddress
        ? {
            homeAddress: enr!.homeAddress!,
            flatNumber: enr!.flatNumber!,
            streetAddress: enr!.streetAddress!,
            pincode: enr!.pincode!,
            mobileNumber: enr!.mobileNumber!,
            alternativeMobileNumber: enr!.alternativeMobileNumber!,
            state: enr!.state!,
          }
        : undefined,
    });

    const updatedProgress: StudentProgressRecord = {
      ...p,
      adminCertificateApproved: true,
      certificateIssued: true,
      certificateEligible: true,
      certificateId: cert.certificateId,
      certificate: cert,
      currentStage: 'CERTIFICATE',
      completedStages: Array.from(new Set<LearningStage>([...(p.completedStages || []), 'CERTIFICATE'])),
      overallProgressPercent: 100,
    };
    await this.saveStudentProgress(updatedProgress, true);

    const enrollmentId = sanitizeId(`${p.studentId}_${p.courseId}`);
    await setDoc(
      doc(db, 'course_enrollments', enrollmentId),
      stripUndefinedDeep({
        id: enrollmentId,
        studentId: p.studentId,
        studentName: cert.studentName,
        studentEmail: cert.studentEmail || '',
        courseId: p.courseId,
        courseTitle: cert.courseTitle || p.courseId,
        status: 'Completed',
        certificateApprovalStatus: 'Approved',
        certificateId: cert.certificateId,
        adminApprovedBy: params.adminEmail,
        adminApprovedAt: now,
        adminReviewNote: cert.adminReviewNote,
        updatedAt: now,
      }),
      { merge: true }
    ).catch(() => {});

    await this.createNotification({
      id: `notif_${Date.now()}_cert_direct`,
      recipientId: p.studentId,
      recipientEmail: cert.studentEmail,
      recipientRole: 'STUDENT',
      type: 'certificate_ready',
      title: `Course Approved & Certificate Issued (${cert.certificateId})`,
      message: `An administrator approved your course completion for "${cert.courseTitle}". Your official QR-verified PDF certificate is ready.`,
      actionUrl: `/learn/${encodeURIComponent(p.courseId)}?tab=certificate`,
      createdAt: now,
      read: false,
    });

    return cert;
  }

  /**
   * Builds the unified Admin Course Approval & Certification queue combining
   * certificate requests, completed student_progress records, and course_enrollments.
   */
  async getCourseApprovalQueue(): Promise<{
    items: CourseApprovalQueueItem[];
    counts: {
      pending: number;
      readyToApprove: number;
      approved: number;
      revisionOrRevoked: number;
      total: number;
    };
  }> {
    try {
      const [certSnap, progSnap, enrSnap] = await Promise.all([
        getDocs(query(collection(db, 'certificates'), limit(150))).catch(() => null),
        getDocs(query(collection(db, 'student_progress'), limit(150))).catch(() => null),
        getDocs(query(collection(db, 'course_enrollments'), limit(150))).catch(() => null),
      ]);

      const certs = certSnap
        ? certSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as IssuedCertificate))
        : [];
      const progresses = progSnap
        ? progSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StudentProgressRecord))
        : [];
      const enrollments = enrSnap
        ? enrSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as CourseEnrollment))
        : [];

      const progressByKey = new Map<string, StudentProgressRecord>();
      for (const p of progresses) {
        if (!p.studentId || !p.courseId) continue;
        progressByKey.set(`${p.studentId}::${p.courseId.toLowerCase()}`, p);
      }

      const enrollmentByKey = new Map<string, CourseEnrollment>();
      for (const e of enrollments) {
        if (!e.studentId || !e.courseId) continue;
        enrollmentByKey.set(`${e.studentId}::${e.courseId.toLowerCase()}`, e);
      }

      const merged = new Map<string, CourseApprovalQueueItem>();

      // 1. Add all certificate documents (highest priority source for approval requests & issued credentials)
      for (const cert of certs) {
        const key = `${cert.studentId}::${String(cert.courseId || '').toLowerCase()}`;
        const prog = progressByKey.get(key);
        const enr = enrollmentByKey.get(key);

        let approvalState: CourseApprovalQueueItem['approvalState'] = 'Pending Admin Approval';
        if (cert.status === 'Issued' || cert.status === 'VERIFIED') approvalState = 'Issued';
        else if (cert.status === 'Revision Requested') approvalState = 'Revision Requested';
        else if (cert.status === 'Revoked') approvalState = 'Revoked';

        const addrParts = [
          cert.flatNumber || enr?.flatNumber,
          cert.homeAddress || enr?.homeAddress,
          cert.streetAddress || enr?.streetAddress,
          cert.state || enr?.state,
          cert.pincode || enr?.pincode,
        ].filter(Boolean);

        const lessonsCompleted =
          prog?.completedLessonIds?.length ?? cert.lessonsCompleted ?? 0;
        const totalLessons =
          prog?.totalMandatoryLessons ?? cert.totalLessons ?? Math.max(1, lessonsCompleted);

        merged.set(key, {
          key,
          studentId: cert.studentId,
          studentName: cert.studentName || prog?.studentName || enr?.studentName || 'Student',
          studentEmail: cert.studentEmail || prog?.studentEmail || enr?.studentEmail || '',
          registrationNumber: cert.registrationNumber || prog?.registrationNumber || enr?.registrationNumber,
          courseId: cert.courseId,
          courseTitle: cert.courseTitle || cert.courseName || prog?.courseTitle || enr?.courseTitle || cert.courseId,
          courseDuration: cert.courseDuration || prog?.courseDuration,
          approvalState,
          lessonsCompleted,
          totalLessons,
          overallProgressPercent:
            approvalState === 'Issued'
              ? 100
              : prog?.overallProgressPercent ?? cert.overallProgressPercent ?? 95,
          quizAveragePercent:
            prog?.quizAveragePercent ?? cert.quizAveragePercent ?? cert.score ?? cert.finalScore ?? 0,
          quizzesPassed: prog?.quizzesPassed ?? ((cert.score ?? 0) >= 70 ? 1 : 0),
          addressVerified: Boolean(cert.addressVerifiedAt || (cert.homeAddress && cert.pincode && cert.mobileNumber)),
          addressSummary: addrParts.length > 0 ? addrParts.join(', ') : undefined,
          submittedAt: cert.submittedForApprovalAt || cert.completionDate || cert.issuedAt || '',
          reviewedAt: cert.reviewedAt,
          adminApproverEmail: cert.adminApproverEmail,
          adminReviewNote: cert.adminReviewNote,
          certificate: cert,
          progress: prog,
          enrollment: enr,
        });
      }

      // 2. Add completed / quiz-passed student_progress records that do NOT yet have a certificate doc
      for (const prog of progresses) {
        if (!prog.studentId || !prog.courseId) continue;
        const key = `${prog.studentId}::${prog.courseId.toLowerCase()}`;
        if (merged.has(key)) continue;

        const lessonsCompleted = prog.completedLessonIds?.length || 0;
        const totalLessons = Math.max(1, prog.totalMandatoryLessons || lessonsCompleted || 1);
        const isCourseCompletedOrEligible =
          lessonsCompleted >= 1 &&
          (prog.overallProgressPercent >= 50 ||
            prog.quizAveragePercent >= 70 ||
            prog.completedStages?.includes('QUIZ_COMPLETION') ||
            prog.certificateEligible);

        if (!isCourseCompletedOrEligible) continue;

        const enr = enrollmentByKey.get(key);
        const addrParts = [
          enr?.flatNumber,
          enr?.homeAddress,
          enr?.streetAddress,
          enr?.state,
          enr?.pincode,
        ].filter(Boolean);

        merged.set(key, {
          key,
          studentId: prog.studentId,
          studentName: prog.studentName || enr?.studentName || 'Student',
          studentEmail: prog.studentEmail || enr?.studentEmail || '',
          registrationNumber: prog.registrationNumber || enr?.registrationNumber,
          courseId: prog.courseId,
          courseTitle: prog.courseTitle || enr?.courseTitle || prog.courseId,
          courseDuration: prog.courseDuration,
          approvalState: 'Ready for Approval',
          lessonsCompleted,
          totalLessons,
          overallProgressPercent: prog.overallProgressPercent || 0,
          quizAveragePercent: prog.quizAveragePercent || 0,
          quizzesPassed: prog.quizzesPassed || (prog.quizAveragePercent >= 70 ? 1 : 0),
          addressVerified: Boolean(enr?.homeAddress && enr?.pincode && enr?.mobileNumber),
          addressSummary: addrParts.length > 0 ? addrParts.join(', ') : undefined,
          submittedAt: prog.updatedAt || prog.lastActiveAt || prog.enrollmentDate || '',
          progress: prog,
          enrollment: enr,
        });
      }

      const priorityOrder: Record<CourseApprovalQueueItem['approvalState'], number> = {
        'Pending Admin Approval': 0,
        'Ready for Approval': 1,
        'Revision Requested': 2,
        Issued: 3,
        Revoked: 4,
      };

      const items = Array.from(merged.values()).sort((a, b) => {
        const pDiff = priorityOrder[a.approvalState] - priorityOrder[b.approvalState];
        if (pDiff !== 0) return pDiff;
        return (b.submittedAt || '').localeCompare(a.submittedAt || '');
      });

      const counts = {
        pending: items.filter((i) => i.approvalState === 'Pending Admin Approval').length,
        readyToApprove: items.filter((i) => i.approvalState === 'Ready for Approval').length,
        approved: items.filter((i) => i.approvalState === 'Issued').length,
        revisionOrRevoked: items.filter(
          (i) => i.approvalState === 'Revision Requested' || i.approvalState === 'Revoked'
        ).length,
        total: items.length,
      };

      return { items, counts };
    } catch (err) {
      console.warn('Error loading course approval queue:', err);
      return {
        items: [],
        counts: { pending: 0, readyToApprove: 0, approved: 0, revisionOrRevoked: 0, total: 0 },
      };
    }
  }

  async getCertificate(certificateId: string): Promise<IssuedCertificate | null> {
    const cleanId = certificateId.trim();
    if (!cleanId) return null;
    try {
      const sanitized = sanitizeId(cleanId);
      let cert: any = null;
      try {
        const snap = await getDoc(doc(db, 'certificates', sanitized));
        if (snap.exists()) {
          cert = { id: snap.id, ...(snap.data() as any) };
        }
      } catch {
        // Anonymous / public QR scanners read the PII-free certificate_verification record below
      }
      if (!cert) {
        const pubSnap = await getDoc(doc(db, 'certificate_verification', sanitized));
        if (!pubSnap.exists()) return null;
        const p = pubSnap.data() as any;
        cert = {
          id: pubSnap.id,
          certificateId: p.certificateId || sanitized,
          studentId: p.studentId || '',
          studentName: p.studentName || 'Verified Learner',
          courseId: p.courseId || 'school-program',
          courseTitle: p.courseTitle || 'OpenFrame Verified Course',
          courseName: p.courseTitle || 'OpenFrame Verified Course',
          schoolName: p.schoolName,
          teacherName: p.issuerName || 'Authorized Institutional Signatory',
          authorizedSignatory: p.schoolName ? `Issued with ${p.schoolName}` : 'Authorized Signatory · OpenFrame Education',
          accreditationBody: p.schoolName
            ? `OpenFrame School Partner Credential · ${p.schoolName}`
            : 'Academic Alliance with HopeNest Global Foundation',
          certificateType: p.certificateType || 'Course Completion Certificate',
          grade: p.grade || 'Verified',
          score: p.score ?? 100,
          completionDate: p.issueDate || '',
          issuedDate: p.issueDate || '',
          status: p.status || 'Issued',
          revocationReason: p.revocationReason,
          correctionNote: p.correctionNote,
        };
      }

      // Generate QR client-side if not yet stored
      if (!cert.qrCodeUrl && typeof window !== 'undefined') {
        const url = cert.verificationUrl || `${window.location.origin}/verify-certificate/${cert.certificateId}`;
        cert.qrCodeUrl = await QRCode.toDataURL(url, { width: 220, margin: 1 });
      }

      // Log verification scan (non-blocking)
      const logId = `ver_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setDoc(doc(db, 'certificate_verifications', logId), {
        id: logId,
        certificateId: cert.certificateId,
        verifiedAt: new Date().toISOString(),
        source: typeof window !== 'undefined' ? window.location.pathname : 'portal',
      }).catch(() => {});

      return cert as IssuedCertificate;
    } catch (err) {
      console.warn('Certificate verification lookup error:', err);
      return null;
    }
  }

  async getCertificatesForStudent(studentUid: string): Promise<IssuedCertificate[]> {
    try {
      const q = query(collection(db, 'certificates'), where('studentId', '==', studentUid), limit(50));
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as IssuedCertificate));
    } catch {
      return [];
    }
  }

  async getPendingCertificatesForAdmin(): Promise<IssuedCertificate[]> {
    try {
      const snap = await getDocs(query(collection(db, 'certificates'), limit(100)));
      return snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as any) } as IssuedCertificate))
        .sort((a, b) => (b.issuedAt || b.completionDate || '').localeCompare(a.issuedAt || a.completionDate || ''));
    } catch {
      return [];
    }
  }

  async downloadCertificatePdf(cert: IssuedCertificate): Promise<void> {
    const docPdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const w = docPdf.internal.pageSize.getWidth();
    const h = docPdf.internal.pageSize.getHeight();

    // Crisp Apple-minimal cream/white credential canvas
    docPdf.setFillColor(255, 255, 255);
    docPdf.rect(0, 0, w, h, 'F');

    // Outer hairline frame + inner border
    docPdf.setDrawColor(15, 23, 42);
    docPdf.setLineWidth(0.8);
    docPdf.rect(10, 10, w - 20, h - 20);
    docPdf.setDrawColor(29, 78, 216);
    docPdf.setLineWidth(0.4);
    docPdf.rect(14, 14, w - 28, h - 28);

    // Header brand block
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(11);
    docPdf.setTextColor(71, 85, 105);
    docPdf.text('OPENFRAME IT SOLUTIONS PRIVATE LIMITED', w / 2, 28, { align: 'center' });

    docPdf.setFont('helvetica', 'normal');
    docPdf.setFontSize(9);
    docPdf.setTextColor(100, 116, 139);
    docPdf.text(
      cert.accreditationBody || 'Academic Alliance with HopeNest Global Foundation',
      w / 2,
      34,
      { align: 'center' }
    );

    // Credential Headline
    const certHeadline = (cert.certificateType || 'Course Completion Certificate').toUpperCase();
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(20);
    docPdf.setTextColor(15, 23, 42);
    docPdf.text(certHeadline, w / 2, 52, { align: 'center' });

    docPdf.setFont('helvetica', 'normal');
    docPdf.setFontSize(11);
    docPdf.setTextColor(100, 116, 139);
    docPdf.text('This credential formally certifies that', w / 2, 66, { align: 'center' });

    // Student Name
    docPdf.setFont('times', 'bold');
    docPdf.setFontSize(30);
    docPdf.setTextColor(29, 78, 216);
    docPdf.text(cert.studentName || 'Verified Learner', w / 2, 82, { align: 'center' });

    docPdf.setDrawColor(203, 213, 225);
    docPdf.line(65, 87, w - 65, 87);

    // Body Statement
    docPdf.setFont('helvetica', 'normal');
    docPdf.setFontSize(11);
    docPdf.setTextColor(51, 65, 85);
    docPdf.text(
      `has successfully completed all mandatory coursework, Quinn AI verification assessments, practical project deliverables,`,
      w / 2,
      98,
      { align: 'center' }
    );
    docPdf.text(
      `and faculty rubric presentation defense with Grade ${cert.grade} (${cert.score ?? cert.finalScore ?? 90}/100) in:`,
      w / 2,
      105,
      { align: 'center' }
    );

    // Course Title
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(18);
    docPdf.setTextColor(15, 23, 42);
    docPdf.text(cert.courseTitle || cert.courseName || cert.courseId, w / 2, 121, {
      align: 'center',
      maxWidth: w - 60,
    });

    // Metadata Footer Grid
    const footerY = 158;
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(9);
    docPdf.setTextColor(100, 116, 139);
    docPdf.text('CERTIFICATE SERIAL', 28, footerY);
    docPdf.text('ISSUE DATE', 28, footerY + 14);

    docPdf.setFont('courier', 'bold');
    docPdf.setFontSize(11);
    docPdf.setTextColor(15, 23, 42);
    docPdf.text(cert.certificateId, 28, footerY + 6);
    docPdf.setFont('helvetica', 'normal');
    const parsedCompletion = cert.completionDate ? new Date(cert.completionDate) : null;
    const safeIssueDate =
      cert.issuedDate ||
      (parsedCompletion && !Number.isNaN(parsedCompletion.getTime())
        ? parsedCompletion.toDateString()
        : new Date().toDateString());
    docPdf.text(safeIssueDate, 28, footerY + 20);

    // Center QR Code
    let qrImage = cert.qrCodeUrl;
    if (!qrImage && typeof window !== 'undefined') {
      const url = cert.verificationUrl || `${window.location.origin}/verify-certificate/${cert.certificateId}`;
      qrImage = await QRCode.toDataURL(url, { width: 200, margin: 1 });
    }
    if (qrImage && qrImage.startsWith('data:image')) {
      docPdf.addImage(qrImage, 'PNG', w / 2 - 15, footerY - 8, 30, 30);
      docPdf.setFont('helvetica', 'normal');
      docPdf.setFontSize(8);
      docPdf.setTextColor(100, 116, 139);
      docPdf.text('Scan to Verify Authenticity', w / 2, footerY + 26, { align: 'center' });
    }

    // Right Signatory
    docPdf.setFont('times', 'italic');
    docPdf.setFontSize(14);
    docPdf.setTextColor(15, 23, 42);
    docPdf.text(cert.teacherName || 'OpenFrame Academic Council', w - 28, footerY + 6, { align: 'right' });
    docPdf.setDrawColor(148, 163, 184);
    docPdf.line(w - 92, footerY + 9, w - 28, footerY + 9);
    docPdf.setFont('helvetica', 'bold');
    docPdf.setFontSize(8);
    docPdf.setTextColor(100, 116, 139);
    docPdf.text(cert.authorizedSignatory || 'Faculty Evaluator & Academic Director', w - 28, footerY + 15, {
      align: 'right',
    });

    docPdf.setFont('helvetica', 'normal');
    docPdf.setFontSize(7.5);
    docPdf.setTextColor(100, 116, 139);
    docPdf.text(
      'Basis: Issued by OpenFrame Education based on internal assessments and coursework completion; not a university degree or external statutory affiliation.',
      w / 2,
      h - 16,
      { align: 'center' }
    );

    docPdf.save(`${cert.certificateId}_OpenFrame_Certificate.pdf`);
  }

  // -------------------------------------------------------------
  // 9. Notifications & Email Dispatch (Module 11)
  // -------------------------------------------------------------
  async getNotifications(recipientId: string, recipientEmail?: string): Promise<LmsNotification[]> {
    const results: LmsNotification[] = [];
    const seenIds = new Set<string>();

    try {
      const q1 = query(
        collection(db, 'notifications'),
        where('recipientId', '==', recipientId),
        limit(40)
      );
      const snap1 = await getDocs(q1);
      snap1.docs.forEach((d) => {
        if (!seenIds.has(d.id)) {
          seenIds.add(d.id);
          results.push({ id: d.id, ...(d.data() as any) });
        }
      });

      if (recipientEmail && recipientEmail !== recipientId) {
        const q2 = query(
          collection(db, 'notifications'),
          where('recipientId', '==', recipientEmail),
          limit(20)
        );
        const snap2 = await getDocs(q2);
        snap2.docs.forEach((d) => {
          if (!seenIds.has(d.id)) {
            seenIds.add(d.id);
            results.push({ id: d.id, ...(d.data() as any) });
          }
        });
      }
    } catch {
      // ignore read errors
    }

    return results.sort((a, b) =>
      (b.createdAt || b.timestamp || '').localeCompare(a.createdAt || a.timestamp || '')
    );
  }

  async markNotificationAsRead(notifId: string): Promise<void> {
    try {
      await updateDoc(doc(db, 'notifications', sanitizeId(notifId)), { read: true });
    } catch {
      // non-blocking
    }
  }

  async createNotification(notif: LmsNotification): Promise<void> {
    const id = sanitizeId(notif.id || `notif_${Date.now()}`);
    const payload = stripUndefinedDeep({
      ...notif,
      id,
      createdAt: notif.createdAt || new Date().toISOString(),
      read: notif.read ?? false,
    });

    try {
      await setDoc(doc(db, 'notifications', id), payload, { merge: true });
    } catch (err) {
      console.warn('Notification Firestore write skipped:', err);
    }

    if (notif.recipientEmail) {
      standaloneApiFetch('/api/notifications/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientEmail: notif.recipientEmail,
          recipientName: notif.recipientRole,
          subject: `[OpenFrame Education] ${notif.title}`,
          message: notif.message,
          type: notif.type,
          actionUrl: notif.actionUrl,
        }),
      }).catch(() => {});
    }
  }

  // -------------------------------------------------------------
  // 10. Parent Portal Linking & Progress Visibility
  // -------------------------------------------------------------
  async linkStudentToParent(
    parentUid: string,
    parentEmail: string,
    parentName: string,
    studentIdentifier: string
  ): Promise<ParentStudentLink> {
    const clean = studentIdentifier.trim();
    if (!clean) throw new Error('Enter your child’s registered email or OpenFrame Student ID (OF-STU-...).');

    let foundStudent: StudentProfile | null = null;

    if (clean.includes('@')) {
      const snap = await getDocs(
        query(collection(db, 'student_profiles'), where('email', '==', clean.toLowerCase()), limit(1))
      );
      if (!snap.empty) {
        foundStudent = { id: snap.docs[0].id, ...(snap.docs[0].data() as any) };
      }
    } else {
      const snap = await getDocs(
        query(collection(db, 'student_profiles'), where('registrationNumber', '==', clean.toUpperCase()), limit(1))
      );
      if (!snap.empty) {
        foundStudent = { id: snap.docs[0].id, ...(snap.docs[0].data() as any) };
      }
    }

    if (!foundStudent) {
      throw new Error(
        `No active student account found matching "${clean}". Ask your child to sign in to the Student Portal once to activate their registration.`
      );
    }

    const linkId = sanitizeId(`${parentUid}_${foundStudent.uid}`);
    const linkDoc: ParentStudentLink = {
      id: linkId,
      parentUid,
      parentEmail: parentEmail.toLowerCase(),
      parentName,
      studentUid: foundStudent.uid,
      studentName: foundStudent.fullName,
      registrationNumber: foundStudent.registrationNumber,
      createdAt: new Date().toISOString(),
    };

    try {
      await setDoc(doc(db, 'parent_links', linkId), linkDoc, { merge: true });
      const userRef = doc(db, 'users', parentUid);
      const uSnap = await getDoc(userRef);
      if (uSnap.exists()) {
        const existingLinked = new Set<string>(uSnap.data().linkedStudentIds || []);
        existingLinked.add(foundStudent.uid);
        await updateDoc(userRef, {
          linkedStudentIds: Array.from(existingLinked),
          updatedAt: new Date().toISOString(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `parent_links/${linkId}`);
    }

    return linkDoc;
  }

  async getLinkedStudentsForParent(parentUid: string): Promise<ParentStudentLink[]> {
    try {
      const q = query(collection(db, 'parent_links'), where('parentUid', '==', parentUid), limit(20));
      const snap = await getDocs(q);
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
    } catch {
      return [];
    }
  }

  async getStudentReportForParent(studentUid: string): Promise<{
    profile: StudentProfile | null;
    progressList: StudentProgressRecord[];
    certificates: IssuedCertificate[];
    quizAttempts: QuizAttempt[];
    evaluations: TeacherEvaluation[];
  }> {
    let profile: StudentProfile | null = null;
    try {
      const pSnap = await getDoc(doc(db, 'student_profiles', studentUid));
      if (pSnap.exists()) profile = pSnap.data() as StudentProfile;
    } catch {
      // ignore
    }

    const [progressList, certificates] = await Promise.all([
      this.getAllStudentProgress(studentUid),
      this.getCertificatesForStudent(studentUid),
    ]);

    let quizAttempts: QuizAttempt[] = [];
    let evaluations: TeacherEvaluation[] = [];
    try {
      const qSnap = await getDocs(
        query(collection(db, 'quiz_attempts'), where('studentId', '==', studentUid), limit(30))
      );
      quizAttempts = qSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));

      const eSnap = await getDocs(
        query(collection(db, 'teacher_evaluations'), where('studentId', '==', studentUid), limit(30))
      );
      evaluations = eSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
    } catch {
      // ignore
    }

    return { profile, progressList, certificates, quizAttempts, evaluations };
  }

  // -------------------------------------------------------------
  // 11. Admin Control Center (Live Analytics, Settings & Assignments)
  // -------------------------------------------------------------
  async getLmsAnalytics(): Promise<{
    totalEnrollments: number;
    videosCompleted: number;
    quizzesGraded: number;
    quizPassRate: number;
    projectsSubmitted: number;
    evaluationsCompleted: number;
    certificatesIssued: number;
    pendingAdminCertificates: number;
    activeTeachers: number;
    activeStudents: number;
    totalSearches: number;
    completedCoursesCount: number;
    pendingAssessmentsCount: number;
  }> {
    try {
      const [enr, vid, quiz, proj, evals, certs, stu, tch, searches, progSnap, presSnap] = await Promise.all([
        getDocs(query(collection(db, 'course_enrollments'), limit(500))),
        getDocs(query(collection(db, 'video_learning_sessions'), where('completed', '==', true), limit(500))),
        getDocs(query(collection(db, 'quiz_attempts'), limit(500))),
        getDocs(query(collection(db, 'project_submissions'), limit(500))),
        getDocs(query(collection(db, 'teacher_evaluations'), limit(500))),
        getDocs(query(collection(db, 'certificates'), limit(500))),
        getDocs(query(collection(db, 'student_profiles'), limit(500))),
        getDocs(query(collection(db, 'teacher_profiles'), limit(500))),
        getDocs(query(collection(db, 'search_history'), limit(500))).catch(() => ({ size: 0 } as any)),
        getDocs(query(collection(db, 'student_progress'), limit(500))).catch(() => ({ docs: [] } as any)),
        getDocs(query(collection(db, 'presentations'), limit(500))).catch(() => ({ docs: [] } as any)),
      ]);

      const quizDocs = quiz.docs.map((d) => d.data() as QuizAttempt);
      const passedCount = quizDocs.filter((q) => q.passed).length;
      const certDocs = certs.docs.map((d) => d.data() as IssuedCertificate);
      const projDocs = proj.docs.map((d) => d.data() as ProjectSubmission);
      const presDocs = presSnap.docs ? presSnap.docs.map((d: any) => d.data() as StudentPresentation) : [];
      const progDocs = progSnap.docs ? progSnap.docs.map((d: any) => d.data() as StudentProgressRecord) : [];

      const completedCoursesCount = progDocs.filter(
        (p: StudentProgressRecord) =>
          (p.overallProgressPercent || 0) >= 100 ||
          Boolean(p.certificateIssued) ||
          (p.completedStages || []).includes('CERTIFICATE')
      ).length;

      const pendingProjects = projDocs.filter((p) => p.status === 'Submitted' || p.status === 'Under Review').length;
      const pendingPres = presDocs.filter((p: StudentPresentation) => p.status === 'Submitted' || p.status === 'Scheduled').length;

      return {
        totalEnrollments: enr.size,
        videosCompleted: vid.size,
        quizzesGraded: quiz.size,
        quizPassRate: quiz.size > 0 ? Math.round((passedCount / quiz.size) * 100) : 0,
        projectsSubmitted: proj.size,
        evaluationsCompleted: evals.size,
        certificatesIssued: certDocs.filter((c) => c.status === 'Issued' || c.status === 'VERIFIED').length,
        pendingAdminCertificates: certDocs.filter((c) => c.status === 'Pending Admin Approval').length,
        activeStudents: stu.size,
        activeTeachers: tch.size,
        totalSearches: searches.size || 0,
        completedCoursesCount,
        pendingAssessmentsCount: pendingProjects + pendingPres,
      };
    } catch (err) {
      console.warn('Analytics aggregation fallback:', err);
      return {
        totalEnrollments: 0,
        videosCompleted: 0,
        quizzesGraded: 0,
        quizPassRate: 0,
        projectsSubmitted: 0,
        evaluationsCompleted: 0,
        certificatesIssued: 0,
        pendingAdminCertificates: 0,
        activeStudents: 0,
        activeTeachers: 0,
        totalSearches: 0,
        completedCoursesCount: 0,
        pendingAssessmentsCount: 0,
      };
    }
  }

  async getLmsGlobalSettings(): Promise<LmsGlobalSettings> {
    try {
      const snap = await getDoc(doc(db, 'lms_settings', 'global'));
      if (snap.exists()) {
        return { ...DEFAULT_GLOBAL_SETTINGS, ...(snap.data() as any) };
      }
    } catch {
      // fallback
    }
    return DEFAULT_GLOBAL_SETTINGS;
  }

  async saveLmsGlobalSettings(settings: LmsGlobalSettings): Promise<void> {
    try {
      await setDoc(
        doc(db, 'lms_settings', 'global'),
        stripUndefinedDeep({ ...settings, id: 'global', updatedAt: new Date().toISOString() }),
        { merge: true }
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'lms_settings/global');
    }
  }

  async getCertificateTemplates(): Promise<CertificateTemplate[]> {
    try {
      const snap = await getDocs(collection(db, 'certificate_templates'));
      if (!snap.empty) {
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as CertificateTemplate));
      }
    } catch {
      // fallback
    }
    return [DEFAULT_CERT_TEMPLATE];
  }

  async saveCertificateTemplate(tpl: CertificateTemplate): Promise<void> {
    const id = sanitizeId(tpl.id || 'default_2026');
    try {
      await setDoc(
        doc(db, 'certificate_templates', id),
        stripUndefinedDeep({ ...tpl, id, updatedAt: new Date().toISOString() }),
        { merge: true }
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `certificate_templates/${id}`);
    }
  }

  async getAllStudentProfiles(): Promise<StudentProfile[]> {
    try {
      const snap = await getDocs(query(collection(db, 'student_profiles'), limit(200)));
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StudentProfile));
    } catch {
      return [];
    }
  }

  async getAllTeacherProfiles(): Promise<TeacherProfile[]> {
    try {
      const snap = await getDocs(query(collection(db, 'teacher_profiles'), limit(100)));
      return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as TeacherProfile));
    } catch {
      return [];
    }
  }

  async assignTeacherToStudentOrCourse(params: {
    teacherUid: string;
    teacherName: string;
    studentUid?: string;
    courseId?: string;
  }): Promise<void> {
    const now = new Date().toISOString();
    try {
      const tchRef = doc(db, 'teacher_profiles', sanitizeId(params.teacherUid));
      const tchSnap = await getDoc(tchRef);
      if (tchSnap.exists()) {
        const tch = tchSnap.data() as TeacherProfile;
        const courses = new Set(tch.assignedCourseIds || []);
        const students = new Set(tch.assignedStudentIds || []);
        if (params.courseId) courses.add(params.courseId);
        if (params.studentUid) students.add(params.studentUid);
        await updateDoc(tchRef, {
          assignedCourseIds: Array.from(courses),
          assignedStudentIds: Array.from(students),
          updatedAt: now,
        });
      }

      if (params.studentUid) {
        const stuRef = doc(db, 'student_profiles', sanitizeId(params.studentUid));
        await updateDoc(stuRef, {
          assignedTeacherId: params.teacherUid,
          assignedTeacherName: params.teacherName,
          updatedAt: now,
        });

        if (params.courseId) {
          const progRef = doc(db, 'student_progress', sanitizeId(`${params.studentUid}_${params.courseId}`));
          const progSnap = await getDoc(progRef);
          if (progSnap.exists()) {
            await updateDoc(progRef, {
              assignedTeacherId: params.teacherUid,
              assignedTeacherName: params.teacherName,
              updatedAt: now,
            });
          }
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'teacher_assignment');
    }
  }

  // -------------------------------------------------------------
  // 12. Student Notes, Bookmarks, Search History, Consent & Reports
  // -------------------------------------------------------------
  async saveLessonNote(note: StudentLessonNote): Promise<StudentLessonNote> {
    const id = sanitizeId(note.id || `${note.studentId}_${note.courseId}_${note.lessonId}`);
    const now = new Date().toISOString();
    const record: StudentLessonNote = stripUndefinedDeep({
      ...note,
      id,
      updatedAt: now,
      createdAt: note.createdAt || now,
    });
    try {
      await setDoc(doc(db, 'student_notes', id), record, { merge: true });
    } catch {
      // Fall back to local cache if unauthenticated
    }
    try {
      const key = `openframe_notes_${note.studentId}`;
      const existing = JSON.parse(localStorage.getItem(key) || '[]') as StudentLessonNote[];
      const next = [record, ...existing.filter((n) => n.id !== id)].slice(0, 100);
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // ignore storage error
    }
    return record;
  }

  async getStudentNotes(studentId: string, courseId?: string): Promise<StudentLessonNote[]> {
    const byId = new Map<string, StudentLessonNote>();
    try {
      const key = `openframe_notes_${studentId}`;
      const local = JSON.parse(localStorage.getItem(key) || '[]') as StudentLessonNote[];
      local.forEach((n) => {
        if (!courseId || n.courseId === courseId) byId.set(n.id, n);
      });
    } catch {
      // ignore
    }
    try {
      const q = query(collection(db, 'student_notes'), where('studentId', '==', studentId), limit(100));
      const snap = await getDocs(q);
      snap.docs.forEach((d) => {
        const data = { id: d.id, ...(d.data() as any) } as StudentLessonNote;
        if (!courseId || data.courseId === courseId) byId.set(data.id, data);
      });
    } catch {
      // ignore
    }
    return Array.from(byId.values()).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }

  async deleteLessonNote(noteId: string, studentId: string): Promise<void> {
    try {
      await deleteDoc(doc(db, 'student_notes', sanitizeId(noteId)));
    } catch {
      // ignore
    }
    try {
      const key = `openframe_notes_${studentId}`;
      const local = JSON.parse(localStorage.getItem(key) || '[]') as StudentLessonNote[];
      localStorage.setItem(key, JSON.stringify(local.filter((n) => n.id !== noteId)));
    } catch {
      // ignore
    }
  }

  async toggleLessonBookmark(bookmark: Omit<StudentLessonBookmark, 'id' | 'savedAt'>): Promise<boolean> {
    const id = sanitizeId(`${bookmark.studentId}_${bookmark.courseId}_${bookmark.lessonId}`);
    const existing = await this.getStudentBookmarks(bookmark.studentId);
    const alreadySaved = existing.some((b) => b.id === id);

    if (alreadySaved) {
      try {
        await deleteDoc(doc(db, 'student_bookmarks', id));
      } catch {
        // ignore
      }
      try {
        const key = `openframe_bookmarks_${bookmark.studentId}`;
        localStorage.setItem(key, JSON.stringify(existing.filter((b) => b.id !== id)));
      } catch {
        // ignore
      }
      return false;
    }

    const record: StudentLessonBookmark = stripUndefinedDeep({
      ...bookmark,
      id,
      savedAt: new Date().toISOString(),
    });
    try {
      await setDoc(doc(db, 'student_bookmarks', id), record, { merge: true });
    } catch {
      // ignore
    }
    try {
      const key = `openframe_bookmarks_${bookmark.studentId}`;
      localStorage.setItem(key, JSON.stringify([record, ...existing].slice(0, 120)));
    } catch {
      // ignore
    }
    return true;
  }

  async getStudentBookmarks(studentId: string): Promise<StudentLessonBookmark[]> {
    const byId = new Map<string, StudentLessonBookmark>();
    try {
      const key = `openframe_bookmarks_${studentId}`;
      const local = JSON.parse(localStorage.getItem(key) || '[]') as StudentLessonBookmark[];
      local.forEach((b) => byId.set(b.id, b));
    } catch {
      // ignore
    }
    try {
      const q = query(collection(db, 'student_bookmarks'), where('studentId', '==', studentId), limit(100));
      const snap = await getDocs(q);
      snap.docs.forEach((d) => {
        const data = { id: d.id, ...(d.data() as any) } as StudentLessonBookmark;
        byId.set(data.id, data);
      });
    } catch {
      // ignore
    }
    return Array.from(byId.values()).sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
  }

  async recordSearchHistory(entry: Omit<SearchHistoryEntry, 'id' | 'searchedAt'>): Promise<void> {
    const id = sanitizeId(`srch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    const record: SearchHistoryEntry = stripUndefinedDeep({
      ...entry,
      id,
      searchedAt: new Date().toISOString(),
    });
    try {
      await setDoc(doc(db, 'search_history', id), record);
    } catch {
      // ignore
    }
  }

  async getSearchHistory(userId?: string, maxCount = 50): Promise<SearchHistoryEntry[]> {
    try {
      const q = userId
        ? query(collection(db, 'search_history'), where('userId', '==', userId), limit(maxCount))
        : query(collection(db, 'search_history'), limit(maxCount));
      const snap = await getDocs(q);
      return snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as any) } as SearchHistoryEntry))
        .sort((a, b) => (b.searchedAt || '').localeCompare(a.searchedAt || ''));
    } catch {
      return [];
    }
  }

  async recordConsentRecord(record: Omit<ConsentRecord, 'id' | 'recordedAt'>): Promise<void> {
    const id = sanitizeId(`consent_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    const payload: ConsentRecord = stripUndefinedDeep({
      ...record,
      id,
      recordedAt: new Date().toISOString(),
    });
    try {
      await setDoc(doc(db, 'consent_records', id), payload);
    } catch {
      // non-blocking
    }
  }

  async saveAiLearningPath(path: AiLearningPath): Promise<AiLearningPath> {
    const id = sanitizeId(path.id || `ai_path_${Date.now()}`);
    const payload: AiLearningPath = stripUndefinedDeep({
      ...path,
      id,
      updatedAt: new Date().toISOString(),
    });
    cacheModeledCourse(aiPathToMarketplaceCourse(payload));
    try {
      await setDoc(doc(db, 'ai_learning_paths', id), payload, { merge: true });
    } catch {
      // ignore if offline
    }
    return payload;
  }

  async getAiLearningPaths(maxCount = 30): Promise<AiLearningPath[]> {
    try {
      const snap = await getDocs(query(collection(db, 'ai_learning_paths'), limit(maxCount)));
      return snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as any) } as AiLearningPath))
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    } catch {
      return [];
    }
  }

  async approveAiLearningPath(pathId: string, approved: boolean): Promise<void> {
    try {
      await updateDoc(doc(db, 'ai_learning_paths', sanitizeId(pathId)), {
        approvedByAdmin: approved,
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // ignore
    }
  }

  async submitContentReport(report: Omit<ContentReport, 'id' | 'status' | 'createdAt'>): Promise<ContentReport> {
    const id = sanitizeId(`rep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    const payload: ContentReport = stripUndefinedDeep({
      ...report,
      id,
      status: 'Submitted',
      createdAt: new Date().toISOString(),
    });
    try {
      await setDoc(doc(db, 'content_reports', id), payload);
    } catch (err) {
      console.warn('Report submit warning:', err);
    }
    return payload;
  }

  async getContentReports(maxCount = 50): Promise<ContentReport[]> {
    try {
      const snap = await getDocs(query(collection(db, 'content_reports'), limit(maxCount)));
      return snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as any) } as ContentReport))
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    } catch {
      return [];
    }
  }

  async updateContentReportStatus(reportId: string, status: ContentReport['status']): Promise<void> {
    try {
      await updateDoc(doc(db, 'content_reports', sanitizeId(reportId)), { status });
    } catch {
      // ignore
    }
  }

  async getStudentExtendedAnalyticsData(studentUid: string): Promise<{
    quizAttempts: QuizAttempt[];
    videoSessions: VideoLearningSession[];
    projectSubmissions: ProjectSubmission[];
    presentations: StudentPresentation[];
    evaluations: TeacherEvaluation[];
    notes: StudentLessonNote[];
    bookmarks: StudentLessonBookmark[];
    searchHistory: SearchHistoryEntry[];
  }> {
    const [quizSnap, vidSnap, projSnap, presSnap, evalSnap, notes, bookmarks, searchHistory] = await Promise.all([
      getDocs(query(collection(db, 'quiz_attempts'), where('studentId', '==', studentUid), limit(100))).catch(() => null),
      getDocs(query(collection(db, 'video_learning_sessions'), where('studentId', '==', studentUid), limit(150))).catch(() => null),
      getDocs(query(collection(db, 'project_submissions'), where('studentId', '==', studentUid), limit(50))).catch(() => null),
      getDocs(query(collection(db, 'presentations'), where('studentId', '==', studentUid), limit(50))).catch(() => null),
      getDocs(query(collection(db, 'teacher_evaluations'), where('studentId', '==', studentUid), limit(50))).catch(() => null),
      this.getStudentNotes(studentUid),
      this.getStudentBookmarks(studentUid),
      this.getSearchHistory(studentUid, 40),
    ]);

    return {
      quizAttempts: quizSnap ? quizSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as QuizAttempt)) : [],
      videoSessions: vidSnap ? vidSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as VideoLearningSession)) : [],
      projectSubmissions: projSnap ? projSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as ProjectSubmission)) : [],
      presentations: presSnap ? presSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StudentPresentation)) : [],
      evaluations: evalSnap ? evalSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as TeacherEvaluation)) : [],
      notes,
      bookmarks,
      searchHistory,
    };
  }

  async getSystemTelemetry(): Promise<ApiUsageTelemetry | null> {
    try {
      const res = await standaloneApiFetch('/api/system/telemetry');
      if (res.ok) return await res.json();
    } catch {
      // ignore
    }
    return null;
  }

  // ====================================================
  // Q&A HISTORY (/qa_history) & DISCOVERY ANALYTICS (/recommendation_analytics)
  // ====================================================

  async saveQaEntry(entry: Omit<QaSavedRecord, 'id' | 'savedAt'>): Promise<QaSavedRecord> {
    if (!entry.studentId) throw new Error('Authentication required to save Q&A answers.');
    const id = sanitizeId(`qa_${entry.studentId.slice(0, 16)}_${Date.now().toString(36)}`);
    const payload: QaSavedRecord = stripUndefinedDeep({
      ...entry,
      id,
      savedAt: new Date().toISOString(),
    });
    await setDoc(doc(db, 'qa_history', id), payload);
    return payload;
  }

  async getQaHistory(studentId: string, maxCount = 50): Promise<QaSavedRecord[]> {
    if (!studentId) return [];
    try {
      const snap = await getDocs(
        query(collection(db, 'qa_history'), where('studentId', '==', studentId), limit(maxCount))
      );
      return snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as any) } as QaSavedRecord))
        .sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
    } catch {
      return [];
    }
  }

  async deleteQaEntry(id: string): Promise<void> {
    if (!id) return;
    await deleteDoc(doc(db, 'qa_history', sanitizeId(id)));
  }

  async logDiscoveryAnalyticsEvent(
    event: Omit<RecommendationAnalyticsEvent, 'id' | 'createdAt'>
  ): Promise<void> {
    const id = sanitizeId(`ana_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`);
    const payload: RecommendationAnalyticsEvent = stripUndefinedDeep({
      ...event,
      id,
      query: String(event.query || '').slice(0, 240),
      createdAt: new Date().toISOString(),
    });
    try {
      await setDoc(doc(db, 'recommendation_analytics', id), payload);
    } catch {
      // Non-blocking telemetry
    }
  }

  async getDiscoveryAnalyticsSummary(): Promise<{
    totalSearches: number;
    totalEvents: number;
    totalEnrollments: number;
    youtubeClicks: number;
    qaCount: number;
    topSearchedSubjects: Array<{ label: string; count: number }>;
    popularDegrees: Array<{ label: string; count: number }>;
    topRequestedSkills: Array<{ label: string; count: number }>;
    recentEvents: RecommendationAnalyticsEvent[];
  }> {
    const [searchSnap, eventSnap, enrollSnap] = await Promise.all([
      getDocs(query(collection(db, 'search_history'), limit(300))).catch(() => null),
      getDocs(query(collection(db, 'recommendation_analytics'), limit(500))).catch(() => null),
      getDocs(query(collection(db, 'course_enrollments'), limit(500))).catch(() => null),
    ]);

    const searches = searchSnap ? searchSnap.docs.map((d) => d.data() as SearchHistoryEntry) : [];
    const events = eventSnap
      ? eventSnap.docs
          .map((d) => d.data() as RecommendationAnalyticsEvent)
          .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      : [];
    const enrollments = enrollSnap ? enrollSnap.docs.map((d) => d.data() as any) : [];

    const subjectMap = new Map<string, number>();
    const degreeMap = new Map<string, number>();
    const skillMap = new Map<string, number>();

    searches.forEach((s) => {
      const q = String(s.query || '').trim();
      if (q) subjectMap.set(q, (subjectMap.get(q) || 0) + 1);
    });

    let youtubeClicks = 0;
    let qaCount = 0;
    events.forEach((e) => {
      if (e.eventType === 'youtube_watch') youtubeClicks++;
      if (e.eventType === 'qa_ask') qaCount++;
      if (e.subject) skillMap.set(e.subject, (skillMap.get(e.subject) || 0) + 1);
      if (e.degreeOrClass) degreeMap.set(e.degreeOrClass, (degreeMap.get(e.degreeOrClass) || 0) + 1);
      if (e.query && e.eventType === 'search') {
        subjectMap.set(e.query, (subjectMap.get(e.query) || 0) + 1);
      }
    });

    const sortMap = (m: Map<string, number>) =>
      Array.from(m.entries())
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 10);

    return {
      totalSearches: searches.length,
      totalEvents: events.length,
      totalEnrollments: enrollments.length,
      youtubeClicks,
      qaCount,
      topSearchedSubjects: sortMap(subjectMap),
      popularDegrees: sortMap(degreeMap),
      topRequestedSkills: sortMap(skillMap),
      recentEvents: events.slice(0, 20),
    };
  }

  /**
   * Admin Student Intelligence & Registered Student Notifications aggregation.
   * Pulls live Firestore enrollments, registrations, projects, quiz attempts,
   * progress records, certificates, and IQ/EQ/SQ assessments for authorized admins.
   */
  async getAdminStudentIntelligence(): Promise<AdminStudentIntelligenceReport> {
    const [
      enrollSnap,
      regSnap,
      profileSnap,
      progressSnap,
      projectSnap,
      quizSnap,
      certSnap,
      iqSnap,
    ] = await Promise.all([
      getDocs(query(collection(db, 'course_enrollments'), limit(500))).catch(() => null),
      getDocs(query(collection(db, 'student_registrations'), limit(300))).catch(() => null),
      getDocs(query(collection(db, 'student_profiles'), limit(500))).catch(() => null),
      getDocs(query(collection(db, 'student_progress'), limit(500))).catch(() => null),
      getDocs(query(collection(db, 'project_submissions'), limit(500))).catch(() => null),
      getDocs(query(collection(db, 'quiz_attempts'), limit(500))).catch(() => null),
      getDocs(query(collection(db, 'certificates'), limit(500))).catch(() => null),
      getDocs(query(collection(db, 'iq_eq_sq_assessments'), limit(300))).catch(() => null),
    ]);

    const enrollments = enrollSnap
      ? enrollSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as CourseEnrollment))
      : [];
    const registrations = regSnap
      ? regSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StudentRegistration))
      : [];
    const profiles = profileSnap
      ? profileSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StudentProfile))
      : [];
    const progressDocs = progressSnap
      ? progressSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StudentProgressRecord))
      : [];
    const projectDocs = projectSnap
      ? projectSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as ProjectSubmission))
      : [];
    const quizDocs = quizSnap
      ? quizSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as QuizAttempt))
      : [];
    const certDocs = certSnap
      ? certSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as IssuedCertificate))
      : [];
    const iqDocs = iqSnap
      ? iqSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))
      : [];

    type MutableBucket = {
      studentId: string;
      studentName: string;
      studentEmail: string;
      registrationNumber?: string;
      studentIdNumber?: string;
      mobileNumber?: string;
      alternativeMobileNumber?: string;
      addressSummary?: string;
      state?: string;
      pincode?: string;
      institution?: string;
      courseTitles: Set<string>;
      latestCourseId?: string;
      latestCourseTitle?: string;
      latestCourseAt: string;
      enrolledAmountInr: number;
      projectsSubmitted: number;
      projectsApproved: number;
      quizScores: number[];
      progressPercents: number[];
      iqScores: number[];
      certificateStatus: AdminStudentRecord['certificateStatus'];
      lastActivityAt: string;
    };

    const mergeKycDetails = (
      b: MutableBucket,
      kyc: {
        studentIdNumber?: string;
        mobileNumber?: string;
        alternativeMobileNumber?: string;
        flatNumber?: string;
        houseNumber?: string;
        homeAddress?: string;
        streetAddress?: string;
        city?: string;
        district?: string;
        state?: string;
        pincode?: string;
        address?: string;
        institution?: string;
      }
    ) => {
      if (kyc.studentIdNumber && !b.studentIdNumber) b.studentIdNumber = kyc.studentIdNumber.trim();
      if (kyc.mobileNumber && !b.mobileNumber) b.mobileNumber = kyc.mobileNumber.trim();
      if (kyc.alternativeMobileNumber && !b.alternativeMobileNumber) {
        b.alternativeMobileNumber = kyc.alternativeMobileNumber.trim();
      }
      if (kyc.state && !b.state) b.state = kyc.state.trim();
      if (kyc.pincode && !b.pincode) b.pincode = kyc.pincode.trim();
      if (kyc.institution && !b.institution) b.institution = kyc.institution.trim();
      if (!b.addressSummary) {
        const composed =
          kyc.address?.trim() ||
          [
            kyc.flatNumber || kyc.houseNumber,
            kyc.homeAddress,
            kyc.streetAddress,
            kyc.city || kyc.district,
            kyc.state,
            kyc.pincode,
          ]
            .map((part) => (part || '').trim())
            .filter(Boolean)
            .join(', ');
        if (composed) b.addressSummary = composed;
      }
    };

    const buckets = new Map<string, MutableBucket>();
    const emailToKey = new Map<string, string>();

    const ensureBucket = (
      rawId: string,
      name?: string,
      email?: string,
      regNo?: string
    ): MutableBucket => {
      const cleanEmail = (email || '').trim().toLowerCase();
      let key = rawId ? rawId.trim() : '';
      if (!key && cleanEmail && emailToKey.has(cleanEmail)) {
        key = emailToKey.get(cleanEmail)!;
      }
      if (!key) {
        key = cleanEmail || `stu_${buckets.size + 1}`;
      }
      if (!buckets.has(key) && cleanEmail && emailToKey.has(cleanEmail)) {
        key = emailToKey.get(cleanEmail)!;
      }
      let b = buckets.get(key);
      if (!b) {
        b = {
          studentId: key,
          studentName: name?.trim() || 'Registered Student',
          studentEmail: email?.trim() || '',
          registrationNumber: regNo,
          courseTitles: new Set<string>(),
          latestCourseAt: '',
          enrolledAmountInr: 0,
          projectsSubmitted: 0,
          projectsApproved: 0,
          quizScores: [],
          progressPercents: [],
          iqScores: [],
          certificateStatus: 'In Progress',
          lastActivityAt: '',
        };
        buckets.set(key, b);
      } else {
        if (name && (b.studentName === 'Registered Student' || !b.studentName)) {
          b.studentName = name.trim();
        }
        if (email && !b.studentEmail) {
          b.studentEmail = email.trim();
        }
        if (regNo && !b.registrationNumber) {
          b.registrationNumber = regNo;
        }
      }
      if (cleanEmail) {
        emailToKey.set(cleanEmail, b.studentId);
      }
      return b;
    };

    const bumpActivity = (b: MutableBucket, ts?: string) => {
      if (ts && ts > b.lastActivityAt) b.lastActivityAt = ts;
    };

    profiles.forEach((p) => {
      const b = ensureBucket(p.uid || p.id, p.fullName, p.email, p.registrationNumber);
      mergeKycDetails(b, {
        studentIdNumber: p.studentIdNumber,
        mobileNumber: p.mobileNumber,
        alternativeMobileNumber: p.alternativeMobileNumber,
        flatNumber: p.flatNumber,
        houseNumber: p.houseNumber,
        homeAddress: p.homeAddress,
        streetAddress: p.streetAddress,
        city: p.city,
        district: p.district,
        state: p.state,
        pincode: p.pincode,
        institution: p.institution,
      });
      bumpActivity(b, p.updatedAt || p.createdAt);
    });

    registrations.forEach((r) => {
      const b = ensureBucket(
        r.emailAddress ? emailToKey.get(r.emailAddress.toLowerCase()) || `reg_${r.id}` : `reg_${r.id}`,
        r.fullName,
        r.emailAddress,
        r.registrationNumber
      );
      mergeKycDetails(b, {
        studentIdNumber: r.studentIdNumber,
        mobileNumber: r.mobileNumber,
        alternativeMobileNumber: r.alternativeMobileNumber,
        houseNumber: r.houseNumber,
        homeAddress: r.homeAddress,
        streetAddress: r.streetAddress,
        city: r.city,
        district: r.district,
        state: r.state,
        pincode: r.pincode,
        institution: r.schoolCollegeName,
      });
      if (r.interestedCourse) {
        b.courseTitles.add(r.interestedCourse);
        if (!b.latestCourseTitle) b.latestCourseTitle = r.interestedCourse;
      }
      bumpActivity(b, r.registeredAt);
    });

    enrollments.forEach((en) => {
      const b = ensureBucket(en.studentId, en.studentName, en.studentEmail, en.registrationNumber);
      mergeKycDetails(b, {
        studentIdNumber: en.studentIdNumber,
        mobileNumber: en.mobileNumber || en.studentPhone,
        alternativeMobileNumber: en.alternativeMobileNumber,
        flatNumber: en.flatNumber,
        homeAddress: en.homeAddress,
        streetAddress: en.streetAddress,
        city: en.city,
        district: en.district,
        state: en.state,
        pincode: en.pincode,
        address: en.address,
        institution: en.institution,
      });
      const title = en.courseTitle || en.courseId;
      if (title) b.courseTitles.add(title);
      const enAt = en.enrolledAt || en.updatedAt || '';
      if (enAt >= b.latestCourseAt) {
        b.latestCourseAt = enAt;
        b.latestCourseId = en.courseId;
        b.latestCourseTitle = title;
      }
      const fee = typeof en.feeAmount === 'number' && !Number.isNaN(en.feeAmount) ? en.feeAmount : 0;
      b.enrolledAmountInr += Math.max(0, fee);
      if (en.certificateApprovalStatus === 'Approved') {
        b.certificateStatus = 'Approved';
      } else if (en.certificateApprovalStatus === 'Pending Admin Approval' && b.certificateStatus !== 'Approved') {
        b.certificateStatus = 'Pending Admin Approval';
      } else if (en.certificateApprovalStatus === 'Revision Requested' && b.certificateStatus === 'In Progress') {
        b.certificateStatus = 'Revision Requested';
      }
      bumpActivity(b, en.updatedAt || en.enrolledAt);
    });

    progressDocs.forEach((pr) => {
      const b = ensureBucket(pr.studentId, pr.studentName, undefined);
      if (pr.courseTitle) b.courseTitles.add(pr.courseTitle);
      if (typeof pr.overallProgressPercent === 'number') {
        b.progressPercents.push(Math.min(100, Math.max(0, pr.overallProgressPercent)));
      }
      if (typeof pr.quizAveragePercent === 'number' && pr.quizAveragePercent > 0 && b.quizScores.length === 0) {
        b.quizScores.push(pr.quizAveragePercent);
      }
      if (pr.certificateIssued) {
        b.certificateStatus = 'Approved';
      }
      bumpActivity(b, pr.lastActiveAt || pr.updatedAt);
    });

    projectDocs.forEach((pj) => {
      const b = ensureBucket(pj.studentId, pj.studentName, undefined);
      b.projectsSubmitted += 1;
      if (pj.status === 'Approved' || String(pj.status).toUpperCase() === 'APPROVED') {
        b.projectsApproved += 1;
      }
      bumpActivity(b, pj.submittedAt);
    });

    quizDocs.forEach((q) => {
      const b = ensureBucket(q.studentId, q.studentName, undefined);
      if (typeof q.percentageScore === 'number' && !Number.isNaN(q.percentageScore)) {
        b.quizScores.push(Math.min(100, Math.max(0, q.percentageScore)));
      }
      bumpActivity(b, q.submittedAt);
    });

    certDocs.forEach((c) => {
      const b = ensureBucket(c.studentId, c.studentName, c.studentEmail);
      if (c.courseTitle) b.courseTitles.add(c.courseTitle);
      if (c.status === 'Issued' || c.status === 'VERIFIED') {
        b.certificateStatus = 'Approved';
      } else if (c.status === 'Pending Admin Approval' && b.certificateStatus !== 'Approved') {
        b.certificateStatus = 'Pending Admin Approval';
      } else if (c.status === 'Revision Requested' && b.certificateStatus === 'In Progress') {
        b.certificateStatus = 'Revision Requested';
      }
      bumpActivity(b, c.reviewedAt || c.submittedForApprovalAt || c.issuedAt);
    });

    iqDocs.forEach((iq: any) => {
      if (!iq.studentId) return;
      const b = ensureBucket(iq.studentId, iq.studentName, iq.studentEmail);
      if (typeof iq.percentage === 'number' && !Number.isNaN(iq.percentage)) {
        b.iqScores.push(Math.min(100, Math.max(0, iq.percentage)));
      }
      bumpActivity(b, iq.completedAt || iq.createdAt);
    });

    const students: AdminStudentRecord[] = Array.from(buckets.values()).map((b) => {
      const avgQuiz =
        b.quizScores.length > 0
          ? Math.round(b.quizScores.reduce((s, v) => s + v, 0) / b.quizScores.length)
          : null;
      const bestQuiz = b.quizScores.length > 0 ? Math.round(Math.max(...b.quizScores)) : null;
      const avgProgress =
        b.progressPercents.length > 0
          ? Math.round(b.progressPercents.reduce((s, v) => s + v, 0) / b.progressPercents.length)
          : 0;
      const avgIq =
        b.iqScores.length > 0
          ? Math.round(b.iqScores.reduce((s, v) => s + v, 0) / b.iqScores.length)
          : null;

      // Transparent learning ability score computed exclusively from real recorded signals
      const weightedSignals: Array<{ weight: number; value: number; label: string }> = [];
      if (avgQuiz !== null) {
        weightedSignals.push({ weight: 0.4, value: avgQuiz, label: `Quiz ${avgQuiz}%` });
      }
      if (avgProgress > 0) {
        weightedSignals.push({ weight: 0.3, value: avgProgress, label: `Progress ${avgProgress}%` });
      }
      if (b.projectsSubmitted > 0) {
        const projScore = Math.min(100, b.projectsApproved > 0 ? 100 : 75);
        weightedSignals.push({
          weight: 0.15,
          value: projScore,
          label: `Projects ${b.projectsApproved}/${b.projectsSubmitted}`,
        });
      }
      if (avgIq !== null) {
        weightedSignals.push({ weight: 0.15, value: avgIq, label: `IQ/EQ/SQ ${avgIq}%` });
      }

      let learningAbilityScore: number | null = null;
      let learningAbilityTier: LearningAbilityTier = 'Not Assessed Yet';
      let learningAbilityBasis = 'Awaiting first quiz, project, or module progress';

      if (weightedSignals.length > 0) {
        const totalWeight = weightedSignals.reduce((s, x) => s + x.weight, 0);
        learningAbilityScore = Math.round(
          weightedSignals.reduce((s, x) => s + x.value * (x.weight / totalWeight), 0)
        );
        if (learningAbilityScore >= 85) learningAbilityTier = 'Advanced Mastery';
        else if (learningAbilityScore >= 70) learningAbilityTier = 'Strong Progress';
        else if (learningAbilityScore >= 50) learningAbilityTier = 'Steady Learner';
        else learningAbilityTier = 'Early Stage';
        learningAbilityBasis = weightedSignals.map((w) => w.label).join(' · ');
      }

      const courseTitles = Array.from(b.courseTitles);
      return {
        studentId: b.studentId,
        studentName: b.studentName,
        studentEmail: b.studentEmail,
        registrationNumber: b.registrationNumber,
        studentIdNumber: b.studentIdNumber,
        mobileNumber: b.mobileNumber,
        alternativeMobileNumber: b.alternativeMobileNumber,
        addressSummary: b.addressSummary,
        state: b.state,
        pincode: b.pincode,
        institution: b.institution,
        enrolledCoursesCount: courseTitles.length,
        enrolledCourseTitles: courseTitles,
        latestCourseId: b.latestCourseId,
        latestCourseTitle: b.latestCourseTitle || courseTitles[0],
        enrolledAmountInr: Math.round(b.enrolledAmountInr),
        projectsSubmitted: b.projectsSubmitted,
        projectsApproved: b.projectsApproved,
        averageQuizScore: avgQuiz,
        bestQuizScore: bestQuiz,
        quizAttemptsCount: b.quizScores.length,
        overallProgressPercent: avgProgress,
        iqEqSqScore: avgIq,
        learningAbilityScore,
        learningAbilityTier,
        learningAbilityBasis,
        certificateStatus: b.certificateStatus,
        lastActivityAt: b.lastActivityAt || new Date().toISOString(),
      };
    });

    students.sort((a, b) => (b.lastActivityAt || '').localeCompare(a.lastActivityAt || ''));

    // Build chronological registered student notification stream (prioritizing pending Course Access Requests)
    const notifications: AdminStudentNotification[] = [];

    enrollments.forEach((en) => {
      const isPendingAccess = this.isPendingCourseAccessRequest(en);
      if (isPendingAccess) {
        notifications.push({
          id: `access_${en.id}`,
          kind: 'access_request',
          studentName: en.studentName || 'Student',
          studentEmail: en.studentEmail,
          studentId: en.studentId,
          studentMobile: en.mobileNumber || en.studentPhone,
          enrollmentId: en.id,
          courseId: en.courseId,
          courseTitle: en.courseTitle || en.courseId,
          amountInr: typeof en.feeAmount === 'number' ? Math.round(en.feeAmount) : 0,
          pendingAccess: true,
          summary: `Requested Course Access for ${en.courseTitle || en.courseId}${
            en.feeAmount && en.feeAmount > 0 ? ` (₹${Math.round(en.feeAmount).toLocaleString('en-IN')})` : ''
          }${en.accessRequestNote ? ` · "${en.accessRequestNote}"` : ''}`,
          timestamp: en.accessRequestedAt || en.updatedAt || en.enrolledAt || '',
          actionPath: '/admin/course-approvals',
        });
      } else {
        notifications.push({
          id: `enr_${en.id}`,
          kind: 'enrollment',
          studentName: en.studentName || 'Student',
          studentEmail: en.studentEmail,
          studentId: en.studentId,
          studentMobile: en.mobileNumber || en.studentPhone,
          enrollmentId: en.id,
          courseId: en.courseId,
          courseTitle: en.courseTitle || en.courseId,
          amountInr: typeof en.feeAmount === 'number' ? Math.round(en.feeAmount) : 0,
          pendingAccess: false,
          summary: `${this.isAdminApprovedCourseAccess(en) ? 'Admin Approved Access:' : 'Enrolled in'} ${en.courseTitle || en.courseId}${
            en.feeAmount && en.feeAmount > 0 ? ` (₹${Math.round(en.feeAmount).toLocaleString('en-IN')})` : ''
          }`,
          timestamp: en.adminApprovedAt || en.enrolledAt || en.updatedAt || '',
          actionPath: '/admin/course-approvals',
        });
      }
    });

    registrations.forEach((r) => {
      const isAccessReq = String(r.status || '') === 'Course Access Requested';
      notifications.push({
        id: `reg_${r.id}`,
        kind: isAccessReq ? 'access_request' : 'registration',
        studentName: r.fullName || 'New Student',
        studentEmail: r.emailAddress,
        studentMobile: r.mobileNumber,
        courseTitle: r.interestedCourse,
        pendingAccess: isAccessReq,
        summary: isAccessReq
          ? `Course Access Request (Guest/KYC) for ${r.interestedCourse || 'OpenFrame Course'}`
          : `Registered for ${r.interestedCourse || 'OpenFrame Academy'}`,
        timestamp: r.registeredAt || '',
        actionPath: isAccessReq ? '/admin/course-approvals' : '/admin/dashboard',
      });
    });

    projectDocs.forEach((pj) => {
      notifications.push({
        id: `proj_${pj.id}`,
        kind: 'project',
        studentName: pj.studentName || 'Student',
        courseTitle: pj.projectTitle || pj.courseId,
        summary: `Submitted project "${pj.projectTitle || 'Capstone Project'}" (${pj.status})`,
        timestamp: pj.submittedAt || '',
        actionPath: '/admin/dashboard',
      });
    });

    certDocs
      .filter((c) => c.status === 'Pending Admin Approval')
      .forEach((c) => {
        notifications.push({
          id: `cert_${c.certificateId || c.id}`,
          kind: 'approval',
          studentName: c.studentName || 'Student',
          studentEmail: c.studentEmail,
          courseTitle: c.courseTitle,
          summary: `Requested Admin Course Approval for ${c.courseTitle}`,
          timestamp: c.submittedForApprovalAt || c.issuedAt || '',
          actionPath: '/admin/course-approvals',
        });
      });

    notifications.sort((a, b) => {
      // Float pending access requests to the very top, then sort newest first
      if (a.pendingAccess && !b.pendingAccess) return -1;
      if (!a.pendingAccess && b.pendingAccess) return 1;
      return (b.timestamp || '').localeCompare(a.timestamp || '');
    });

    const pendingCourseAccessRequests = enrollments.filter((e) =>
      this.isPendingCourseAccessRequest(e)
    ).length;

    const scoredStudents = students.filter((s) => s.averageQuizScore !== null);
    const assessedAbility = students.filter((s) => s.learningAbilityScore !== null);

    return {
      students,
      notifications: notifications.slice(0, 30),
      totals: {
        registeredStudents: students.length,
        enrolledStudents: students.filter((s) => s.enrolledCoursesCount > 0).length,
        totalEnrollments: enrollments.length,
        totalAmountEnrolledInr: students.reduce((s, st) => s + st.enrolledAmountInr, 0),
        totalProjectsSubmitted: projectDocs.length,
        totalProjectsApproved: projectDocs.filter(
          (p) => p.status === 'Approved' || String(p.status).toUpperCase() === 'APPROVED'
        ).length,
        averageScoreAchieved:
          scoredStudents.length > 0
            ? Math.round(
                scoredStudents.reduce((s, st) => s + (st.averageQuizScore || 0), 0) /
                  scoredStudents.length
              )
            : 0,
        averageLearningAbility:
          assessedAbility.length > 0
            ? Math.round(
                assessedAbility.reduce((s, st) => s + (st.learningAbilityScore || 0), 0) /
                  assessedAbility.length
              )
            : 0,
        pendingCourseApprovals: certDocs.filter((c) => c.status === 'Pending Admin Approval').length,
        pendingCourseAccessRequests,
      },
      fetchedAt: new Date().toISOString(),
    };
  }
}

export const lmsService = new LmsService();
