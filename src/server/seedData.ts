import type { OpportunityType, FundingType, WorkMode, OpportunityStatus } from '../shared/types.ts';

export interface SeedOpportunity {
  id: string;
  slug: string;
  title: string;
  organizationName: string;
  organizationVerified: boolean;
  companyId: string | null;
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
  eligibleNationalities: string;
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
}

export const SEED_COMPANIES = [
  {
    id: 'comp_stripe',
    name: 'Stripe',
    slug: 'stripe',
    officialEmail: 'careers@stripe.example.com',
    website: 'https://stripe.com',
    country: 'United States',
    city: 'San Francisco',
    industry: 'Financial Technology & Payments',
    description: 'Financial infrastructure platform for businesses millions of companies rely on to accept payments and grow their revenue.',
    isVerified: 1,
    approvalStatus: 'APPROVED',
    isSuspended: 0
  },
  {
    id: 'comp_airbnb',
    name: 'Airbnb',
    slug: 'airbnb',
    officialEmail: 'careers@airbnb.example.com',
    website: 'https://airbnb.com',
    country: 'United States',
    city: 'San Francisco',
    industry: 'Global Travel & Hospitality',
    description: 'Global community marketplace connecting travelers with unique accommodations and local experiences.',
    isVerified: 1,
    approvalStatus: 'APPROVED',
    isSuspended: 0
  },
  {
    id: 'comp_spotify',
    name: 'Spotify',
    slug: 'spotify',
    officialEmail: 'careers@spotify.example.com',
    website: 'https://spotify.com',
    country: 'Sweden',
    city: 'Stockholm',
    industry: 'Audio Streaming & Machine Learning',
    description: 'Audio streaming subscription service connecting millions of creators with billions of fans worldwide.',
    isVerified: 1,
    approvalStatus: 'APPROVED',
    isSuspended: 0
  },
  {
    id: 'comp_aws',
    name: 'Amazon Web Services',
    slug: 'amazon-web-services',
    officialEmail: 'talent@aws.example.com',
    website: 'https://aws.amazon.com',
    country: 'Germany',
    city: 'Berlin',
    industry: 'Cloud Computing Infrastructure',
    description: 'Comprehensive and broadly adopted cloud platform offering over 200 fully featured services from data centers globally.',
    isVerified: 1,
    approvalStatus: 'APPROVED',
    isSuspended: 0
  },
  {
    id: 'comp_siemens_energy',
    name: 'Siemens Grid Technologies',
    slug: 'siemens-grid-technologies',
    officialEmail: 'talent@siemens-energy-demo.org',
    website: 'https://www.siemens-energy.com',
    country: 'Germany',
    city: 'Munich',
    industry: 'Clean Energy & Distributed Systems',
    description:
      'Engineering resilient high-voltage transmission grids, autonomous power forecasting platforms, and decarbonization infrastructure across 90+ countries with full EU Blue Card visa sponsorship.',
    isVerified: 1,
    approvalStatus: 'APPROVED',
    isSuspended: 0
  },
  {
    id: 'comp_nordic_bio',
    name: 'Nordic BioCompute Labs',
    slug: 'nordic-biocompute-labs',
    officialEmail: 'careers@nordicbiocompute.se',
    website: 'https://nordicbiocompute.example.org',
    country: 'Sweden',
    city: 'Stockholm',
    industry: 'Computational Biology & Cloud Infrastructure',
    description:
      'Stockholm-headquartered research and engineering organization building high-throughput genomic analysis pipelines for European university hospitals.',
    isVerified: 1,
    approvalStatus: 'APPROVED',
    isSuspended: 0
  },
  {
    id: 'comp_helvetia_fintech',
    name: 'Helvetia Clearing Systems',
    slug: 'helvetia-clearing-systems',
    officialEmail: 'people@helvetiaclearing.ch',
    website: 'https://helvetiaclearing.example.ch',
    country: 'Switzerland',
    city: 'Zurich',
    industry: 'Cross-Border Financial Infrastructure',
    description:
      'Regulated Swiss financial technology institution operating real-time multi-currency settlement infrastructure for institutional treasuries.',
    isVerified: 0,
    approvalStatus: 'PENDING',
    isSuspended: 0
  }
];

export const SEED_OPPORTUNITIES: SeedOpportunity[] = [
  {
    id: 'opp_stripe_frontend',
    slug: 'senior-frontend-engineer-stripe',
    title: 'Senior Frontend Engineer',
    organizationName: 'Stripe',
    organizationVerified: true,
    companyId: 'comp_stripe',
    categorySlug: 'international-jobs',
    type: 'INTERNATIONAL_JOB',
    country: 'United States',
    city: 'San Francisco, CA',
    workMode: 'HYBRID',
    fundingType: 'PAID_SALARY',
    compensationText: '$140K–$180K / year',
    salaryMin: 140000,
    salaryMax: 180000,
    currency: 'USD',
    duration: 'Full-Time',
    deadline: '2027-04-30T23:59:59.000Z',
    publishedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    status: 'PUBLISHED',
    isFeatured: true,
    applicationMethod: 'INTERNAL',
    externalUrl: null,
    requiredDegree: 'BACHELORS',
    minimumGpa: null,
    eligibleNationalities: 'ALL',
    minExperienceYears: 3,
    fieldOfStudy: 'Computer Science or equivalent',
    summary: 'Build high-performance web applications, developer dashboards, and payment components across global currencies with modern React and TypeScript.',
    description: 'At Stripe, our frontend engineers design and craft intuitive, ultra-reliable user interfaces that power financial transactions for millions of businesses worldwide. You will partner with product managers, designers, and systems architects to ship polished experiences.',
    responsibilities: [
      'Architect robust web applications with React, TypeScript, and microfrontends.',
      'Maintain sub-100ms interaction latency and stringent WCAG AA accessibility standards.',
      'Collaborate closely with design systems teams on polished UX components.'
    ],
    eligibility: [
      '3+ years building high-traffic production web applications in React & TypeScript.',
      'Strong eye for design, responsive typography, and micro-interactions.',
      'Experience with performance profiling and global state management.'
    ],
    benefits: [
      'Competitive compensation ($140K–$180K/yr) + generous equity package',
      'Comprehensive healthcare, dental, and vision insurance',
      'Flexible hybrid schedule (San Francisco HQ or remote)',
      'Learning & development stipend + 401(k) matching'
    ],
    requiredDocuments: ['Resume (PDF)', 'GitHub or Design Portfolio Link'],
    applicationInstructions: 'Submit your profile and portfolio through Global Opportunity Hub for fast-track recruiter review.',
    skills: ['React', 'TypeScript', 'Tailwind CSS', 'Next.js'],
    mandatorySkills: ['React', 'TypeScript'],
    tags: ['Full Time', 'React', 'San Francisco', 'High Compensation'],
    viewsCount: 3840
  },
  {
    id: 'opp_airbnb_designer',
    slug: 'product-designer-airbnb',
    title: 'Product Designer',
    organizationName: 'Airbnb',
    organizationVerified: true,
    companyId: 'comp_airbnb',
    categorySlug: 'remote-jobs',
    type: 'REMOTE_JOB',
    country: 'United States',
    city: 'Remote Worldwide',
    workMode: 'REMOTE',
    fundingType: 'PAID_SALARY',
    compensationText: '$120K–$150K / year',
    salaryMin: 120000,
    salaryMax: 150000,
    currency: 'USD',
    duration: 'Full-Time Remote',
    deadline: '2027-05-15T23:59:59.000Z',
    publishedAt: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString(),
    status: 'PUBLISHED',
    isFeatured: true,
    applicationMethod: 'INTERNAL',
    externalUrl: null,
    requiredDegree: 'ANY',
    minimumGpa: null,
    eligibleNationalities: 'ALL',
    minExperienceYears: 2,
    fieldOfStudy: 'Design, HCI, or related field',
    summary: 'Design end-to-end guest and host reservation experiences, spatial UI patterns, and design systems for Airbnb across 190+ countries.',
    description: 'We are looking for a creative, detail-obsessed Product Designer to join Airbnb’s core experience team. You will lead design sprints, build interactive Figma prototypes, and work side-by-side with engineers to ship lovable product experiences.',
    responsibilities: [
      'Create high-fidelity wireframes, interactive prototypes, and design specs in Figma.',
      'Conduct usability studies with global hosts and guests.',
      'Contribute to Airbnb’s renowned Design Language System (DLS).'
    ],
    eligibility: [
      '2+ years of product design experience with consumer or marketplace apps.',
      'Mastery of Figma, component variants, and interactive prototyping.',
      'Strong portfolio demonstrating systemic design thinking and storytelling.'
    ],
    benefits: [
      '100% remote flexibility with home office stipend',
      '$120K–$150K annual salary + travel credit on Airbnb',
      'Annual team gatherings in world capitals',
      'Comprehensive global health and wellness coverage'
    ],
    requiredDocuments: ['Figma / Web Portfolio URL', 'Resume / CV'],
    applicationInstructions: 'Provide your design portfolio showcasing mobile or web product case studies.',
    skills: ['Figma', 'Design Systems', 'Prototyping', 'User Research'],
    mandatorySkills: ['Figma'],
    tags: ['Remote', 'Figma', 'UI/UX', 'Product Design'],
    viewsCount: 4210
  },
  {
    id: 'opp_spotify_data_scientist',
    slug: 'data-scientist-spotify',
    title: 'Data Scientist',
    organizationName: 'Spotify',
    organizationVerified: true,
    companyId: 'comp_spotify',
    categorySlug: 'international-jobs',
    type: 'INTERNATIONAL_JOB',
    country: 'United States',
    city: 'New York, NY',
    workMode: 'HYBRID',
    fundingType: 'PAID_SALARY',
    compensationText: '$135K–$175K / year',
    salaryMin: 135000,
    salaryMax: 175000,
    currency: 'USD',
    duration: 'Full-Time',
    deadline: '2027-05-30T23:59:59.000Z',
    publishedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
    status: 'PUBLISHED',
    isFeatured: true,
    applicationMethod: 'INTERNAL',
    externalUrl: null,
    requiredDegree: 'BACHELORS',
    minimumGpa: null,
    eligibleNationalities: 'ALL',
    minExperienceYears: 2,
    fieldOfStudy: 'Data Science, Statistics, Computer Science',
    summary: 'Apply causal inference, machine learning, and personalization algorithms to improve audio recommendations for 600M+ active listeners.',
    description: 'At Spotify, data scientists work alongside product and machine learning teams to design experiments, understand user behavior, and elevate personalized discovery experiences across music and podcasts.',
    responsibilities: [
      'Design and analyze large-scale A/B experiments on recommendation feeds.',
      'Develop predictive models in Python, SQL, and BigQuery.',
      'Translate data insights into strategic roadmap priorities.'
    ],
    eligibility: [
      '2+ years experience in applied data science, product analytics, or ML.',
      'Strong proficiency in Python, SQL, and statistical experiment design.',
      'Excellent communication skills to convey quantitative insights.'
    ],
    benefits: [
      '$135K–$175K salary + equity package',
      'Spotify Premium family plan + music equipment stipend',
      'Hybrid flexibility with New York office access',
      'Parental leave and comprehensive global health perks'
    ],
    requiredDocuments: ['Resume (PDF)', 'GitHub or Kaggle profile (optional)'],
    applicationInstructions: 'Apply with your resume highlighting statistical modeling and Python experience.',
    skills: ['Python', 'SQL', 'A/B Testing', 'Machine Learning'],
    mandatorySkills: ['Python', 'SQL'],
    tags: ['Full Time', 'Python', 'New York', 'Data Science'],
    viewsCount: 3120
  },
  {
    id: 'opp_aws_devops',
    slug: 'devops-engineer-aws',
    title: 'DevOps Engineer',
    organizationName: 'Amazon Web Services',
    organizationVerified: true,
    companyId: 'comp_aws',
    categorySlug: 'remote-jobs',
    type: 'REMOTE_JOB',
    country: 'Germany',
    city: 'Berlin / Remote',
    workMode: 'REMOTE',
    fundingType: 'PAID_SALARY',
    compensationText: '$130K–$160K / year',
    salaryMin: 130000,
    salaryMax: 160000,
    currency: 'USD',
    duration: 'Full-Time Remote',
    deadline: '2027-04-15T23:59:59.000Z',
    publishedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    status: 'PUBLISHED',
    isFeatured: true,
    applicationMethod: 'INTERNAL',
    externalUrl: null,
    requiredDegree: 'BACHELORS',
    minimumGpa: null,
    eligibleNationalities: 'ALL',
    minExperienceYears: 3,
    fieldOfStudy: 'Engineering, Computer Science',
    summary: 'Automate multi-region cloud deployment pipelines, Kubernetes orchestration, and infrastructure-as-code for global cloud resilience.',
    description: 'Join the AWS infrastructure engineering team to build scalable, automated delivery platforms. You will manage high-availability Kubernetes clusters, automate security compliance, and ensure 99.999% uptime across international zones.',
    responsibilities: [
      'Architect and maintain Kubernetes clusters and Terraform infrastructure.',
      'Implement zero-downtime CI/CD deployment pipelines.',
      'Monitor distributed system health with Prometheus and Grafana.'
    ],
    eligibility: [
      '3+ years DevOps or Site Reliability Engineering experience.',
      'Expertise in Kubernetes, Docker, Terraform, and AWS cloud services.',
      'Proficiency in Python or Go scripting for automation.'
    ],
    benefits: [
      '$130K–$160K compensation with annual bonuses',
      '100% remote working option with hardware stipend',
      'Full health, dental, and retirement plan contributions',
      'AWS cloud certification reimbursement program'
    ],
    requiredDocuments: ['Resume (PDF)'],
    applicationInstructions: 'Apply with your resume detailing cloud infrastructure and Kubernetes experience.',
    skills: ['Kubernetes', 'AWS', 'Terraform', 'Docker', 'CI/CD'],
    mandatorySkills: ['Kubernetes'],
    tags: ['Remote', 'Kubernetes', 'Cloud', 'DevOps'],
    viewsCount: 2950
  },
  {
    id: 'opp_munich_swe',
    slug: 'software-engineer-germany',
    title: 'Senior Distributed Systems Engineer (EU Blue Card Sponsored)',
    organizationName: 'Siemens Grid Technologies',
    organizationVerified: true,
    companyId: 'comp_siemens_energy',
    categorySlug: 'international-jobs',
    type: 'INTERNATIONAL_JOB',
    country: 'Germany',
    city: 'Munich',
    workMode: 'HYBRID',
    fundingType: 'PAID_SALARY',
    compensationText: '€92,000 – €114,000 / year + Relocation Grant',
    salaryMin: 92000,
    salaryMax: 114000,
    currency: 'EUR',
    duration: 'Permanent Full-Time',
    deadline: '2027-02-28T23:59:59.000Z',
    publishedAt: '2026-10-28T09:00:00.000Z',
    status: 'PUBLISHED',
    isFeatured: true,
    applicationMethod: 'INTERNAL',
    externalUrl: null,
    requiredDegree: 'BACHELORS',
    minimumGpa: null,
    eligibleNationalities: 'ALL',
    minExperienceYears: 2,
    fieldOfStudy: 'Computer Science, Electrical Engineering, STEM',
    summary:
      'Architect fault-tolerant telemetry pipelines balancing renewable grid loads across continental Europe. Includes full German EU Blue Card sponsorship and €8,500 relocation package.',
    description:
      'Our Grid Digitalization Engineering group in Munich builds real-time control plane software that processes over 4.2 million sensor events per second from wind, solar, and HVDC substations across Europe.\n\nAs a Senior Distributed Systems Engineer, you will design low-latency event streaming services in TypeScript, Go, and Rust, collaborate with power systems researchers, and help scale mission-critical energy infrastructure. International candidates receive dedicated immigration legal counsel, EU Blue Card sponsorship, and temporary Munich housing upon arrival.',
    responsibilities: [
      'Design and operate high-availability telemetry ingestion services handling sub-second substation state updates.',
      'Build observability dashboards and automated anomaly failover workflows across multi-region Kubernetes clusters.',
      'Partner with grid forecasting scientists to productionize load-balancing algorithms.',
      'Mentor junior engineers and lead architectural RFC reviews.'
    ],
    eligibility: [
      "Bachelor's or Master's degree in Computer Science, Software Engineering, or related STEM discipline.",
      '2+ years of production experience with backend services, distributed systems, or cloud infrastructure.',
      'Working proficiency in English (B2/C1); German language courses are sponsored post-arrival.'
    ],
    benefits: [
      'Full German EU Blue Card visa sponsorship for candidate and immediate family',
      '€8,500 net relocation allowance plus 30 days serviced apartment in Munich',
      '30 paid vacation days + hybrid work policy (2 days in Munich office)',
      'Annual €3,000 professional learning & conference budget'
    ],
    requiredDocuments: [
      'Updated CV / Resume (PDF)',
      'Brief Cover Statement outlining distributed systems experience',
      'Optional GitHub or Architecture Portfolio link'
    ],
    applicationInstructions:
      'Submit your application directly via Global Opportunity Hub using your Digital CV or uploaded PDF dossier. Shortlisted candidates receive a technical architecture interview within 7 business days.',
    skills: ['TypeScript', 'Node.js', 'PostgreSQL', 'Docker', 'Distributed Systems'],
    mandatorySkills: ['TypeScript'],
    tags: ['Visa Sponsored', 'Relocation Included', 'CleanTech', 'Europe'],
    viewsCount: 1420
  },
  {
    id: 'opp_canada_scholarship',
    slug: 'fully-funded-scholarship-canada',
    title: 'Vanier & McGill International Graduate Excellence Scholarship 2027',
    organizationName: 'McGill University',
    organizationVerified: true,
    companyId: null,
    categorySlug: 'fully-funded-scholarships',
    type: 'FULLY_FUNDED_SCHOLARSHIP',
    country: 'Canada',
    city: 'Montreal',
    workMode: 'ON_SITE',
    fundingType: 'FULLY_FUNDED',
    compensationText: 'CAD $50,000 / year + Full Tuition Waiver',
    salaryMin: 50000,
    salaryMax: 50000,
    currency: 'CAD',
    duration: '3 Years (Doctoral / Research Track)',
    deadline: '2027-01-31T23:59:59.000Z',
    publishedAt: '2026-10-20T10:00:00.000Z',
    status: 'PUBLISHED',
    isFeatured: true,
    applicationMethod: 'EXTERNAL',
    externalUrl: 'https://www.mcgill.ca/gps/funding',
    requiredDegree: 'BACHELORS',
    minimumGpa: 3.5,
    eligibleNationalities: 'ALL',
    minExperienceYears: 0,
    fieldOfStudy: 'ALL',
    summary:
      'Flagship Canadian graduate scholarship providing full international tuition coverage, CAD $50,000 annual stipend, health insurance, and research travel grants in Montreal.',
    description:
      'The McGill International Graduate Excellence & Vanier Pathway Award supports world-class international scholars pursuing graduate research across Engineering, Natural Sciences, Health Sciences, Social Sciences, and Quantitative Policy.\n\nSelected scholars receive complete international tuition remission, a tax-exempt CAD $50,000 annual living stipend, comprehensive provincial/university medical coverage, and a CAD $4,500 international conference travel allowance.',
    responsibilities: [
      'Conduct original graduate research under faculty supervision in Montreal.',
      'Publish peer-reviewed findings and participate in interdisciplinary departmental seminars.',
      'Contribute to graduate mentorship and collaborative laboratory initiatives.'
    ],
    eligibility: [
      'Open to international and domestic applicants of all nationalities.',
      'First-class academic standing (minimum 3.5 / 4.0 GPA or equivalent honours distinction).',
      "Completed Bachelor's degree (for direct-entry research Master's/PhD) or Master's degree prior to September 2027.",
      'Demonstrated research potential and academic leadership.'
    ],
    benefits: [
      '100% International Tuition & Differential Fee Waiver',
      'CAD $50,000 annual living stipend paid monthly',
      'International Student Health Insurance Plan included',
      'Round-trip economy airfare relocation grant up to CAD $2,200'
    ],
    requiredDocuments: [
      'Official University Transcripts',
      '2-Page Research Proposal',
      'Academic CV',
      'Two Academic Letters of Reference',
      'English or French Language Proficiency Proof (if applicable)'
    ],
    applicationInstructions:
      'Review departmental faculty supervisors on the official McGill Graduate and Postdoctoral Studies portal and submit your complete nomination dossier prior to January 31, 2027.',
    skills: ['Research Methodology', 'Academic Writing', 'Data Analysis', 'Python'],
    mandatorySkills: [],
    tags: ['Fully Funded', 'Stipend Included', 'Canada', 'All Nationalities'],
    viewsCount: 2890
  },
  {
    id: 'opp_stockholm_internship',
    slug: 'biocompute-summer-research-internship-sweden',
    title: 'International Summer Engineering & Bioinformatics Internship 2027',
    organizationName: 'Nordic BioCompute Labs',
    organizationVerified: true,
    companyId: 'comp_nordic_bio',
    categorySlug: 'internships',
    type: 'INTERNATIONAL_INTERNSHIP',
    country: 'Sweden',
    city: 'Stockholm',
    workMode: 'ON_SITE',
    fundingType: 'PAID_STIPEND',
    compensationText: 'SEK 34,000 / month + Housing & Flights',
    salaryMin: 3600,
    salaryMax: 3600,
    currency: 'USD',
    duration: '12 Weeks (June – August 2027)',
    deadline: '2027-02-15T23:59:59.000Z',
    publishedAt: '2026-11-01T08:30:00.000Z',
    status: 'PUBLISHED',
    isFeatured: true,
    applicationMethod: 'INTERNAL',
    externalUrl: null,
    requiredDegree: 'HIGH_SCHOOL',
    minimumGpa: 3.0,
    eligibleNationalities: 'ALL',
    minExperienceYears: 0,
    fieldOfStudy: 'Computer Science, Bioinformatics, Data Science, Mathematics',
    summary:
      'Paid 12-week summer engineering internship in Stockholm with furnished waterfront studio housing, Schengen work permit support, and round-trip flights.',
    description:
      'Join Nordic BioCompute Labs in Stockholm for a 12-week paid summer engineering residency. Interns pair directly with senior staff engineers and computational biologists to build interactive visualization tools and cloud execution workflows for clinical genomics.\n\nNo prior industry work experience is required—we evaluate candidates on problem-solving clarity, foundational software craftsmanship, and curiosity.',
    responsibilities: [
      'Build full-stack visualization modules in React and TypeScript or data pipelines in Python.',
      'Present summer capstone outcomes to engineering leadership in August.',
      'Participate in weekly Nordic research lab excursions and mentorship sessions.'
    ],
    eligibility: [
      'Currently enrolled undergraduate (3rd/4th year) or Master’s student, or graduated within the past 12 months.',
      'Open to all nationalities; Schengen internship permit sponsorship provided.',
      'Minimum 3.0 / 4.0 GPA equivalent.'
    ],
    benefits: [
      'SEK 34,000 monthly gross salary stipend',
      'Furnished private studio housing in central Stockholm',
      'Round-trip international airfare covered',
      'Fast-track return offer consideration for graduate roles'
    ],
    requiredDocuments: [
      'Academic & Project CV (PDF)',
      'University Unofficial Transcript',
      'Short Motivation Cover Note'
    ],
    applicationInstructions:
      'Apply directly on Global Opportunity Hub using your profile CV. Rolling technical screening begins in December 2026.',
    skills: ['Python', 'TypeScript', 'React', 'Data Analysis'],
    mandatorySkills: [],
    tags: ['Paid Internship', 'Housing Provided', 'Sweden', 'No Experience Required'],
    viewsCount: 1960
  },
  {
    id: 'opp_harvard_cert',
    slug: 'harvard-cs50-web-programming-certificate',
    title: 'CS50x & Web Programming Verified Free Open Certificate Track',
    organizationName: 'Harvard Open Learning Initiative',
    organizationVerified: true,
    companyId: null,
    categorySlug: 'free-certifications',
    type: 'FREE_CERTIFICATION',
    country: 'United States',
    city: 'Online / Global',
    workMode: 'REMOTE',
    fundingType: 'FREE_ACCESS',
    compensationText: '100% Free Tuition & Free CS50 Certificate',
    salaryMin: null,
    salaryMax: null,
    currency: 'USD',
    duration: '12 Weeks Self-Paced (6–9 hrs/week)',
    deadline: '2027-06-30T23:59:59.000Z',
    publishedAt: '2026-10-15T12:00:00.000Z',
    status: 'PUBLISHED',
    isFeatured: true,
    applicationMethod: 'EXTERNAL',
    externalUrl: 'https://cs50.harvard.edu/web/',
    requiredDegree: 'ANY',
    minimumGpa: null,
    eligibleNationalities: 'ALL',
    minExperienceYears: 0,
    fieldOfStudy: 'ALL',
    summary:
      'Earn an official free Harvard CS50 certificate upon completing 5 hands-on full-stack software projects and a final capstone—zero tuition or credit card required.',
    description:
      'Harvard University’s OpenCourseWare track allows learners in every country to complete rigorous software engineering coursework—covering Python, SQL, JavaScript, CI/CD, security, and scalable web architecture—and receive a verifiable digital certificate directly from CS50 at zero cost upon scoring 70% or higher on all assignments.',
    responsibilities: [
      'Complete 5 graded engineering projects including database design, API architecture, and responsive UI.',
      'Design and deploy an original capstone web application.',
      'Submit automated test suites via Git.'
    ],
    eligibility: [
      'Open to learners worldwide of all educational backgrounds.',
      'No degree, GPA, or application fee required.',
      'Basic familiarity with programming concepts recommended.'
    ],
    benefits: [
      'Free verifiable certificate link hosted on cs50.harvard.edu',
      'Portfolio of 6 production-ready GitHub projects',
      'Lifetime open access to lectures, notes, and code reviews'
    ],
    requiredDocuments: ['GitHub Account for Project Submissions'],
    applicationInstructions:
      'Enroll directly through the official CS50 OpenCourseWare portal and begin submitting projects immediately at your own pace.',
    skills: ['Python', 'SQL', 'JavaScript', 'Git'],
    mandatorySkills: [],
    tags: ['Free Certificate', 'Self-Paced', 'University Credential', 'Remote'],
    viewsCount: 3410
  },
  {
    id: 'opp_remote_staff_product',
    slug: 'remote-product-engineer-global',
    title: 'Global Remote Full-Stack Product Engineer (Async-First)',
    organizationName: 'Linearity Research Collective',
    organizationVerified: true,
    companyId: null,
    categorySlug: 'remote-jobs',
    type: 'REMOTE_JOB',
    country: 'United Kingdom',
    city: 'Remote Worldwide',
    workMode: 'REMOTE',
    fundingType: 'PAID_SALARY',
    compensationText: '$118,000 – $145,000 USD / year + Equity',
    salaryMin: 118000,
    salaryMax: 145000,
    currency: 'USD',
    duration: 'Permanent Remote Contract / FTE',
    deadline: '2027-03-15T23:59:59.000Z',
    publishedAt: '2026-11-03T14:00:00.000Z',
    status: 'PUBLISHED',
    isFeatured: false,
    applicationMethod: 'EXTERNAL',
    externalUrl: 'https://linearity-collective.example.uk/careers',
    requiredDegree: 'ANY',
    minimumGpa: null,
    eligibleNationalities: 'ALL',
    minExperienceYears: 2,
    fieldOfStudy: 'ALL',
    summary:
      'Location-independent product engineering role with transparent global USD bands, home-office hardware stipend, and async-first engineering culture.',
    description:
      'Linearity Research Collective builds collaborative scientific publishing and citation verification tools used by 400+ universities. Our 45-person team operates asynchronously across 19 countries with zero location-based pay penalties.',
    responsibilities: [
      'Own end-to-end product features across React, TypeScript, and relational PostgreSQL APIs.',
      'Optimize document rendering latency and keyboard-first accessibility.',
      'Write clear technical specifications for async team collaboration.'
    ],
    eligibility: [
      '2+ years shipping full-stack web applications in TypeScript and React.',
      'Available for 3 hours of daily overlap with UTC+0 to UTC+3 or UTC-5.',
      'Open to candidates in any country via Global EOR or contractor payroll.'
    ],
    benefits: [
      'Location-independent USD salary ($118k–$145k)',
      '$3,500 initial ergonomic home office setup grant',
      '32 days paid annual leave + national holidays',
      'Annual team retreat in Lisbon or Kyoto'
    ],
    requiredDocuments: ['CV / Resume', 'Links to shipped web projects or GitHub'],
    applicationInstructions:
      'Apply on the Linearity careers portal with a concise note sharing a complex UI or backend problem you recently solved.',
    skills: ['React', 'TypeScript', 'Node.js', 'SQL'],
    mandatorySkills: ['React', 'TypeScript'],
    tags: ['100% Remote', 'Global Payroll', 'USD Salary'],
    viewsCount: 1680
  },
  {
    id: 'opp_eth_masters',
    slug: 'eth-zurich-excellence-masters-scholarship',
    title: 'ETH Zurich Excellence Scholarship & Opportunity Programme (ESOP)',
    organizationName: 'ETH Zurich',
    organizationVerified: true,
    companyId: null,
    categorySlug: 'masters-scholarships',
    type: 'MASTERS_SCHOLARSHIP',
    country: 'Switzerland',
    city: 'Zurich',
    workMode: 'ON_SITE',
    fundingType: 'FULLY_FUNDED',
    compensationText: 'CHF 12,000 / semester + Full Tuition Waiver',
    salaryMin: 26000,
    salaryMax: 26000,
    currency: 'CHF',
    duration: '3–4 Semesters (Master’s Degree)',
    deadline: '2026-12-15T23:59:59.000Z',
    publishedAt: '2026-10-10T09:00:00.000Z',
    status: 'PUBLISHED',
    isFeatured: true,
    applicationMethod: 'EXTERNAL',
    externalUrl: 'https://ethz.ch/students/en/studies/financial/scholarships/excellencescholarship.html',
    requiredDegree: 'BACHELORS',
    minimumGpa: 3.7,
    eligibleNationalities: 'ALL',
    minExperienceYears: 0,
    fieldOfStudy: 'STEM, Architecture, Data Science, Engineering, Physics',
    summary:
      'Prestigious Swiss Master’s scholarship covering full living and study expenses (CHF 12,000 per semester) plus complete tuition fee exemption at ETH Zurich.',
    description:
      'ETH Zurich supports outstanding international and domestic Master’s students wishing to pursue a research-driven Master’s degree in Switzerland. ESOP scholars receive mentorship from the ETH Foundation network alongside full financial coverage for the entire Master’s programme.',
    responsibilities: [
      'Maintain top academic performance throughout Master’s coursework at ETH Zurich.',
      'Submit a pre-proposal for an innovative Master’s thesis topic.',
      'Engage with ETH Foundation academic symposiums.'
    ],
    eligibility: [
      'Bachelor’s degree result in the top 10% of cohort (approx. 3.7+ / 4.0 GPA).',
      'Applying for a Master’s degree programme at ETH Zurich.',
      'Reachable via telephone/video interview in February 2027.'
    ],
    benefits: [
      'CHF 12,000 grant per semester for living & study costs',
      '100% ETH Zurich tuition fee waiver',
      'Dedicated faculty & ETH Foundation mentorship network'
    ],
    requiredDocuments: [
      'Master’s Thesis Pre-Proposal (written independently)',
      'Bachelor’s Transcripts & Class Rank Certificate',
      'Academic CV',
      'Two Faculty Reference Contacts'
    ],
    applicationInstructions:
      'Submit your ESOP scholarship application simultaneously with your ETH Master’s admission application via eApply before December 15, 2026.',
    skills: ['Research Methodology', 'Mathematics', 'Academic Writing'],
    mandatorySkills: [],
    tags: ['Switzerland', 'Master Scholarship', 'Top 10 Global University'],
    viewsCount: 2540
  },
  {
    id: 'opp_tokyo_undergrad',
    slug: 'mext-undergraduate-scholarship-japan',
    title: 'MEXT Japanese Government Undergraduate Scholarship 2027',
    organizationName: 'Ministry of Education, Culture, Sports, Science and Technology (Japan)',
    organizationVerified: true,
    companyId: null,
    categorySlug: 'undergraduate-scholarships',
    type: 'UNDERGRADUATE_SCHOLARSHIP',
    country: 'Japan',
    city: 'Tokyo & Kyoto',
    workMode: 'ON_SITE',
    fundingType: 'FULLY_FUNDED',
    compensationText: '¥117,000 / month + Full Tuition & Flights',
    salaryMin: 10000,
    salaryMax: 10000,
    currency: 'JPY',
    duration: '5 Years (including 1-Year Preparatory Language Year)',
    deadline: '2027-04-20T23:59:59.000Z',
    publishedAt: '2026-10-25T07:00:00.000Z',
    status: 'PUBLISHED',
    isFeatured: false,
    applicationMethod: 'EXTERNAL',
    externalUrl: 'https://www.studyinjapan.go.jp/en/',
    requiredDegree: 'HIGH_SCHOOL',
    minimumGpa: 3.2,
    eligibleNationalities: 'ALL',
    minExperienceYears: 0,
    fieldOfStudy: 'ALL',
    summary:
      'Full Japanese government scholarship for international high school graduates covering 100% university tuition, monthly living allowance, preparatory year, and airfare.',
    description:
      'The MEXT Undergraduate Scholarship enables international students from diplomatic partner countries worldwide to earn a full Bachelor’s degree at national universities in Japan, including the University of Tokyo, Kyoto University, and Osaka University.',
    responsibilities: [
      'Complete intensive preparatory academic training and maintain good standing throughout Bachelor’s studies.',
      'Serve as a cultural bridge between your home country and Japanese academic communities.'
    ],
    eligibility: [
      'Completed 12 years of formal school education (High School diploma) by March 2027.',
      'Strong secondary school academic record (3.2+ GPA recommended).',
      'Willingness to learn Japanese language and study in Japan.'
    ],
    benefits: [
      'Full exemption from entrance, matriculation, and university tuition fees',
      '¥117,000 monthly living allowance',
      'Round-trip economy class airfare from home country to Japan'
    ],
    requiredDocuments: [
      'Embassy Application Form',
      'High School Academic Transcripts & Graduation Certificate',
      'Academic Recommendation Letter from Principal/Teacher',
      'Medical Certificate'
    ],
    applicationInstructions:
      'Apply through the Embassy or Consulate General of Japan in your country of nationality.',
    skills: ['Cross-Cultural Communication', 'Academic Writing'],
    mandatorySkills: [],
    tags: ['Undergraduate', 'Government Funded', 'Japan', 'Airfare Included'],
    viewsCount: 1875
  },
  {
    id: 'opp_max_planck_phd',
    slug: 'max-planck-doctoral-position-intelligent-systems',
    title: 'Salaried PhD Doctoral Position in Safe Autonomous Systems',
    organizationName: 'Max Planck Institute for Intelligent Systems',
    organizationVerified: true,
    companyId: null,
    categorySlug: 'phd-scholarships',
    type: 'PHD_SCHOLARSHIP',
    country: 'Germany',
    city: 'Tübingen & Stuttgart',
    workMode: 'ON_SITE',
    fundingType: 'FULLY_FUNDED',
    compensationText: 'TVöD E13 Employment Contract (~€54,000 / year)',
    salaryMin: 54000,
    salaryMax: 58000,
    currency: 'EUR',
    duration: '3–4 Years (Salaried Doctoral Contract)',
    deadline: '2027-01-20T23:59:59.000Z',
    publishedAt: '2026-10-29T11:00:00.000Z',
    status: 'PUBLISHED',
    isFeatured: false,
    applicationMethod: 'EXTERNAL',
    externalUrl: 'https://imprs.is.mpg.de/',
    requiredDegree: 'MASTERS',
    minimumGpa: 3.4,
    eligibleNationalities: 'ALL',
    minExperienceYears: 0,
    fieldOfStudy: 'Computer Science, Robotics, Control Theory, Physics',
    summary:
      'Fully salaried German TVöD E13 doctoral contract with zero tuition fees, full social/health benefits, and generous international conference funding.',
    description:
      'Doctoral researchers in the International Max Planck Research School for Intelligent Systems (IMPRS-IS) receive full public-sector employment contracts, access to state-of-the-art robotics and compute clusters in Stuttgart and Tübingen, and interdisciplinary co-supervision.',
    responsibilities: [
      'Conduct fundamental doctoral research in robotics, machine perception, or formal verification.',
      'Publish in premier international venues and collaborate across Max Planck and University labs.'
    ],
    eligibility: [
      "Master's degree in Computer Science, Engineering, Mathematics, or Physics completed prior to start date.",
      'Strong mathematical foundations and fluent scientific English.'
    ],
    benefits: [
      'Full German TVöD E13 employment contract with pension and health insurance',
      'Zero university tuition fees',
      'Dedicated annual travel & compute budget'
    ],
    requiredDocuments: [
      'Curriculum Vitae',
      "Bachelor's & Master's Transcripts",
      'Statement of Research Interests',
      'Three Reference Letters'
    ],
    applicationInstructions:
      'Submit your doctoral application online through the IMPRS-IS portal before January 20, 2027.',
    skills: ['Python', 'Research Methodology', 'Mathematics', 'Data Analysis'],
    mandatorySkills: ['Python'],
    tags: ['Salaried PhD', 'Germany', 'Robotics', 'Zero Tuition'],
    viewsCount: 1390
  },
  {
    id: 'opp_erasmus_exchange',
    slug: 'european-policy-leadership-exchange-vienna',
    title: 'Alpbach & Vienna European Policy Mobility Exchange Grant 2027',
    organizationName: 'European Forum Alpbach Foundation',
    organizationVerified: true,
    companyId: null,
    categorySlug: 'exchange-programs',
    type: 'EXCHANGE_PROGRAM',
    country: 'Austria',
    city: 'Vienna & Tyrol',
    workMode: 'ON_SITE',
    fundingType: 'FULLY_FUNDED',
    compensationText: 'Full Participation Fee + Accommodation + Daily Per Diem',
    salaryMin: null,
    salaryMax: null,
    currency: 'EUR',
    duration: '3 Weeks (August 2027)',
    deadline: '2027-03-28T23:59:59.000Z',
    publishedAt: '2026-11-02T10:00:00.000Z',
    status: 'PUBLISHED',
    isFeatured: false,
    applicationMethod: 'EXTERNAL',
    externalUrl: 'https://www.alpbach.org/en/scholarships',
    requiredDegree: 'HIGH_SCHOOL',
    minimumGpa: null,
    eligibleNationalities: 'ALL',
    minExperienceYears: 0,
    fieldOfStudy: 'ALL',
    summary:
      'Funded international exchange bringing 450 young researchers, engineers, and policy thinkers from 70+ countries to Austria for seminars and workshops.',
    description:
      'Each summer, the Forum Scholarship Program brings emerging changemakers across science, climate policy, economics, and democracy to Austria for intensive academic seminars, plenary debates with global leaders, and cross-border working groups.',
    responsibilities: [
      'Complete two week-long interdisciplinary academic seminars.',
      'Co-author a policy brief with international peers.'
    ],
    eligibility: [
      'Aged 18–30 from any nationality (up to 35 for Global South applicants).',
      'Demonstrated civic, academic, or professional engagement.',
      'Proficiency in English (B2+).'
    ],
    benefits: [
      '100% Forum participation ticket fee covered (€1,800 value)',
      'Full hotel accommodation in Tyrol + daily meal allowance',
      'Travel top-up grants available for overseas scholars'
    ],
    requiredDocuments: ['CV', 'Short Essay on Annual Forum Theme', 'Proof of Enrollment or Graduation'],
    applicationInstructions:
      'Submit your scholarship application online via the Forum portal by March 28, 2027.',
    skills: ['Public Policy', 'Cross-Cultural Communication', 'Academic Writing'],
    mandatorySkills: [],
    tags: ['Exchange Program', 'Austria', 'All Fields', 'Leadership'],
    viewsCount: 1120
  },
  {
    id: 'opp_mit_course',
    slug: 'mit-statistical-learning-open-professional-course',
    title: 'Quantitative Data Systems & Statistical Modeling Open Track',
    organizationName: 'MIT Open Learning Library',
    organizationVerified: true,
    companyId: null,
    categorySlug: 'free-courses',
    type: 'FREE_COURSE',
    country: 'United States',
    city: 'Online / Global',
    workMode: 'REMOTE',
    fundingType: 'FREE_ACCESS',
    compensationText: '100% Free Courseware, Labs & Problem Sets',
    salaryMin: null,
    salaryMax: null,
    currency: 'USD',
    duration: '8 Weeks Self-Paced',
    deadline: '2027-12-31T23:59:59.000Z',
    publishedAt: '2026-10-18T15:00:00.000Z',
    status: 'PUBLISHED',
    isFeatured: false,
    applicationMethod: 'EXTERNAL',
    externalUrl: 'https://ocw.mit.edu/',
    requiredDegree: 'ANY',
    minimumGpa: null,
    eligibleNationalities: 'ALL',
    minExperienceYears: 0,
    fieldOfStudy: 'Data Science, Economics, Engineering',
    summary:
      'Rigorous, completely free MIT graduate-level curriculum with interactive Python notebooks, lecture videos, and solution manuals.',
    description:
      'Master applied probability, regression diagnostics, causal inference, and scalable experimental design through MIT’s open digital curriculum designed for working engineers, economists, and prospective graduate applicants.',
    responsibilities: [
      'Work through 8 computational Python lab notebooks and real-world empirical datasets.'
    ],
    eligibility: [
      'Open globally with immediate enrollment and zero cost.',
      'Undergraduate calculus and introductory Python helpful.'
    ],
    benefits: [
      'Full access to lecture videos, exam archives, and Python lab codebases',
      'Ideal quantitative preparation for funded Master’s & PhD applications'
    ],
    requiredDocuments: ['None — Instant Open Access'],
    applicationInstructions: 'Access all modules immediately via MIT OpenCourseWare.',
    skills: ['Python', 'Data Analysis', 'Mathematics'],
    mandatorySkills: [],
    tags: ['Free Course', 'Quantitative Skills', 'Self-Paced'],
    viewsCount: 1505
  },
  {
    id: 'opp_climate_fellowship',
    slug: 'oxford-global-climate-policy-fellowship',
    title: 'Oxford Net Zero Visiting Research & Policy Fellowship 2027',
    organizationName: 'Oxford Climate Policy Initiative',
    organizationVerified: true,
    companyId: null,
    categorySlug: 'fellowships',
    type: 'FELLOWSHIP',
    country: 'United Kingdom',
    city: 'Oxford',
    workMode: 'HYBRID',
    fundingType: 'FULLY_FUNDED',
    compensationText: '£42,000 Fellowship Grant + Visa & College Affiliation',
    salaryMin: 53000,
    salaryMax: 53000,
    currency: 'GBP',
    duration: '9 Months',
    deadline: '2027-02-10T23:59:59.000Z',
    publishedAt: '2026-11-04T09:00:00.000Z',
    status: 'PUBLISHED',
    isFeatured: true,
    applicationMethod: 'EXTERNAL',
    externalUrl: 'https://netzeroclimate.org/',
    requiredDegree: 'MASTERS',
    minimumGpa: null,
    eligibleNationalities: 'ALL',
    minExperienceYears: 2,
    fieldOfStudy: 'Climate Science, Energy Engineering, Economics, Public Policy',
    summary:
      'Funded 9-month visiting fellowship in Oxford for early-to-mid-career professionals and researchers advancing industrial decarbonization and grid policy.',
    description:
      'The Visiting Fellowship welcomes practitioners and scholars from around the world—particularly emerging economies—to spend an academic year at Oxford translating clean-energy research into actionable regulatory frameworks.',
    responsibilities: [
      'Lead an applied policy research monograph on clean energy transition.',
      'Present policy briefings to multilateral development banks and ministries.'
    ],
    eligibility: [
      "Master's degree or equivalent policy/engineering track record with 2+ years relevant experience.",
      'Open to all nationalities; UK Global Talent / Academic Visitor visa sponsored.'
    ],
    benefits: [
      '£42,000 living and research stipend',
      'Round-trip travel + UK visa fees covered',
      'Workspace and library privileges in Oxford'
    ],
    requiredDocuments: ['Fellowship Proposal (1,500 words)', 'CV', 'Two Professional/Academic References'],
    applicationInstructions:
      'Submit your fellowship concept note and CV via the official portal prior to February 10, 2027.',
    skills: ['Public Policy', 'Data Analysis', 'Research Methodology'],
    mandatorySkills: [],
    tags: ['Fellowship', 'United Kingdom', 'Climate & Energy', 'Funded'],
    viewsCount: 1620
  },
  {
    id: 'opp_cern_training',
    slug: 'geneva-cloud-computing-technical-residency',
    title: 'Geneva Open-Source Scientific Computing Technical Training Residency',
    organizationName: 'European Open Science Directorate',
    organizationVerified: true,
    companyId: null,
    categorySlug: 'training-programs',
    type: 'TRAINING_PROGRAM',
    country: 'Switzerland',
    city: 'Geneva',
    workMode: 'ON_SITE',
    fundingType: 'FULLY_FUNDED',
    compensationText: 'CHF 3,300 / month Subsistence + Travel Grant',
    salaryMin: 3700,
    salaryMax: 3700,
    currency: 'CHF',
    duration: '10 Weeks Intensive Training',
    deadline: '2027-01-28T23:59:59.000Z',
    publishedAt: '2026-11-05T11:00:00.000Z',
    status: 'PUBLISHED',
    isFeatured: false,
    applicationMethod: 'EXTERNAL',
    externalUrl: 'https://home.cern/summer-student-programme',
    requiredDegree: 'BACHELORS',
    minimumGpa: 3.0,
    eligibleNationalities: 'ALL',
    minExperienceYears: 0,
    fieldOfStudy: 'Computer Science, Physics, Engineering',
    summary:
      'Sponsored 10-week intensive technical training program in Geneva combining high-performance computing lectures with hands-on open-source infrastructure labs.',
    description:
      'Participants attend daily morning lecture series delivered by leading distributed computing architects and spend afternoons contributing to exascale scientific storage and container orchestration tools in Geneva.',
    responsibilities: [
      'Complete 90 hours of technical lectures in distributed storage, Linux kernel tuning, and data pipelines.',
      'Deliver an open-source technical project report.'
    ],
    eligibility: [
      'Completed at least 3 years of full-time university STEM study.',
      'Open to all nationalities worldwide.'
    ],
    benefits: [
      'CHF 98/day tax-free subsistence allowance (~CHF 3,300/month)',
      'Travel allowance + health insurance in Switzerland',
      'Official Technical Residency Diploma'
    ],
    requiredDocuments: ['CV', 'Academic Transcript', 'One Faculty Reference Letter'],
    applicationInstructions: 'Submit your online dossier before January 28, 2027.',
    skills: ['Docker', 'Python', 'Distributed Systems', 'SQL'],
    mandatorySkills: [],
    tags: ['Training Program', 'Geneva', 'Sponsored', 'Open Source'],
    viewsCount: 1280
  },
  {
    id: 'opp_expired_sample',
    slug: 'singapore-fintech-fellowship-2026-archive',
    title: 'Singapore Cross-Border Payments Graduate Fellowship (2026 Cohort)',
    organizationName: 'Asia-Pacific Monetary Innovation Lab',
    organizationVerified: true,
    companyId: null,
    categorySlug: 'fellowships',
    type: 'FELLOWSHIP',
    country: 'Singapore',
    city: 'Singapore',
    workMode: 'ON_SITE',
    fundingType: 'FULLY_FUNDED',
    compensationText: 'SGD 6,500 / month + Relocation',
    salaryMin: 58000,
    salaryMax: 58000,
    currency: 'SGD',
    duration: '12 Months',
    deadline: '2026-10-01T23:59:59.000Z',
    publishedAt: '2026-08-01T09:00:00.000Z',
    status: 'EXPIRED',
    isFeatured: false,
    applicationMethod: 'EXTERNAL',
    externalUrl: 'https://apmil.example.sg',
    requiredDegree: 'BACHELORS',
    minimumGpa: 3.3,
    eligibleNationalities: 'ALL',
    minExperienceYears: 1,
    fieldOfStudy: 'Computer Science, Finance, Economics',
    summary:
      'Archived 2026 cohort listing retained for transparency and next-cycle preparation reference. Applications for the 2026 intake closed on October 1, 2026.',
    description:
      'This fellowship cohort closed on October 1, 2026. Save this listing or subscribe to alerts to be notified when the 2027 cohort opens.',
    responsibilities: ['Research programmable settlement protocols across ASEAN central bank sandboxes.'],
    eligibility: ['Bachelor’s degree in CS or Economics.'],
    benefits: ['SGD 6,500 monthly stipend.'],
    requiredDocuments: ['CV', 'Transcripts'],
    applicationInstructions: 'Applications for this cycle have closed.',
    skills: ['TypeScript', 'SQL', 'Data Analysis'],
    mandatorySkills: [],
    tags: ['Singapore', 'Archived Cycle'],
    viewsCount: 910
  }
];

export const SEED_BLOG_GUIDES = [
  {
    id: 'guide_1',
    slug: 'how-to-win-fully-funded-graduate-scholarships-2027',
    title: 'How to Structure a Winning Fully Funded Graduate Scholarship Dossier for 2027',
    excerpt:
      'A step-by-step breakdown of research proposals, faculty outreach emails, GPA conversion tables, and reference briefings used by successful ESOP, Vanier, and DAAD scholars.',
    content: `Securing a fully funded international Master's or PhD scholarship is fundamentally an exercise in research alignment rather than generic academic praise.\n\n### 01. Map Faculty Supervisors 90 Days Before the Deadline\nSelection committees evaluate whether your proposed inquiry fits existing laboratory infrastructure and grant mandates. Read two recent papers published by your prospective supervisor since 2025, identify an open methodological limitation, and frame a concise 180-word inquiry email linking your prior thesis or engineering project to that exact problem.\n\n### 02. Quantify Academic & Technical Outcomes on Your CV\nAvoid vague descriptions such as "assisted with data analysis." Replace every bullet with verifiable scope, methodology, and outcome: for example, "Engineered automated Python validation pipeline across 1.2M clinical records, reducing preprocessing runtime by 42%."\n\n### 03. Write a Feasible 2-Page Research Pre-Proposal\nCommittees reject overly broad proposals. Structure your document into four crisp sections: Problem Definition & Empirical Gap, Proposed Methodology & Datasets, 18-Month Milestone Schedule, and Expected Scholarly Impact.\n\n### 04. Brief Your Academic Referees Properly\nProvide your referees with a one-page summary sheet containing the exact scholarship evaluation rubric, your transcript, and two concrete academic episodes they supervised so their letter offers specific comparative evidence (e.g., "ranked 2nd among 140 honours students").`,
    coverImage: '/src/assets/images/career_guide_scholarships_1794295042060.jpg',
    authorName: 'Dr. Clara Lindqvist',
    authorRole: 'Former European Research Council Panelist',
    readingTime: 7,
    categorySlug: 'scholarship-strategy',
    categoryName: 'Scholarship Strategy',
    isGuide: 1,
    publishedAt: '2026-10-22T10:00:00.000Z'
  },
  {
    id: 'guide_2',
    slug: 'european-visa-sponsored-engineering-interviews',
    title: 'Navigating EU Blue Card & Visa-Sponsored Engineering Interviews in Germany, Sweden & Switzerland',
    excerpt:
      'Practical salary thresholds, relocation negotiation benchmarks, and system design interview expectations across Europe’s leading technology hubs.',
    content: `European engineering employers actively sponsor international talent under streamlined frameworks such as the modernized German EU Blue Card and Swedish fast-track certified employer permits.\n\n### 01. Understand 2026–2027 EU Blue Card Thresholds\nUnder current EU Blue Card regulations, STEM and software engineering applicants qualify with a recognized university degree (verified via the ANABIN database) and a gross annual contract meeting statutory thresholds—with accelerated permanent residency pathways after 21 to 27 months.\n\n### 02. Tailor Your CV to European Technical Clarity\nKeep your CV to 1–2 crisp pages without decorative skill progress bars. State your citizenship/work-authorization needs transparently in the header ("Seeking EU Blue Card Sponsorship — Recognized B.Sc. Computer Science") so recruiters immediately route your dossier to licensed international hiring tracks.\n\n### 03. Prepare for Architecture & Pragmatic Trade-Off Discussions\nEuropean technical panels emphasize operational reliability, data privacy compliance, and maintainable system boundaries over trick puzzles. Walk interviewers through latency budgets, database indexing trade-offs, and failure recovery modes.`,
    coverImage: '/src/assets/images/career_guide_interviews_1794295042491.jpg',
    authorName: 'Markus Weber',
    authorRole: 'Principal Platform Architect, Munich',
    readingTime: 6,
    categorySlug: 'international-careers',
    categoryName: 'International Careers',
    isGuide: 1,
    publishedAt: '2026-10-30T14:00:00.000Z'
  },
  {
    id: 'guide_3',
    slug: 'building-global-remote-engineering-portfolio',
    title: 'Async-First Remote Careers: How Distributed Companies Evaluate Global Candidates',
    excerpt:
      'Why written technical communication, reproducible repositories, and timezone overlap discipline outweigh geography in global remote hiring.',
    content: `Distributed organizations paying global USD and EUR compensation bands receive hundreds of applications per role. Candidates who advance consistently demonstrate low-friction asynchronous execution.\n\n### 01. Demonstrate Written RFC Discipline\nInclude links to technical write-ups, architectural decision records, or clean pull-request descriptions in your portfolio. Distributed teams rely on crisp written reasoning to avoid timezone bottlenecks.\n\n### 02. Ship Self-Contained Production Projects\nEnsure your featured repositories include deterministic setup instructions, automated tests, and live deployment previews rather than unfinished tutorials.\n\n### 03. Clarify Overlap Hours & Contractor/EOR Readiness\nState your exact UTC offset and daily synchronous overlap window clearly on your profile so hiring managers can visualize team integration immediately.`,
    coverImage: '/src/assets/images/career_guide_remote_1794295041434.jpg',
    authorName: 'Elena Rostova',
    authorRole: 'VP of Distributed Operations',
    readingTime: 5,
    categorySlug: 'remote-work',
    categoryName: 'Remote Work',
    isGuide: 1,
    publishedAt: '2026-11-04T08:00:00.000Z'
  }
];
