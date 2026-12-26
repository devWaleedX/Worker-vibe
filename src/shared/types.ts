export type UserRole = 'USER' | 'COMPANY' | 'ADMIN' | 'SUPER_ADMIN';

export type OpportunityType =
  | 'INTERNATIONAL_JOB'
  | 'REMOTE_JOB'
  | 'INTERNATIONAL_INTERNSHIP'
  | 'FULLY_FUNDED_SCHOLARSHIP'
  | 'UNDERGRADUATE_SCHOLARSHIP'
  | 'MASTERS_SCHOLARSHIP'
  | 'PHD_SCHOLARSHIP'
  | 'EXCHANGE_PROGRAM'
  | 'FREE_CERTIFICATION'
  | 'FREE_COURSE'
  | 'FELLOWSHIP'
  | 'TRAINING_PROGRAM';

export type FundingType =
  | 'FULLY_FUNDED'
  | 'PARTIALLY_FUNDED'
  | 'PAID_SALARY'
  | 'PAID_STIPEND'
  | 'FREE_ACCESS'
  | 'SELF_FUNDED';

export type WorkMode = 'ON_SITE' | 'REMOTE' | 'HYBRID';

export type OpportunityStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'PUBLISHED'
  | 'SCHEDULED'
  | 'EXPIRED'
  | 'ARCHIVED';

export type ApplicationStatus =
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'SHORTLISTED'
  | 'INTERVIEW'
  | 'ACCEPTED'
  | 'REJECTED';

export interface OpportunityCategoryInfo {
  slug: string;
  label: string;
  shortLabel: string;
  type: OpportunityType | 'ALL';
  routePrefix: string;
  description: string;
  seoTitle: string;
  seoDescription: string;
}

export const OPPORTUNITY_CATEGORIES: OpportunityCategoryInfo[] = [
  {
    slug: 'all',
    label: 'All Global Opportunities',
    shortLabel: 'All Opportunities',
    type: 'ALL',
    routePrefix: '/opportunities',
    description:
      'Browse verified international jobs, fully funded academic scholarships, global internships, fellowships, and free professional certifications across 60+ countries.',
    seoTitle: 'Explore All International Opportunities – Global Opportunity Hub',
    seoDescription:
      'Search verified international jobs, fully funded scholarships, internships, exchange programs, and free certifications worldwide.'
  },
  {
    slug: 'international-jobs',
    label: 'International Jobs',
    shortLabel: 'International Jobs',
    type: 'INTERNATIONAL_JOB',
    routePrefix: '/jobs',
    description:
      'Visa-sponsored and international career roles with verified employers across Europe, North America, Asia-Pacific, and the Middle East.',
    seoTitle: 'International Jobs & Visa-Sponsored Careers – Global Opportunity Hub',
    seoDescription:
      'Apply to verified international jobs with relocation support and transparent compensation packages.'
  },
  {
    slug: 'remote-jobs',
    label: 'Remote Global Jobs',
    shortLabel: 'Remote Jobs',
    type: 'REMOTE_JOB',
    routePrefix: '/jobs',
    description:
      'Location-independent engineering, product, research, design, and operations roles open to international talent across time zones.',
    seoTitle: 'Remote International Jobs Worldwide – Global Opportunity Hub',
    seoDescription:
      'Discover distributed remote jobs hiring globally with competitive USD and EUR salaries.'
  },
  {
    slug: 'internships',
    label: 'International Internships',
    shortLabel: 'Internships',
    type: 'INTERNATIONAL_INTERNSHIP',
    routePrefix: '/internships',
    description:
      'Paid summer research placements, multilateral organization internships, and global graduate traineeships for students and recent graduates.',
    seoTitle: 'Paid International Internships & Traineeships – Global Opportunity Hub',
    seoDescription:
      'Explore global internships at leading research laboratories, technology companies, and international institutions.'
  },
  {
    slug: 'fully-funded-scholarships',
    label: 'Fully Funded Scholarships',
    shortLabel: 'Fully Funded',
    type: 'FULLY_FUNDED_SCHOLARSHIP',
    routePrefix: '/scholarships',
    description:
      'Comprehensive academic awards covering full tuition, monthly living stipends, international airfare, and health insurance.',
    seoTitle: 'Fully Funded International Scholarships – Global Opportunity Hub',
    seoDescription:
      'Find fully funded government and university scholarships covering tuition, living stipends, and travel.'
  },
  {
    slug: 'undergraduate-scholarships',
    label: 'Undergraduate Scholarships',
    shortLabel: 'Undergraduate',
    type: 'UNDERGRADUATE_SCHOLARSHIP',
    routePrefix: '/scholarships',
    description:
      'Merit and need-based bachelor degree scholarships at top-ranked international universities for high-achieving secondary graduates.',
    seoTitle: 'Undergraduate Scholarships for International Students – Global Opportunity Hub',
    seoDescription:
      'Discover verified undergraduate scholarships and bachelor funding programs at world-class universities.'
  },
  {
    slug: 'masters-scholarships',
    label: "Master's Scholarships",
    shortLabel: "Master's",
    type: 'MASTERS_SCHOLARSHIP',
    routePrefix: '/scholarships',
    description:
      'Graduate scholarships and taught master fellowships across STEM, public policy, economics, sustainability, and humanities.',
    seoTitle: "Master's Scholarships & Graduate Funding – Global Opportunity Hub",
    seoDescription:
      "Browse international Master's degree scholarships with tuition waivers and monthly stipends."
  },
  {
    slug: 'phd-scholarships',
    label: 'PhD & Doctoral Scholarships',
    shortLabel: 'PhD / Doctoral',
    type: 'PHD_SCHOLARSHIP',
    routePrefix: '/scholarships',
    description:
      'Salaried doctoral positions, research assistantships, and fully funded PhD fellowships at leading global research institutions.',
    seoTitle: 'Funded PhD Positions & Doctoral Scholarships – Global Opportunity Hub',
    seoDescription:
      'Explore salaried doctoral positions and funded PhD scholarships across science, engineering, and social sciences.'
  },
  {
    slug: 'exchange-programs',
    label: 'Cultural & Academic Exchange Programs',
    shortLabel: 'Exchange Programs',
    type: 'EXCHANGE_PROGRAM',
    routePrefix: '/scholarships',
    description:
      'Short-term leadership summits, semester mobility grants, and cross-border policy and cultural exchange initiatives.',
    seoTitle: 'International Exchange Programs & Mobility Grants – Global Opportunity Hub',
    seoDescription:
      'Apply for funded international student exchange programs, leadership summits, and semester mobility grants.'
  },
  {
    slug: 'free-certifications',
    label: 'Free Online Certifications',
    shortLabel: 'Free Certifications',
    type: 'FREE_CERTIFICATION',
    routePrefix: '/certifications',
    description:
      'Verified industry credentials and university-backed certificates with zero tuition cost to strengthen your international profile.',
    seoTitle: 'Free Verified Online Certifications – Global Opportunity Hub',
    seoDescription:
      'Earn recognized free online certifications from universities and global technology leaders.'
  },
  {
    slug: 'free-courses',
    label: 'Free Professional Courses',
    shortLabel: 'Free Courses',
    type: 'FREE_COURSE',
    routePrefix: '/certifications',
    description:
      'Self-paced open university curricula and executive skill tracks covering software engineering, data science, finance, and academic writing.',
    seoTitle: 'Free Professional Courses & University Curricula – Global Opportunity Hub',
    seoDescription:
      'Access free university-grade professional courses in engineering, analytics, leadership, and research.'
  },
  {
    slug: 'fellowships',
    label: 'Global Fellowships',
    shortLabel: 'Fellowships',
    type: 'FELLOWSHIP',
    routePrefix: '/scholarships',
    description:
      'Prestigious mid-career, postdoctoral, policy, and climate fellowships offering research grants, mentorship, and global residencies.',
    seoTitle: 'International Fellowships & Research Grants – Global Opportunity Hub',
    seoDescription:
      'Discover funded international fellowships for researchers, policy leaders, scientists, and innovators.'
  },
  {
    slug: 'training-programs',
    label: 'Executive & Technical Training Programs',
    shortLabel: 'Training Programs',
    type: 'TRAINING_PROGRAM',
    routePrefix: '/certifications',
    description:
      'Intensive bootcamps, multilateral diplomacy academies, and sponsored technical residency programs.',
    seoTitle: 'International Training Programs & Sponsored Academies – Global Opportunity Hub',
    seoDescription:
      'Join sponsored technical training programs, policy academies, and global graduate residencies.'
  }
];

export interface OpportunityRecord {
  id: string;
  slug: string;
  title: string;
  organizationName: string;
  organizationLogo: string | null;
  organizationVerified: boolean;
  companyId: string | null;
  companySlug?: string | null;
  categorySlug: string;
  type: OpportunityType;
  country: string;
  city: string;
  workMode: WorkMode;
  fundingType: FundingType;
  compensationText: string;
  salaryMin: number | null;
  salaryMax: number | null;
  currency: string;
  duration: string;
  deadline: string;
  publishedAt: string;
  status: OpportunityStatus;
  isFeatured: boolean;
  applicationMethod: 'EXTERNAL' | 'INTERNAL';
  externalUrl: string | null;
  requiredDegree: 'ANY' | 'HIGH_SCHOOL' | 'BACHELORS' | 'MASTERS' | 'PHD';
  minimumGpa: number | null;
  eligibleNationalities: string; // 'ALL' or CSV of countries/regions
  minExperienceYears: number;
  fieldOfStudy: string;
  summary: string;
  description: string;
  responsibilities: string[];
  eligibility: string[];
  benefits: string[];
  requiredDocuments: string[];
  applicationInstructions: string;
  skills: string[];
  mandatorySkills: string[];
  tags: string[];
  viewsCount: number;
  applicationsCount?: number;
  externalClicksCount?: number;
  isSaved?: boolean;
}

export interface PaidProjectRecord {
  id: string;
  slug: string;
  title: string;
  summary: string;
  description: string;
  category: string;
  budgetType: 'FIXED' | 'HOURLY';
  budgetMin: number;
  budgetMax: number;
  currency: string;
  duration: string;
  deadline: string | null;
  skills: string[];
  status: 'PUBLISHED' | 'ARCHIVED';
  createdAt: string;
  viewsCount: number;
  proposalCount: number;
  companyId: string;
  companyName: string;
  companySlug: string;
  companyLogo: string | null;
  companyCountry: string;
  companyIndustry: string;
  companyVerified: boolean;
  matchScore?: number;
  matchReasons?: string[];
}

export interface ProjectProposalRecord {
  id: string;
  projectId: string;
  projectTitle: string;
  projectSlug: string;
  freelancerName: string;
  freelancerCountry: string;
  freelancerHeadline: string;
  coverLetter: string;
  bidAmount: number;
  currency: string;
  deliveryDays: number;
  status: 'SUBMITTED' | 'SHORTLISTED' | 'ACCEPTED' | 'DECLINED';
  createdAt: string;
}

export type OnboardingStatus =
  | 'EMAIL_VERIFICATION_PENDING'
  | 'PHONE_VERIFICATION_PENDING'
  | 'LEGACY_PHONE_PENDING'
  | 'VERIFIED_PENDING_ONBOARDING'
  | 'COMPLETED'
  | 'NOT_APPLICABLE';

export type RegistrationFeeStatus = 'UNPAID' | 'DEMO_COMPLETED' | 'PAID';

export type RegistrationFeeMode = 'NONE' | 'DEMO' | 'LIVE';

export const REGISTRATION_FEE_AMOUNT_CENTS = 100 as const;

export const REGISTRATION_FEE_CURRENCY = 'USD' as const;

export type RegistrationFeeCurrency = typeof REGISTRATION_FEE_CURRENCY;

/**
 * Returns true only for a real, gateway-settled registration fee payment.
 * DEMO_COMPLETED and DEMO mode are strictly never treated as PAID.
 */
export function isRegistrationFeePaid(
  status: RegistrationFeeStatus | null | undefined,
  mode: RegistrationFeeMode | null | undefined
): boolean {
  return status === 'PAID' && mode === 'LIVE';
}

/**
 * Returns true for accounts exempt from the Worker registration fee:
 * legacy Worker accounts and all non-Worker roles (Company, Admin, Super Admin).
 */
export function isRegistrationFeeExemptAccount(account: {
  role: UserRole;
  isLegacyAccount?: boolean;
}): boolean {
  return account.role !== 'USER' || Boolean(account.isLegacyAccount);
}

export type IdentityVerificationStatus =
  | 'NOT_STARTED'
  | 'PENDING_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'RESUBMISSION_REQUIRED';

export type IdentityDocumentType =
  | 'NATIONAL_ID'
  | 'PASSPORT'
  | 'DRIVERS_LICENSE';

export type IdentityDocumentKind =
  | 'DOCUMENT_FRONT'
  | 'DOCUMENT_BACK'
  | 'DOCUMENT_DATA_PAGE'
  | 'SELFIE';

export type IdentityDocumentMimeType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp';

export const IDENTITY_MAX_RESUBMISSIONS = 5 as const;

export const ONBOARDING_DEADLINE_DAYS = 30 as const;

export const ONBOARDING_DEADLINE_MS = ONBOARDING_DEADLINE_DAYS * 24 * 60 * 60 * 1000;

/**
 * Public-safe representation of a Worker identity verification record.
 * Intentionally excludes keyed HMAC hashes (never expose hashes via APIs).
 */
export interface IdentityVerification {
  id: string;
  userId: string;
  status: IdentityVerificationStatus;
  documentType: IdentityDocumentType;
  legalFullName: string;
  dateOfBirth: string;
  documentCountry: string;
  documentNumberLast4: string;
  resubmissionCount: number;
  maxResubmissions: number;
  reviewReason: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Metadata-only record for an identity image stored in private external/disk storage.
 * Raw image bytes are never stored in SQLite.
 */
export interface IdentityDocument {
  id: string;
  verificationId: string;
  userId: string;
  kind: IdentityDocumentKind;
  storageKey: string;
  mimeType: IdentityDocumentMimeType;
  byteSize: number;
  sha256Checksum: string;
  encrypted: boolean;
  createdAt: string;
}

export interface IdentitySubmissionHistoryEntry {
  id: string;
  verificationId: string;
  userId: string;
  submissionNumber: number;
  documentType: IdentityDocumentType;
  documentNumberLast4: string;
  status: IdentityVerificationStatus;
  reviewReason: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  submittedAt: string;
  createdAt: string;
}

export interface OnboardingDeadlineInfo {
  registrationFeePaidAt: string | null;
  onboardingDeadlineAt: string | null;
  onboardingCompletedAt: string | null;
  isActive: boolean;
  isExpired: boolean;
  daysRemaining: number | null;
}

/**
 * National ID (CNIC) and Driver's License require both front and back images.
 * Passport requires only the data page (front) plus selfie.
 */
export function requiresDocumentBackImage(documentType: IdentityDocumentType): boolean {
  return documentType === 'NATIONAL_ID' || documentType === 'DRIVERS_LICENSE';
}

/**
 * Approved identity verifications can never be reset through ordinary resubmission.
 * Resubmission is allowed only for REJECTED or RESUBMISSION_REQUIRED up to maxResubmissions (5).
 */
export function canResubmitIdentityVerification(
  status: IdentityVerificationStatus,
  resubmissionCount: number,
  maxResubmissions: number = IDENTITY_MAX_RESUBMISSIONS
): boolean {
  if (status === 'APPROVED') return false;
  if (status !== 'REJECTED' && status !== 'RESUBMISSION_REQUIRED') return false;
  return resubmissionCount >= 0 && resubmissionCount < maxResubmissions;
}

/**
 * Computes the ISO timestamp exactly 30 days after a real (PAID/LIVE) fee payment.
 */
export function computeOnboardingDeadlineIso(registrationFeePaidAtIso: string): string {
  const startMs = new Date(registrationFeePaidAtIso).getTime();
  if (!Number.isFinite(startMs)) {
    throw new Error('Invalid registrationFeePaidAt timestamp.');
  }
  return new Date(startMs + ONBOARDING_DEADLINE_MS).toISOString();
}

/**
 * Derives 30-day onboarding deadline status.
 * DEMO_COMPLETED / DEMO mode strictly never starts the 30-day clock or counts as PAID.
 */
export function buildOnboardingDeadlineInfo(params: {
  registrationFeeStatus?: RegistrationFeeStatus | null;
  registrationFeeMode?: RegistrationFeeMode | null;
  registrationFeePaidAt?: string | null;
  onboardingDeadlineAt?: string | null;
  onboardingCompletedAt?: string | null;
  now?: Date;
}): OnboardingDeadlineInfo {
  const completedAt = params.onboardingCompletedAt ?? null;
  if (!isRegistrationFeePaid(params.registrationFeeStatus, params.registrationFeeMode)) {
    return {
      registrationFeePaidAt: null,
      onboardingDeadlineAt: null,
      onboardingCompletedAt: completedAt,
      isActive: false,
      isExpired: false,
      daysRemaining: null
    };
  }

  const paidAt = params.registrationFeePaidAt ?? null;
  if (!paidAt) {
    return {
      registrationFeePaidAt: null,
      onboardingDeadlineAt: null,
      onboardingCompletedAt: completedAt,
      isActive: false,
      isExpired: false,
      daysRemaining: null
    };
  }

  const deadlineAt = params.onboardingDeadlineAt ?? computeOnboardingDeadlineIso(paidAt);
  const deadlineMs = new Date(deadlineAt).getTime();
  const nowMs = (params.now ?? new Date()).getTime();
  const isComplete = Boolean(completedAt);
  const remainingMs = deadlineMs - nowMs;
  const isExpired = !isComplete && Number.isFinite(deadlineMs) && remainingMs <= 0;
  const daysRemaining =
    isComplete || !Number.isFinite(deadlineMs)
      ? null
      : isExpired
        ? 0
        : Math.ceil(remainingMs / (24 * 60 * 60 * 1000));

  return {
    registrationFeePaidAt: paidAt,
    onboardingDeadlineAt: deadlineAt,
    onboardingCompletedAt: completedAt,
    isActive: !isComplete,
    isExpired,
    daysRemaining
  };
}

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  country: string;
  emailVerified: boolean;
  emailVerifiedAt?: string | null;
  phoneVerified?: boolean;
  isLegacyAccount?: boolean;
  onboardingStatus?: OnboardingStatus;
  registrationFeeStatus?: RegistrationFeeStatus;
  registrationFeeMode?: RegistrationFeeMode;
  registrationFeeAmountCents?: number;
  registrationFeeCurrency?: RegistrationFeeCurrency;
  registrationFeeUpdatedAt?: string | null;
  identityVerificationStatus?: IdentityVerificationStatus;
  registrationFeePaidAt?: string | null;
  onboardingDeadlineAt?: string | null;
  onboardingCompletedAt?: string | null;
  devIdentityTestingAllowed?: boolean;
  companyId?: string | null;
  companySlug?: string | null;
}

export interface EducationItem {
  id: string;
  institution: string;
  degree: string;
  major: string;
  fieldOfStudy: string;
  graduationYear: number;
  gpa: string;
  achievements: string;
}

export interface ExperienceItem {
  id: string;
  company: string;
  jobTitle: string;
  startDate: string;
  endDate: string;
  description: string;
  achievements: string;
}

export interface UserSkillItem {
  id: string;
  name: string;
  category: 'TECHNICAL' | 'SOFT';
  proficiency: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | 'EXPERT';
}

export interface LanguageItem {
  id: string;
  name: string;
  proficiency: 'BASIC' | 'CONVERSATIONAL' | 'FLUENT' | 'NATIVE';
}

export interface UserCertItem {
  id: string;
  name: string;
  issuer: string;
  issueYear: number;
  credentialUrl: string;
}

export interface CvVersionItem {
  id: string;
  title: string;
  targetTrack: string;
  summary: string;
  skillsCsv: string;
  isDefault: boolean;
  updatedAt: string;
}

export interface FullApplicantProfile {
  user: AuthUser;
  headline: string;
  photoUrl: string;
  phone: string;
  city: string;
  nationality: string | null;
  summary: string;
  gpa: number | null;
  highestDegree: 'HIGH_SCHOOL' | 'BACHELORS' | 'MASTERS' | 'PHD' | null;
  fieldOfStudy: string | null;
  yearsOfExperience: number | null;
  portfolioUrl: string;
  linkedinUrl: string;
  githubUrl: string;
  projects: { title: string; link: string; description: string }[];
  awards: { title: string; year: string; issuer: string }[];
  publications: { title: string; venue: string; year: string }[];
  visibility: 'PUBLIC' | 'COMPANIES_ONLY' | 'PRIVATE';
  cvFileUrl: string;
  completionPercentage: number;
  educations: EducationItem[];
  experiences: ExperienceItem[];
  skills: UserSkillItem[];
  languages: LanguageItem[];
  certifications: UserCertItem[];
  cvVersions: CvVersionItem[];
  preferences: {
    preferredCountries: string[];
    preferredTypes: OpportunityType[];
    careerInterests: string[];
    fundingRequirement: string;
    remoteOnly: boolean;
    emailAlerts: boolean;
    deadlineReminders: boolean;
    statusNotifications: boolean;
  };
}

export interface RecommendationMatch {
  opportunity: OpportunityRecord;
  score: number;
  eligible: boolean;
  exclusionReasons: string[];
  matchReasons: string[];
  matchingSkills: string[];
  missingRequirements: string[];
  eligibilityWarnings: string[];
  nextSteps: string[];
  bucket: 'BEST_MATCH' | 'EDUCATION' | 'SKILLS' | 'INTERNATIONAL' | 'RECENT';
}

export interface ApplicationRecord {
  id: string;
  opportunityId: string;
  opportunityTitle: string;
  opportunitySlug: string;
  opportunityType: OpportunityType;
  organizationName: string;
  country: string;
  userId: string;
  applicantName?: string;
  applicantEmail?: string;
  applicantHeadline?: string;
  applicantCountry?: string;
  applicantDegree?: string | null;
  applicantSkills?: string[];
  coverLetter: string;
  cvVersionTitle?: string;
  status: ApplicationStatus;
  companyNotes: string;
  documents: {
    id: string;
    fileName: string;
    fileType: string;
    fileSize: number;
  }[];
  createdAt: string;
  updatedAt: string;
}

export interface CompanyRecord {
  id: string;
  name: string;
  slug: string;
  officialEmail: string;
  website: string;
  logoUrl: string | null;
  country: string;
  city: string;
  industry: string;
  description: string;
  isVerified: boolean;
  approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  isSuspended: boolean;
  createdAt: string;
  activeOpportunitiesCount?: number;
  totalApplicationsCount?: number;
}

export interface BlogGuideRecord {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  content: string;
  coverImage: string;
  authorName: string;
  authorRole: string;
  readingTime: number;
  categoryName: string;
  categorySlug: string;
  isGuide: boolean;
  publishedAt: string;
}

export interface NotificationRecord {
  id: string;
  type: string;
  title: string;
  message: string;
  actionUrl: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface PlatformStats {
  totalPublishedOpportunities: number;
  totalJobs: number;
  totalScholarships: number;
  totalInternships: number;
  totalCertifications: number;
  totalCountries: number;
  verifiedOrganizations: number;
  totalRegisteredUsers: number;
  countryCounts: { country: string; count: number; region: string; lat: number; lng: number }[];
  categoryCounts: Record<string, number>;
}
